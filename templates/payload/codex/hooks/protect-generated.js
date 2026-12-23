#!/usr/bin/env bun
/**
 * PreToolUse hook: block edits to generated files listed in
 * .agents/generated.manifest.json.
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MAX_INPUT = 1024 * 1024;
const MANIFEST = ".agents/generated.manifest.json";

function block(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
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

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    for (const { path: filePath } of guardEdits(edits)) {
      const absolute = path.resolve(root, filePath);
      const rel = path.relative(root, absolute).replace(/\\/g, "/");
      const entry = (manifest.files ?? []).find((file) => file.path === rel);

      if (entry) {
        block(
          `BLOCKED: ${rel} is generated from ${entry.source}. Edit the neutral source and run the agents:generate package script instead of editing the output.`,
        );
      }
    }
  } catch (err) {
    block(
      err instanceof SyntaxError
        ? "protect-generated: failed to parse input"
        : `protect-generated: unexpected error (${err.message})`,
    );
  }
  process.exit(0);
});
