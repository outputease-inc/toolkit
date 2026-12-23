#!/usr/bin/env bun
/**
 * PreToolUse hook: block reads and edits of sensitive files.
 *
 * Exit 0 allows the operation. Exit 2 blocks with stderr so Codex surfaces the
 * safety failure without relying on warn-only hook context delivery.
 */

const MAX_INPUT = 1024 * 1024;

function block(message) {
  process.stderr.write(`${message}\n`);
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

let data = "";
const timeout = setTimeout(() => block("protect-sensitive: timed out reading input"), 4000);

process.stdin.on("data", (chunk) => {
  data += chunk;
  if (data.length > MAX_INPUT) block("protect-sensitive: input too large");
});

process.stdin.on("end", () => {
  clearTimeout(timeout);
  try {
    const input = JSON.parse(data);
    const edits = toolEdits(input);
    if (edits.length === 0) process.exit(0);
    const unchecked = edits.find((edit) => edit.blocked);
    if (unchecked) block(unchecked.blocked);
    const toolName = input.tool_name ?? input.toolName ?? input.tool;
    const isReadTool = typeof toolName === "string" && toolName.toLowerCase() === "read";

    for (const { path: filePath } of guardEdits(edits)) {
      const normalized = filePath.replace(/\\/g, "/");
      const fileName = normalized.split("/").pop() ?? "";

      if (/^\.env([._-]|$)/i.test(fileName) && !/\.(example|sample|template)$/i.test(fileName)) {
        block(`BLOCKED: Cannot access ${fileName} because environment files contain secrets. Inspect or edit secret values manually outside Codex.`);
      }

      if (
        /^(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lock|bun\.lockb|Pipfile\.lock|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/.test(
          fileName,
        )
      ) {
        if (!isReadTool) {
          block(`BLOCKED: Cannot edit ${fileName}; run the package manager instead.`);
        }
      }

      if (
        /\.(tfstate|tfstate\.backup|crt|cer)(\.(bak|backup|old|orig|save|tmp|swp|\d+))?$/i.test(fileName) ||
        /\/\.(aws|gcp|azure|docker|kube)\//i.test(normalized)
      ) {
        block(`BLOCKED: Cannot access ${fileName}; it may contain cloud credentials or infrastructure state. Inspect or edit it manually outside Codex.`);
      }

      if (
        /\.(pem|key|pfx|p12|secret|token|keystore|jks|gpg|asc)(\.(bak|backup|old|orig|save|tmp|swp|\d+))?$/i.test(fileName) ||
        /^(credentials\.json|\.npmrc|\.pypirc|\.htpasswd|\.netrc|id_rsa|id_ed25519|id_dsa|id_ecdsa|authorized_keys|known_hosts)(\.(bak|backup|old|orig|save|tmp|swp|\d+))?$/i.test(
          fileName,
        )
      ) {
        block(`BLOCKED: Cannot access ${fileName}; it may contain secrets or credentials. Inspect or edit it manually outside Codex.`);
      }

      if (/^secrets\.(yaml|yml|json)$/i.test(fileName) || /^vault\.(json|yaml|yml)$/i.test(fileName)) {
        block(`BLOCKED: Cannot access ${fileName}; it may contain secrets. Inspect or edit it manually outside Codex.`);
      }

      if (/\/\.(ssh|credentials)\//i.test(normalized) || /\/secrets\//i.test(normalized)) {
        block("BLOCKED: Cannot access files in sensitive directories. Inspect or edit them manually outside Codex.");
      }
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
