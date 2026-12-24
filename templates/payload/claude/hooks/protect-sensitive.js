#!/usr/bin/env node
/**
 * PreToolUse hook: the guard for the tools that read, search or edit files.
 *
 * Secret files: no read and no edit of a file that holds secrets, nor of a lock file. This goes by
 * the name and the folders alone: env files (.env, .envrc and .dev.vars), cloud credentials and state
 * (Google Cloud's keys and the value files Terraform loads by itself among them), private keys, vault
 * files, and the folders that hold secrets. A template such as .env.example stays open. A search is
 * judged by the path it looks in and by the globs that pick its files.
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
 * A project without one has nothing to guard here.
 *
 * Exit codes:
 *   0 = allow the operation
 *   2 = block the operation (a refusal, timeout, or unexpected error)
 */

const fs = require("node:fs");
const path = require("node:path");

const MANIFEST = ".agents/generated.manifest.json";
const MAX_INPUT = 1 * 1024 * 1024; // 1 MB

// >>> secret-files: kept the same in the guards for Claude Code, Codex and OpenCode
/**
 * The kind of secret that `filePath` names, or null for any other file. It goes by the file's name
 * and its folders alone and opens nothing. "lock" comes last, so it means that nothing else is wrong
 * with the path: a guard that lets a lock file be read still refuses one in a folder of secrets.
 * `isWhole` is false for a name that may go on, such as the start of `secrets*.ts`.
 */
function secretFileKind(filePath, isWhole = true) {
  const normalized = filePath.replace(/\\/g, "/");
  const wholeName = normalized.split("/").pop() ?? "";
  // A copy that an editor or a person leaves counts as the file that it copies: `vault.json.bak`, `id_rsa~`.
  const fileName = wholeName.replace(/(~|\.(bak|backup|old|orig|save))$/i, "");
  // A folder of secrets counts without a slash after its name too: `.ssh` is that folder.
  const folders = isWhole ? `${normalized}/` : normalized;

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

  // Secrets and vault configuration
  if (/^secrets\.(yaml|yml|json)$/i.test(fileName) || /^vault\.(json|yaml|yml)$/i.test(fileName)) return "vault";

  // Folders that hold secrets
  if (/(^|\/)\.(ssh|credentials)\//i.test(folders) || /(^|\/)secrets\//i.test(folders)) return "dir";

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
 * with many lists, keeps those that are left.
 */
function bracedNames(word) {
  // The braces of a `${NAME}` are no list.
  const list = /(?<!\$)\{([^{}]*)\}/;
  const names = [word];
  let i = 0;
  while (i < names.length && names.length < 50 && word.length < 500) {
    const name = names[i];
    const parts = list.exec(name)?.[1].split(",");
    if (parts === undefined) i++;
    else names.splice(i, 1, ...parts.map((part) => name.replace(list, () => part)));
  }
  return names;
}

/**
 * Whether every file that the glob `path` can pick is a template, as with `<dotenv>*.example`. What
 * stands before its first `*` is then no secret's name. A folder of secrets still counts.
 */
function picksTemplates(path) {
  return bracedNames(path).every((name) => /\.(example|sample|template)$/i.test(name));
}

/**
 * The kind of secret that an operand of a read verb or of tar names, or null. It is read as
 * searchedKind reads a word, but strictly, by the files that the shell can make of it: a glob stands
 * for a character where the name goes on after it, so `*<dotenv>` is another file, and what is before
 * it only starts a name. A host in front of a remote path is dropped.
 */
function operandKind(word) {
  const named = word.replace(/\$\{[^{}]*\}/g, "$$").replace(/^[^/\\:]*:/, "");
  for (const path of [named.replace(/\\/g, ""), named.replace(/\\/g, "/")]) {
    const start = path.split(/[*?[{]/, 1)[0];
    const ended = path.replace(/(?<![*?])[*?]+$/, "");
    const kind =
      secretFileKind(ended.replace(/[*?]/g, "x"), ended === path) ??
      (start === path || picksTemplates(path) ? null : secretFileKind(start, false));
    if (kind !== null && kind !== "lock") return kind;
  }
  return null;
}

/**
 * The kind of secret that a searched word names, or null. A search reads folders too, so `~/.ssh`
 * counts as `~/.ssh/`. The word is read as bash does, without its backslashes, and as Windows
 * does, with each a separator. A glob is read without its `*` and `?` and up to its first special
 * character, and each part of a brace list alone, so `<dotenv>*` and `{a,<dotenv>}` name the file,
 * while `<dotenv>.example*` and `<dotenv>*.example` stay templates. The braces of a `${NAME}` are no
 * list. A lock file holds no secret, so it may be searched.
 */
function searchedKind(word) {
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
    if (plain.includes("{")) for (const part of plain.split(/[{},]/)) names.set(part, false);
    names.set(plain, true);
  }
  for (const [name, isWhole] of names) {
    const kind = secretFileKind(name, isWhole);
    if (kind !== null && kind !== "lock") return kind;
  }
  // A folder that a brace list names, such as `{.ssh,.aws}`.
  const listed = named.includes("{") ? bracedNames(named).map(operandKind) : [];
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

/** Why `filePath` may not be edited, or null. A manifest that cannot be read lists nothing. */
function generatedFileReason(filePath) {
  const absolute = path.resolve(filePath);
  const repoRoot = manifestRoot(absolute);
  if (!repoRoot) return null;
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, MANIFEST), "utf-8"));
  } catch {
    return null;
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

/**
 * What a call names: the file that it reads or edits, or the path and the globs of a search. A glob picks
 * below the path, so the two count together too: `~/.config` with `gcloud/**`. Without a path that is the
 * session's folder. A path that leads to another file comes with that one, and `from` is then the path as
 * typed.
 */
function namedBy({ tool_name: tool, tool_input: input, cwd }) {
  const { file_path, notebook_path, path: searched, glob } = input ?? {};
  const isSearch = tool === "Grep";
  const named = [];
  const addPath = (typed) => {
    const real = realFile(path.resolve(typeof cwd === "string" ? cwd : "", typed));
    named.push({ name: typed });
    if (real !== typed) named.push({ name: real, from: typed });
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
