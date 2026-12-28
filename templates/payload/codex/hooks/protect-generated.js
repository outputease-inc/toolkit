#!/usr/bin/env bun
/**
 * PreToolUse hook: block edits to generated files listed in
 * .agents/generated.manifest.json, by their own path or through a link.
 *
 * Codex gives this 5 seconds, and lets the call go on when they are over. So a manifest that is over 5 MB,
 * or that is no plain file, refuses every edit, and so does a patch of more files than can be looked up in
 * time (LAST_MOMENT).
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

// >>> real-file: kept the same in the guards for Claude Code, Codex and OpenCode
/**
 * The file that the absolute path `file` really leads to, through every link on the way. For a file that
 * is not there yet, the nearest folder that is there decides. A path that cannot be resolved comes back
 * as it is.
 */
function realFile(file, links = 0) {
  const rest = [];
  let at = file;
  for (;;) {
    // The system's own answer also settles the case of a name. Some Windows disks give none.
    for (const resolve of [fs.realpathSync.native, fs.realpathSync]) {
      try {
        return path.join(resolve(at), ...rest);
      } catch {
        // not there, or not to be resolved
      }
    }
    try {
      // A link to a file that is not there yet: writing through it makes that file.
      const target = path.resolve(path.dirname(at), fs.readlinkSync(at), ...rest);
      if (links < 40) return realFile(target, links + 1);
    } catch {
      // no link
    }
    const folder = path.dirname(at);
    if (folder === at) return file;
    rest.unshift(path.basename(at));
    at = folder;
  }
}

/**
 * A message in one line: a character that breaks a line, that a terminal obeys or that turns the
 * direction of the text stands as its code. Where a link leads and what the manifest says is the
 * repository's text, and a line of its own in it would read as one of the guard's.
 */
function printable(message) {
  return message.replace(
    /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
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

/**
 * The generated file that a shell patch may mean by the relative path `raw`, though none is there in the
 * session's folder: one whose path ends in it, or is it, once the way up is off. A file of the project that
 * is there is taken for the one that is meant. One outside it is not: `../.claude/settings.json` leads to
 * the user's own settings from a project in the home folder, and to the project's from a folder in it.
 */
function elsewhereEntry(files, root, { path: resolved, raw }) {
  if (path.isAbsolute(raw)) return undefined;
  const fromTop = path.relative(realFile(root), realFile(resolved));
  const isOutside = /^\.\.(?:[\\/]|$)/.test(fromTop) || path.isAbsolute(fromTop);
  if (!isOutside && fs.existsSync(resolved)) return undefined;
  const end = path.posix.normalize(raw.replace(/\\/g, "/")).replace(/^(?:\.\.\/)+/, "");
  return files.find((file) => `/${file.path}`.endsWith(`/${end}`));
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

    const manifest = JSON.parse(readCapped(manifestPath));
    const files = manifest.files ?? [];
    const byPath = new Map();
    files.forEach((file) => byPath.set(file.path, file));
    const realRoot = realFile(root);
    for (const edit of edits) {
      blockIfLate();
      const rows = [
        ...guardEdits([edit]).map((named) => path.relative(root, path.resolve(root, named.path))),
        path.relative(realRoot, realFile(edit.path)),
      ];
      for (const row of rows) {
        const rel = row.replace(/\\/g, "/");
        const entry = byPath.get(rel);
        if (!entry) continue;
        block(
          `BLOCKED: ${rel} is generated from ${entry.source}. Edit the neutral source and run the agents:generate package script instead of editing the output.`,
        );
      }
    }
    if (!/^(?:bash|shell)$/i.test(input.tool_name ?? "")) process.exit(0);
    for (const edit of edits) {
      blockIfLate();
      const entry = elsewhereEntry(files, root, edit);
      if (entry) {
        block(
          `BLOCKED: this may be ${entry.path}, which is generated from ${entry.source}: a hook is not told which folder a shell command runs in. For another file, use the apply_patch tool, with the path from the session's folder.`,
        );
      }
    }
  } catch (err) {
    if (err instanceof NotReadError) {
      block(
        `BLOCKED: this may be a generated file, but the list of those was not read: ${err.message}. Tell the user: no file here can be edited until that list is put right. A folder in .agents/ with very many files, such as node_modules, makes it too large: remove that first. Then delete the list, and restore it from git or run \`outputease agents generate --targets <ids>\` (for example \`--targets claude codex\`), which replaces hand edits in generated files.`,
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
