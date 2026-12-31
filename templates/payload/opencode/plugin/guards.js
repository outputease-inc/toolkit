/**
 * OutputEase OpenCode guards plugin.
 *
 * Ports the two integrity/security Claude hooks to OpenCode's plugin API:
 *
 *   protect-sensitive  — block read/grep/edit/write/patch on secret files (env files,
 *                        .envrc and .dev.vars too, private keys, vault files,
 *                        cloud credentials and state, the keys, licences and
 *                        logins of games) and shell commands that
 *                        read secret contents (patterns mirror
 *                        .agents/targets/claude/hooks/protect-sensitive.js and
 *                        protect-sensitive-bash.js verbatim).
 *   protect-generated  — block edit/write/patch on files listed in
 *                        .agents/generated.manifest.json; edit the neutral
 *                        source and run `bun run agents:generate` instead.
 *                        A manifest that is over 5 MB, that would take too much
 *                        memory, or that is a device or a pipe, refuses every
 *                        edit: see loadGeneratedPaths.
 *
 * One default export serves both OpenCode plugin APIs. It is a plain object,
 * because OpenCode 2 accepts only an object with `id` and `setup` (or `effect`),
 * and OpenCode 1 requires `server()` on an object default export that has an id:
 *
 *   server({ directory, worktree })  — OpenCode 1: returns the
 *                                      `tool.execute.before` hook.
 *   setup(ctx)                       — OpenCode 2: registers
 *                                      `ctx.tool.hook("execute.before", ...)`.
 *
 * Both call guardCall, and throwing there aborts the tool call in both
 * versions. There are no named exports: OpenCode 1's fallback loader calls
 * every function export as a plugin and refuses any other export.
 *
 * Zero-dependency by design: no @opencode-ai/plugin import, so .opencode/
 * needs no node_modules.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const MANIFEST = ".agents/generated.manifest.json";

// Tool names by kind: the OpenCode 1 names and the OpenCode 2 renames.
const SHELL_TOOLS = new Set(["bash", "shell"]);
const READ_TOOLS = new Set(["read"]);
const SEARCH_TOOLS = new Set(["grep"]);
const EDIT_TOOLS = new Set(["edit", "write", "multiedit"]);
const PATCH_TOOLS = new Set(["patch", "apply_patch"]);

// ---------------------------------------------------------------------------
// protect-sensitive (file access) — mirrors protect-sensitive.js
// ---------------------------------------------------------------------------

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
const FILE_REFUSALS = {
  env: (name) =>
    `BLOCKED: Cannot access ${name} — environment files contain secrets. Handle .env files manually outside OpenCode.`,
  lock: (name) =>
    `BLOCKED: Cannot edit ${name} — this is a generated lock file. Run package manager commands instead.`,
  cloud: (name) =>
    `BLOCKED: Cannot access ${name} — this file may contain cloud credentials or infrastructure state. Handle it manually outside OpenCode.`,
  credential: (name) =>
    `BLOCKED: Cannot access ${name} — this file may contain secrets or credentials. Handle it manually outside OpenCode.`,
  vault: (name) =>
    `BLOCKED: Cannot access ${name} — this file may contain secrets. Handle it manually outside OpenCode.`,
  dir: () => "BLOCKED: Cannot access files in a sensitive directory. Handle them manually outside OpenCode.",
};

/**
 * Returns a block reason for a sensitive file path, or for what a search picks, or null when allowed. `folder`
 * says that the search goes through a folder, though its name can look like a game file's.
 */
function sensitiveFileReason(filePath, { search = false, folder = false } = {}) {
  // A lock file is refused for its length alone, so it may be searched.
  const kind = search
    ? (searchedKind(filePath) ?? (folder ? searchedKind(`${filePath}/`) : null))
    : secretFileKind(filePath);
  // The end of what a search names can be a mere glob, so more than its last name is told.
  return kind && FILE_REFUSALS[kind](part(search ? filePath : filePath.split(/[\\/]/).pop()));
}

// ---------------------------------------------------------------------------
// protect-sensitive (bash) — mirrors protect-sensitive-bash.js
// ---------------------------------------------------------------------------

// >>> shell-scan: kept the same in the guards for Claude Code, Codex and OpenCode
// Threat model, stated once: this guard is a tripwire for accidental and habitual reads of
// secret files by an agent that is following the rule. It is not hardened against deliberate
// evasion (`c\at`, encoded paths, tools it does not list); the rule itself is agent discipline
// and the Read/Edit/Write guard is the sibling control. Every widening here trades a false
// positive for a bypass, so the shape is deliberate and each edge below has a test.

// Read verbs, POSIX plus the PowerShell/cmd forms, matched only at COMMAND POSITION (start of
// the line or after one of COMMAND_START, blanks allowed either way, optionally behind one of
// RUNNERS) and only when followed by an argument or an input redirect. English words that happen
// to be verbs (`Move`, `Less`, `HEAD`) inside a commit message or a git revision are therefore
// not verbs, and a bare trailing pager (`ls x | head`) reads stdin, not a file. `xargs <verb>` is
// the one form where the verb legitimately ends the line. These three definitions are the
// command-position grammar for both the FILE_ACCESS gate and the operand scan in scanCommand,
// so the two cannot drift. Behind the gate the whole command is searched for a secret name. The
// scan finds a verb in more places (BEFORE_COMMAND, a folder before its name), and there only its
// own operands count.
const READ_VERBS =
  "cat|type|gc|get-content|less|more|head|tail|cp|copy|copy-item|mv|move|move-item|scp|rsync|base64|xxd|hexdump|source";
const RUNNERS = "sudo|time|nice|env|command";
const COMMAND_START = "|;&({`\n";
// Where a command starts: the start of the text, blanks and newlines allowed, or a COMMAND_START
// character and then blanks. A newline is a command start itself, so a run of blanks and newlines
// is entered at its last newline; blanks that could span newlines were rescanned from every
// newline in the run, which was quadratic.
const AT_COMMAND = `(?:^\\s*|[${COMMAND_START}][^\\S\\n]*)`;
// One of xargs' dash flags. It may hold a command-start character (`-I{}`), but it may not END in
// one followed by `xargs`: that flag swallowed the next xargs command, so every xargs start
// rescanned the rest of the line (quadratic, and under bun the regex engine gave up and reported
// no match). Nothing is lost, because the swallowed `;xargs` is a command start of its own.
const XARGS_FLAG = `-(?!\\S*[${COMMAND_START.replace("\n", "")}]xargs\\s)\\S+`;
const FILE_ACCESS = new RegExp(
  `${AT_COMMAND}(?:(?:${RUNNERS})\\s+)?(?:${READ_VERBS})(?=\\s+\\S|<)` +
    `|${AT_COMMAND}xargs\\s+(?:${XARGS_FLAG}\\s+)*(?:${READ_VERBS})\\b` +
    "|(?:^|\\s)\\.\\s",
  "i",
);

// Sensitive file patterns, all case-insensitive (`SERVER.PEM`, `ID_RSA`).
//
// The dotenv pattern is anchored on its LEFT edge (spec 010, finding H5): a dotenv
// file is preceded by nothing, a path separator, whitespace, a quote, `=`/`:`, or a
// shell metacharacter that starts a token (`<`, `(`, `{`, `,`, `|`, `;`, `&`, a backtick),
// never by a word character. `process.env` is, and so is every accessor of that
// shape (`import.meta.env`, `Bun.env`, `Deno.env`), so an unanchored pattern refused
// any pipeline that printed an environment variable and also touched a file.
// Its RIGHT edge accepts the metacharacters that end a token, including the glob and
// brace characters bash expands (`<dotenv>*`, `<dotenv>{,.local}`, `<dotenv>~`), so
// `cat <dotenv>|head` and `cat <dotenv>*` are reads, not escapes. `.example`, `.sample`
// and `.template` variants are documentation, not secrets; the carve-out spans name
// characters only, so a redirect target ending in `.template` is still a read. A copy of a
// template (`<dotenv>.example.bak`) is as safe as the template.
// `.envrc` (direnv) and `.dev.vars` (Wrangler) hold the same values and follow the same rule.
const NAME_START = "(?:^|[/\"'\\s:=<({,|;&`])";
const NAME_END = "(?:$|[\"'\\s|;&><),}{*?\\[~`])";
const ENV_FILE = new RegExp(
  `${NAME_START}\\.(?:env|envrc|dev\\.vars)(?![\\w.-]*\\.(?:example|sample|template)(?:~|\\.(?:bak|backup|old|orig|save|tmp|swp|\\d+|~\\d+~)){0,3}${NAME_END})(?:[._-]|${NAME_END})`,
  "i",
);

