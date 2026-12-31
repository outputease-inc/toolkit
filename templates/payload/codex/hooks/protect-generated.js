#!/usr/bin/env bun
/**
 * PreToolUse hook: block edits to generated files listed in
 * .agents/generated.manifest.json, by their own path or through a link.
 *
 * Codex gives this 5 seconds, and lets the call go on when they are over. So a manifest that is over 5 MB,
 * that would take too much memory, or that is no plain file, refuses every edit. A patch of more files than
 * can be looked up in time is refused (LAST_MOMENT), and so is a path that goes on for too long (realFile).
 *
 * Codex does not tell a hook which folder a shell call runs in, so a patch that comes through the shell
 * can be of another file than the one it seems to name (elsewhereEntry).
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MAX_INPUT = 1024 * 1024;
const MANIFEST = ".agents/generated.manifest.json";
/** When this must have its answer, in milliseconds from its start: a second before Codex goes on without it. */
const LAST_MOMENT = 4000;

function block(message) {
  process.stderr.write(`${printable(message)}\n`);
  process.exit(2);
}

/** Before each file of an edit: refuses it while Codex still listens, if the time is nearly over. */
function blockIfLate() {
  if (performance.now() <= LAST_MOMENT) return;
  block("BLOCKED: there was no time left to look up every file. Try again, with fewer files if there are many.");
}

function repoRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return process.cwd();
  }
}

// >>> tool-edits: identical in every file-keyed Codex hook (codex-hook-guards.test.ts checks)
const PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/;
const PATCH_HEADER_TOKEN = /\*\*\* (?:Add File|Update File|Delete File|Move to):/;
const SHELL_PATCH_OPENER = /^apply_patch <<(?:'(\w+)'|"(\w+)"|\\(\w+))$/;
const SHELL_PATCH_BLOCK =
  "BLOCKED: a shell-delivered patch with shell expansion or chained commands cannot be checked; use apply_patch directly. A shell command that names apply_patch or a patch file header is refused unless it is exactly apply_patch <<'EOF' with one patch, so a search such as grep apply_patch is refused too";
