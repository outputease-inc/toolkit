#!/usr/bin/env bun
/**
 * PreToolUse hook: block Bash commands that read, search, copy, or output sensitive
 * file contents. Companion to protect-sensitive.js (which guards Edit/Write/Read)
 * and knows the same names: env files (.env, .envrc and .dev.vars), cloud
 * credentials and state, private keys, vault files, the keys, licences and logins of
 * games, their engines and stores, and the folders that hold secrets. A game file or C#
 * file in a folder named `secrets` is open by its name. A glob, a list or a variable
 * there is not (isOneName), nor is a search through the folder. A name with a blank is
 * not either where a command starts with a read verb, as `cat` and `cp` are.
 *
 * It also refuses a push, a pull request or a merge that Codex would not ask its user about, because of
 * how the line is written: see push-consent below.
 *
 * Input handling:
 *   - Commands up to 1 MB are parsed and scanned. No real command approaches that
 *     size, so the cap no longer refuses long heredocs or generated scripts the
 *     way a 10 KB cap did.
 *   - Above 1 MB, on a stdin timeout, or when the payload does not parse, the hook
 *     BLOCKS: an unread or unparsed command cannot be scanned, and allowing would
 *     let a padded or truncated payload carry an unscanned read at its tail.
 *   - stdin is decoded as UTF-8 up front so a multi-byte character straddling a
 *     pipe chunk cannot decode to U+FFFD and defeat a pattern.
 *
 * Exit codes: 0 = allow, 2 = block.
 */

const MAX_INPUT = 1024 * 1024; // 1 MB of UTF-16 units, about 1 MB of ASCII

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

// >>> push-consent: in Codex's guard alone, since only Codex asks by a rule for how a command starts
// `rules/push-consent.rules` makes Codex ask its user before a `git push`, a `gh pr create` and a `gh pr merge`.
// A rule is compared with the start of each command, and Codex splits a line into commands only when it holds nothing but
// plain words and `&&`, `||`, `;`, `|` or a newline. Any other line stays whole, `bash -lc "<line>"`, which no
// rule for git matches. So `git push 2>&1` went out without a question, and so did `git -C . push` and
// `timeout 60 git push`, which start in another way. A hook cannot ask in Codex, only refuse. So a line that
// publishes and that the rule does not see is refused, and the agent is told how to send it so that Codex asks.
//
// The threat model is shell-scan's: an agent that means well and spells the push in another way. Known gaps, which
// the shipped texts name in short: a script or program that pushes by itself (`gh repo create --push`), an alias
// of git, a name, a verb or a whole command that comes from a variable (`$GIT push`, `git @list`, `eval "$1"`),
// text that is typed into a shell that runs already (`write_stdin`), and a line that Codex runs on Windows in
// `cmd`, or in a bash that it asks for, because this reads PowerShell there. Beside those: a text for a program
// that TEXT_RUNNERS does not have; a script for a shell that comes through `echo` and a pipe, down a pipe that
// goes on in the next line, or as a heredoc for a shell in a group, `su`, `sudo -i` or `gh codespace ssh`; what
// follows an arithmetic shift, which reads as a heredoc; an arm of a `case` inside `$(...)`, or a first one in
// parentheses; a command in backquotes with escaped quotes or backquotes of its own; and a text for a shell
// inside more than MOST_LEVELS others.
//
// A false stop costs the agent one more call. It comes where another program is given the words of a push as
// text (`tool check git push`, `bash commit.sh "then git push"`).

