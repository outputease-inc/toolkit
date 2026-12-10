#!/usr/bin/env node
/**
 * Stop hook: run co-located bun tests for every TS file touched this turn.
 *
 * Reads this session's ledger, .claude/.last-edits/<session_id>.txt (newline-delimited
 * paths written by record-edits.js), and for each .ts/.tsx file finds a sibling
 * *.test.ts(x) (or, if the edited file IS a test file, runs it directly).
 * Failures are reported via additionalContext so Claude sees them.
 *
 * Each test runs the way its owning package's `test` script runs it (packageTestRun):
 * from the nearest package.json's directory, with the script's leading NAME=value
 * assignments, so apps/web's `SKIP_ENV_VALIDATION=1 bun test src` holds here too.
 *
 * Deletes this session's ledger at the end of every normal run. batch-typecheck.js
 * reads the same ledger and does not delete it. Claude Code starts matching Stop hooks
 * in parallel, so a run with no tests to wait for can delete the ledger before
 * batch-typecheck reads it (recorded, not fixed: 2026-09-23 verify-hook design).
 *
 * On stop_hook_active (re-invocation), exits silently without touching
 * the ledger to avoid loops.
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MAX_INPUT = 1024 * 1024; // 1 MB: a Stop payload carries the whole final reply (last_assistant_message)
const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const EDITS_DIR = path.join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), ".claude", ".last-edits");
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const TS_EXTENSIONS = new Set([".ts", ".tsx"]);

// One ledger per payload session_id (a subagent's tool calls carry its parent's id). An
// id that fails SESSION_ID_RE is never turned into a path; it falls back to default.txt.
// Must stay identical in record-edits.js, reset-edits.js and batch-typecheck.js (twin
// test in batch-hooks.test.ts).
function editsPath(sessionId) {
  const id = typeof sessionId === "string" && SESSION_ID_RE.test(sessionId) ? sessionId : "default";
  return path.join(EDITS_DIR, `${id}.txt`);
}

// Run a test the way its owning package's `test` script runs it: from the nearest
// package.json's directory at or below projectDir, with the script's leading NAME=value
// assignments added to the environment. Only those are taken, and only when a command
// word follows them, which is when a shell exports them. Flags and path filters are never
// replayed (a filter such as `src` would widen the run to the whole suite), and a value
// the shell would expand or split ($, backquote, backslash, ~, an operator) ends the
// prefix. A file outside projectDir, or with no package.json above it, runs from
// projectDir with no extra env. Containment is judged on real paths, so a symlinked
// checkout still resolves its packages. NODE_ENV defaults to "test", the value `bun test`
// sets when none is inherited: env.ts ignores SKIP_ENV_VALIDATION under "production", so
// an inherited value would bring back the failure this exists to prevent.
// Must stay identical in .claude/hooks/batch-test.js and .codex/hooks/batch-verify.js
// (twin test in batch-hooks.test.ts).
function packageTestRun(testFile, projectDir) {
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return p;
    }
  };
  const base = path.resolve(projectDir);
  const root = real(base);
  const run = { cwd: root, env: { ...process.env, NODE_ENV: "test" } };
  let dir = real(path.dirname(path.resolve(base, testFile)));
  const fromRoot = path.relative(root, dir);
  if (fromRoot === ".." || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
    return run;
  }
  for (;;) {
    const manifest = path.join(dir, "package.json");
    if (fs.existsSync(manifest)) {
      run.cwd = dir;
      try {
        const text = fs.readFileSync(manifest, "utf8").replace(/^\uFEFF/, "");
        const script = JSON.parse(text)?.scripts?.test;
        let rest = typeof script === "string" ? script.trimStart() : "";
        const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=('[^']*'|"[^"$`\\]*"|[^\s'"$`\\;&|<>()~]*)(?:[ \t]+|$)/;
        const prefix = {};
        for (let m = assignment.exec(rest); m; m = assignment.exec(rest)) {
          prefix[m[1]] = /^['"]/.test(m[2]) ? m[2].slice(1, -1) : m[2];
          rest = rest.slice(m[0].length);
        }
        if (/^[^\s#;&|<>()]/.test(rest)) Object.assign(run.env, prefix);
      } catch {
        // Unreadable manifest: the package directory, no extra env.
      }
      return run;
    }
    const parent = path.dirname(dir);
    if (path.relative(root, dir) === "" || parent === dir) return run;
    dir = parent;
  }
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

function removeLedger(ledger) {
  try {
    if (fs.existsSync(ledger)) fs.unlinkSync(ledger);
  } catch {
    // Best-effort.
  }
}

process.stdin.on("end", () => {
  clearTimeout(STDIN_TIMEOUT);

  let input = {};
  try {
    if (data) input = JSON.parse(data);
  } catch {
    // Treat parse failures as empty input; never block.
  }

  if (input.stop_hook_active) {
    // Re-invocation: do not consume or delete the ledger.
    process.exit(0);
  }

  const ledger = editsPath(input.session_id);
  if (!fs.existsSync(ledger)) process.exit(0);

  const testFiles = new Set();
  try {
    const raw = fs.readFileSync(ledger, "utf8");
    for (const line of raw.split("\n")) {
      const normalized = line.replace(/\\/g, "/").trim();
      if (!normalized) continue;
      const lastDot = normalized.lastIndexOf(".");
      if (lastDot === -1) continue;
      const ext = normalized.substring(lastDot).toLowerCase();
      if (!TS_EXTENSIONS.has(ext)) continue;
      const stem = normalized.substring(0, lastDot);
      if (stem.endsWith(".test")) {
        testFiles.add(normalized);
        continue;
      }
      for (const candidate of [`${stem}.test.ts`, `${stem}.test.tsx`]) {
        if (fs.existsSync(candidate)) {
          testFiles.add(candidate);
          break;
        }
      }
    }
  } catch {
    // Read failure → no work, still clean up below.
  }

  const errors = [];
  // Bound total wall-clock under the Stop-hook harness timeout (settings.json)
  // even with many touched test files: shrink the per-test timeout to the
  // remaining budget instead of letting N*30s exceed it.
  const BUDGET_MS = 80000;
  const startedAt = Date.now();
  let skipped = 0;
  for (const testFile of testFiles) {
    const remaining = BUDGET_MS - (Date.now() - startedAt);
    if (remaining < 3000) {
      skipped += 1;
      continue;
    }
    // The cwd moves to the package, so the file goes by its absolute path (as recorded:
    // record-edits writes absolute paths, and Windows keeps the form it always had).
    const { cwd, env } = packageTestRun(testFile, PROJECT_DIR);
    const target = path.isAbsolute(testFile) ? testFile : path.resolve(PROJECT_DIR, testFile);
    try {
      execFileSync("bunx", ["bun", "test", target], {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: Math.min(30000, remaining),
      });
    } catch (err) {
      const stdout = err.stdout ? err.stdout.toString() : "";
      const stderr = err.stderr ? err.stderr.toString() : "";
      const combined = (stdout + stderr).trim();
      if (combined) errors.push(`[${testFile}]\n${combined}`);
    }
  }

  if (skipped > 0) {
    errors.push(
      `[batched tests] time budget reached — ${skipped} test file(s) not run this turn; run \`bun run test\` to cover them.`,
    );
  }

  if (errors.length > 0) {
    const joined = errors.join("\n\n").substring(0, 4000);
    const output = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "Stop",
        additionalContext: `[Batched tests] Test failures:\n${joined}`,
      },
    });
    process.stdout.write(output);
  }

  removeLedger(ledger);
  process.exit(0);
});
