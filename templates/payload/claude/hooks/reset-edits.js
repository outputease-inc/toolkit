#!/usr/bin/env node
/**
 * SessionStart + UserPromptSubmit hook: reset this session's batched-verify ledger at
 * the START of each turn.
 *
 * record-edits.js (PostToolUse) appends to .claude/.last-edits/<session_id>.txt and the
 * Stop hooks (batch-typecheck/batch-test) consume it — batch-test deletes it at the
 * very end. If a Stop hook is killed mid-run (timeout) the ledger survives and the next
 * turn re-runs typecheck/test on stale files, growing unbounded. Clearing it here makes
 * every turn start from a clean slate regardless of how the prior Stop hook exited.
 *
 * Only this session's ledger is cleared: another session's prompt must not drop edits
 * that session's Stop hooks have yet to test. By event:
 *   UserPromptSubmit              -> delete this session's ledger;
 *   SessionStart resume, compact  -> keep it: an automatic compaction can land
 *                                    mid-turn, before that turn's Stop runs;
 *   any other SessionStart        -> delete it (startup, clear, fork, other, none).
 * Then it deletes other sessions' ledgers not modified in 7 days, and the legacy
 * single-file ledger .claude/.last-edits.json, whatever the event.
 *
 * editsPath() must stay identical in record-edits.js, batch-typecheck.js and
 * batch-test.js (twin test in batch-hooks.test.ts). Writes nothing to stdout:
 * SessionStart stdout is injected into the model's context. Best-effort; exits 0 on
 * every path.
 */

const fs = require("node:fs");
const path = require("node:path");

const MAX_INPUT = 1024 * 1024; // 1 MB, like the other ledger hooks
const EDITS_DIR = path.join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), ".claude", ".last-edits");
const LEGACY_LEDGER = path.join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), ".claude", ".last-edits.json");
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const KEEP_SOURCES = new Set(["resume", "compact"]);
const STALE_MS = 7 * 24 * 60 * 60 * 1000;

// One ledger per payload session_id (a subagent's tool calls carry its parent's id). An
// id that fails SESSION_ID_RE is never turned into a path; it falls back to default.txt.
// Must stay identical in record-edits.js, batch-typecheck.js and batch-test.js (twin
// test in batch-hooks.test.ts).
function editsPath(sessionId) {
  const id = typeof sessionId === "string" && SESSION_ID_RE.test(sessionId) ? sessionId : "default";
  return path.join(EDITS_DIR, `${id}.txt`);
}

let data = "";
let finished = false;
// finish() is a hoisted function declaration, so the timer can name it here.
const STDIN_TIMEOUT = setTimeout(finish, 4000);

function finish() {
  if (finished) return;
  finished = true;
  clearTimeout(STDIN_TIMEOUT);

  let input = null;
  try {
    const parsed = data ? JSON.parse(data) : {};
    if (parsed && typeof parsed === "object") input = parsed;
  } catch {
    // Cut short (a prompt over MAX_INPUT, or the timer) or malformed: read the fields
    // from the raw text below, so a long pasted prompt still clears its own ledger.
  }
  if (!input) {
    // A JSON string escapes its quotes, so only a real key can match `"name": "value"`.
    const field = (name) => data.match(new RegExp(`"${name}"\\s*:\\s*"([^"\\\\]*)"`))?.[1];
    input = {
      session_id: field("session_id"),
      hook_event_name: field("hook_event_name"),
      source: field("source"),
    };
  }

  const own = editsPath(input.session_id);
  const keep = input.hook_event_name === "SessionStart" && KEEP_SOURCES.has(input.source);
  if (!keep) {
    try {
      fs.rmSync(own, { force: true });
    } catch {
      // Best-effort.
    }
  }

  try {
    const cutoff = Date.now() - STALE_MS;
    for (const name of fs.readdirSync(EDITS_DIR)) {
      const file = path.join(EDITS_DIR, name);
      if (file === own || !name.endsWith(".txt")) continue;
      try {
        if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
      } catch {
        // Best-effort, per file.
      }
    }
  } catch {
    // No ledger folder yet (or not a folder).
  }

  try {
    fs.rmSync(LEGACY_LEDGER, { force: true });
  } catch {
    // Best-effort.
  }
  process.exit(0);
}

process.stdin.on("error", finish);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  data += chunk;
  if (data.length > MAX_INPUT) finish();
});
process.stdin.on("end", finish);