// The value files Terraform loads by itself, and Google Cloud's keys. These names stand between the
// same two edges, a backup's suffix aside. A name known by its end (`prod.auto.tfvars`,
// `acme-service-account.json`) needs no left edge, so a glob or a variable may come before it. A
// Google template has its `.example` in front of `.json`.
const BACKUP = "(?:\\.(?:bak|backup|old|orig|save|tmp|swp|\\d+))?";
const TERRAFORM_VALUES = new RegExp(
  `(?:${NAME_START}terraform|\\.auto)\\.tfvars(?:\\.json)?${BACKUP}${NAME_END}`,
  "i",
);
const GOOGLE_KEY = new RegExp(
  `(?:${NAME_START}(?:application_default_credentials|(?:client_secret|service[-_]account)[\\w.*?-]*)|-service[-_]account)` +
    `(?<!\\.(?:example|sample|template))\\.json${BACKUP}${NAME_END}`,
  "i",
);

const SENSITIVE_FILES = [
  ENV_FILE,
  /\.(pem|key|pfx|p12|secret|token)\b/i,
  /\.(keystore|jks|gpg|asc)\b/i,
  /\.(tfstate|tfstate\.backup)\b/i,
  /\.(crt|cer)\b/i,
  TERRAFORM_VALUES,
  GOOGLE_KEY,
  /\bid_rsa\b/i,
  /\bid_ed25519\b/i,
  /\bid_dsa\b/i,
  /\bid_ecdsa\b/i,
  /\bcredentials\.json\b/i,
  /\.(npmrc|pypirc)\b/i,
  /\.htpasswd\b/i,
  /\.netrc\b/i,
  /\bsecrets\.(yaml|yml|json)\b/i,
  /\bvault\.(json|yaml|yml)\b/i,
  /\bauthorized_keys\b/i,
  /\bknown_hosts\b/i,
];

// Sensitive directory patterns. Same left edge as the dotenv pattern, so a RELATIVE path
// (`cat .ssh/config`, `tail secrets/prod.yaml`, `cd ~ && base64 .aws/credentials`) is
// caught, not only one that starts with `/` or `~/`. On Windows, Google Cloud's folder is in
// AppData\Roaming, which a command can also spell `%APPDATA%` or `$env:APPDATA`.
const SENSITIVE_DIRS = [
  new RegExp(`${NAME_START}\\.(ssh|credentials)/`, "i"),
  new RegExp(`${NAME_START}\\.(aws|gcp|azure|docker|kube)/`, "i"),
  new RegExp(`${NAME_START}\\.config/gcloud/`, "i"),
  /\bAppData(\/Roaming|%)?\/gcloud\//i,
];

