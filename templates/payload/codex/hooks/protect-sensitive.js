#!/usr/bin/env bun
/**
 * PreToolUse hook: block reads and edits of files that hold secrets, and edits of lock files.
 *
 * It goes by the name and the folders alone: env files (.env, .envrc and .dev.vars), cloud credentials
 * and state (Google Cloud's keys and the value files Terraform loads by itself among them), private keys,
 * vault files, the keys, licences and logins of games, their engines and stores, and the folders that hold
 * secrets. A template such as .env.example stays open, and so does a game file or C# file in a folder named
 * `secrets`. A path counts for the file that it leads to as well, and for each link on the way there: a link
 * can be all that has such a name, a lock file's too.
 *
 * Codex gives this 5 seconds, and lets the call go on when they are over. So a patch of more files than can
 * be followed in time is refused (LAST_MOMENT), and so is a path that goes on for too long (realFile).
 *
 * Exit 0 allows the operation. Exit 2 blocks with stderr so Codex surfaces the
 * safety failure without relying on warn-only hook context delivery.
 */

const MAX_INPUT = 1024 * 1024;

// Loaded with the first call (see the end of the file). Where this file cannot load a module, as in an ES
// module project without the package.json beside it, that refuses the call. A hook that breaks while it
// starts would let it pass in Codex.
let fs;
let path;

/** When this must have its answer, in milliseconds from its start: a second before Codex goes on without it. */
const LAST_MOMENT = 4000;

