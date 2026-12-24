#!/usr/bin/env bun
/**
 * PreToolUse hook: block reads and edits of files that hold secrets, and edits of lock files.
 *
 * It goes by the name and the folders alone: env files (.env, .envrc and .dev.vars), cloud credentials
 * and state (Google Cloud's keys and the value files Terraform loads by itself among them), private keys,
 * vault files, and the folders that hold secrets. A template such as .env.example stays open. A path
 * counts for the file that it leads to as well, through any link on the way.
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

    // As resolved, as written, and then what each leads to, with the path that does.
    const linked = edits.map((edit) => ({ path: realFile(edit.path), from: edit.raw }));
    for (const { path: filePath, from } of [...guardEdits(edits), ...linked]) {
      const kind = secretFileKind(filePath);
      if (kind === null || (kind === "lock" && isReadTool)) continue;
      const refusal = REFUSALS[kind](filePath.split(/[\\/]/).pop());
      block(from ? `${refusal} (${from} leads to ${filePath})` : refusal);
    }
  } catch (err) {
    block(
      err instanceof SyntaxError
        ? "protect-sensitive: failed to parse input"
        : `protect-sensitive: unexpected error (${err.message})`,
    );
  }
  process.exit(0);
});
