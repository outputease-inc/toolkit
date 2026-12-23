#!/usr/bin/env node
/**
 * Stop hook: run scoped typecheck on every package touched this turn.
 *
 * Reads this session's ledger, .claude/.last-edits/<session_id>.txt (newline-delimited
 * paths written by record-edits.js), resolves each edited file to the checkout that holds it
 * (a linked worktree's own copy when the edit was made there) and its workspace package, and
 * runs `turbo run typecheck --filter=./<pkg>` once per unique pair, from that checkout. Errors are
 * reported via additionalContext so Claude can see them and respond.
 *
 * Routed through turbo, not through bare `tsc`, so this hook and `/dev-check`
 * (which runs `bun run typecheck` == `turbo run typecheck`) share one cache
 * instead of paying the same work twice (spec 010, finding B3). The cache IS
 * the artifact linking them: whichever runs first pays, the other replays.
 * Measured on apps/web, 2026-07-27 — 7.73 s bare tsc, 0.15 s on a turbo cache
 * hit, 7.76 s on a miss. `typecheck` declares `dependsOn: ["^build"]`, which
 * resolves to no additional task for a workspace app, so a miss costs what the
 * bare invocation cost and never triggers a build chain inside a Stop hook.
 *
 * Does NOT delete the ledger — batch-test.js deletes it after its test pass. Claude Code
 * starts matching Stop hooks in parallel, not in array order, so a batch-test run with
 * no tests to wait for can delete it before this hook reads it (recorded, not fixed:
 * 2026-09-23 verify-hook design).
 *
 * On stop_hook_active (re-invocation), exits silently to avoid loops.
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MAX_INPUT = 1024 * 1024; // 1 MB: a Stop payload carries the whole final reply (last_assistant_message)
const EDITS_DIR = path.join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), ".claude", ".last-edits");
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const TS_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);

// One ledger per payload session_id (a subagent's tool calls carry its parent's id). An
// id that fails SESSION_ID_RE is never turned into a path; it falls back to default.txt.
// Must stay identical in record-edits.js, reset-edits.js and batch-test.js (twin test
// in batch-hooks.test.ts).
function editsPath(sessionId) {
  const id = typeof sessionId === "string" && SESSION_ID_RE.test(sessionId) ? sessionId : "default";
  return path.join(EDITS_DIR, `${id}.txt`);
}

// The checkout and package that own an edited file: the nearest directory D with a
// tsconfig.json whose parent is named packages or apps. root is the checkout holding D,
// so an edit made in a linked worktree typechecks that worktree's copy, not the launch
// root's. Null when no such directory exists above the file.
function owningPackage(filePath) {
  let dir = path.dirname(path.resolve(filePath));
  for (;;) {
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    const group = path.basename(parent);
    if ((group === "packages" || group === "apps") && fs.existsSync(path.join(dir, "tsconfig.json"))) {
      return { root: path.dirname(parent), pkg: `${group}/${path.basename(dir)}` };
    }
    dir = parent;
  }
}

function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function readLine(file, prefix) {
  try {
    const line = fs.readFileSync(file, "utf8").split("\n").find((l) => l.startsWith(prefix));
    return line ? line.slice(prefix.length).trim() : null;
  } catch {
    return null;
  }
}

// The shared git directory of a checkout, from its .git entry: the directory itself for
// a main checkout, or the commondir of the gitdir a linked worktree's .git file names.
function commonGitDir(root) {
  const dotGit = path.join(root, ".git");
  let stat;
  try {
    stat = fs.statSync(dotGit);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return real(dotGit);
  const gitdir = readLine(dotGit, "gitdir:");
  const resolved = gitdir && real(path.resolve(root, gitdir));
  if (!resolved) return null;
  const common = readLine(path.join(resolved, "commondir"), "");
  return common ? real(path.resolve(resolved, common)) : resolved;
}

// turbo runs with cwd set to the owning root, which executes that directory's bunfig and
// node_modules/.bin. Only the project checkout itself, or a linked worktree of the same
// repository (its .git file and the repository's worktrees/<name>/gitdir point at each
// other), is trusted. Any other directory a ledger path names is skipped.
function trustedRoot(root, projectRoot) {
  const resolved = real(root);
  if (!resolved) return null;
  if (resolved === projectRoot) return resolved;
  const common = commonGitDir(projectRoot);
  if (!common) return null;
  if (path.basename(common) === ".git" && real(path.dirname(common)) === resolved) return resolved;
  const gitdir = readLine(path.join(resolved, ".git"), "gitdir:");
  const entry = gitdir && real(path.resolve(resolved, gitdir));
  if (!entry || real(path.dirname(entry)) !== path.join(common, "worktrees")) return null;
  const back = readLine(path.join(entry, "gitdir"), "");
  return back && real(path.dirname(path.resolve(entry, back))) === resolved ? resolved : null;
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
    const input = data ? JSON.parse(data) : {};
    if (input.stop_hook_active) process.exit(0);
    const ledger = editsPath(input.session_id);
    if (!fs.existsSync(ledger)) process.exit(0);

    const raw = fs.readFileSync(ledger, "utf8");
    const projectRoot = real(process.env.CLAUDE_PROJECT_DIR || process.cwd());
    if (!projectRoot) process.exit(0);
    const targets = new Map();
    for (const line of raw.split("\n")) {
      const normalized = line.replace(/\\/g, "/").trim();
      if (!normalized) continue;
      const lastDot = normalized.lastIndexOf(".");
      if (lastDot === -1) continue;
      const ext = normalized.substring(lastDot).toLowerCase();
      if (!TS_EXTENSIONS.has(ext)) continue;
      const owner = owningPackage(normalized);
      if (!owner) continue;
      const root = trustedRoot(owner.root, projectRoot);
      if (!root) continue;
      targets.set(`${root}\0${owner.pkg}`, { root, pkg: owner.pkg });
    }

    if (targets.size === 0) process.exit(0);

    const errors = [];

    // Stay under the Stop-hook harness timeout (settings.json) even when many
    // packages are touched: bound total wall-clock and shrink the per-package
    // timeout to the remaining budget instead of letting N*45s exceed it.
    const BUDGET_MS = 110000;
    const startedAt = Date.now();
    let skipped = 0;

    for (const { root, pkg } of targets.values()) {
      const remaining = BUDGET_MS - (Date.now() - startedAt);
      if (remaining < 5000) {
        skipped += 1;
        continue;
      }
      try {
        execFileSync(
          "bunx",
          ["turbo", "run", "typecheck", `--filter=./${pkg}`, "--output-logs=errors-only"],
          {
            cwd: root,
            stdio: ["ignore", "pipe", "pipe"],
            timeout: Math.min(45000, remaining),
          },
        );
      } catch (err) {
        const stdout = err.stdout ? err.stdout.toString() : "";
        const stderr = err.stderr ? err.stderr.toString() : "";
        const combined = (stdout + stderr).trim();
        if (combined) errors.push(`[${pkg}]\n${combined}`);
      }
    }

    if (skipped > 0) {
      errors.push(
        `[batched typecheck] time budget reached — ${skipped} package(s) not checked this turn; run \`bun run typecheck\` to cover them.`,
      );
    }

    if (errors.length > 0) {
      const joined = errors.join("\n\n").substring(0, 4000);
      const output = JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "Stop",
          additionalContext: `[Batched typecheck] TypeScript errors:\n${joined}`,
        },
      });
      process.stdout.write(output);
    }
  } catch {
    // Best-effort; never block on errors.
  }
  process.exit(0);
});
