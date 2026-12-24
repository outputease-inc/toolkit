#!/usr/bin/env node
/**
 * Stop hook: run the project's own `typecheck` script on what was edited, and bring the errors back.
 *
 * after-edit.js notes each edited file in this session's ledger. This hook takes that list, finds for
 * each file the folder whose package.json has the script, and runs each of those once: a package of a
 * turbo monorepo through turbo, which keeps one cache for this hook and for the project's own
 * `typecheck`, and any other with the project's package manager. What an edit breaks in a package that
 * uses the edited one is not seen here: the project's own `typecheck` and /dev-check find it.
 *
 * With `asyncRewake` in the settings the turn is over while this runs, and exit code 2 wakes the agent
 * with the text on stderr. Without it, the same exit makes the agent go on at once with that text.
 *
 * No loop: the list is gone once it is read, so only another edit starts another check. And a package's
 * errors are told once, until they change or its check passes, or old ones would cost a reply in every
 * turn. That a check took too long is told once in a session: silence would read as no errors.
 *
 * Exit codes:
 *   0 = no errors, none that are new, or nothing to check
 *   2 = the typecheck fails, or the time ran out before its end; stderr says which
 */

const { execFileSync, spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAX_INPUT = 1024 * 1024; // 1 MB: a Stop payload carries the whole final reply (last_assistant_message)
const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const EDITS_DIR = path.join(PROJECT_DIR, ".claude", ".last-edits");
const LEGACY_LEDGER = path.join(PROJECT_DIR, ".claude", ".last-edits.json");

// >>> ledger: shared by after-edit.js, which notes the edits, and batch-typecheck.js, which reads them
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// One ledger per session id (a subagent's tool calls carry its parent's id), so one session never
// checks or drops another's edits. An id that fails SESSION_ID_RE is never turned into a path: it
// falls back to default.txt, and so does no id at all.
function editsPath(sessionId) {
  const id = typeof sessionId === "string" && SESSION_ID_RE.test(sessionId) ? sessionId : "default";
  return path.join(EDITS_DIR, `${id}.txt`);
}

// A repository can hold a link where the ledgers go: in place of their folder, of the one above it, or
// of a file whose name it can guess. What is behind it is somebody else's, to be neither written, read
// nor deleted.
function hasLedgerFolder() {
  try {
    return fs.lstatSync(EDITS_DIR).isDirectory() && isInProject(EDITS_DIR);
  } catch {
    return false;
  }
}

function isInProject(folder) {
  const inside = path.relative(identity(PROJECT_DIR), identity(folder));
  return inside.split(path.sep)[0] !== ".." && !path.isAbsolute(inside);
}

/** Whether `file` is a file and no link. `ifMissing` is the answer where nothing has the name. */
function isPlain(file, ifMissing = false) {
  return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? ifMissing;
}

// A link can still come in after that look. Where the system has O_NOFOLLOW, no such link is opened.
const { O_APPEND, O_CREAT, O_NOFOLLOW = 0, O_RDONLY, O_TRUNC, O_WRONLY } = fs.constants;

/** The text of a file beside the ledgers, or null where there is no plain one. */
function readPlain(file) {
  return isPlain(file) ? fs.readFileSync(file, { encoding: "utf8", flag: O_RDONLY | O_NOFOLLOW }) : null;
}

/** Writes such a file, or none where something else has its name. */
function writePlain(file, text, { append = false } = {}) {
  if (!isPlain(file, true)) return;
  const flag = O_WRONLY | O_CREAT | O_NOFOLLOW | (append ? O_APPEND : O_TRUNC);
  fs.writeFileSync(file, text, { flag });
}
// <<< ledger

// >>> checkout: shared by after-edit.js and batch-typecheck.js
// Where programs run: without links, and otherwise as the session spells it.
function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

// To compare only: the operating system's own answer. On Windows it also settles the case of a drive
// letter and a short name, so two spellings of one folder are equal. But for a mapped drive it is the
// network path, which cmd.exe cannot start in, and on some RAM disks there is none.
function identity(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return real(p);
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

function readPackageJson(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8")) ?? {};
  } catch {
    return {};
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
  if (stat.isDirectory()) return identity(dotGit);
  const gitdir = readLine(dotGit, "gitdir:");
  const resolved = gitdir && identity(path.resolve(root, gitdir));
  if (!resolved) return null;
  const common = readLine(path.join(resolved, "commondir"), "");
  return common ? identity(path.resolve(resolved, common)) : resolved;
}

// A hook runs programs from the checkout that holds an edited file. Only the project checkout
// itself, or a linked worktree of the same repository (its .git file and the repository's
// worktrees/<name>/gitdir point at each other), is trusted.
function isTrusted(root) {
  const resolved = identity(root);
  if (!resolved) return false;
  if (resolved === identity(PROJECT_DIR)) return true;
  const common = commonGitDir(PROJECT_DIR);
  if (!common) return false;
  if (path.basename(common) === ".git" && identity(path.dirname(common)) === resolved) return true;
  const gitdir = readLine(path.join(resolved, ".git"), "gitdir:");
  const entry = gitdir && identity(path.resolve(resolved, gitdir));
  if (!entry || identity(path.dirname(entry)) !== path.join(common, "worktrees")) return false;
  const back = readLine(path.join(entry, "gitdir"), "");
  return back !== null && identity(path.dirname(path.resolve(entry, back))) === resolved;
}

// The folders whose programs may run on a file in `folder`: that one and those above it, up to the
// project's own or to the root of the worktree that holds it, which comes last. Null for a folder
// outside both, by its real path, and for one in another repository inside the project.
function foldersUp(folder) {
  const project = identity(PROJECT_DIR);
  let dir = real(folder);
  if (!project || !dir) return null;
  const folders = [];
  for (;;) {
    folders.push(dir);
    if (identity(dir) === project) return folders;
    if (fs.existsSync(path.join(dir, ".git"))) return isTrusted(dir) ? folders : null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
// <<< checkout

// >>> typecheck: what to run for a list of edited files, in Claude Code's hook and in Codex's
const TYPECHECKED = new Set([".ts", ".tsx", ".mts", ".cts", ".astro", ".vue", ".svelte"]);

// The only programs that a package.json can make this hook start. pnpm 12 installs first where
// package.json has changed since the last install, and a check must not do that behind anyone's back.
const PACKAGE_MANAGERS = new Map([
  ["bun", ["bun"]],
  ["npm", ["npm"]],
  ["pnpm", ["pnpm", "--config.verify-deps-before-run=false"]],
  ["yarn", ["yarn"]],
]);

// npm, pnpm and yarn are script files on Windows, which only a shell starts. No part of such a line
// comes from the project.
const ON_WINDOWS = process.platform === "win32";

const LOCKFILES = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

function packageManager(root) {
  const named = String(readPackageJson(root).packageManager).split("@")[0];
  if (PACKAGE_MANAGERS.has(named)) return named;
  return LOCKFILES.find(([file]) => fs.existsSync(path.join(root, file)))?.[1] ?? "npm";
}

/** The turbo that is installed in `root`, or null where turbo has no task to run for a typecheck. */
function installedTurbo(root) {
  const turbo = path.join(root, "node_modules", "turbo", "bin", "turbo");
  if (!fs.existsSync(turbo)) return null;
  try {
    // Asked for a task that it does not know, turbo fails, and that would read like a type error.
    return /"typecheck"\s*:/.test(fs.readFileSync(path.join(root, "turbo.json"), "utf8")) ? turbo : null;
  } catch {
    return null;
  }
}

// A script that is one call of turbo, by itself or through a package manager
const ONLY_TURBO =
  /^(?:\w+=\S+\s+)*(?:(?:bunx?|npx|npm|pnpm|yarn)\s+(?:(?:x|run|exec|dlx|--bun|--)\s+)*)?turbo(?:\s[^&|;]*)?$/;

/** A run of the folder's own script, with the package manager that `root` names. */
function scriptRun(folder, root) {
  const manager = packageManager(root);
  const command = [...PACKAGE_MANAGERS.get(manager), "run", "typecheck"];
  return { name: `${manager} run typecheck`, command, cwd: folder, shell: ON_WINDOWS, manager };
}

/**
 * The run that typechecks `file`: its name for the agent, its command, the folder to start it in, and
 * the package manager that it needs.
 */
function typecheckFor(file) {
  // A file that is gone by now still counts: what imported it may be broken.
  const folders = foldersUp(path.dirname(real(file) ?? file));
  const folder = folders?.find((dir) => readPackageJson(dir).scripts?.typecheck);
  if (!folder) return null;
  const root = folders.at(-1);
  // Before an install the script could only say that tsc is missing.
  if (![folder, root].some((dir) => fs.existsSync(path.join(dir, "node_modules")))) return null;
  if (folder === root) {
    // Turbo would check the packages, and this file is in none of them.
    if (ONLY_TURBO.test(String(readPackageJson(root).scripts.typecheck).trim())) return null;
  } else {
    const turbo = installedTurbo(root);
    if (turbo) {
      const filter = `--filter=./${path.relative(root, folder).replaceAll("\\", "/")}`;
      const args = [turbo, "run", "typecheck", filter, "--output-logs=errors-only"];
      return {
        name: `turbo run typecheck ${filter}`,
        command: [process.execPath, ...args],
        cwd: root,
        manager: packageManager(root),
        // For a folder that is no package of the workspace: a project of its own, so its own files say
        // with what. Yarn 4 refuses such a folder from the project above it.
        instead: scriptRun(folder, folder),
      };
    }
  }
  return scriptRun(folder, root);
}

/** What to run for these files, each run once. */
function typecheckRuns(files) {
  const runs = new Map();
  for (const file of new Set(files)) {
    const run = TYPECHECKED.has(path.extname(file).toLowerCase()) && typecheckFor(file);
    if (run) runs.set(`${run.cwd}\0${run.name}`, run);
  }
  return [...runs.values()];
}
// <<< typecheck

// >>> run: the checks, and what the agent gets to know of them, in Claude Code's hook and in Codex's
/** Takes the ledger: its files, which are this run's alone from now on. Empty if there is none. */
function takeEdits(ledger) {
  if (!isPlain(ledger)) return [];
  const mine = `${ledger}.${process.pid}`;
  try {
    // Of two runs at the same moment only one can rename it.
    fs.renameSync(ledger, mine);
  } catch {
    return [];
  }
  const files = (readPlain(mine) ?? "").split("\n").filter(Boolean);
  fs.rmSync(mine, { force: true });
  return files;
}

const STALE_MS = 7 * 24 * 60 * 60 * 1000;

// What the hooks name a list, one that is taken, and what was told: the only files to clear away
const LEFTOVER_RE = /^[A-Za-z0-9_-]{1,128}\.(?:txt(?:\.\d+)?|reported)$/;

/** Clears away what other sessions left behind a week ago, and the one shared list of old versions. */
function sweep() {
  const names = fs.readdirSync(EDITS_DIR).filter((name) => LEFTOVER_RE.test(name));
  for (const file of [LEGACY_LEDGER, ...names.map((name) => path.join(EDITS_DIR, name))]) {
    try {
      const stale = file === LEGACY_LEDGER || fs.lstatSync(file).mtimeMs < Date.now() - STALE_MS;
      if (stale && isPlain(file)) fs.rmSync(file, { force: true });
    } catch {
      // The others still go.
    }
  }
}

// Below the 120 s that the settings give this hook, with room to stop what still runs
const BUDGET_MS = 110_000;
const GRACE_MS = 2000;
const MAX_OUTPUT = 1024 * 1024; // Far more than the agent gets to see

/** Stops the check that runs now, with everything that it started. */
let stopCheck = () => {};
process.on("exit", () => stopCheck());
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0));

/** Runs one command. Gives its exit code and what it printed, or null if the time ran out. */
function start({ command, cwd, shell }, limit) {
  return new Promise((resolve) => {
    const options = { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true };
    // A process group of its own outside Windows, so that one signal reaches all of it
    const child = shell
      ? spawn(command.join(" "), { ...options, shell })
      : spawn(command[0], command.slice(1), { ...options, detached: !ON_WINDOWS });
    let output = "";
    let late = false;
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        if (output.length < MAX_OUTPUT) output += chunk;
      });
    }
    // SIGTERM first: turbo puts its tasks in groups of their own, and only turbo can stop those.
    stopCheck = (signal = "SIGTERM") => {
      try {
        if (!ON_WINDOWS) process.kill(-child.pid, signal);
        else execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      } catch {
        // It is over already.
      }
    };
    const settle = (result) => {
      clearTimeout(timer);
      stopCheck = () => {};
      resolve(result);
    };
    const timer = setTimeout(() => {
      late = true;
      stopCheck();
      setTimeout(() => {
        stopCheck("SIGKILL");
        settle(null);
      }, GRACE_MS);
    }, limit);
    // A program that is not there, or that a signal ends, gets the exit code that a shell gives.
    child.on("error", () => settle({ code: 127, output: "" }));
    child.on("close", (code, signal) => {
      if (late) return settle(null);
      // Colour codes: the variables that ask for them reach the script too.
      const text = output.replace(/\u001b\[[0-9;]*m/g, "").trim();
      settle({ code: code ?? 128 + os.constants.signals[signal], output: text });
    });
  });
}