// Whether a shell command names apply_patch, however it is quoted, escaped, split or cased
// (ap''ply_patch, \apply_patch, apply_\<newline>patch, apply_pat[c]h, Apply_Patch): every
// character but letters and underscore is dropped first. A shell can feed it a patch it decodes
// (printf '\x2a...' | apply_patch), so no header token need be readable, and runners,
// substitutions and groups put it anywhere in the command, so every mention counts. ? and * globs
// and variable indirection still escape this: the guard is a tripwire, not a boundary.
function namesApplyPatch(command) {
  return command.replace(/[^a-z_]/gi, "").toLowerCase().includes("apply_patch");
}
function patchEdits(patch, resolve) {
  const edits = [];
  for (const line of patch.split(/\r?\n/)) {
    const header = line.trim().match(PATCH_HEADER);
    if (header) edits.push({ path: resolve(header[1].trim()), raw: header[1].trim(), added: "" });
    else if (line.startsWith("+") && edits.length > 0) edits[edits.length - 1].added += `${line.slice(1)}\n`;
  }
  return edits;
}
// The one shell shape the hooks read: `apply_patch <<'X'` (or <<"X", <<\X) alone on the first
// line, a single patch, then X alone on the last line. Returns that patch, or null for any other.
function canonicalShellPatch(command) {
  const lines = command.trim().split("\n");
  const opener = lines[0].match(SHELL_PATCH_OPENER);
  if (!opener || lines.length < 4) return null;
  const word = opener[1] ?? opener[2] ?? opener[3];
  const patch = lines.slice(1, -1);
  if (lines[lines.length - 1] !== word || patch.includes(word)) return null;
  if (patch[0] !== "*** Begin Patch" || patch[patch.length - 1] !== "*** End Patch") return null;
  if (command.split("*** Begin Patch").length !== 2 || command.split("*** End Patch").length !== 2) return null;
  return patch.join("\n");
}
function toolEdits(input) {
  const toolInput = (input && input.tool_input) || {};
  const base = typeof input?.cwd === "string" && input.cwd !== "" ? input.cwd : process.cwd();
  const resolve = (p) => require("node:path").resolve(base, p);
  if (typeof toolInput.file_path === "string" && toolInput.file_path.trim() !== "") {
    const raw = toolInput.file_path.trim();
    const added = toolInput.content ?? toolInput.new_string ?? "";
    return [{ path: resolve(raw), raw, added: typeof added === "string" ? added : "" }];
  }
  const command = toolInput.command;
  if (typeof command !== "string") return [];
  // A direct apply_patch payload is the patch itself: read every header in it.
  const toolName = String(input.tool_name ?? input.toolName ?? input.tool ?? "");
  if (/^(?:apply_patch|edit|write)$/i.test(toolName) && command.trimStart().startsWith("*** Begin Patch")) {
    return patchEdits(command, resolve);
  }
  // Any other command naming a file header or apply_patch goes through a shell, which can expand,
  // decode or re-base it. Read only the canonical quoted heredoc, with no expandable header;
  // refuse the rest.
  if (!PATCH_HEADER_TOKEN.test(command) && !namesApplyPatch(command)) return [];
  const patch = canonicalShellPatch(command);
  const edits = patch === null ? [] : patchEdits(patch, resolve);
  if (patch === null || edits.some((edit) => /[$`\\*?[{~]/.test(edit.raw))) {
    return [{ path: "", raw: "", added: "", blocked: SHELL_PATCH_BLOCK }];
  }
  return edits;
}
// What a guard decides on: each edit as resolved and as written (block if either matches), and
// never the shell entry above, which the blocking guards refuse before they reach this.
function guardEdits(edits) {
  return edits
    .filter((edit) => !edit.blocked)
    .flatMap((edit) => (edit.raw !== edit.path ? [edit, { ...edit, path: edit.raw }] : [edit]));
}
// <<< tool-edits

// >>> shown-text: kept the same in each hook that repeats a text of the project's
/** The longest text of the project's that is told whole, in characters. */
const MOST_SHOWN = 500;

/**
 * `text`, or its start and its end where it is long: the hook's own words have to stand out beside it. What a
 * manifest has in the place of a text is not made into one: lists in each other can take 20 seconds.
 */
function part(text, most = MOST_SHOWN) {
  const all = typeof text === "string" ? text : "<unknown>";
  if (all.length <= most) return all;
  return `${all.slice(0, most / 2)} [cut] ${all.slice(-most / 2)}`;
}

/**
 * A message in one line: a character that breaks a line, that a terminal obeys or that turns the
 * direction of the text stands as its code. The name of a folder, where a link leads and what the manifest
 * says is the repository's text, and a line of its own in it would read as one of the hook's.
 */
function printable(message) {
  return message.replace(
    /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
// <<< shown-text

// >>> real-file: kept the same in the guards for Claude Code, Codex and OpenCode
/** The longest path that links may lead to, in characters. Linux takes no longer one. */
const LONGEST_PATH = 4096;
/** The most names that are looked at on the way of one path, with those in its links. */
const MOST_NAMES = 1000;
/** As many links as Windows follows on the way of one path. Linux follows 40. */
const MOST_LINKS = 63;
/** The most characters that may come behind the links of one path, all together. A glob comes behind each. */
const MOST_BEHIND = 1024 * 1024;

/** A path that was not followed to its end. The message is the whole refusal. */
class NotFollowedError extends Error {
  constructor(file) {
    super(
      printable(
        `BLOCKED: where ${part(file)} leads cannot be checked: the way there is too long, goes through too many folders and links, has a name that is no text, or goes up from a folder that is not there. Name the file by a short path without a link.`,
      ),
    );
  }
}

/** Whether the system finds a name or a path too long to look at. */
function isTooLong(name) {
  try {
    fs.lstatSync(name);
    return false;
  } catch (err) {
    return err.code === "ENAMETOOLONG";
  }
}

/** Whether the system would not let this look at a folder that it goes through all the same: only Windows does. */
function isClosed(err) {
  return path.sep === "\\" && err.code === "EPERM";
}

/** The start of a path that no link can be in: a drive, or a network share. */
function rootOf(file) {
  // For a share that is spelled for a long path, path.parse stops before the server.
  const share = path.sep === "\\" && /^\\\\[?.]\\UNC\\[^\\]+\\[^\\]+\\?/i.exec(file);
  return share ? share[0] : path.parse(file).root;
}

/**
 * The file that Windows itself goes to for the absolute path `file`. For a file that is not there yet, the
 * nearest folder that is there decides. Only Windows can say this: it counts a relative link behind a junction
 * from the junction, and nothing here tells a junction from another link.
 *
 * Known gap: a link to what is not there yet is taken from the path that led to it, as if each link on the way
 * were a junction, and so is every link on a disk that gives no answers. realFile tells the other end as well.
 */
function windowsFile(file) {
  let next = file;
  let looked = 0;
  let behind = 0;
  for (let links = 0; links <= MOST_LINKS; links++) {
    // Down to the last name that is there. A search's glob can have any number of names behind it.
    let at = rootOf(next);
    const names = next.slice(at.length).split("\\").reverse();
    while (names.length > 0) {
      looked += 1;
      if (looked > MOST_NAMES) throw new NotFollowedError(file);
      const deeper = path.join(at, names.at(-1));
      try {
        fs.lstatSync(deeper);
      } catch (err) {
        if (!isClosed(err)) break;
      }
      at = deeper;
      names.pop();
    }
    const rest = () => [...names].reverse().join("\\");
    // And up again to the first one that Windows has an answer for: some disks give none
    let target = null;
    while (target === null) {
      try {
        return path.join(fs.realpathSync.native(at), rest());
      } catch (err) {
        // A loop, or more links than Windows follows
        if (err.code === "ELOOP") throw new NotFollowedError(file);
      }
      const folder = path.dirname(at);
      try {
        target = path.resolve(folder, fs.readlinkSync(at));
      } catch {
        // No link
        if (folder === at) return path.join(at, rest());
        names.push(path.basename(at));
        at = folder;
      }
    }
    next = path.join(target, rest());
    behind += next.length;
    if (behind > MOST_BEHIND) throw new NotFollowedError(file);
  }
  throw new NotFollowedError(file);
}

/**
 * The file that the absolute path `file` really leads to, through every link on the way. For a file that
 * is not there yet, the nearest folder that is there decides. `passed` gets the path of each link on the
 * way, with what comes behind it, because the name of a link can be all that tells what the file is.
 *
 * This goes down name by name, and the system is asked only about what has no link in it by then. On a
 * cloned project's links its own answer can take most of a minute, and a hook has seconds. It can also open
 * a link whose end is too far down to be looked at. So a path that goes on for too long throws. Windows is
 * quick with links, and there its answer for the whole path counts in the end (windowsFile).
 *
 * Known gap: a link to a server that does not answer takes as long as the network waits for it.
 */
function realFile(file, passed = []) {
  // A link can have thousands of empty names and dots, and each step below takes as long as the path so far.
  const namesIn = (text) =>
    text
      .split(path.sep === "/" ? "/" : /[\\/]/)
      .filter((name) => name !== "" && name !== ".")
      .reverse();
  let at = rootOf(file);
  // What is still to come, the next one last
  const names = namesIn(file.slice(at.length));
  let links = 0;
  let behind = 0;
  for (let looked = 0; names.length > 0; ) {
    const name = names.pop();
    const next = path.join(at, name);
    if (name === "..") {
      at = next;
      continue;
    }
    looked += 1;
    if (looked > MOST_NAMES) throw new NotFollowedError(file);
    let bytes = null;
    try {
      if (fs.lstatSync(next).isSymbolicLink()) bytes = fs.readlinkSync(next, "buffer");
    } catch (err) {
      if (isClosed(err)) {
        at = next;
        continue;
      }
      // A search's glob can be a name that no file has, but a shorter one may be there. OpenCode's Bun 1.3.14
      // says of a text that is one byte too long for a path that it is not there. So this asks for two bytes
      // more, and only for the start of a name: none has 1000 characters.
      if (isTooLong(`${next}/.`) && !isTooLong(name.slice(0, 1000))) throw new NotFollowedError(file);
      // Not there, or not to be looked at. The system goes nowhere from it, but a tool that puts a link's text
      // together itself can go up from it, to a link that was not looked at.
      if (names.includes("..")) throw new NotFollowedError(file);
      names.push(name);
      break;
    }
    if (bytes === null) {
      at = next;
      continue;
    }
    links += 1;
    if (links > MOST_LINKS) throw new NotFollowedError(file);
    const target = bytes.toString();
    // The system goes by any bytes, and this only by those that are text.
    if (!bytes.equals(Buffer.from(target))) throw new NotFollowedError(file);
    const rest = [...names].reverse().join(path.sep);
    behind += rest.length;
    if (behind > MOST_BEHIND) throw new NotFollowedError(file);
    passed.push(path.resolve(path.join(next, rest)));
    const root = rootOf(target);
    if (root !== "") at = path.resolve(at, root);
    names.push(...namesIn(target.slice(root.length)));
  }
  try {
    // This settles the case of each name. Some Windows disks give no answer.
    at = fs.realpathSync.native(at);
  } catch {
    // The path that was followed stands.
  }
  const real = path.resolve(path.join(at, names.reverse().join(path.sep)));
  // What was typed does not count, because a search's glob can be longer than any path.
  if (links > 0 && real.length > LONGEST_PATH + file.length) throw new NotFollowedError(file);
  if (path.sep !== "\\") return real;
  const answer = windowsFile(file);
  // This took a relative link behind a junction from where the junction leads. Known gap: so `passed` can have
  // other paths from there on. This end counts as well, because it can be the right one (see windowsFile), but
  // only where the links on the way count: not for a generated file.
  if (answer !== real) passed.push(real);
  return answer;
}
// <<< real-file

// >>> capped: kept the same in each hook that reads a manifest or a package.json
/** The most that is read of such a file. The `outputease` command has the same limit. */
const MOST_BYTES = 5 * 1024 * 1024;

/** A file that was not read to its end. The message is its path, and why. */
class NotReadError extends Error {}

/**
 * The text of the file at `file`, or of the one that a link there leads to. A cloned project can have
 * anything under a name: a huge file takes longer than a hook has, a device fills the memory, and a pipe
 * keeps this waiting. What counts is what is read, because some files of the system tell no size.
 */
function readCapped(file) {
  const entry = fs.statSync(file);
  // A folder throws further down, as reading one does.
  if (!entry.isFile() && !entry.isDirectory()) throw new NotReadError(`${file} is not a plain file`);
  const from = fs.openSync(file, "r");
  try {
    // One byte more than there should be, so that a larger file is known by it.
    let bytes = Buffer.alloc(Math.min(Math.max(entry.size, 64 * 1024), MOST_BYTES) + 1);
    let length = 0;
    for (let read = 1; read > 0 && length <= MOST_BYTES; length += read) {
      if (length === bytes.length) bytes = Buffer.concat([bytes], Math.min(length * 2, MOST_BYTES + 1));
      read = fs.readSync(from, bytes, length, bytes.length - length, null);
    }
    if (length > MOST_BYTES) throw new NotReadError(`${file} is larger than ${MOST_BYTES / 1024 / 1024} MB`);
    return bytes.toString("utf8", 0, length);
  } finally {
    fs.closeSync(from);
  }
}
// <<< capped

// >>> number-keys: kept the same in the guards for generated files that Bun can run
/**
 * The most keys of a manifest that may be numbers. Bun gives an object with a key such as "999" room for each
 * number up to it, so 5 MB of those took 4 GB. A real manifest has none. The `outputease` command has the
 * same limit.
 */
const MOST_NUMBER_KEYS = 100;
const NUMBER_KEY = /"(?:\d|\\u003\d){1,6}"[ \t\r\n]*:/g;

/** What is in the manifest `file`. One that would take too much memory is not read, as one over 5 MB is not. */
function readManifest(file) {
  const text = readCapped(file);
  let found = 0;
  for (const _ of text.matchAll(NUMBER_KEY)) {
    found += 1;
    if (found > MOST_NUMBER_KEYS) {
      throw new NotReadError(
        `${file} has more than ${MOST_NUMBER_KEYS} keys that are numbers, which can take too much memory`,
      );
    }
  }
  return JSON.parse(text);
}
// <<< number-keys

/**
 * The generated file that a shell patch may mean by the relative path `raw`, though none is there in the
 * session's folder: one whose path ends in it, or is it, once the way up is off. A file of the project that
 * is there, by its place `fromTop` of the project, is taken for the one that is meant. One outside it is not: `../.claude/settings.json` leads to
 * the user's own settings from a project in the home folder, and to the project's from a folder in it.
 */
function elsewhereEntry(files, { path: resolved, raw, fromTop }) {
  if (path.isAbsolute(raw)) return undefined;
  const isOutside = /^\.\.(?:[\\/]|$)/.test(fromTop) || path.isAbsolute(fromTop);
  if (!isOutside && fs.existsSync(resolved)) return undefined;
  const end = path.posix.normalize(raw.replace(/\\/g, "/")).replace(/^(?:\.\.\/)+/, "");
  return files.find((file) => typeof file.path === "string" && `/${file.path}`.endsWith(`/${end}`));
}

let data = "";
const timeout = setTimeout(() => block("protect-generated: timed out reading input"), 4000);

process.stdin.on("data", (chunk) => {
  data += chunk;
  if (data.length > MAX_INPUT) block("protect-generated: input too large");
});

process.stdin.on("end", () => {
  clearTimeout(timeout);
  try {
    const input = JSON.parse(data);
    const edits = toolEdits(input);
    if (edits.length === 0) process.exit(0);
    const unchecked = edits.find((edit) => edit.blocked);
    if (unchecked) block(unchecked.blocked);

    const root = repoRoot();
    const manifestPath = path.join(root, MANIFEST);
    if (!fs.existsSync(manifestPath)) process.exit(0);

    const manifest = readManifest(manifestPath);
    const files = manifest.files ?? [];
    const byPath = new Map();
    files.forEach((file) => byPath.set(file.path, file));
    const realRoot = realFile(root);
    for (const edit of edits) {
      blockIfLate();
      edit.fromTop = path.relative(realRoot, realFile(edit.path));
      const rows = [
        ...guardEdits([edit]).map((named) => path.relative(root, path.resolve(root, named.path))),
        edit.fromTop,
      ];
      for (const row of rows) {
        const rel = row.replace(/\\/g, "/");
        const entry = byPath.get(rel);
        if (!entry) continue;
        block(
          `BLOCKED: ${part(rel)} is generated from ${part(entry.source)}. Edit the neutral source and run the agents:generate package script instead of editing the output.`,
        );
      }
    }
    if (!/^(?:bash|shell)$/i.test(input.tool_name ?? "")) process.exit(0);
    for (const edit of edits) {
      blockIfLate();
      const entry = elsewhereEntry(files, edit);
      if (entry) {
        block(
          `BLOCKED: this may be ${part(entry.path)}, which is generated from ${part(entry.source)}: a hook is not told which folder a shell command runs in. For another file, use the apply_patch tool, with the path from the session's folder.`,
        );
      }
    }
  } catch (err) {
    if (err instanceof NotFollowedError) block(err.message);
    if (err instanceof NotReadError) {
      block(
        `BLOCKED: this may be a generated file, but the list of those was not read: ${part(err.message)}. Tell the user: no file here can be edited until that list is put right. A folder in .agents/ with very many files, such as node_modules, makes it too large: move that out first. Then run \`outputease agents generate\`, which writes the list again, or says what to do where it cannot. Generate replaces hand edits, so move them first.`,
      );
    }
    block(
      err instanceof SyntaxError
        ? "protect-generated: failed to parse input"
        : `protect-generated: unexpected error (${err.message})`,
    );
  }
  process.exit(0);
});
