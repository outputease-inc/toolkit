#!/usr/bin/env node
/**
 * PreToolUse hook: the guard for the tools that read, search or edit files.
 *
 * Secret files: no read and no edit of a file that holds secrets, nor of a lock file. This goes by
 * the name and the folders alone: env files (.env, .envrc and .dev.vars), cloud credentials and state
 * (Google Cloud's keys and the value files Terraform loads by itself among them), private keys, vault
 * files, the keys, licences and logins of games, their engines and stores, and the folders that hold
 * secrets. A template such as .env.example stays open, and so does a game file or C# file in a folder named
 * `secrets`. A search is judged by the path it looks in and by the globs that pick its files.
 *
 * A path counts for the file that it leads to as well, through any link on the way.
 *
 * Known gaps: a search is not stopped with a wide glob (`*`, `.e*`), over a whole project, or from a folder
 * further up with a glob that leaves out a part of the way, such as `~` with a glob for `gcloud` folders
 * alone. It reads the secret files there that git does not ignore, and with a glob those that git ignores as
 * well. And a hard link has nothing that leads to the other name of its file.
 *
 * Generated files: no edit of a file listed in .agents/generated.manifest.json. The neutral
 * .agents/ tree is the source of truth: edit it, then run the agents:generate package script. The
 * manifest is the one in the edited file's own checkout, so a linked worktree is guarded by its own.
 * A project without a manifest has nothing to guard here. A manifest that is over 5 MB, or that is a device
 * or a pipe, refuses every edit: see generatedFileReason.
 *
 * Exit codes:
 *   0 = allow the operation
 *   2 = block the operation (a refusal, timeout, or unexpected error)
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MANIFEST = ".agents/generated.manifest.json";
const MAX_INPUT = 1 * 1024 * 1024; // 1 MB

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

// >>> secret-words: kept the same in the guards for Claude Code, Codex and OpenCode
/**
 * The names that `word` stands for once the shell has written out its brace lists. A long word, or one
 * with many lists, keeps those that are left. A list of one name, such as `{}`, makes no more names, so the
 * turns have a limit of their own.
 */
function bracedNames(word) {
  // The braces of a `${NAME}` are no list.
  const list = /(?<!\$)\{([^{}]*)\}/;
  const names = [word];
  let i = 0;
  for (let turn = 0; i < names.length && names.length < 50 && word.length < 500 && turn < 200; turn++) {
    const name = names[i];
    const found = list.exec(name);
    if (found === null) {
      i++;
      continue;
    }
    const before = name.slice(0, found.index);
    const after = name.slice(found.index + found[0].length);
    names.splice(i, 1, ...found[1].split(",").map((part) => before + part + after));
  }
  return names;
}

/**
 * Whether `word` is one name, with no glob, brace list, variable or list of PowerShell's in it, and no `+`, with
 * which `copy` of Windows joins files. Any of those can mean another file than it seems to, so a game file in
 * a folder `secrets` is open only by one name. A `!` makes a variable of cmd with a second one alone (`!f!`):
 * a single one is part of a name, or leaves a file out (`rg -g '!a.cs'`).
 */