const TURBO_RAN_NOTHING = "No tasks were executed as part of this run";

/**
 * Runs all of these before `deadline`. Gives the output of each that fails, under its command and
 * folder, and the names of those that pass and of those that do not end in time.
 */
async function check(runs, deadline) {
  const projectRoot = real(PROJECT_DIR);
  const outcome = { failures: new Map(), passed: [], unfinished: [] };
  const queue = [...runs];
  for (const run of queue) {
    const place = path.relative(projectRoot, run.cwd).replaceAll("\\", "/");
    const title = place ? `${run.name}, in ${place}` : run.name;
    const left = deadline - Date.now();
    const result = left > 0 ? await start(run, left) : null;
    if (result === null) outcome.unfinished.push(title);
    else if (result.code !== 0) {
      // Where the package manager is missing or broken, its error says nothing about the types.
      const version = { command: [run.manager, "--version"], cwd: run.cwd, shell: ON_WINDOWS };
      const manager = await start(version, Math.max(deadline - Date.now(), 1));
      if (manager !== null && manager.code !== 0) continue;
      outcome.failures.set(title, result.output || `Exit code ${result.code}, and no output.`);
    } else if (run.instead && result.output.includes(TURBO_RAN_NOTHING)) queue.push(run.instead);
    else outcome.passed.push(title);
  }
  return outcome;
}