// A folder named `secrets` has the same left edge. It stands alone because namesSecretsFolder then looks at
// the word that names it.
const SECRETS_FOLDER = new RegExp(`${NAME_START}secrets/`, "i");
// What ends a word of a command. With quotes in it, a word goes on to the closing one, blanks included.
const WORD_BREAK = /[\s"'`|;&<>()]+/;
const QUOTED_WORD = /(?:"[^"]*"|'[^']*'|[^\s"'`|;&<>()]+)+/g;

/**
 * Whether a word of `text` is one of the names in isGameSecret. Each name of a brace list counts, and so does
 * one behind an option, a host, a comma, a `@`, a `+` or the `:-` of a variable. A glob is read without what it
 * leaves open (`*.p8`, `x.p8*`), and a slash at the end is what is left of an escaped quote or glob. A `.*` that
 * goes on is a search pattern's (`keystore.*properties`) and stands for any text. A `.p8` that is a property or
 * a class counts too, as `.key` does.
 *
 * Known gaps: a `.*` in the name of a file, behind a command that scanCommand knows no reader in, such as `jq`;
 * past the limits of bracedNames a name that a list splits, such as `Crypto.json` below `Saved`; that name with
 * a blank in its path, unless scanCommand reads it as one word (`cat 'Saved/My Games/Crypto.json'`); a name
 * with more text glued behind it (`printf 'x.p8\nnotes.txt'`), or in front of it where the whole name counts;
 * and one with such a sign where scanCommand alone finds the read, such as `grep KEY @config.vdf`.
 */
function namesGameSecret(text) {
  // A list repeats what stands around it in each of its names, so each part is judged once.
  const parts = new Set();
  const names = new Set();
  for (const word of new Set(text.split(WORD_BREAK))) {
    for (const name of bracedNames(word)) {
      const plain = name.replace(/\.[*?]+(?=\w)/g, ".x").replace(/[*?]|\[[^\][]*\]/g, "");
      for (const part of plain.split(/[=:,{}]+/)) parts.add(part);
    }
  }
  for (const part of parts) {
    // The whole part as well, because a folder can have such a sign in its name.
    names.add(part);
    for (const name of part.split(/^-|[@+]+|\/$/)) names.add(name);
  }
  for (const name of names) {
    const { fileName, folders } = pathParts(name, false);
    if (isGameSecret(fileName, folders)) return true;
  }
  return false;
}

/**
 * Whether `typed`, a command with its backslashes, names a folder `secrets`, or anything in it but one game file
 * by its name. What was refused there before stays refused unless the whole word is such a name. So these are,
 * though they can mean game files alone: a name with a blank or another sign of WORD_BREAK in it, or with a `=`
 * or a `:` behind the folder, a glob, a list, a search through the folder and a copy of it. The file tools open
 * a name with such a sign.
 *
 * Known gaps: the text does not say whether a name is a folder's, so a search through a folder in `secrets`
 * that is named as a game file goes through, such as `grep -r KEY levels/secrets/Acme.Unity`, and so does a
 * copy. A name that goes on behind a game file's ending is read up to there when a line continuation cuts it, a
 * blank outside ASCII, or PowerShell's escaped blank, unless scanCommand sees the whole name, and when it has
 * blanks in quotes behind an escaped quote or an odd apostrophe in the text. A variable in front of an escaped
 * bracket or blank is seen by scanCommand alone, and by neither in front of an escaped `&`, `;`, `|` or `>`, of
 * a lone bracket, or of a sign that PowerShell's backtick escapes. A glob behind a closing backtick is taken
 * for a sign of the sentence. And two files in one word look like one when something else than a typed `\n`, a
 * comma or a `+` takes them apart, such as `tr`, or with an encoded slash, or when both are written with
 * backslashes alone. A variable of cmd can have a blank in its own name (`!my dir!`).
 */
function namesSecretsFolder(typed) {
  if (!SECRETS_FOLDER.test(normalizeCommand(typed))) return false;
  for (const { 0: quoted, index } of typed.matchAll(QUOTED_WORD)) {
    const word = normalizeCommand(quoted.replace(/["']/g, ""));
    // Without its quotes as well, because they can stand inside the folder's name: `"levels/secr"ets/a.cs`.
    if (!SECRETS_FOLDER.test(normalizeCommand(quoted)) && !SECRETS_FOLDER.test(word)) continue;
    // A backtick with text glued behind it can start a command that goes on with the name, or escape a sign in
    // it. It only closes when the command ends there, or with a sign that prose has behind a name in backticks.
    const end = index + quoted.length;
    if (/^`(?!["'|;&]|[.,:?]?(?:[\s)\]*]|$))/.test(typed.slice(end, end + 3))) return true;
    // With both slashes in it, a backslash can be the start of a `\n` between two files, as printf takes it.
    if (quoted.includes("/") && quoted.includes("\\")) return true;
    if (!isOneName(word) || WORD_BREAK.test(word)) return true;
    // In front of the path can be an option, a host or a drive, and in a mount another path.
    const path = word.slice(Math.max(word.lastIndexOf(":"), word.lastIndexOf("=")) + 1);
    if (SECRETS_FOLDER.test(word.slice(0, word.length - path.length))) return true;
    if (!isGameFile(path.split("/").pop())) return true;
  }
  return false;
}

/**
 * The command as every pattern reads it: a grep-style escaped dot after a word character restored
 * (`process\\.env` is the accessor, not a path), then Windows separators normalized to `/`.
 *
 * `\\.` after a word character is genuinely ambiguous: in `process\\.env` the backslash escapes a
 * regex dot, in `apps\\web\\.env` it is a path separator before a dotfile, and the two are
 * lexically identical. This reading takes the escape, so on its own it turns `apps\\web\\.env`
 * into `apps/web.env`, the dotenv pattern's left edge refuses it, and a backslash-spelled read of
 * a dotfile goes through (`.env`, `.ssh/`, `.aws/` alike). Normalizing `\\` first is not the fix:
 * it turns the accessor into `process/.env` and brings back the false positive the left edge
 * exists to prevent. Neither is the token's shape: guessing pattern or path from a token's other
 * escapes read `\\|`, `\\W` and `\\"` as separators, and restored `.\\.env` to `..env`. What
 * decides it is where the word stands in the command, which scanCommand reads.
 */
function normalizeCommand(text) {
  return text.replace(/(\w)\\\./g, "$1.").replace(/\\/g, "/");
}

/**
 * A line continuation as the path reading takes it: a backslash ending a line after a blank or an
 * operator (`cat -n \\`, `a &&\\`). One straight after a word is a Windows directory's trailing
 * separator (`Move-Item a D:\\logs\\`), because PowerShell and cmd have no backslash continuation,
 * and bash would glue the next line onto that word, not onto the read verb's operands; joining it
 * made the next line's grep pattern an operand. The command reading joins every backslash-newline,
 * as bash and main do, so a read split after a word (`cat x/.env\\` + `| head`) is still caught.
 */
const PATH_CONTINUATION = /(?<=^|[\s|&;(){}<>])\\\r?\n/g;

const READ_VERB_SET = new Set(READ_VERBS.split("|"));
const RUNNER_SET = new Set(RUNNERS.split("|"));
// Commands that can run a heredoc as a script: fed one, directly or down a pipe from the heredoc's
// own pipeline, each runs it when it takes its script from stdin (readShellWord decides).
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "ssh"]);
// Options whose value is the next word when they end their cluster. Wrongly counting a letter here
// hides an operand, so the heredoc stays a script and the error fails closed; missing one fails
// open. ssh's list is its whole set; the POSIX shells take `-o`/`-O`, fish `-C -d -f -o -p` too.
const SSH_VALUE_FLAGS = "BbcDEeFIiJLlmOoPpQRSWw";
const SHELL_VALUE_FLAGS = "oO";
const FISH_VALUE_FLAGS = "Cdfop";
const SHELL_VALUE_OPTIONS = new Set([
  "--rcfile",
  "--init-file",
  "--init-command",
  "--debug",
  "--debug-output",
  "--features",
  "--profile",
  "--profile-startup",
]);
// pwsh parameters whose value is the script itself: a file, a command string, an encoded command.
const PWSH_SCRIPT_PARAMETERS = new Set([
  "c",
  "command",
  "cwa",
  "commandwithargs",
  "e",
  "ec",
  "encodedcommand",
  "f",
  "file",
]);

/** Whether a command string runs a shell of its own, which may read stdin as a script. */
function namesShell(text) {
  return text
    .toLowerCase()
    .split(/[\s;&|()`]+/)
    .some((word) => SHELLS.has(word.slice(word.lastIndexOf("/") + 1)));
}

function settle(shell, stdin) {
  shell.stdin = stdin;
  shell.settled = true;
}

/**
 * Reads one operand of a shell's command line into `shell`, which starts out taking its script from
 * stdin (so a heredoc it is given is a script) and settles when an operand names the script
 * instead: a script file, a `-c` or `-Command` string, or an ssh remote command, each of which
 * leaves the heredoc as data for that script. `-s`, `-`, `-Command -` keep stdin, and so does a
 * command string or remote command that runs a shell itself (`ssh host bash -s`). pwsh's parameter
 * table is too wide to tell a parameter's value from its positional script, so a bare pwsh word
 * settles nothing.
 */
function readShellWord(shell, raw) {
  if (shell.settled) return;
  if (shell.value) {
    shell.value = false;
    return;
  }
  const word = raw.replace(/['"]/g, "");
  if (shell.command) {
    settle(shell, word === "-" || namesShell(word));
  } else if (shell.name === "ssh") {
    if (shell.remote) {
      if (namesShell(word)) settle(shell, true);
    } else if (!shell.optionsEnded && word.length > 1 && word[0] === "-") {
      if (word === "--") shell.optionsEnded = true;
      else {
        for (let k = 1; k < word.length; k++) {
          if (SSH_VALUE_FLAGS.includes(word[k])) {
            shell.value = k === word.length - 1;
            break;
          }
        }
      }
    } else if (!shell.destination) {
      shell.destination = true;
    } else {
      shell.remote = true;
      shell.stdin = false;
      if (namesShell(word)) settle(shell, true);
    }
  } else if (shell.name === "pwsh" || shell.name === "powershell") {
    const parameter = /^--?([a-z]+)(?::(.*))?$/i.exec(word);
    if (parameter && PWSH_SCRIPT_PARAMETERS.has(parameter[1].toLowerCase())) {
      if (parameter[2] === undefined) shell.command = true;
      else settle(shell, parameter[2] === "-" || namesShell(parameter[2]));
    }
  } else if (shell.optionsEnded || word.length < 2 || (word[0] !== "-" && word[0] !== "+")) {
    // `sh -` ends the options and keeps stdin; any other operand is the script file.
    if (!shell.optionsEnded && word === "-") shell.optionsEnded = true;
    else settle(shell, false);
  } else if (word === "--") {
    shell.optionsEnded = true;
  } else if (word.startsWith("--")) {
    const equals = word.indexOf("=");
    const name = equals === -1 ? word : word.slice(0, equals);
    if (name === "--command") {
      if (equals === -1) shell.command = true;
      else settle(shell, namesShell(word.slice(equals + 1)));
    } else if (equals === -1 && SHELL_VALUE_OPTIONS.has(name)) {
      shell.value = true;
    }
  } else if (word[0] === "-" && word.includes("s")) {
    settle(shell, true);
  } else {
    if (word[0] === "-" && word.includes("c")) shell.command = true;
    const valueFlags = shell.name === "fish" ? FISH_VALUE_FLAGS : SHELL_VALUE_FLAGS;
    for (const flag of valueFlags) if (word.includes(flag)) shell.value = true;
  }
}

// What may stand before a command's name and leave it a command: a word of the shell's own
// (`if grep`, `do sed`) or an assignment (`LC_ALL=C grep`). FILE_ACCESS does not know these, so a
// read verb behind one is judged by its operands alone.
const BEFORE_COMMAND = /^(?:(?:if|then|elif|else|while|until|do|!)$|[a-z_]\w*\+?=)/i;
// The same for what PowerShell reads into a variable: `$name =`, and `$name in` after `foreach (`.
const POWERSHELL_VARIABLE =
  /(?:\[[\w.]+(?:\[\])?\][^\S\n]*)?\$[\w:.]+(?:[^\S\n]*\+?=|[^\S\n]+in(?=\s))/iy;

/** A table of commands by all their names: for each, a map from its options to their roles. */
function optionsByName(table) {
  return new Map(
    Object.entries(table).flatMap(([names, roles]) => {
      const options = new Map(
        Object.entries(roles).flatMap(([role, named]) => named.split(" ").map((option) => [option, role])),
      );
      return names.split(" ").map((name) => [name, options]);
    }),
  );
}

// The search commands by all their names, and the options of each that change what its words are.
// They take a pattern or a script and then files, so a word is judged by where it stands:
//   pattern  the option's value is the pattern, so every word that is no option is a file
//   file     so is what the file in its value holds, and that file is read
//   glob     its value picks the files to search
//   other    its value is none of these
//   suffix   its value stands in the same word or not at all
//   list     it has no value, and the command names files and reads none
// An option that is missing here makes its value count as the pattern and the pattern as a file,
// which refuses too much; one that takes no value hides a file. So an option that takes a value in
// some versions of a command only, such as sed's -l, is left out.
const SEARCHERS = optionsByName({
  "grep egrep fgrep": {
    pattern: "e regexp",
    file: "f file",
    glob: "include",
    other:
      "A B C D d m after-context before-context binary-files devices directories exclude exclude-dir exclude-from label max-count",
  },
  rg: {
    pattern: "e regexp",
    file: "f file",
    glob: "g glob iglob",
    other:
      "A B C E M T d j m r t after-context before-context context color colors context-separator dfa-size-limit encoding engine field-context-separator field-match-separator hostname-bin hyperlink-format ignore-file max-columns max-count max-depth max-filesize path-separator pre pre-glob regex-size-limit replace sort sortr threads type type-add type-clear type-not",
    list: "files type-list",
  },
  "sed gsed": { pattern: "e expression", file: "f file", suffix: "i" },
  "awk gawk mawk nawk": {
    pattern: "e source",
    file: "f file E exec",
    other: "F v i l field-separator assign include load",
  },
});

// The same for tar and for the read verbs with an option whose value may look like a secret file and
// is not read. Every word of theirs that is no option is a file, and of a copy the last one is where it
// goes. So a missing option there makes its value the target, and the real target a file. Two more roles:
//   target  its value is where the copies go
//   make    it has no value, and tar makes an archive with it: without one it reads no file
const COPIERS = optionsByName({
  "cp mv": { target: "t target-directory", other: "S no-preserve sparse suffix" },
  scp: { other: "D F J P S X c i l o" },
  rsync: {
    other:
      "@ B M T e f address backup-dir block-size bwlimit cc checksum-choice checksum-seed chmod chown compare-dest compress-choice compress-level confine-root contimeout copy-as copy-dest debug early-input exclude exclude-from files-from filter groupmap iconv include include-from info link-dest log-file log-file-format max-alloc max-delete max-size min-size modify-window only-write-batch out-format outbuf partial-dir password-file port protocol read-batch remote-option rsh rsync-path skip-compress sockopts stderr stop-after stop-at suffix temp-dir time-limit timeout usermap write-batch zc zl",
    list: "n dry-run list-only",
  },
  less: { other: "O P T k o p t LOG-FILE lesskey-file log-file pattern prompt tag tag-file" },
  base64: { other: "o output" },
  hexdump: { other: "e format" },
  "tar gtar bsdtar": {
    make: "A c r u append catenate concatenate create update",
    file: "C add-file directory",
    other:
      "F H I K L N T V X b f g after-date checkpoint-action exclude exclude-from exclude-ignore exclude-ignore-recursive exclude-tag exclude-tag-all exclude-tag-under file files-from format gid gname group group-map index-file info-script label listed-incremental mode mtime new-volume-script newer newer-mtime no-quote-chars options owner owner-map pax-option quote-chars quoting-style rmt-command rsh-command sort starting-file suffix to-command transform uid uname use-compress-program volno-file warning xattrs-exclude xattrs-include xform",
  },
});
// The read verbs whose last word is where the copy goes, or what xxd writes.
const LAST_IS_TARGET = new Set("cp copy copy-item mv move move-item scp rsync xxd".split(" "));

// The read verbs that PowerShell knows, by its own names for them or as an alias.
const POWERSHELL_VERBS = "cat type gc get-content cp copy copy-item mv move move-item";
// Options that are a whole word behind one dash: PowerShell's parameters, in upper or lower case, and
// xxd's. Four more roles, the first three for PowerShell, where a value may be a list:
//   named   its value is a file, and stands before the words without a name: `Copy-Item x -Path a`
//   picks   its value names the files that are read: `-Include <dotenv>*`
//   value   its value is no file
//   switch  it has no value
const WORD_OPTIONS = optionsByName({
  [POWERSHELL_VERBS]: {
    named: "path literalpath",
    target: "destination",
    picks: "filter include",
    value:
      "ea wa credential delimiter encoding erroraction errorvariable exclude first fromsession head informationaction informationvariable last outbuffer outvariable pipelinevariable progressaction readcount stream tail tosession totalcount warningaction warningvariable",
    switch: "asbytestream confirm container debug force passthru raw recurse verbose wait whatif",
  },
  xxd: { other: "R c cols g group groupsize l len n name o offset s seek skip", switch: "C" },
});
const POWERSHELL_VERB_SET = new Set(POWERSHELL_VERBS.split(" "));
// Those that only PowerShell and cmd have. A parameter of theirs may be shortened (`-Dest`), which
// behind cp or cat would be letters: `cp -pat x a` copies `a` to `x`.
const CMDLETS = new Set("gc get-content copy copy-item move move-item".split(" "));

/** The command `name`, which reads the files that its words name, before its first word. */
function newReader(name) {
  const isTar = name.endsWith("tar");
  return {
    name,
    searches: SEARCHERS.has(name),
    options: SEARCHERS.get(name) ?? COPIERS.get(name) ?? new Map(),
    // The roles of the options whose values the next words are.
    awaited: [],
    // tar takes its first word as options without a dash too, each with a value of its own: `cfC x dir`.
    bareOptions: isTar,
    suffix: false,
    optionsEnded: false,
    // Whether no word is the pattern, or no longer one.
    patternGiven: !SEARCHERS.has(name),
    targetGiven: false,
    readsNone: isTar,
    operands: [],
    files: [],
    // Whether a part of the word that is being read is not written out in it (endWord).
    isMade: false,
  };
}

/**
 * A file that a command reads: its name, and whether that is one name. isOneName says so of the whole word that it
 * was taken from, unless a part of that word is not written out in it (endWord).
 */
function fileNamed(name, isOne) {
  return { name, isOne };
}

/** Takes the value of an option of `reader`, by the option's role. */
function takeOptionValue(reader, role, value) {
  const isOne = !reader.isMade && isOneName(value);
  if (role === "pattern" || role === "file") reader.patternGiven = true;
  if (role === "target") reader.targetGiven = true;
  if (role === "named") reader.operands.unshift(fileNamed(value, isOne));
  // An excluding glob starts with a `!`, which a shell may want escaped.
  if (role === "file" || (role === "glob" && !/^\\?!/.test(value))) reader.files.push(fileNamed(value, isOne));
  // A `*` of PowerShell's may stand for nothing, so `*<dotenv>` picks that file too.
  if (role === "picks") {
    reader.files.push(...value.split(",").map((name) => fileNamed(name.replace(/^\*+/, ""), isOne)));
  }
  // PowerShell's list goes on after a comma and a blank: `-Exclude .git, .aws`.
  if (["named", "picks", "value"].includes(role) && value.endsWith(",")) reader.awaited.push(role);
}

/** The role of the option `-typed` of `reader` when it is a whole word (WORD_OPTIONS), or undefined. */
function wordOptionRole(reader, typed) {
  const options = WORD_OPTIONS.get(reader.name);
  const name = typed.toLowerCase();
  const role = options?.get(typed) ?? options?.get(name);
  if (role !== undefined || !CMDLETS.has(reader.name)) return role;
  const meant = [...options.keys()].filter((option) => option.startsWith(name));
  return meant.length === 1 ? options.get(meant[0]) : undefined;
}

/** Reads `word` into `reader` if it is an option in one word, with its value after a colon or in the next word. */
function readWordOption(reader, word) {
  const [, typed, value] = /^-([a-z]+)(?::(.*))?$/i.exec(word) ?? [];
  const role = typed && wordOptionRole(reader, typed);
  if (!role) return false;
  if (role !== "switch") {
    if (value) takeOptionValue(reader, role, value);
    else reader.awaited.push(role);
  }
  return true;
}

/** Reads options of one letter each: the first that takes a value takes the rest of the word, or the next word. */
function readLetters(reader, word) {
  for (let k = 1; k < word.length; k++) {
    const role = reader.options.get(word[k]);
    if (role === "make") reader.readsNone = false;
    else if (role === "list") reader.readsNone = true;
    else if (role !== undefined) {
      if (k < word.length - 1) takeOptionValue(reader, role, word.slice(k + 1));
      else if (role === "suffix") reader.suffix = true;
      else reader.awaited.push(role);
      return;
    }
  }
}

/**
 * Reads one word after a command's name into `reader`. Options and files may mix, as GNU's commands
 * and rg let them, so which word is the pattern is known only when all are read (filesRead). `isMade` says
 * whether a part of the word is not written out in it (endWord).
 */
function readCommandWord(reader, raw, isMade) {
  const word = raw.replace(/['"]/g, "");
  const { bareOptions, suffix } = reader;
  reader.isMade = isMade;
  reader.bareOptions = false;
  reader.suffix = false;
  if (reader.awaited.length > 0) {
    takeOptionValue(reader, reader.awaited.shift(), word);
  } else if (suffix && /^(\.(bak|backup|old|orig|save|tmp|swp|\d+))?$/i.test(word)) {
    // `sed -i ''` and `sed -i .bak`, as macOS wants it: the word is the suffix, not the script. Any other
    // word may be a file, such as `<dotenv>`.
  } else if (bareOptions && word[0] !== "-") {
    for (const letter of word) {
      const role = reader.options.get(letter);
      if (role === "make") reader.readsNone = false;
      else if (role !== undefined) reader.awaited.push(role);
    }
  } else if (reader.optionsEnded || word.length < 2 || word[0] !== "-") {
    reader.operands.push(fileNamed(word, !isMade && isOneName(word)));
    // less takes no option after its first file.
    if (reader.name === "less" && word[0] !== "+") reader.optionsEnded = true;
  } else if (word === "--") {
    reader.optionsEnded = true;
  } else if (word.startsWith("--")) {
    const equals = word.indexOf("=");
    const role = reader.options.get(word.slice(2, equals === -1 ? undefined : equals));
    if (role === "list") reader.readsNone = true;
    else if (role === "make") reader.readsNone = false;
    else if (equals !== -1) takeOptionValue(reader, role, word.slice(equals + 1));
    else if (role !== undefined) reader.awaited.push(role);
  } else if (!readWordOption(reader, word)) {
    readLetters(reader, word);
  }
}

/**
 * Whether an operand of the read verb `name` can be a file: not a pager's `+/pattern`, not the `}` that
 * ends a block of PowerShell without a `;` before it, and not a switch of cmd's (`copy a b /Y`).
 */
function isFileWord(name, word) {
  if (word[0] === "+" || word === "}") return false;
  return !((name === "copy" || name === "move") && /^\/-?[a-z]$/i.test(word));
}

/** What a finished command reads, by the names in its words (fileNamed). */
function filesRead(reader) {
  if (reader.readsNone) return [];
  let files = reader.patternGiven ? reader.operands : reader.operands.slice(1);
  if (reader.name.endsWith("awk")) {
    // awk takes `name=value` between its files as an assignment.
    files = files.filter(({ name }) => !/^[a-z_]\w*=/i.test(name));
  } else if (!reader.searches) {
    const { name: verb } = reader;
    const writtenOut = (names, isOne) => names.map((name) => fileNamed(name, isOne));
    files = files
      .filter(({ name }) => isFileWord(verb, name))
      .flatMap(({ name, isOne }) => writtenOut(bracedNames(name), isOne));
    // What follows the script are the script's own arguments.
    if (verb === "source" || verb === ".") files = files.slice(0, 1);
    if (LAST_IS_TARGET.has(verb) && !reader.targetGiven && files.length > 1) files.pop();
    // In PowerShell a word can be a list of files: `Copy-Item a,b x`.
    if (POWERSHELL_VERB_SET.has(verb)) {
      files = files.flatMap(({ name, isOne }) => writtenOut(name.split(","), isOne));
    }
  }
  return [...reader.files, ...files];
}

/**
 * Whether the quote at `quote` opens a PowerShell here-string: it follows `@` and ends its line,
 * blanks aside, since PowerShell rejects a header with anything after it, so the rule stays
 * PowerShell's. The here-string closes at a `'@` or `"@` that starts a line.
 */
function opensHereString(text, quote) {
  if (text[quote - 1] !== "@") return false;
  let i = quote + 1;
  while (i < text.length && isBlank(text[i])) i++;
  return i === text.length || text[i] === "\n";
}

// A word ends at a blank, a redirect, a closing parenthesis, or a COMMAND_START character other
// than `{`: a brace inside a word is brace expansion or `xargs -I{}`, not a group.
const WORD_END = `<>)${COMMAND_START.replace("{", "")}`;

// Outside quotes, a backslash is read as escaping the next character only when that character
// would otherwise open or close quoting or substitution. Any other backslash stays in the word as
// it is: bash would consume it, but PowerShell and cmd read it as a separator, so `C:\\repo\\;`
// still ends at the `;`.
const QUOTING = "'\"`$\\";

function isBlank(c) {
  if (c === " " || c === "\t" || c === "\r" || c === "\v" || c === "\f") return true;
  return c > "\x7f" && /\s/.test(c);
}

/**
 * Where scanning resumes after the bodies of the heredocs opened on the line that just ended:
 * each body runs up to a line that is exactly its delimiter (leading tabs stripped for `<<-`, a
 * trailing `\r` tolerated), in the order the heredocs were opened. A body with no such line runs
 * to the end of the text, as it does in bash. When one of them is a script (a shell reads it,
 * directly or down its pipeline), no body is skipped: they are all scanned as commands, which fails
 * closed.
 */
function afterHeredocBodies(text, start, heredocs, script) {
  if (script) return start;
  let i = start;
  for (const { delimiter, stripTabs } of heredocs) {
    while (i < text.length) {
      const newline = text.indexOf("\n", i);
      const end = newline === -1 ? text.length : newline;
      let line = text.slice(i, end);
      i = end + 1;
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (stripTabs) line = line.replace(/^\t+/, "");
      if (line === delimiter) break;
    }
  }
  return Math.min(i, text.length);
}

/**
 * Reads a command once and returns `readings`, the paths in it, and `readers`, its commands that read.
 *
 * `readings` has the PATH READING of every word that stands where a path goes, when it differs from
 * the command reading above. A read verb's operands are paths, every one of them, and so is an input
 * redirect's operand: `cat a.txt web\\.env`, `head -n 5 web\\.env`, `Get-Content -Path web\\.env`,
 * `sort < web\\.env`. Such a word is read with every `\\` a separator, IN ADDITION to the command
 * reading, never instead of it: bash strips the backslash from an unquoted `credentials\\.json`
 * and reads `credentials.json`, so either reading can name the file being read. The guard blocks
 * if either is a secret, and everything the command reading blocks stays blocked by construction.
 * A word anywhere else (a grep pattern, an echo argument) has only the command reading.
 *
 * Command position is FILE_ACCESS's, from the same definitions: a verb in any case at the start
 * of a command, behind at most one runner, or after `xargs` and its dash flags, plus the POSIX
 * dot-source. Quotes group a word, and so do ANSI-C `$'...'` strings and a backslash before a
 * quote, backtick, `$` or backslash; `(`, `$(`, `<(` and backticks nest and restore the enclosing
 * command when they close (`cat $(ls) web\\.env`), and a `$(` nests inside double quotes too, where
 * its own quotes do not close the outer ones; there a backtick escapes the next character as a
 * backslash does, since PowerShell reads it so (`"the 5`" screen"`); `{` groups only at command
 * position and, before a blank, where a body may start (`f() { ls; }`, PowerShell's `try { ls }`).
 * Text is not commands: a comment, a bash here-string, a PowerShell `<# ... #>` block comment and
 * `@'...'@` here-string, and a heredoc's delimiter and body (a commit message or a file being
 * written, whose lines may start with `More` or `Less`). A PowerShell `@"..."@` here-string is
 * double-quoted text whose bare `"` closes nothing, and its `$(...)` still nests, because
 * PowerShell evaluates it. A heredoc's body is a script only when a shell reads its script from
 * stdin, given the heredoc directly (`bash <<EOF`, `ssh host <<EOF`) or down a pipe
 * from the heredoc's own pipeline (`cat <<EOF | bash`); a shell given a script file, a `-c`
 * string or a remote command reads the body as data, and so does one after `&&` or `;`. Reading
 * text as commands, or losing the quote state in it, turned an escaped grep pattern into an
 * operand. It is one left-to-right pass, because the backward search it replaces ran from every
 * whitespace position and went quadratic: a hook was killed by its timeout before it could block, and
 * OpenCode, which runs this in its own process, stalled.
 *
 * `readers` has one entry for each grep, rg, sed or awk (SEARCHERS), whose words readCommandWord
 * sorts into its pattern and its files. Such a command often mentions a secret file in its pattern,
 * so only a file it reads may refuse it. An input redirect is one of its files.
 *
 * Each read verb has an entry too, and so has tar (COPIERS). A verb counts here in more places than
 * FILE_ACCESS knows: after a word of the shell's own or an assignment (`do cat`, `A=1 cat`,
 * `$a = Get-Content`), and with a folder before its name (`/bin/cat`). A folder of secrets counts without
 * a slash after its name (`cp -r .ssh x`). Here, too, only what is read may refuse the command: not the
 * place a copy goes to, not an option's value, and not the word `secrets` in a text.
 *
 * Known false positives, accepted, all failing closed and visibly: a pager's search argument sits
 * in operand position, so `less +/'process\\.env'` blocks; a pwsh positional word settles
 * nothing (readShellWord), so `pwsh x.ps1 <<EOF` reads its heredoc as a script; a search that only
 * mentions a secret file blocks when FILE_ACCESS finds a read anywhere in the command, because the
 * patterns then read the whole text: a pager with a count (`grep <dotenv> src | head -20`, though
 * not a bare `| head`), or a lone dot before a blank, which it takes for the dot-source
 * (`grep <dotenv> . -rn`, `find . -name <dotenv>`); `cat` with a here-document
 * (`cat > notes.md <<'EOF'`) counts as a read of every file that its text names; and the end that
 * the names of a brace list share is judged alone (searchedKind), so `grep KEY {a,b}<dotenv>`
 * blocks. For the same reason a command that only mentions a secret file beside a read blocks as well: one that
 * leaves it out (`rsync --exclude <dotenv> . host:`), one that writes its name into another file (`echo <dotenv>
 * >> .gitignore && cat .gitignore`), and a commit message behind `git add .`.
 *
 * Known gaps: input that reaches a verb through xargs (`echo web\\.env | xargs cat`) is not an
 * operand; an arithmetic shift (`$((1<<2))`) reads as a heredoc whose body hides the lines after it;
 * and a `@'` header typed into bash hides the lines up to its `'@` from this reading, though bash
 * would run them.
 *
 * Known gaps of the searches, and of a read that only this scan finds: a recursive search or a copy of a
 * folder that has an env file in it, and so a search of a whole project; a wide glob, which can pick one
 * (`grep KEY .e*`, `rg -g '*' KEY`, `-Include *`); two names that are a secret's only together, as the glob
 * and the folder of a search (`rg -g 'gcloud/**' KEY ~/.config`) or a `cd` and what comes after it; a file
 * whose name comes from xargs, find or a variable (`for f in <dotenv>; do cat $f`), that PowerShell hands on
 * through a pipe (`gci -r -Filter <dotenv> | gc`), or that an awk or sed script opens itself; a pattern
 * without quotes that the shell turns into names of files (`grep <dotenv>* src`); a command behind a runner
 * that has flags or is not in RUNNERS (`sudo -E cat`, `exec grep`), behind an xargs option with its value in
 * the next word (`xargs -n 1 cat`), behind an assignment that ends in a substitution (`A=$(x) grep`) or
 * behind its own redirect (`< web/x grep KEY`), in an arm of a `case`, in a string given to a shell (`bash -c`),
 * or cut by a line continuation straight after a word; a folder of secrets with a glob straight after its
 * name (`cp -r .ssh* x`); PowerShell's assignment to more than a plain name (`$a[0] = Get-Content`) and
 * its lists in parentheses (`-Path @('.ssh')`); and any other command that reads or searches, such as
 * `sort`, `zip`, `git grep` and PowerShell's `Select-String`.
 *
 * The scan goes by the names in the command and follows no link: `cat notes.txt` prints the env file that
 * `notes.txt` leads to. The guard of the file tools does follow links. Nor does the scan know the folder that
 * a tool runs the command in (`cat config`, run in `~/.ssh`), or see what is typed into a shell that runs
 * already, as with Codex's `write_stdin`.
 */
function scanCommand(text) {
  const readings = [];
  const readers = [];
  const frames = [];
  // Where the scan stands in the current command: before its verb ("command"), between xargs
  // and its verb ("xargs"), among a read verb's words ("read"), or anywhere else ("other").
  let position = "command";
  let runner = false;
  // The current command's name once it is known (`bash`, `git`); a read verb does not set it. When
  // it is a shell, `shell` reads its operands (readShellWord) to settle where its script comes from.
  let command = null;
  let shell = null;
  // The current command when it reads files; readCommandWord reads its words.
  let reader = null;
  // What the next word is: an input redirect's operand ("path"), an output redirect's target
  // ("target"), a heredoc delimiter ("heredoc"), a here-string ("text"), or an ordinary word (null).
  let redirect = null;
  let stripTabs = false;
  // Heredocs opened on the current line, each with the shell it was given if any; their bodies
  // start at the next newline.
  const heredocs = [];
  // Whether the current command reads the previous one's output through `|` or `|&`.
  let piped = false;
  // Whether a heredoc opened in the current pipeline, how many have opened in all (a group or
  // substitution that opened one feeds it to the pipeline it stands in), the `{` groups open, and
  // the shells piped into from a heredoc's pipeline on the current line (`cat <<EOF | bash`).
  let heredocInPipeline = false;
  let heredocsOpened = 0;
  const groups = [];
  const pipedShells = [];
  // The word being read, or null between words: where its current stretch of text starts, the
  // stretches before each `$(...)` inside its double quotes (the substitution's words are read on
  // their own, so a nest of them is read once, not once per level), whether the scan stands
  // inside its double quotes, and whether those are a PowerShell `@"..."@` here-string's.
  let word = null;
  // Where the last part of a name ended that is not written out: a word that starts there goes on with it.
  let openEnd = -1;

  // The substitution or group opened at `saved` has closed: a heredoc opened inside it is in the
  // pipeline it stands in, and otherwise that pipeline's state is what it was.
  function closeGroup(saved) {
    heredocInPipeline = saved.heredocInPipeline || heredocsOpened > saved.heredocsOpened;
  }

  // The word ends at `end`: record its path reading, heredoc delimiter, shell operand or reader's
  // word, and whether it is the verb, runner or name that sets the command's position.
  function endWord(end) {
    const value = word.parts.join("") + text.slice(word.start, end);
    // Whether a part of it is not written out here. What is left can look like one name and be another. The
    // word, or its last stretch, starts where such a part ended (openEnd); the `$` of a command behind it stays
    // in `value`; and a backtick opens a command, or stays in the word, unless it closes one.
    const isMade =
      word.start === openEnd || value.includes("`") || (text[end] === "`" && frames.at(-1)?.closer !== "`");
    // An escaped bracket or blank ends the word here, but not the name. A folder of Windows can end like that
    // too (`$root\src\`), and nothing here tells the two apart.
    if (text[end - 1] === "\\" && (isMade || !isOneName(value))) openEnd = end + 1;
    word = null;
    if (redirect === "heredoc") {
      const delimiter = value.replace(/['"\\]/g, "");
      if (delimiter) {
        heredocs.push({ delimiter, stripTabs, shell });
        heredocsOpened++;
        heredocInPipeline = true;
      }
    } else {
      if ((redirect === "path" || (position === "read" && redirect !== "text")) && /\w\\\./.test(value)) {
        // A trailing separator does not change the file a path names (`apps\\web\\.env\\`).
        const path = value.replace(/\\/g, "/");
        // The look behind keeps a long run of slashes from being tried again from each of them.
        readings.push(path, path.replace(/(?<!\/)\/+$/, ""));
      }
      if (redirect === "path") {
        const name = value.replace(/['"]/g, "");
        reader?.files.push(fileNamed(name, !isMade && isOneName(name)));
      } else if (redirect === null && (position === "other" || position === "read")) {
        // A file descriptor before a redirect (`2>&1`) is not an operand.
        const isDescriptor = /^\d+$/.test(value) && (text[end] === "<" || text[end] === ">");
        if (!isDescriptor && shell !== null) readShellWord(shell, value);
        else if (!isDescriptor && reader !== null) readCommandWord(reader, value, isMade);
      }
    }
    if (redirect === null && (position === "command" || position === "xargs")) {
      const verb = value.toLowerCase();
      if (position === "xargs" && verb.length > 1 && verb.startsWith("-")) {
        // one of xargs' own flags
      } else if (position === "command" && !runner && RUNNER_SET.has(verb)) {
        runner = true;
      } else if (position === "command" && !runner && verb === "xargs") {
        position = "xargs";
      } else if (position === "command" && BEFORE_COMMAND.test(verb)) {
        // the command's name is still to come
      } else {
        const name = verb.slice(verb.lastIndexOf("/") + 1);
        // `\\grep` and `"grep"` are grep without its alias, and Windows has `C:\\bin\\grep.exe`.
        const unquoted = name.replace(/['"]/g, "");
        const called = unquoted.slice(unquoted.lastIndexOf("\\") + 1).replace(/\.exe$/, "");
        const isRead = READ_VERB_SET.has(called) || (position === "command" && verb === ".");
        if (position === "command" && !isRead) {
          if (verb === "}" && groups.length > 0) closeGroup(groups.pop());
          command = name;
          shell = SHELLS.has(command) ? { name: command, stdin: true } : null;
          if (shell !== null && piped && heredocInPipeline) pipedShells.push(shell);
        }
        if (isRead || SEARCHERS.has(called) || COPIERS.has(called)) {
          reader = newReader(called);
          readers.push(reader);
        }
        position = isRead ? "read" : "other";
      }
    }
    redirect = null;
  }

  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (word?.quoted) {
      // Inside a word's double quotes. A `$(` there nests a command whose own quotes do not close
      // these, so the word is set aside until the `)` that closes it. A backtick is not nested
      // here: inside PowerShell's double quotes it is an escape (`"a`nb"`), so it skips the next
      // character as a backslash does. Only a `"@` that starts a line closes a here-string.
      if (c === '"' && (!word.hereString || (text[i - 1] === "\n" && text[i + 1] === "@"))) {
        i += word.hereString ? 2 : 1;
        word.quoted = false;
        word.hereString = false;
      } else if (c === "$" && text[i + 1] === "(") {
        word.parts.push(text.slice(word.start, i));
        frames.push({
          closer: ")",
          position,
          runner,
          command,
          shell,
          reader,
          redirect,
          word,
          heredocInPipeline,
          heredocsOpened,
        });
        position = "command";
        runner = false;
        command = null;
        shell = null;
        reader = null;
        redirect = null;
        word = null;
        i += 2;
      } else {
        i += c === "\\" || c === "`" ? 2 : 1;
      }
    } else if (word !== null) {
      if (isBlank(c) || WORD_END.includes(c)) {
        endWord(i);
      } else if (c === "'") {
        // A single-quoted string, or a PowerShell `@'...'@` here-string, whose apostrophes are text.
        const [closer, after] = opensHereString(text, i) ? ["\n'@", 3] : ["'", 1];
        const close = text.indexOf(closer, i + 1);
        i = close === -1 ? text.length : close + after;
      } else if (c === "$" && text[i + 1] === "'") {
        // ANSI-C quoting: a backslash escapes inside it, so `$'it\\'s'` is one string.
        i += 2;
        while (i < text.length && text[i] !== "'") i += text[i] === "\\" ? 2 : 1;
        i = Math.min(i + 1, text.length);
      } else if (c === '"') {
        word.quoted = true;
        word.hereString = opensHereString(text, i);
        i++;
      } else if (c === "\\" && i + 1 < text.length && QUOTING.includes(text[i + 1])) {
        i += 2;
      } else {
        i++;
      }
    } else if (c === "(" || (c === "`" && frames.at(-1)?.closer !== "`")) {
      frames.push({
        closer: c === "(" ? ")" : "`",
        isEscaped: text[i - 1] === "\\",
        position,
        command,
        shell,
        reader,
        heredocInPipeline,
        heredocsOpened,
      });
      position = "command";
      runner = false;
      command = null;
      shell = null;
      reader = null;
      redirect = null;
      i++;
    } else if (c === "`" || c === ")") {
      const frame = frames.at(-1)?.closer === c ? frames.pop() : null;
      // A pair of brackets that both have a backslash in front is text of the name.
      if (text[i - 1] !== "\\" || (frame && !frame.isEscaped)) openEnd = i + 1;
      if (frame?.word) {
        // The substitution closed; the word it sat in resumes inside its double quotes.
        ({ position, runner, command, shell, reader, redirect, word } = frame);
        word.start = i + 1;
      } else {
        // A nested command that stood in command position was that command.
        position = !frame || frame.position === "command" ? "other" : frame.position;
        command = frame ? frame.command : null;
        shell = frame ? frame.shell : null;
        reader = frame ? frame.reader : null;
        redirect = null;
      }
      if (frame) closeGroup(frame);
      i++;
    } else if (c === "&" && text[i + 1] === ">") {
      i += text[i + 2] === ">" ? 3 : 2;
      redirect = "target";
    } else if (
      COMMAND_START.includes(c) &&
      (c !== "{" ||
        position === "command" ||
        // Not among the words of a shell or of a command that reads: there a brace is a word too.
        (position === "other" &&
          shell === null &&
          reader === null &&
          (text[i + 1] === "\n" || isBlank(text[i + 1]))))
    ) {
      position = "command";
      runner = false;
      command = null;
      shell = null;
      reader = null;
      redirect = null;
      // `|` and `|&` pipe into the next command; `||`, `;`, `&` and a newline end the pipeline, so
      // a shell after them does not read a heredoc opened before them. A `{` opens a group inside
      // the same pipe stage.
      const pair = c === "|" && (text[i + 1] === "|" || text[i + 1] === "&");
      if (c === "{") {
        groups.push({ heredocInPipeline, heredocsOpened });
      } else {
        piped = c === "|" && text[i + 1] !== "|";
        if (!piped) heredocInPipeline = false;
      }
      if (c === "\n") {
        // A heredoc body is data, not commands, unless a shell reads it: a commit message line
        // that starts with `More` or `Less` is prose, not a read.
        const script =
          heredocs.some((heredoc) => heredoc.shell?.stdin) ||
          pipedShells.some((pipedShell) => pipedShell.stdin);
        pipedShells.length = 0;
        i = afterHeredocBodies(text, i + 1, heredocs.splice(0), script);
      } else {
        i += pair ? 2 : 1;
      }
    } else if (c === "<") {
      if (text[i + 1] === "<" && text[i + 2] === "<") {
        i += 3;
        redirect = "text";
      } else if (text[i + 1] === "<") {
        stripTabs = text[i + 2] === "-";
        i += stripTabs ? 3 : 2;
        redirect = "heredoc";
      } else if (text[i + 1] === "#") {
        // A PowerShell block comment runs to `#>`. In bash `<#` is a syntax error, so nothing runs.
        const close = text.indexOf("#>", i + 2);
        i = close === -1 ? text.length : close + 2;
      } else {
        i += text[i + 1] === "&" || text[i + 1] === ">" ? 2 : 1;
        redirect = "path";
      }
    } else if (c === ">") {
      i++;
      if (text[i] === ">") i++;
      if (text[i] === "&" || text[i] === "|") i++;
      redirect = "target";
    } else if (isBlank(c)) {
      i++;
    } else if (c === "#") {
      // A comment runs to the end of its line; an apostrophe in it opens nothing.
      const newline = text.indexOf("\n", i);
      i = newline === -1 ? text.length : newline;
    } else {
      POWERSHELL_VARIABLE.lastIndex = i;
      if (position === "command" && redirect === null && POWERSHELL_VARIABLE.test(text)) {
        // The command's name is still to come.
        i = POWERSHELL_VARIABLE.lastIndex;
      } else {
        // A word starts here; the branch above reads it from this character on.
        word = { start: i, parts: [], quoted: false };
      }
    }
  }
  if (word !== null) endWord(text.length);
  return { readings, readers };
}

/** What a command reads that it should not: a secret "file", a "dir" of them, or null for neither. */
function secretCommand(command) {
  // A read split across lines by a shell line continuation is one read. The scan joins fewer lines
  // than this (PATH_CONTINUATION says which).
  const joined = command.replace(/\\\r?\n/g, " ");
  const normalized = normalizeCommand(joined);
  const { readings, readers } = scanCommand(command.replace(PATH_CONTINUATION, " "));
  if (FILE_ACCESS.test(normalized)) {
    // Each path reading on a line of its own: a newline is in every pattern's edge classes, so
    // each line reads as its word would alone and no match spans two of them.
    const text = [normalized, ...readings].join("\n");
    if (SENSITIVE_FILES.some((pattern) => pattern.test(text))) return "file";
    if (SENSITIVE_DIRS.some((pattern) => pattern.test(text))) return "dir";
    if (namesSecretsFolder([joined, ...readings].join("\n"))) return "dir";
    // Last, because it takes the longest.
    if (namesGameSecret(text)) return "file";
  }
  for (const reader of readers) {
    // The names of a brace list share their parts, so the same one can come back many times.
    const judged = new Set();
    for (const { name, isOne } of filesRead(reader)) {
      const asked = `${isOne} ${name}`;
      if (judged.has(asked)) continue;
      judged.add(asked);
      const kind = reader.searches ? searchedKind(name, isOne) : operandKind(name, isOne);
      if (kind !== null) return kind === "dir" ? "dir" : "file";
    }
  }
  return null;
}
// <<< shell-scan

/** What the agent is told about a command that reads a secret file, or a folder of them. */
const COMMAND_REFUSALS = {
  file: "BLOCKED: Bash command references a sensitive file pattern. Access sensitive files manually outside OpenCode.",
  dir: "BLOCKED: Bash command accesses a sensitive directory. Access it manually outside OpenCode.",
};

/** Returns a block reason for a sensitive Bash command, or null when allowed. */
function sensitiveBashReason(command) {
  const secret = secretCommand(command);
  return secret && COMMAND_REFUSALS[secret];
}

// ---------------------------------------------------------------------------
// protect-generated — as in Claude Code's protect-sensitive.js (manifest read fresh per
// call, so a mid-session `agents:generate` is honored without a restart)
// ---------------------------------------------------------------------------

/**
 * The folder of the nearest manifest above `absolutePath`, or null. It is not the top of the checkout:
 * OpenCode 1 gives `/` for that without git, and a project can lie in a folder of a larger repository.
 */
function manifestRoot(absolutePath) {
  let dir = path.dirname(absolutePath);
  for (;;) {
    // A cloned project can have a slow chain of links in the manifest's place in each folder.
    refuseWhenLate();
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
 * The generated files of the manifest in `root`, each with its source, or null for one with broken JSON,
 * because a merge conflict can leave one in any project. One that is not read to its end refuses the call, or
 * a cloned project could switch this check off with it. The project can put it right with the `outputease`
 * command: reads and shell commands go on.
 */
function loadGeneratedPaths(root) {
  try {
    const manifest = readManifest(path.join(root, MANIFEST));
    const map = new Map();
    for (const file of manifest.files ?? []) {
      if (typeof file.path === "string") map.set(file.path, file.source ?? "<unknown>");
    }
    return map;
  } catch (err) {
    if (err instanceof NotReadError) {
      refuse(
        `BLOCKED: this may be a generated file, but the list of those was not read: ${part(err.message)}. Tell the user: no file here can be edited until that list is put right. A folder in .agents/ with very many files, such as node_modules, makes it too large: move that out first. Then run \`outputease agents generate\`, which writes the list again, or says what to do where it cannot. Generate replaces hand edits, so move them first.`,
      );
    }
    return null; // no manifest (pre-migration) — nothing to guard
  }
}

// ---------------------------------------------------------------------------
// patch headers — the same rules as the Codex hooks' tool-edits block
// ---------------------------------------------------------------------------

// OpenCode's patch parser takes any blanks after the colon, none included, so the guard does too.
const PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+)$/;
// A header keyword, readable or not: where one appears in a patch tool's argument, it is parsed.
const PATCH_HEADER_TOKEN = /\*\*\* (?:Add File|Update File|Delete File|Move to)\b/;
const PATCH_HEADER_LINE = new RegExp(`^${PATCH_HEADER_TOKEN.source}`);
// A header in a shell command is a keyword and its colon, as in the Codex hooks: a bare keyword is
// not a patch any parser applies, so `grep -n "*** Add File" notes.md` is not a shell patch.
const SHELL_PATCH_TOKEN = /\*\*\* (?:Add File|Update File|Delete File|Move to):/;
const SHELL_PATCH_OPENER = /^apply_patch <<(?:'(\w+)'|"(\w+)"|\\(\w+))$/;
const SHELL_PATCH_BLOCK =
  "BLOCKED: a shell-delivered patch with shell expansion or chained commands cannot be checked; use apply_patch directly. A shell command that names apply_patch or a patch file header is refused unless it is exactly apply_patch <<'EOF' with one patch, so a search such as grep apply_patch is refused too";
const UNREADABLE_HEADER_BLOCK =
  "BLOCKED: a patch file header the guard cannot read; write it as '*** Update File: <path>' (or Add File, Delete File, Move to)";

/** Every file header path in a patch, as written. A header line with no readable path throws. */
function patchPaths(patch) {
  const paths = [];
  for (const line of patch.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!PATCH_HEADER_LINE.test(trimmed)) continue;
    const raw = trimmed.match(PATCH_HEADER)?.[1].trim() ?? "";
    if (raw === "") throw new Error(UNREADABLE_HEADER_BLOCK);
    paths.push(raw);
  }
  return paths;
}

/**
 * Whether a shell command names apply_patch, however it is quoted, escaped, split or cased
 * (`ap''ply_patch`, `\apply_patch`, `apply_\<newline>patch`, `apply_pat[c]h`, `Apply_Patch`), as in
 * the Codex hooks: every character but letters and underscore is dropped first. A shell can feed it
 * a patch it decodes (`printf '\x2a...' | apply_patch`), so no header token need be readable, and
 * runners, substitutions and groups put it anywhere in the command, so every mention counts. `?`
 * and `*` globs and variable indirection still escape this: the guard is a tripwire, not a boundary.
 */
function namesApplyPatch(command) {
  return command.replace(/[^a-z_]/gi, "").toLowerCase().includes("apply_patch");
}

// The one shell shape the guard reads: `apply_patch <<'X'` (or <<"X", <<\X) alone on the first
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

// ---------------------------------------------------------------------------
// One guard for both plugin APIs
// ---------------------------------------------------------------------------

/** Every path a read or edit tool names: `path` (OpenCode 2), `filePath` (OpenCode 1), `filePaths`. */
function toolPaths(args) {
  const named = [args.path, args.filePath, ...(Array.isArray(args.filePaths) ? args.filePaths : [])];
  return named.filter((p) => typeof p === "string" && p.trim() !== "").map((p) => p.trim());
}

/** Every string argument, and every string inside an array argument. */
function stringValues(args) {
  return Object.values(args).flatMap((value) =>
    typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((item) => typeof item === "string") : [],
  );
}

function unknownTarget(tool) {
  return new Error(`BLOCKED: cannot determine the target path for ${tool}`);
}

/** Aborts the call. The reason may hold text of the repository's, such as where a link leads. */
function refuse(reason) {
  throw new Error(printable(reason));
}

/**
 * The most time for one call, in milliseconds. OpenCode sets none, and it stands still while this runs. A
 * cloned project can have links that take long for each file of a patch.
 */
const MOST_TIME = 4000;

/** When the call that is checked now runs out of time, on the clock of `performance`. */
let lastMoment = 0;

function refuseWhenLate() {
  if (performance.now() <= lastMoment) return;
  refuse("BLOCKED: there was no time left to look up every file. Try again, with fewer files if there are many.");
}

/**
 * Throws for a protected path, checked as written (against the repo root) and as resolved from
 * the working directory, and then for the file that it leads to and for each link on the way there: a guard
 * blocks when any of them matches.
 */
function guardPath(raw, { repoRoot, baseDir, edited, search = false, folder = false }) {
  refuseWhenLate();
  const resolved = path.resolve(baseDir, raw);
  const passed = [];
  const real = realFile(resolved, passed);
  for (const form of new Set([raw, resolved, real, ...passed])) {
    const sensitive = sensitiveFileReason(form, { search, folder });
    if (!sensitive) continue;
    const isTyped = form === raw || form === resolved;
    refuse(isTyped ? sensitive : `${sensitive} (${part(raw)} leads to ${part(form)})`);
  }
  // Of a path that is edited, guardGenerated looks these up.
  edited?.push(path.resolve(repoRoot, raw), resolved, real);
}

/**
 * Throws for a file that a manifest lists. OpenCode stands still while this runs, so each manifest is read
 * once, however many files a patch has, and however many folders have a link to it.
 */
function guardGenerated(files) {
  const manifests = new Map();
  for (const file of new Set(files)) {
    const root = manifestRoot(file);
    if (root === null) continue;
    const manifest = realFile(path.join(root, MANIFEST));
    if (!manifests.has(manifest)) manifests.set(manifest, { root, paths: new Set() });
    manifests.get(manifest).paths.add(path.relative(root, file).replace(/\\/g, "/"));
  }
  for (const { root, paths } of manifests.values()) {
    refuseWhenLate();
    const sources = loadGeneratedPaths(root);
    for (const rel of paths) {
      const source = sources?.get(rel);
      if (source === undefined) continue;
      refuse(
        `BLOCKED: ${part(rel)} is generated from ${part(source)}. Edit the neutral source and run the agents:generate package script instead of editing the output.`,
      );
    }
  }
}

/** Throws when one of the files that a call edits is protected. */
function guardEdits(paths, { repoRoot, baseDir }) {
  const edited = [];
  for (const raw of paths) guardPath(raw, { repoRoot, baseDir, edited });
  guardGenerated(edited);
}

/**
 * Throws `Error("BLOCKED: …")` when a tool call touches a protected file. `input` is the tool's
 * arguments (OpenCode 2 types it as unknown, so a bare string is the command or patch text);
 * relative paths resolve from `baseDir`, the session's working directory.
 */
function guardCall(tool, input, repoRoot, baseDir = repoRoot) {
  lastMoment = performance.now() + MOST_TIME;
  const args = input !== null && typeof input === "object" ? input : {};

  if (SHELL_TOOLS.has(tool)) {
    // The docs do not name OpenCode 2's shell parameter, so without `command` every string is read.
    const command =
      typeof input === "string" ? input : typeof args.command === "string" ? args.command : stringValues(args).join("\n");
    const reason = sensitiveBashReason(command);
    if (reason) throw new Error(reason);
    // A command naming a file header or apply_patch goes through a shell, which can expand, decode
    // or re-base it. Read only the canonical quoted heredoc, with no expandable header; refuse the
    // rest.
    if (!SHELL_PATCH_TOKEN.test(command) && !namesApplyPatch(command)) return;
    const patch = canonicalShellPatch(command);
    const headers = patch === null ? [] : patchPaths(patch);
    if (patch === null || headers.some((header) => /[$`\\*?[{~]/.test(header))) throw new Error(SHELL_PATCH_BLOCK);
    const shellDir = typeof args.workdir === "string" ? path.resolve(baseDir, args.workdir) : baseDir;
    guardEdits(headers, { repoRoot, baseDir: shellDir });
    return;
  }

  if (PATCH_TOOLS.has(tool)) {
    // A direct patch payload is the patch itself. Its field is `patchText` (or `patch_text`), but
    // any string argument naming a header is read, so a renamed field cannot carry a patch past.
    const texts = typeof input === "string" ? [input] : stringValues(args);
    const paths = [...texts.filter((text) => PATCH_HEADER_TOKEN.test(text)).flatMap(patchPaths), ...toolPaths(args)];
    if (paths.length === 0) throw unknownTarget(tool);
    guardEdits(paths, { repoRoot, baseDir });
    return;
  }

  if (SEARCH_TOOLS.has(tool)) {
    // A search is not stopped with a wide include (`*`, `.e*`), over a whole project, or from a folder
    // further up with an include that leaves out a part of the way (`~` with `**/gcloud/**`), though it can
    // read a secret file there. A `!` leaves files out.
    const paths = toolPaths(args);
    const include = typeof args.include === "string" && args.include[0] !== "!" ? args.include : "";
    const reason = sensitiveFileReason(include, { search: true });
    if (reason) refuse(reason);
    // Without a path the search goes through the session's folder. The include picks below the path, so
    // the two count together too: `~/.config` with `gcloud/**`. Its `**/` may stand for no folder at all.
    const below = include.replace(/\*\*[\\/]/g, "");
    // OpenCode 1 searches the whole folder of a file that it is given, so its path never is one file.
    const folders = paths.length > 0 ? paths : ["."];
    const both = include === "" ? [] : folders.map((raw) => path.join(raw, below));
    for (const raw of folders) guardPath(raw, { repoRoot, baseDir, search: true, folder: true });
    for (const raw of both) guardPath(raw, { repoRoot, baseDir, search: true });
    return;
  }

  if (!READ_TOOLS.has(tool) && !EDIT_TOOLS.has(tool)) return;
  // A file tool whose target the guard cannot find is refused rather than let through.
  const paths = toolPaths(args);
  if (paths.length === 0) throw unknownTarget(tool);
  if (EDIT_TOOLS.has(tool)) guardEdits(paths, { repoRoot, baseDir });
  else for (const raw of paths) guardPath(raw, { repoRoot, baseDir });
}

/** The git top level of `directory`, or `directory` itself outside a git checkout. */
function gitRoot(directory) {
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    return top || directory;
  } catch {
    return directory;
  }
}

export default {
  id: "outputease-guards",
  // OpenCode 1: `worktree` is the git root and `directory` the session's working directory.
  async server({ directory, worktree }) {
    const repoRoot = worktree || directory;
    const baseDir = directory || repoRoot;
    return {
      "tool.execute.before": async (input, output) => guardCall(input.tool, output.args ?? {}, repoRoot, baseDir),
    };
  },
  // OpenCode 2: `ctx.location.directory` is the session's working directory.
  async setup(ctx) {
    const baseDir = ctx?.location?.directory || process.cwd();
    const repoRoot = gitRoot(baseDir);
    await ctx.tool.hook("execute.before", (event) => guardCall(event.tool, event.input ?? {}, repoRoot, baseDir));
  },
};