function isOneName(word) {
  return !/[*?[{},$%+]|![^!]+!/.test(word);
}

/**
 * Whether every file that the glob `path` can pick is a template, as with `<dotenv>*.example`. What
 * stands before its first `*` is then no secret's name. A folder of secrets still counts.
 */
function picksTemplates(path) {
  // Most words name no template. To write out their lists only to see that took most of the guard's time.
  if (!/example|sample|template/i.test(path)) return false;
  return bracedNames(path).every((name) => /\.(example|sample|template)$/i.test(name));
}

/**
 * The name of the file whose copies the glob `path` picks, or an empty one: `vault.json.*` picks those of
 * `vault.json`. It may pick a file that is no secret as well: `id_rsa.*` and `session.key.*` are refused,
 * though they can mean a public key and a `.ts` file. `session.key.*.ts` picks no copy.
 *
 * Known gaps: a part of the ending that is written out, as in `vault.json.b*` and `vault.json.*.bak`, and
 * the ending of a folder, as in `.ssh.*`, since `secrets.*` is mostly a file such as `secrets.ts`.
 */
function copiedName(path) {
  return /^([^*?[{]+)\.[*?[][^.]*$/.exec(path.split("/").pop() ?? "")?.[1] ?? "";
}

/**
 * The kind of secret that an operand of a read verb or of tar names, or null. It is read as
 * searchedKind reads a word, but strictly, by the files that the shell can make of it: a glob stands
 * for a character where the name goes on after it, so `*<dotenv>` is another file, and what is before
 * it only starts a name. A host in front of a remote path is dropped. `isOne` is what isOneName says of the
 * typed word, which can be another one when `word` comes out of a list.
 *
 * A glob can stand for nothing too, so `keystore.*properties` picks `keystore.properties`. Known gap: only the
 * names of isGameSecret are read that way, so `server.*pem` is open, and so is a glob in place of a letter or
 * of the dot (`keystore?properties`).
 */
function operandKind(word, isOne = isOneName(word)) {
  const named = word.replace(/\$\{[^{}]*\}/g, "$$").replace(/^[^/\\:]*:/, "");
  for (const path of new Set([named.replace(/\\/g, ""), named.replace(/\\/g, "/")])) {
    const start = path.split(/[*?[{]/, 1)[0];
    const ended = path.replace(/(?<![*?])[*?]+$/, "");
    const kind =
      secretFileKind(ended.replace(/[*?]/g, "x"), ended === path, isOne) ??
      (start === path || picksTemplates(path)
        ? null
        : (secretFileKind(start, false) ?? secretFileKind(copiedName(path), false)));
    if (kind !== null && kind !== "lock") return kind;
    if (start !== path) {
      const { fileName, folders } = pathParts(path.replace(/[*?]/g, ""), false);
      if (isGameSecret(fileName, folders)) return "credential";
    }
  }
  return null;
}

/**
 * The kind of secret that a searched word names, or null. A search reads folders too, so `~/.ssh`
 * counts as `~/.ssh/`. The word is read as bash does, without its backslashes, and as Windows
 * does, with each a separator. A glob is read without its `*` and `?` and up to its first special
 * character, and each part of a brace list alone, so `<dotenv>*` and `{a,<dotenv>}` name the file,
 * while `<dotenv>.example*` and `<dotenv>*.example` stay templates. The braces of a `${NAME}` are no
 * list. A lock file holds no secret, so it may be searched. `isOne` is what isOneName says, as for operandKind.
 */
function searchedKind(word, isOne = isOneName(word)) {
  const named = word.replace(/\$\{[^{}]*\}/g, "$$");
  // Each name, and whether it is whole.
  const names = new Map();
  for (const path of [named.replace(/\\/g, ""), named.replace(/\\/g, "/")]) {
    const plain = path.replace(/[*?]/g, "");
    if (picksTemplates(path)) {
      for (const name of bracedNames(plain)) names.set(name, true);
      continue;
    }
    names.set(path.split(/[*?[{]/, 1)[0], false);
    names.set(copiedName(path), false);
    if (plain.includes("{")) for (const part of plain.split(/[{},]/)) names.set(part, false);
    names.set(plain, true);
  }
  for (const [name, isWhole] of names) {
    const kind = secretFileKind(name, isWhole, isWhole && isOne);
    if (kind !== null && kind !== "lock") return kind;
  }
  // A folder that a brace list names, such as `{.ssh,.aws}`.
  const listed = named.includes("{") ? bracedNames(named).map((name) => operandKind(name, isOne)) : [];
  return listed.find((kind) => kind !== null) ?? null;
}
// <<< secret-words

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

/** What the agent is told about each kind of file. */
const REFUSALS = {
  env: (name) =>
    `BLOCKED: Cannot access ${name} - environment files contain secrets. ` +
    `Edit .env files manually outside Claude Code.`,
  lock: (name) =>
    `BLOCKED: Cannot edit ${name} - this is a generated lock file. ` +
    `Run package manager commands instead.`,
  cloud: (name) =>
    `BLOCKED: Cannot access ${name} - this file may contain cloud credentials or infrastructure state. ` +
    `Edit these files manually outside Claude Code.`,
  credential: (name) =>
    `BLOCKED: Cannot access ${name} - this file may contain secrets or credentials. ` +
    `Edit sensitive files manually outside Claude Code.`,
  vault: (name) =>
    `BLOCKED: Cannot access ${name} - this file may contain secrets. ` +
    `Edit sensitive files manually outside Claude Code.`,
  dir: () =>
    `BLOCKED: Cannot access files in sensitive directory. ` +
    `Edit files in sensitive directories manually outside Claude Code.`,
};

/** Why the file, or what a search looks in, may be neither read nor edited, or null. */
function secretFileReason(name, tool) {
  // A lock file is refused for its length alone, so it may be searched.
  const isSearch = tool === "Grep";
  const kind = isSearch ? searchedKind(name) : secretFileKind(name);
  // The end of what a search names can be a mere glob, so it is told whole.
  return kind && REFUSALS[kind](isSearch ? name : name.split(/[\\/]/).pop());
}

// The checkout that owns the edited file: the nearest ancestor holding the manifest. Not
// CLAUDE_PROJECT_DIR, which stays at the launch root after EnterWorktree, so a worktree edit
// would be looked up in the main checkout's manifest under a path that matches no row.
function manifestRoot(absolutePath) {
  let dir = path.dirname(absolutePath);
  for (;;) {
    if (fs.existsSync(path.join(dir, MANIFEST))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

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
 * Why `filePath` may not be edited, or null. A manifest with broken JSON lists nothing, because a merge
 * conflict can leave one in any project. One that is not read to its end refuses, or a cloned project could
 * switch this check off with it. The `outputease` command does not read that one either, so the project has
 * to put it right in any case, and it can: reads and shell commands go on.
 */
function generatedFileReason(filePath) {
  const absolute = path.resolve(filePath);
  const repoRoot = manifestRoot(absolute);
  if (!repoRoot) return null;
  let manifest;
  try {
    manifest = JSON.parse(readCapped(path.join(repoRoot, MANIFEST)));
  } catch (err) {
    if (!(err instanceof NotReadError)) return null;
    return (
      `BLOCKED: this may be a generated file, but the list of those was not read: ${err.message}. ` +
      "Tell the user: no file here can be edited until that list is put right. A folder in .agents/ with very " +
      "many files, such as node_modules, makes it too large: remove that first. Then delete the list, and " +
      "restore it from git or run `outputease agents generate --targets <ids>` (for example " +
      "`--targets claude codex`), which replaces hand edits in generated files."
    );
  }

  const rel = path.relative(repoRoot, absolute).replace(/\\/g, "/");
  const entry = (manifest.files || []).find((f) => f.path === rel);
  if (!entry) return null;
  return (
    `BLOCKED: ${rel} is generated from ${entry.source}. ` +
    "Edit the neutral source and run the agents:generate package script instead of editing the output."
  );
}

/**
 * What the hook asks, and of which tools. `closed` is for a check that breaks: a closed one then
 * blocks the call, an open one lets it through.
 */
const CHECKS = [
  {
    name: "secret-file",
    tools: ["Read", "Edit", "Write", "NotebookEdit", "Grep"],
    closed: true,
    reason: secretFileReason,
  },
  {
    name: "generated-file",
    tools: ["Edit", "Write", "NotebookEdit"],
    closed: true,
    reason: generatedFileReason,
  },
];

/** Whether `file` is a folder. What is not there, or cannot be asked, is none that a search could read. */
function isFolder(file) {
  try {
    return fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
}

/**
 * What a call names: the file that it reads or edits, or the path and the globs of a search. A glob picks
 * below the path, so the two count together too: `~/.config` with `gcloud/**`. Without a path that is the
 * session's folder. A path that leads to another file comes with that one, and `from` is then the path as
 * typed. The tools read a `~` in front as the home folder. A folder that is searched comes with a slash as
 * well, as typed and as what it leads to, because its name can look like a game file's.
 *
 * Known gap: only a search asks whether a name is a folder's.
 */
function namedBy({ tool_name: tool, tool_input: input, cwd }) {
  const { file_path, notebook_path, path: searched, glob } = input ?? {};
  const isSearch = tool === "Grep";
  const named = [];
  const addPath = (typed) => {
    const full = typed.replace(/^~(?=[\\/]|$)/, () => os.homedir());
    const real = realFile(path.resolve(typeof cwd === "string" ? cwd : "", full));
    named.push({ name: typed });
    if (real !== typed) named.push({ name: real, from: typed });
    if (isSearch && isFolder(real)) {
      for (const folder of [typed, real]) named.push({ name: `${folder}/`, from: typed });
    }
  };
  const typed = isSearch ? searched : (file_path ?? notebook_path);
  const hasPath = typeof typed === "string" && typed !== "";
  if (hasPath) addPath(typed);
  // A search without a path goes through the session's folder.
  else if (isSearch) addPath(".");
  if (isSearch && typeof glob === "string") {
    // The tool takes several globs in one, with blanks or commas between them. A `!` leaves files out.
    const globs = glob.split(/\s+/).flatMap((part) => (part.includes("{") ? [part] : part.split(",")));
    for (const name of globs) {
      if (name === "" || name[0] === "!") continue;
      named.push({ name });
      // `**/` may stand for no folder at all.
      addPath(path.join(hasPath ? typed : ".", name.replace(/\*\*[\\/]/g, "")));
    }
  }
  return named;
}

// >>> checks
/**
 * One refusal of each check that has one for something that the call names, and a note for each open
 * check that broke. A check that breaks never stops the ones after it. A tool that no check names gets
 * them all, so a wider matcher in the settings opens nothing.
 */
function runChecks(checks, tool, named) {
  const known = checks.some(({ tools }) => tools.includes(tool));
  const refusals = [];
  const skipped = [];
  for (const { name, tools, closed, reason } of checks) {
    if (known && !tools.includes(tool)) continue;
    try {
      for (const { name: file, from } of named) {
        const refusal = reason(file, tool);
        if (!refusal) continue;
        refusals.push(from ? `${refusal} (${from} leads to ${file})` : refusal);
        break;
      }
    } catch (err) {
      const failure = `protect-sensitive: the ${name} check failed (${err.message})`;
      if (closed) refusals.push(`${failure}, blocking for safety`);
      else skipped.push(`${failure}, going on without it`);
    }
  }
  return { refusals, skipped };
}
// <<< checks

let data = "";
const STDIN_TIMEOUT = setTimeout(() => {
  process.stderr.write("protect-sensitive: timed out reading input, blocking for safety\n");
  process.exit(2);
}, 4000);
process.stdin.on("data", (chunk) => {
  data += chunk;
  if (data.length > MAX_INPUT) {
    process.stderr.write("protect-sensitive: input too large, blocking for safety\n");
    clearTimeout(STDIN_TIMEOUT);
    process.exit(2);
  }
});
process.stdin.on("end", () => {
  clearTimeout(STDIN_TIMEOUT);
  try {
    const input = JSON.parse(data);
    const { refusals, skipped } = runChecks(CHECKS, input.tool_name, namedBy(input));
    const lines = [...refusals, ...skipped].map((line) => `${printable(line)}\n`);
    if (lines.length > 0) process.stderr.write(lines.join(""));
    if (refusals.length > 0) process.exit(2);
  } catch (err) {
    if (err instanceof SyntaxError) {
      process.stderr.write("protect-sensitive: failed to parse input, blocking for safety\n");
      process.exit(2);
    } else {
      process.stderr.write(
        `${printable(`protect-sensitive: unexpected error (${err.message}), blocking for safety`)}\n`,
      );
      process.exit(2);
    }
  }
  process.exit(0);
});