/** A hash of the errors, to tell whether they are the ones that were told last. */
function fingerprint(output) {
  const lines = output.split("\n");
  // Not the times and hashes around the errors, which differ in each run. Turbo's line about its
  // cache has one too, and it starts with the package, whose name may well have "error" in it.
  const errors = lines.filter((line) => /error/i.test(line) && !/: cache \w+, /.test(line));
  const text = (errors.length > 0 ? errors : lines).sort().join("\n");
  return createHash("sha256").update(text).digest("hex");
}

/** What `file` has beside the hashes once the agent was told of the time. No command has this name. */
const RAN_OUT = "";

/**
 * The failures that the agent does not know yet, and whether it is news that the time can run out.
 * `file` keeps what it was told: a hash for each failure, and one entry for the time.
 */
function news({ failures, passed, unfinished }, file) {
  let told = {};
  try {
    told = { ...JSON.parse(readPlain(file)) };
  } catch {
    // Nothing was told so far.
  }
  for (const title of passed) delete told[title];
  const fresh = [];
  for (const [title, output] of failures) {
    const print = fingerprint(output);
    if (told[title] !== print) fresh.push({ title, output });
    told[title] = print;
  }
  const ranOut = unfinished.length > 0 && !(RAN_OUT in told);
  if (ranOut) told[RAN_OUT] = "told";
  try {
    if (Object.keys(told).length > 0) writePlain(file, JSON.stringify(told));
    else if (isPlain(file)) fs.rmSync(file, { force: true });
  } catch {
    // Then the agent may be told twice, which is better than not at all.
  }
  return { fresh, ranOut };
}

