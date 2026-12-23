#!/usr/bin/env node
/**
 * PostToolUse hook: append edited file path to this session's ledger,
 * .claude/.last-edits/<session_id>.txt, so the batched Stop hooks can run
 * typecheck/test on the union of touched files at turn-end (instead of cascading
 * on every edit).
 *
 * Per-session ledger: one file per payload session_id (a subagent's tool calls carry
 * its parent's id, so its edits land in the parent's ledger). A shared file let one
 * session's Stop run, then delete, another session's edits, and let any session's next
 * prompt clear them (2026-10-26 design).
 *
 * Storage: newline-delimited absolute paths. Appends are safe here because a
 * session's hooks are effectively serialized and each append is one short line
 * (this is a regular file, not a POSIX pipe, so PIPE_BUF does not apply — and
 * the documented primary platform is Windows).
 *
 * Exits 0 on every code path; this hook is best-effort and must not block.
 */

const fs = require("node:fs");
const path = require("node:path");

const MAX_INPUT = 1024 * 1024; // 1 MB: a whole-file Write exceeds 10 KB on the wire
const EDITS_DIR = path.join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), ".claude", ".last-edits");
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// One ledger per payload session_id (a subagent's tool calls carry its parent's id). An
// id that fails SESSION_ID_RE is never turned into a path; it falls back to default.txt.
// Must stay identical in reset-edits.js, batch-typecheck.js and batch-test.js (twin
// test in batch-hooks.test.ts).
function editsPath(sessionId) {
  const id = typeof sessionId === "string" && SESSION_ID_RE.test(sessionId) ? sessionId : "default";
  return path.join(EDITS_DIR, `${id}.txt`);
}

let data = "";
const STDIN_TIMEOUT = setTimeout(() => process.exit(0), 4000);

process.stdin.on("error", () => process.exit(0));
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  data += chunk;
  if (data.length > MAX_INPUT) {
    clearTimeout(STDIN_TIMEOUT);
    process.exit(0);
  }
});

process.stdin.on("end", () => {
  clearTimeout(STDIN_TIMEOUT);
  try {
    const input = JSON.parse(data);
    const filePath = input.tool_input?.file_path;
    if (!filePath || typeof filePath !== "string") process.exit(0);
    fs.mkdirSync(EDITS_DIR, { recursive: true });
    // `outputease update` ships hooks but not .gitignore, so the folder ignores itself:
    // a project whose .gitignore predates it never sees the ledgers as untracked.
    const selfIgnore = path.join(EDITS_DIR, ".gitignore");
    if (!fs.existsSync(selfIgnore)) fs.writeFileSync(selfIgnore, "*\n");
    fs.appendFileSync(editsPath(input.session_id), `${filePath}\n`);
  } catch {
    // Best-effort; never block on errors.
  }
  process.exit(0);
});