/** Commands whose words are text or names, never a command that they run. */
const TEXT_COMMANDS = new Set(
  (
    "echo printf write-output write-host grep egrep fgrep rg ag select-string sls sed gsed awk gawk mawk jq cat " +
    "ls man test [ [[ for case select export local declare readonly shellcheck shfmt"
  ).split(" "),
);
/** Every shell that runs a script it is given, as a text or to read. */
const SCRIPT_SHELLS = new Set([...SHELLS, ..."ash csh tcsh mksh".split(" ")]);
/** Commands that run a text they are given: a string of these is read as a line of its own. */
const TEXT_RUNNERS = new Set([
  ...SCRIPT_SHELLS,
  ...(
    "cmd eval flock iex invoke-expression nix-shell parallel runuser script su tmux trap watch"
  ).split(" "),
]);
/** Commands that run a text only behind CALL_OPTION. It is the option's value in npm, and can come later in pnpm. */
const CALL_RUNNERS = new Set(["npm", "npx", "pnpm", "pnpx"]);
const CALL_OPTION = /^-(?:(?=[a-z]*c)[a-z]+|-call|-shell-mode)(?:=|$)/;
/** What git and gh run other commands with. */
const PUBLISHER_RUNNERS = new Set("submodule rebase bisect codespace cs".split(" "));
const GIT_VALUE_OPTIONS = new Set(
  "-C -c --git-dir --work-tree --namespace --super-prefix --config-env --exec-path --attr-source".split(" "),
);
const GH_VALUE_OPTIONS = new Set(["-R", "--repo", "--hostname"]);
/** The verbs of `gh pr` that publish, and what each of them is called here. */
const REQUEST_VERBS = new Map([
  ["create", "pr"],
  ["new", "pr"],
  ["merge", "merge"],
]);
/** The shell's own words that start something other than a plain command, beside those in BEFORE_COMMAND. */
const DECLARATIONS = new Set(
  (
    "declare typeset export readonly local unset unsetenv case for select function coproc fi done esac"
  ).split(" "),
);
/** The words that start a statement of PowerShell's own. Codex leaves a line with one whole. */
const POWERSHELL_STATEMENTS = /^(?:break|continue|exit|param|return|throw|using)$/i;
const MOST_LEVELS = 5;