const MAX_REPORT = 4000;
const OPENING = "[End-of-turn typecheck] The project's own typecheck fails:\n";
const CLOSING =
  "\nSome of these errors may be older than this turn. Fix the ones it caused, and name the rest.\n";
const CUT = "\n[cut]\n";

const lateLine = (unfinished) => `The time ran out before the end of: ${unfinished.join("; ")}.\n`;

/** For a turn in which no check that ended has anything new to say. */
const lateNotice = (unfinished) =>
  `[End-of-turn typecheck] ${lateLine(unfinished)}` +
  "So nothing is known about the types there. Run it yourself before you call the work done.\n" +
  "This notice comes once in a session.\n";

function report(failures, unfinished) {
  const late = unfinished.length > 0 ? `\n${lateLine(unfinished)}` : "";
  // Each gets an equal share, or the errors of the first package could hide that a second one fails.
  const room = MAX_REPORT - OPENING.length - late.length - CLOSING.length;
  const share = Math.max(Math.floor(room / failures.length), CUT.length);
  const parts = failures.map(({ title, output }) => {
    const part = `\n${title}:\n${output}\n`;
    return part.length > share ? part.slice(0, share - CUT.length) + CUT : part;
  });
  return OPENING + parts.join("") + late + CLOSING;
}

/** What to tell the agent of this session about the edits in `ledger`, or null. */
async function typecheck(ledger, sessionId) {
  const deadline = Date.now() + BUDGET_MS;
  if (!hasLedgerFolder()) return null;
  const files = takeEdits(ledger);
  if (files.length === 0) return null;
  try {
    sweep();
  } catch {
    // The next check gets to it.
  }

  const outcome = await check(typecheckRuns(files), deadline);
  const { fresh, ranOut } = news(outcome, editsPath(sessionId).replace(/\.txt$/, ".reported"));
  if (fresh.length > 0) return report(fresh, outcome.unfinished);
  return ranOut ? lateNotice(outcome.unfinished) : null;
}
// <<< run

let data = "";
const STDIN_TIMEOUT = setTimeout(() => process.exit(0), 4000);

process.stdin.on("error", () => process.exit(0));
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  data += chunk;
  // The list stays where it is, for the next check.
  if (data.length > MAX_INPUT) process.exit(0);
});

process.stdin.on("end", async () => {
  clearTimeout(STDIN_TIMEOUT);
  let text = null;
  try {
    const sessionId = (data ? JSON.parse(data) : {})?.session_id;
    text = await typecheck(editsPath(sessionId), sessionId);
  } catch {
    // Best-effort: the project's own checks still find what this missed.
  }
  if (text === null) process.exit(0);
  // With a blank stdout Claude Code takes an exit 2 for a missing hook file where stderr says "No such
  // file", as the output of a typecheck may.
  process.stdout.write("The end-of-turn typecheck has news.\n", () => {
    process.stderr.write(text, () => process.exit(2));
  });
});