function block(message) {
  process.stderr.write(`${printable(message)}\n`);
  process.exit(2);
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

// >>> secret-files: kept the same in the guards for Claude Code, Codex and OpenCode
/**
 * Whether this is a file in which a game, its engine or its store keeps a key, a password or a licence:
 * Apple's keys and provisioning profiles, Godot's key for encrypted scripts and its export passwords,
 * Unity's licence, package logins and the token of its open editor, Unreal's keys for a game's packed files,
 * and the logins of Google Play, Steam, itch.io and Sentry. A picture of a game's memory holds whatever the
 * game had in it. Both come from pathParts.
 *
 * A game of PICO-8 ends in `.p8` as Apple's keys do, and no name tells the two apart, so it counts as well.
 *
 * Known gap: a key of Google's under a name of its own, since only `*-credentials.json` and the names in
 * secretFileKind count.
 */
function isGameSecret(fileName, folders) {
  return (
    /\.(p8|mobileprovision|gdkey|ulf)$/i.test(fileName) ||
    /-credentials\.json$/i.test(fileName) ||
    /^(export_credentials\.cfg|\.unity-pipeline-port|\.unity-pipeline-runtime-port|UnityEntitlementLicense\.xml|\.upmconfig\.toml|upmconfig\.toml|DefaultCrypto\.ini|keystore\.properties|config\.vdf|butler_creds|sentry\.properties|\.sentryclirc|SentryCliOptions\.asset)$/i.test(
      fileName,
    ) ||
    /(^|\/)(MemoryCaptures|Unity\/licenses)\//i.test(folders) ||
    // Compared as text: one pattern for the folder and the name took the square of a long path's length.
    (fileName.toLowerCase() === "crypto.json" && `/${folders}`.toLowerCase().includes("/saved/"))
  );
}

// What a game file ends with: scenes and prefabs, an engine's scripts and shaders, textures, sounds, models.
// The list is closed. A scene, a prefab or an `.uasset` can hold any value too, and work on a level needs them.
// A file that is mostly data, such as `.asset` or `.tres`, is not on it.
const GAME_FILES = new Set([
  ...["tscn", "scn", "unity", "prefab", "umap", "uasset"],
  ...["cs", "gd", "gdshader", "shader"],
  ...["png", "jpg", "jpeg", "webp", "tga", "dds", "exr", "psd", "svg"],
  ...["wav", "ogg", "mp3"],
  ...["glb", "gltf", "fbx", "obj", "blend"],
]);
// What Unity and Godot put behind the whole name of such a file, for a file of their own beside it.
const COMPANIONS = new Set(["meta", "import", "uid"]);

/**
 * Whether `wholeName` is the name of a game file, such as `Door.cs`, or of the file that an engine keeps
 * beside it, such as `Door.cs.meta`. It goes by the name alone, and a folder can have such a name too.
 */
function isGameFile(wholeName) {
  const [stem, ...endings] = wholeName.toLowerCase().split(".");
  if (COMPANIONS.has(endings.at(-1))) endings.pop();
  return (stem !== "" || endings.length > 1) && GAME_FILES.has(endings.at(-1));
}

/**
 * What secretFileKind and isGameSecret go by: the path with slashes, the file's name, that name without
 * what a copy has at its end, and the folders.
 */
function pathParts(filePath, isWhole) {
  const normalized = filePath.replace(/\\/g, "/");
  const wholeName = normalized.split("/").pop() ?? "";
  // A copy that an editor, a tool or a person leaves counts as the file that it copies, and so does a copy
  // of a copy: `vault.json.bak`, `id_rsa.~1~`, `secrets.yaml.old~`. Without the limit of three endings, a
  // long run of them would take too long.
  const fileName = wholeName.replace(/(~|\.(bak|backup|old|orig|save|tmp|swp|\d+|~\d+~)){1,3}$/i, "");
  // A folder of secrets counts without a slash after its name too: `.ssh` is that folder. So does a copy of
  // one, such as `.aws.bak`. The other endings make another name here: `secrets.1` is a page of a manual.
  const folders = (isWhole ? `${normalized}/` : normalized).replace(
    /(~|\.(bak|backup|old|orig|save)){1,3}(?=\/)/gi,
    "",
  );
  return { normalized, wholeName, fileName, folders };
}

/**
 * The kind of secret that `filePath` names, or null for any other file. It goes by the file's name
 * and its folders alone and opens nothing. "lock" comes last, so it means that nothing else is wrong
 * with the path: a guard that lets a lock file be read still refuses one in a folder of secrets.
 * `isWhole` is false for a name that may go on, such as the start of `secrets*.ts`, and `isOne` for a word
 * that can mean more than one file, such as a glob.
 *
 * Known gap: Vim puts a dot in front of the name of a swap file, so `.secrets.yaml.swp` and `.id_rsa.swp`
 * count as other files.
 */
function secretFileKind(filePath, isWhole = true, isOne = isWhole) {
  const { normalized, wholeName, fileName, folders } = pathParts(filePath, isWhole);

  // .env, .envrc and .dev.vars files, except safe templates such as .env.example
  if (/^\.(env|envrc|dev\.vars)([._-]|$)/i.test(fileName) && !/\.(example|sample|template)$/i.test(fileName)) {
    return "env";
  }

  // Cloud credentials and infrastructure state. Of Terraform's value files only those that it loads by
  // itself count: a file such as prod.tfvars is often committed and holds no secret.
  if (
    /\.(tfstate|tfstate\.backup|crt|cer)(\.(bak|backup|old|orig|save|tmp|swp|\d+))?$/i.test(fileName) ||
    /^(terraform|.*\.auto)\.tfvars(\.json)?(\.(bak|backup|old|orig|save|tmp|swp|\d+))?$/i.test(fileName) ||
    /(^|\/)\.(aws|gcp|azure|docker|kube)\//i.test(folders) ||
    /(^|\/)(\.config|AppData\/Roaming)\/gcloud\//i.test(folders)
  ) {
    return "cloud";
  }

  // Google Cloud keys, except templates such as service-account.example.json
  if (
    /^(application_default_credentials|client_secret.*|service[-_]account.*|.*-service[-_]account)(?<!\.(example|sample|template))\.json(\.(bak|backup|old|orig|save|tmp|swp|\d+))?$/i.test(
      fileName,
    )
  ) {
    return "cloud";
  }

  // Keys and credentials
  if (
    /\.(pem|key|pfx|p12|secret|token|keystore|jks|gpg|asc)(\.(bak|backup|old|orig|save|tmp|swp|\d+))?$/i.test(fileName) ||
    /^(credentials\.json|\.npmrc|\.pypirc|\.htpasswd|\.netrc|id_rsa|id_ed25519|id_dsa|id_ecdsa|authorized_keys|known_hosts)(\.(bak|backup|old|orig|save|tmp|swp|\d+))?$/i.test(
      fileName,
    )
  ) {
    return "credential";
  }

  // What games, their engines and their stores add to these
  if (isGameSecret(fileName, folders)) return "credential";

  // Secrets and vault configuration
  if (/^secrets\.(yaml|yml|json)$/i.test(fileName) || /^vault\.(json|yaml|yml)$/i.test(fileName)) return "vault";

  // Folders that hold secrets
  if (/(^|\/)\.(ssh|credentials)\//i.test(folders)) return "dir";

  // So does one named `secrets`, though it can also be a part of a game. One game file in it is open, by its
  // name, and nothing else is. That is not so in a copy of the folder, such as `secrets.bak`.
  if (/(^|\/)secrets\//i.test(folders)) {
    const isInIt = `/${normalized}`.toLowerCase().includes("/secrets/");
    if (!(isOne && isInIt && isGameFile(wholeName))) return "dir";
  }

  // Lock files, which a package manager writes. It writes no copy of one.
  if (
    /^(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lock|bun\.lockb|Pipfile\.lock|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/.test(
      wholeName,
    )
  ) {
    return "lock";
  }

  return null;
}
// <<< secret-files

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

/** What the agent is told about each kind of file. */
const REFUSALS = {
  env: (name) =>
    `BLOCKED: Cannot access ${name} because environment files contain secrets. Inspect or edit secret values manually outside Codex.`,
  lock: (name) => `BLOCKED: Cannot edit ${name}; run the package manager instead.`,
  cloud: (name) =>
    `BLOCKED: Cannot access ${name}; it may contain cloud credentials or infrastructure state. Inspect or edit it manually outside Codex.`,
  credential: (name) =>
    `BLOCKED: Cannot access ${name}; it may contain secrets or credentials. Inspect or edit it manually outside Codex.`,
  vault: (name) =>
    `BLOCKED: Cannot access ${name}; it may contain secrets. Inspect or edit it manually outside Codex.`,
  dir: () => "BLOCKED: Cannot access files in sensitive directories. Inspect or edit them manually outside Codex.",
};

let data = "";
const timeout = setTimeout(() => block("protect-sensitive: timed out reading input"), 4000);

process.stdin.on("data", (chunk) => {
  data += chunk;
  if (data.length > MAX_INPUT) block("protect-sensitive: input too large");
});

process.stdin.on("end", () => {
  clearTimeout(timeout);
  try {
    fs = require("node:fs");
    path = require("node:path");
    const input = JSON.parse(data);
    const edits = toolEdits(input);
    if (edits.length === 0) process.exit(0);
    const unchecked = edits.find((edit) => edit.blocked);
    if (unchecked) block(unchecked.blocked);
    const toolName = input.tool_name ?? input.toolName ?? input.tool;
    const isReadTool = typeof toolName === "string" && toolName.toLowerCase() === "read";

    const check = (filePath, from) => {
      const kind = secretFileKind(filePath);
      if (kind === null || (kind === "lock" && isReadTool)) return;
      const refusal = REFUSALS[kind](part(filePath.split(/[\\/]/).pop()));
      block(from ? `${refusal} (${part(from)} leads to ${part(filePath)})` : refusal);
    };
    // As resolved, as written, and then what each leads to and the links on the way, with the path that does.
    for (const edit of guardEdits(edits)) check(edit.path);
    for (const edit of edits) {
      if (performance.now() > LAST_MOMENT) {
        block("BLOCKED: there was no time left to look up every file. Try again, with fewer files if there are many.");
      }
      const passed = [];
      const real = realFile(edit.path, passed);
      for (const name of [real, ...passed]) check(name, edit.raw);
    }
  } catch (err) {
    if (err instanceof NotFollowedError) block(err.message);
    block(
      err instanceof SyntaxError
        ? "protect-sensitive: failed to parse input"
        : `protect-sensitive: unexpected error (${err.message})`,
    );
  }
  process.exit(0);
});