/** The name of the program that a word calls: without its folder and `.exe`. */
function calledName({ text }) {
  const name = text.slice(Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\")) + 1);
  return name.toLowerCase().replace(/\.exe$/, "");
}

/** Whether Codex takes a word for the name of a plain command. */
function isPlainName(word, isPowerShell) {
  const name = isPowerShell ? /^(?:\.{1,2}\\|[a-z]:\\)?[a-z][\w.\\-]*$/i : /^(?::|[a-z_./][\w./+-]*)$/i;
  return word.pieces === 0 && name.test(word.text) && !isBeforeCommand(word) && !DECLARATIONS.has(word.text);
}

/** Whether a word is nothing but the shell's own, or an assignment: the command's name is still to come. */
function isBeforeCommand({ text, quotedAt }) {
  const match = BEFORE_COMMAND.exec(text);
  return match !== null && match[0].length <= quotedAt;
}

/**
 * Whether Codex's readers of PowerShell take a word as it is. They leave a line whole for a list (`a,b`), a
 * variable (`@x`), a word that is quoted in part, an empty one, an option that is not one of letters with at most
 * a value behind `--name=`, and a word that PowerShell could take for a number and write in another way
 * (`018-layer`, `.5`).
 */
function isPlainInPowerShell({ text, quotedAt, pieces }) {
  if (pieces > 0) return pieces === 1 && quotedAt === 0 && text !== "";
  if (text[0] === "-") return /^-(?:\d+|-?[a-z][a-z-]*|-[a-z][a-z-]*=[^@,]+)$/i.test(text);
  return !/[@,]|^(?!(?:0|[1-9]\d*)$)\.?\d/.test(text);
}

/**
 * Reads a line once, from left to right, into its commands, each a list of words: `text` without quotes, and
 * `quotedAt`, where in it the first quote stood. A command in a substitution or a group is one of them, and so
 * are those in a heredoc's body when a shell reads it. `isPlain` is whether Codex splits the line. When in
 * doubt it is false. `ends` has the places of each `;` outside quotes and parentheses.
 */
function readCommands(line, isPowerShell, level = 0, isBody = false) {
  const commands = [];
  const ends = [];
  const frames = [];
  const heredocs = [];
  const escape = isPowerShell ? "`" : "\\";
  let isPlain = !(isPowerShell && /[‘’‚‛“”„–—―]/.test(line));
  let words = [];
  let word = null;
  // The current pipeline, up to `&&`, `;` or the end of the line: whether one of its commands reads a script.
  let pipeline = { readsScript: false };
  // What the scan stands in: a string ('"'), a PowerShell here-string ("here"), a heredoc's body ("body") or nothing.
  let quote = null;
  // What the next word is: a heredoc's delimiter ("heredoc"), a redirect's target ("target") or one of the command's.
  let redirect = null;
  let stripTabs = false;
  // Whether `&&`, `||` or `|` still waits for its command, or a line that goes on ("line") for its next word.
  let isOpen = false;

  function grow(text, isQuoted = false) {
    word ??= { text: "", quotedAt: Number.POSITIVE_INFINITY, pieces: 0 };
    if (isQuoted) word.quotedAt = Math.min(word.quotedAt, word.text.length);
    // From its first quote on, so that a word of one piece that starts with a quote is quoted as a whole.
    if (isQuoted || word.pieces > 0) word.pieces++;
    word.text += text;
  }
  function endWord() {
    if (word === null) return;
    // Behind `&&` or `||` they are commands like others for Codex, all but `using`.
    if (isPowerShell && words.length === 0 && POWERSHELL_STATEMENTS.test(word.text)) {
      if (!isOpen || /^using$/i.test(word.text)) isPlain = false;
    }
    isOpen = false;
    if (redirect === "heredoc") {
      heredocs.push({ delimiter: word.text, stripTabs, isText: word.quotedAt < Number.POSITIVE_INFINITY, pipeline });
    } else if (redirect === null) {
      if (words.length === 0 && !isPlainName(word, isPowerShell)) isPlain = false;
      if (isPowerShell && !isPlainInPowerShell(word)) isPlain = false;
      if (!isPowerShell && word.text[0] === "=" && word.quotedAt > 0) isPlain = false;
      if (word.text === "" && word.pieces > 1) isPlain = false;
      words.push(word);
    }
    redirect = null;
    word = null;
  }
  function endCommand() {
    endWord();
    redirect = null;
    if (words.length === 0) return false;
    commands.push(words);
    pipeline.readsScript ||= readsScript(words);
    words = [];
    return true;
  }
  function open(closer) {
    isPlain = false;
    frames.push({ closer, words, word, quote, pipeline });
    words = [];
    word = null;
    quote = null;
    redirect = null;
    pipeline = { readsScript: false };
  }
  function close(frame) {
    endCommand();
    ({ words, word, quote, pipeline } = frame);
  }

  if (isBody) {
    quote = "body";
    grow("", true);
  }
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    const next = line[i + 1];
    if (quote !== null) {
      if (c === '"' && (quote === '"' || (quote === "here" && line[i - 1] === "\n" && next === "@"))) {
        i += quote === '"' ? 1 : 2;
        quote = null;
      } else if (c === "$" && next === "(") {
        open(")");
        i += 2;
      } else if (c === "`" && !isPowerShell) {
        open("`");
        i++;
      } else if (c === escape && next !== undefined && (isPowerShell || '$`"\\\n'.includes(next))) {
        // The value of PowerShell's escapes is known to Codex, but for two that not every version has.
        if (!isPowerShell || "eu".includes(next)) isPlain = false;
        word.text += next === "\n" ? "" : next;
        i += 2;
      } else {
        if (c === "$" || (c === "\\" && next === '"')) isPlain = false;
        word.text += c;
        i++;
      }
    } else if (c === "'") {
      const isHere = isPowerShell && opensHereString(line, i);
      const closer = isHere ? "\n'@" : "'";
      let end = line.indexOf(closer, i + 1);
      // Two of them are one apostrophe in PowerShell.
      while (isPowerShell && !isHere && end !== -1 && line[end + 1] === "'") end = line.indexOf("'", end + 2);
      if (end === -1) isPlain = false;
      grow(line.slice(i + 1, end === -1 ? line.length : end), true);
      i = end === -1 ? line.length : end + closer.length;
    } else if (c === "$" && next === "'" && !isPowerShell) {
      isPlain = false;
      let end = i + 2;
      while (end < line.length && line[end] !== "'") end += line[end] === "\\" ? 2 : 1;
      const typed = line.slice(i + 2, end);
      grow(typed.replace(/\\(.)/gs, (_, mark) => ({ n: "\n", r: "\r", t: "\t" })[mark] ?? mark), true);
      i = end + 1;
    } else if (c === '"') {
      quote = isPowerShell && opensHereString(line, i) ? "here" : '"';
      grow("", true);
      i++;
    } else if (c === escape && next === "\n") {
      // The command goes on in the next line. Codex reads this between two words, but one of its readers of
      // PowerShell takes the end of the line for a word.
      // A line that is nothing else, below another command, makes the whole text one piece for it.
      if (word !== null || line[i - 1] === "\n") isPlain = false;
      const isInName =
        words.length === 0 ||
        (/^(?:git|gh)$/.test(words[0].text) && (words.length === 1 || (words.length === 2 && words[1].text === "pr")));
      if (isPowerShell && isInName) isPlain = false;
      isOpen = "line";
      i += 2;
    } else if (c === escape) {
      isPlain = false;
      if (next !== undefined) grow(next, true);
      i += 2;
    } else if (c === "\n") {
      // After `&&`, `||` or `|` the next line goes on with the chain, for Codex too.
      if (isPowerShell && isOpen === "line" && word === null) isPlain = false;
      endCommand();
      i++;
      pipeline = { readsScript: false };
      if (heredocs.length > 0) i = readBodies(i, heredocs.splice(0));
    } else if (isBlank(c) || c === "\x85") {
      // For Codex and for the shell, only a space and a tab always end a word.
      // One of Codex's readers of PowerShell keeps a line whole that has a tab straight behind a word.
      if (c > "\x7f" || c === "\v" || c === "\f" || (isPowerShell && c === "\t" && word !== null)) isPlain = false;
      endWord();
      i++;
    } else if (c === "&" && next === ">") {
      isPlain = false;
      endWord();
      redirect = "target";
      i += line[i + 2] === ">" ? 3 : 2;
    } else if (c === ";" || c === "|" || c === "&") {
      const isDouble = next === c;
      const isPipe = c === "|" && !isDouble;
      if (c === ";" && frames.length === 0) ends.push(i);
      // One of Codex's readers of PowerShell takes no operator from the line behind a backtick.
      if (isPowerShell && isOpen && word === null) isPlain = false;
      if (!endCommand() || (c === "&" ? !isDouble : c === "|" ? next === "&" : isDouble)) isPlain = false;
      isOpen = c !== ";";
      if (!isPipe) pipeline = { readsScript: false };
      i += isDouble || (isPipe && next === "&") ? 2 : 1;
    } else if (c === "$" && next === "(") {
      grow("");
      open(")");
      i += 2;
    } else if (c === "`" && frames.at(-1)?.closer !== "`") {
      grow("");
      open("`");
      i++;
    } else if (c === "=" && isPowerShell && words.length === 0 && word?.quotedAt > 0 && /^[$[]/.test(word.text)) {
      // `$out=git push`
      isPlain = false;
      endWord();
      i++;
    } else if (c === "$" && next === "{" && isPowerShell) {
      isPlain = false;
      const end = line.indexOf("}", i);
      grow(line.slice(i, end === -1 ? line.length : end + 1));
      i = end === -1 ? line.length : end + 1;
    } else if (c === "(") {
      // Behind a command's name, PowerShell takes what the parentheses give for a word.
      if (isPowerShell && words.length > 0) grow("");
      else endWord();
      open(")");
      i++;
    } else if (c === ")" || c === "`") {
      isPlain = false;
      if (frames.at(-1)?.closer === c) close(frames.pop());
      else endCommand();
      i++;
    } else if (
      (c === "{" || c === "}") &&
      (isPowerShell || (word === null && (c === "}" || next === undefined || next === "\n" || isBlank(next))))
    ) {
      isPlain = false;
      endCommand();
      i++;
    } else if (c === "<" && next === "#" && isPowerShell) {
      isPlain = false;
      const end = line.indexOf("#>", i + 2);
      i = end === -1 ? line.length : end + 2;
    } else if (c === "<" || c === ">") {
      isPlain = false;
      // A number straight before it is the stream that it redirects.
      if (word !== null && word.pieces === 0 && /^\d+$/.test(word.text)) word = null;
      endWord();
      const isHeredoc = c === "<" && next === "<";
      if (isHeredoc && line[i + 2] === "<") {
        // The shell reads this text, so it is one more word that a shell could run.
        i += 3;
      } else if (isHeredoc) {
        stripTabs = line[i + 2] === "-";
        redirect = "heredoc";
        i += stripTabs ? 3 : 2;
      } else {
        redirect = "target";
        do i++;
        while (i < line.length && "<>&|".includes(line[i]));
      }
    } else if (c === "#" && word === null) {
      // Codex reads a comment in PowerShell, but for one inside a chain and one that PowerShell acts on.
      if (!isPowerShell || isOpen || /^#requires/i.test(line.slice(i, i + 9))) isPlain = false;
      const newline = line.indexOf("\n", i);
      i = newline === -1 ? line.length : newline;
    } else {
      const isPlainMark = c > "\x7f" || /[\w./:@+%,=-]/.test(c) || (isPowerShell ? "\\*?~^" : "!").includes(c);
      if (!isPlainMark || (c === "=" && word !== null && word.pieces > 0)) isPlain = false;
      grow(c);
      i++;
    }
  }
  endCommand();
  if (quote !== null || isOpen) isPlain = false;
  while (frames.length > 0) close(frames.pop());
  endCommand();
  return { commands, isPlain, ends };

  /** Reads the bodies of the heredocs that the last line opened, and returns where the next command starts. */
  function readBodies(start, opened) {
    if (opened.some((heredoc) => heredoc.pipeline.readsScript)) return start;
    const frame = frames.at(-1);
    let from = start;
    for (const heredoc of opened) {
      const end = endOfBody(line, from, heredoc, frame?.closer);
      const body = line.slice(from, end);
      // Without quotes around the delimiter, the shell runs the substitutions in the body.
      if (!heredoc.isText && level < MOST_LEVELS) {
        for (const command of readCommands(body, isPowerShell, level + 1, true).commands) commands.push(command);
      }
      // In `bash -c "$(cat <<EOF ...)"` it is a part of the word that the shell is given.
      if (frame?.word) frame.word.text += body;
      from = end;
    }
    return from;
  }
}

/**
 * Where a heredoc's body ends: behind the line that is its delimiter, as in afterHeredocBodies, or before what
 * closes the substitution that it stands in. In `$(...)` bash takes `EOF)` for the last line too, and it looks
 * for the end of backquotes before it reads what is in them.
 */
function endOfBody(text, start, { delimiter, stripTabs }, closer) {
  let i = start;
  while (i < text.length) {
    const newline = text.indexOf("\n", i);
    const end = newline === -1 ? text.length : newline;
    while (stripTabs && text[i] === "\t") i++;
    const typed = text.slice(i, end);
    if (closer === "`" && typed.includes("`")) return i + typed.indexOf("`");
    if (typed.startsWith(delimiter)) {
      const rest = typed.slice(delimiter.length);
      if (rest === "" || rest === "\r") return Math.min(end + 1, text.length);
      if (closer === ")" && /^[ \t]*\)/.test(rest)) return i + delimiter.length;
    }
    i = end + 1;
  }
  return text.length;
}

/** Whether a command is a shell that takes its script from what it is given to read. */
function readsScript(words) {
  if (TEXT_COMMANDS.has(calledName(words[0])) || callsPublisher(words[0])) return false;
  const at = words.findIndex((word) => SCRIPT_SHELLS.has(calledName(word)));
  if (at === -1) return false;
  const shell = { name: calledName(words[at]), stdin: true };
  for (let k = at + 1; k < words.length && !shell.settled; k++) readShellWord(shell, words[k].text);
  return shell.stdin;
}

/** What a call of git or gh that starts at `at` publishes, or null, and the place of the word that decides it. */
function publishedBy(words, at) {
  let k = at + 1;
  // A variable there stands for options, and so does a substitution, which leaves a word without text.
  const skipOptions = (withValue) => {
    while (k < words.length && /^(?:$|[-$@])/.test(words[k].text)) k += withValue.has(words[k].text) ? 2 : 1;
  };
  if (calledName(words[at]) === "git") {
    skipOptions(GIT_VALUE_OPTIONS);
    return { kind: words[k]?.text === "push" ? "push" : null, end: k };
  }
  skipOptions(GH_VALUE_OPTIONS);
  if (words[k]?.text !== "pr") return { kind: null, end: k };
  k++;
  skipOptions(GH_VALUE_OPTIONS);
  return { kind: REQUEST_VERBS.get(words[k]?.text) ?? null, end: k };
}

const callsPublisher = (word) => /^(?:git|gh)$/.test(calledName(word));

/** What one command publishes, itself or through a command or text that it runs: a "push", a "pr", a "merge" or null. */
function publishedIn(typed, isPowerShell, level) {
  const first = typed.findIndex((word) => !isBeforeCommand(word) && word.text !== "time");
  if (first === -1) return null;
  const name = calledName(typed[first]);
  if (TEXT_COMMANDS.has(name)) return null;
  let runsText = TEXT_RUNNERS.has(name);
  let canCall = false;
  for (let k = first; k < typed.length; k++) {
    const word = typed[k];
    if (canCall && CALL_OPTION.test(word.text)) runsText = true;
    // Before its name is looked at: `git push host:a/git` ends as a path to git does.
    if (runsText && level < MOST_LEVELS && /\s/.test(word.text)) {
      // Without the name of the option that it is the value of (`--command=git push`).
      const { kind } = published(word.text.replace(/^--?[\w-]+=/, ""), isPowerShell, level + 1);
      if (kind !== null) return kind;
    }
    if (callsPublisher(word)) {
      const { kind, end } = publishedBy(typed, k);
      if (kind !== null) return kind;
      if (PUBLISHER_RUNNERS.has(typed[end]?.text)) runsText = true;
      // The words after its verb are its own.
      else if (k === first) return null;
      // What it took for options is not looked at again.
      k = end - 1;
    } else if (TEXT_RUNNERS.has(calledName(word))) {
      runsText = true;
    } else if (CALL_RUNNERS.has(calledName(word))) {
      canCall = true;
    }
  }
  return null;
}

/** Whether a command starts as `push-consent.rules` has it. A full path to the program counts, but not on Windows. */
function startsAsRuled(words, isPowerShell) {
  const [{ text, quotedAt }, second, third] = words;
  if (quotedAt < Number.POSITIVE_INFINITY) return false;
  const name = text.startsWith("/") && !isPowerShell ? text.slice(text.lastIndexOf("/") + 1) : text;
  return (
    (name === "git" && second?.text === "push") ||
    (name === "gh" && second?.text === "pr" && (third?.text === "create" || third?.text === "merge"))
  );
}

/**
 * What a line with PowerShell's `Start-Process` could publish. The arguments of the program that it starts can be
 * one text, a list or a list in parentheses, so the names are looked for in all that follows, up to a `;`. With a
 * variable or a splat (`$list`, `@list`) there, they can stand anywhere before it too.
 */
function publishedByStart(line, { commands, ends }) {
  const starts = (words) =>
    calledName(words[0]) === "start" || words.some((word) => /^(?:start-process|saps)$/.test(calledName(word)));
  if (!commands.some(starts)) return null;
  const seen = new Set();
  let from = 0;
  for (const end of [...ends, line.length]) {
    const part = line.slice(from, end).toLowerCase();
    from = end;
    for (const name of part.match(/[a-z]+/g) ?? []) seen.add(name);
    const at = part.search(/\b(?:start-process|saps|start)\b/);
    if (at === -1) continue;
    const typed = part.slice(at);
    const names = /\$|@\w/.test(typed) ? seen : new Set(typed.match(/[a-z]+/g));
    if (names.has("git") && names.has("push")) return "push";
    if (!names.has("gh") || !names.has("pr")) continue;
    for (const [verb, kind] of REQUEST_VERBS) if (names.has(verb)) return kind;
  }
  return null;
}

/** What a line publishes, or null, and whether Codex asks about it. The question shows the whole line. */
function published(line, isPowerShell, level = 0) {
  const read = readCommands(line, isPowerShell, level);
  const { commands, isPlain } = read;
  let kind = isPowerShell ? publishedByStart(line, read) : null;
  for (const words of commands) kind ??= publishedIn(words, isPowerShell, level);
  return { kind, isAsked: isPlain && commands.some((words) => startsAsRuled(words, isPowerShell)) };
}

/** What a line publishes without a question from Codex: a "push", a pull request ("pr"), its "merge", or null. */
function unaskedPush(command, isPowerShell = false) {
  const { kind, isAsked } = published(isPowerShell ? command.replaceAll("\r\n", "\n") : command, isPowerShell);
  return isAsked ? null : kind;
}
// <<< push-consent

/**
 * What the agent is told about a command that reads a secret file, or a folder of them, and about one that
 * publishes without a question.
 */
const REFUSALS = {
  file: "BLOCKED: Bash command references a sensitive file pattern. Access sensitive files manually outside Codex.",
  dir: "BLOCKED: Bash command accesses a sensitive directory. Access sensitive directories manually outside Codex.",
  push: refusedPush("git push", "git push origin 'my-branch'"),
  pr: refusedPush("gh pr create", "gh pr create --title 'My title' --body-file <file>"),
  merge: refusedPush("gh pr merge", "gh pr merge 5 --merge"),
};

function refusedPush(name, example) {
  // The PowerShell that comes with Windows has no `&&`.
  const then = process.platform === "win32" ? ";" : " &&";
  return (
    `BLOCKED: Codex asks your user before \`${name}\`, but it does not see the one in this command, so nobody ` +
    `would be asked. Send it as a command of its own that starts with \`${name}\`, such as \`${example}\`, or from ` +
    `another folder \`cd 'folder'${then} ${example}\`. Leave out redirects (you see errors and the exit code anyway), ` +
    "variables, `$(...)`, `VAR=value` in front, options before the verb, backslashes, empty arguments and any " +
    "program around it. Put names that have special characters or start with a digit in single quotes, and text " +
    "with an apostrophe in double quotes. Codex then asks. If it cannot be written that way, do not go around this: ask your user to " +
    `run it. If your command only mentions \`${name}\`, send none: put that text in a file and use the file.`
  );
}

function block(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

let data = "";
const STDIN_TIMEOUT = setTimeout(() => {
  block("protect-sensitive-bash: timed out reading input, blocking (an unread command cannot be scanned)");
}, 4000);

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  data += chunk;
  if (data.length > MAX_INPUT) {
    clearTimeout(STDIN_TIMEOUT);
    block("protect-sensitive-bash: input too large, blocking (an oversized command cannot be scanned)");
  }
});

process.stdin.on("end", () => {
  clearTimeout(STDIN_TIMEOUT);
  let command;
  try {
    const input = JSON.parse(data);
    command = input.tool_input?.command;
  } catch (err) {
    block(
      `protect-sensitive-bash: failed to parse input (${err instanceof Error ? err.message : String(err)}), blocking (an unparsed command cannot be scanned)`,
    );
  }
  if (!command || typeof command !== "string") process.exit(0);
  const secret = secretCommand(command);
  if (secret) block(REFUSALS[secret]);
  const unasked = unaskedPush(command, process.platform === "win32");
  if (unasked) block(REFUSALS[unasked]);
  process.exit(0);
});
