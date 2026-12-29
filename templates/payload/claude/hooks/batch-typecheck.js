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
 * turn. A turbo before 2.11.9 can lose the end of what a script prints. So where such a one brings less
 * than the agent knows, that check runs once more, and what it says then counts. That a check took too
 * long is told once in a session: silence would read as no errors.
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

// >>> capped: kept the same in each hook that reads a manifest or a package.json
/** The most that is read of such a file. The `outputease` command has the same limit. */
const MOST_BYTES = 5 * 1024 * 1024;

/** A file that was not read to its end. The message is its path, and why. */
class NotReadError extends Error {}

/**
 * The text of the file at `file`, or of the one that a link there leads to. A cloned project can have
 * anything under a name: a huge file takes longer than a hook has, a device fills the memory, and a pipe
 * keeps this waiting. What counts is what is read, because some files of the system tell no size.
 */
function readCapped(file) {
  const entry = fs.statSync(file);
  // A folder throws further down, as reading one does.
  if (!entry.isFile() && !entry.isDirectory()) throw new NotReadError(`${file} is not a plain file`);
  const from = fs.openSync(file, "r");
  try {
    // One byte more than there should be, so that a larger file is known by it.
    let bytes = Buffer.alloc(Math.min(Math.max(entry.size, 64 * 1024), MOST_BYTES) + 1);
    let length = 0;
    for (let read = 1; read > 0 && length <= MOST_BYTES; length += read) {
      if (length === bytes.length) bytes = Buffer.concat([bytes], Math.min(length * 2, MOST_BYTES + 1));
      read = fs.readSync(from, bytes, length, bytes.length - length, null);
    }
    if (length > MOST_BYTES) throw new NotReadError(`${file} is larger than ${MOST_BYTES / 1024 / 1024} MB`);
    return bytes.toString("utf8", 0, length);
  } finally {
    fs.closeSync(from);
  }
}
// <<< capped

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

/** What follows `prefix` in the first line that has it. A file that is not read to its end has none. */
function readLine(file, prefix) {
  try {
    const line = readCapped(file).split("\n").find((l) => l.startsWith(prefix));
    return line ? line.slice(prefix.length).trim() : null;
  } catch {
    return null;
  }
}

/** The package.json in `folder`. One that cannot be read, or that is not read to its end, says nothing. */
function readPackageJson(folder) {
  try {
    return JSON.parse(readCapped(path.join(folder, "package.json"))) ?? {};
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

// A script that is one call of turbo, by itself or through a package manager
const ONLY_TURBO =
  /^(?:\w+=\S+\s+)*(?:(?:bunx?|npx|npm|pnpm|yarn)\s+(?:(?:x|run|exec|dlx|--bun|--)\s+)*)?turbo(?:\s[^&|;]*)?$/;

/**
 * Asks `look` only once about each folder, because a turn can edit hundreds of files in one package. The
 * answers are kept, so they must be small: a cloned project can have many files of 5 MB.
 */
function once(look) {
  const answers = new Map();
  return (folder) => {
    if (!answers.has(folder)) answers.set(folder, look(folder));
    return answers.get(folder);
  };
}

/** What the package.json in a folder says about the typecheck. */
const manifestOf = once((folder) => {
  const { packageManager, scripts } = readPackageJson(folder);
  const named = typeof packageManager === "string" ? packageManager.split("@", 1)[0] : null;
  const script = scripts?.typecheck;
  return {
    manager: PACKAGE_MANAGERS.has(named) ? named : null,
    hasScript: Boolean(script),
    isOnlyTurbo: typeof script === "string" && ONLY_TURBO.test(script.trim()),
  };
});

function packageManager(root) {
  const lockfile = () => LOCKFILES.find(([file]) => fs.existsSync(path.join(root, file)));
  return manifestOf(root).manager ?? lockfile()?.[1] ?? "npm";
}

/** The turbo that is installed in a folder, or null where turbo has no task to run for a typecheck. */
const installedTurbo = once((root) => {
  const turbo = path.join(root, "node_modules", "turbo", "bin", "turbo");
  if (!fs.existsSync(turbo)) return null;
  try {
    // Asked for a task that it does not know, turbo fails, and that would read like a type error.
    return /"typecheck"\s*:/.test(readCapped(path.join(root, "turbo.json"))) ? turbo : null;
  } catch {
    return null;
  }
});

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
  const folder = folders?.find((dir) => manifestOf(dir).hasScript);
  if (!folder) return null;
  const root = folders.at(-1);
  // Before an install the script could only say that tsc is missing.
  if (![folder, root].some((dir) => fs.existsSync(path.join(dir, "node_modules")))) return null;
  if (folder === root) {
    // Turbo would check the packages, and this file is in none of them.
    if (manifestOf(root).isOnlyTurbo) return null;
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

// >>> shown-text: kept the same in each hook that repeats a text of the project's
/** The longest text of the project's that is told whole, in characters. */
const MOST_SHOWN = 500;

/**
 * `text`, or its start and its end where it is long: the hook's own words have to stand out beside it. What a
 * manifest has in the place of a text is not made into one: lists in each other can take 20 seconds.
 */
function part(text, most = MOST_SHOWN) {
  const all = typeof text === "string" ? text : "<unknown>";
  if (all.length <= most) return all;
  return `${all.slice(0, most / 2)} [cut] ${all.slice(-most / 2)}`;
}

/**
 * A message in one line: a character that breaks a line, that a terminal obeys or that turns the
 * direction of the text stands as its code. The name of a folder, where a link leads and what the manifest
 * says is the repository's text, and a line of its own in it would read as one of the hook's.
 */
function printable(message) {
  return message.replace(
    /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
// <<< shown-text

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
const LEFTOVER_RE = /^[A-Za-z0-9_-]{1,128}(?:\.txt(?:\.\d+)?|(?:-biome)?\.reported)$/;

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

/** What turbo prints, once it has stopped reading, when a script has failed. */
const TURBO_FAILED = /^ *ERROR {2}run failed: /m;

/** Whether turbo of this version reads a script that fails to its end, as it does from 2.11.9 on. */
function readsToEnd(version) {
  const numbers = /^(\d+)\.(\d+)\.(\d+)$/.exec(version) ?? [];
  const [, major = 0, minor = 0, patch = 0] = numbers.map(Number);
  return major > 2 || (major === 2 && (minor > 11 || (minor === 11 && patch >= 9)));
}

/**
 * Whether a turbo that is started in `folder` can lose the last lines of a script that fails. The turbo of
 * a package hands over to that of the root, so each one that is installed counts. So does none at all.
 */
function losesLines(folder) {
  const installed = (foldersUp(folder) ?? []).map((dir) => path.join(dir, "node_modules", "turbo"));
  const versions = installed.map((dir) => readPackageJson(dir).version).filter(Boolean);
  return versions.length === 0 || !versions.every(readsToEnd);
}

/**
 * Runs all of these before `deadline`. Gives each that fails under its command and folder, with its output,
 * how long it took and whether its last lines may be missing, and the names of those that pass and of those
 * that do not end in time.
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
    const took = left - (deadline - Date.now());
    if (result === null) outcome.unfinished.push(title);
    else if (result.code !== 0) {
      // Where the package manager is missing or broken, its error says nothing about the types.
      const version = { command: [run.manager, "--version"], cwd: run.cwd, shell: ON_WINDOWS };
      const manager = await start(version, Math.max(deadline - Date.now(), 1));
      if (manager !== null && manager.code !== 0) continue;
      const output = result.output || `Exit code ${result.code}, and no output.`;
      const cut = TURBO_FAILED.test(output) && losesLines(run.cwd);
      outcome.failures.set(title, { output, cut, run, took });
    } else if (run.instead && result.output.includes(TURBO_RAN_NOTHING)) queue.push(run.instead);
    else outcome.passed.push(title);
  }
  return outcome;
}

/** Turbo's lines about which task failed, and with what exit code. It loses none of its own lines. */
const FAILED_TASK =
  /^(?:\s*Failed: {2,}|(?:\s*ERROR {2}|::error::|[^\s#]+#\S+: {2}ERROR {2}).*exited \(-?\d+\)$)/;

/** The command in such a line. It names the package manager, for which yarn makes a folder in each run. */
const FAILED_COMMAND = /\bcommand \(.*$/;

/**
 * The exit codes of tsc where it finds errors. With `incremental`, which one it is says only whether it
 * wrote the file for its next run. Without the same errors, the other one is another failure.
 */
const TSC_CODE = /(?<=\bcode |\bexited \()[12]\b/;

/** The task that turbo names before each line of a script, or what a script itself starts a line with. */
const TASK = /^[^\s:]+:[a-z]\S*:(?: |$)/i;

/** The first of turbo's lines for each task, behind its name */
const CACHE = /^cache (?:miss|hit|bypass)\b/;

/** The tasks that a line about failed ones names, as `TASK` finds them: `a:build:` for `a#build`. */
const tasksIn = (line) =>
  line.split(/[\s,]+/).flatMap((word) => {
    const [name, task] = word.split("#");
    return task ? `${name}:${task.replace(/:$/, "")}:` : [];
  });

/** Turbo's other lines, which say nothing about the errors. Some have a time or a hash. */
const TURBO_LINES = [
  /^\s*• (?:turbo \d|Packages in scope: |Running \S+ in \d+ packages?$|Remote caching )/,
  /^\S+:(?:typecheck|build)$/,
  CACHE,
  /^\s*(?:Tasks|Cached|Time|Summary): {2,}/,
  /^\s*WARNING {2,}(?:no output files found for task |• Remote caching |Remote cache returned )/,
];

/** What a package manager prints of a script: its text, and that it failed. */
const MANAGER_LINES = [
  /^[$>] (?!\s*\d+ \|)/,
  /^error: script "[^"]*" (?:exited with code|was terminated by signal) /,
  /^npm (?:error|ERR!) +(?:Lifecycle script|Error: command failed|in workspace|at location|code|path|workspace|location|command)\b/,
  /^\s*\[?ELIFECYCLE\]?\s/,
  /^error Command failed with (?:exit code \d+|signal "\w+")\.$/,
  /^info Visit https:\/\/yarnpkg\.com\/\S+ for documentation about this command\.$/,
];

/** The first of these, about a script that starts. */
const [STARTS] = MANAGER_LINES;

/** A place in a file that ends a line. Some programs print it above or below the error, and not in it. */
const PLACE = /[^\d\s]:\d+:\d+:?$/;

/** A line of a stack, as Node.js or V8 prints it. It can name a file or an address of this run only. */
const FRAME = /^\s+(?:at |\d+: 0x)/;

/** The last line of what svelte-check says of an error. Below it is the code, with the lines around it. */
const SAID = / \((?:js|ts|svelte|css|scss|less|html)\)$/;

/** A time of day, how long something took, or a process id: another one in each run. */
const VARIES = /\b\d+:\d\d:\d\d\b|\b\d+(?:\.\d+)? ?m?s\b|\(node:\d+\)|\bpid: \d+/g;

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * What to know a failure by: how it ended, with and without the exit code of tsc, the scripts that it
 * started, the errors with what is said of them, and all lines, each as a hash. `cut` is whether the last
 * lines may be missing, and `count` how many lines name an error.
 */
function fingerprint({ output, cut }) {
  const printed = output.split("\n").map((line) => line.trimEnd());
  const isTurbo = TURBO_FAILED.test(output);
  const isEnd = (line) => isTurbo && FAILED_TASK.test(line);
  const taskOf = (line) => TASK.exec(line)?.[0] ?? "";
  const failed = new Set(printed.filter(isEnd).flatMap(tasksIn));
  const started = printed.filter((line) => CACHE.test(line.slice(taskOf(line).length)));
  // On GitHub turbo names the task only once, above its lines.
  const named = started.map((line) => taskOf(line).trimEnd()).filter(Boolean);
  const tasks = new Set([...failed, ...named]);
  const end = [];
  const scripts = [];
  const errors = [];
  const lines = [];
  let count = 0;
  let below = false;
  for (const line of printed) {
    const text = line.slice(taskOf(line).length);
    const task = taskOf(line).trimEnd();
    // A package's name may have "error" in it, but `ERROR:src/a.ts:3: ` says that the line is one.
    const isError = /error/i.test(tasks.has(task) ? text : line);
    const isOneOf = (patterns) => patterns.some((pattern) => pattern.test(text));
    if (isEnd(line)) {
      end.push(line.replace(FAILED_COMMAND, ""));
    } else if (isOneOf(MANAGER_LINES)) {
      // Of a task that did not fail, it says nothing: which ones turbo starts before one fails differs.
      if (tasks.has(task) && !failed.has(task)) continue;
      // A program can print such a line too, with how long it took.
      const said = line.replace(VARIES, "");
      // Turbo says itself how a task ended. The lines of the scripts in it may be lost, or name one that
      // was only stopped, and bun has none for exit code 2.
      if (!isTurbo) end.push(said);
      else if (STARTS.test(text)) scripts.push(hash(said));
    } else if ((text || isError) && !isOneOf(TURBO_LINES)) {
      if (isError) count += 1;
      const isFrame = FRAME.test(text);
      // What is indented below an error is a part of it, up to its stack.
      below = isError || (below && !isFrame && /^\s/.test(text));
      lines.push(hash(isError ? line : line.replace(VARIES, "")));
      if (below || (!isFrame && PLACE.test(text))) errors.push(lines.at(-1));
      if (SAID.test(text)) below = false;
    }
  }
  const hashOf = (texts) => hash(texts.sort().join("\n"));
  const ended = hashOf(end.map((line) => line.replace(TSC_CODE, "")));
  return { cut, end: hashOf(end), ended, scripts, count, errors, lines };
}

/** Whether these are the same lines. Programs that run side by side take turns in any order. */
const isSame = (lines, others) =>
  Array.isArray(others) && [...lines].sort().join() === [...others].sort().join();

/** Whether the agent knows this failure from the `last` one that it was told of or that was the same. */
function isKnown({ cut, end, ended, scripts, count, errors, lines }, last) {
  if (ended !== last?.ended) return false;
  const started = new Set(last.scripts);
  const isAnother = scripts.some((script) => !started.has(script));
  // Turbo can lose the line of the only script too. Then its text says whether it is the same failure.
  if (isAnother && (started.size > 0 || lines.length === 0)) return false;
  // Of steps that print nothing, only the last one that started says which of them fails. One that is not
  // there above it had nothing to do this time.
  const isOtherStep = !isSame(scripts, last.scripts) && scripts.at(-1) !== last.scripts?.at(-1);
  if (isOtherStep && !cut) return false;
  if (count > 0 && isSame(errors, last.errors)) return true;
  return end === last.end && isSame(lines, cut ? last.lines?.slice(0, lines.length) : last.lines);
}

/** Whether this is the `last` failure with less of its lines: turbo lost the others, or they are gone. */
const isLess = (now, last) =>
  now.cut &&
  isKnown(now, last) &&
  (now.lines.length < last.lines.length || now.scripts.length < last.scripts.length);

/** What the agent was told: the fingerprint of each failure, under its command and folder. */
function readTold(file) {
  try {
    return { ...JSON.parse(readPlain(file)) };
  } catch {
    // Nothing was told so far.
    return {};
  }
}

/**
 * Runs each check once more whose failure brings less than the agent knows of it. Turbo may have lost a new
 * error along with the rest. Without the time for it, what is there counts.
 */
async function checkAgain({ failures, passed }, told, deadline) {
  for (const [title, failure] of failures) {
    if (!isLess(fingerprint(failure), told[title])) continue;
    const left = deadline - Date.now();
    const again = left > failure.took ? await start(failure.run, left) : null;
    if (again?.code === 0) {
      failures.delete(title);
      passed.push(title);
    } else failures.set(title, { output: again?.output || failure.output, cut: false });
  }
}

/** What `file` has beside the hashes once the agent was told of the time. No command has this name. */
const RAN_OUT = "";

/**
 * The failures that the agent does not know yet, and whether it is news that the time can run out.
 * `file` keeps what it was told: a fingerprint of each failure, and one entry for the time.
 */
function news({ failures, passed, unfinished }, file) {
  const told = readTold(file);
  for (const title of passed) delete told[title];
  const fresh = [];
  for (const [title, failure] of failures) {
    const now = fingerprint(failure);
    if (!isKnown(now, told[title])) fresh.push({ title, output: failure.output });
    told[title] = now;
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

/** The longest name of a check that is told whole, and the most that all those without an end get. */
const MOST_NAMED = 200;
const MOST_LATE = 1000;

/** The name of a check for the agent. It has that of a folder in it, which can be anything. */
const nameOf = (title) => part(printable(title), MOST_NAMED);

function lateLine(unfinished) {
  let names = "";
  let left = unfinished.length;
  for (const title of unfinished) {
    const next = `${names && "; "}${nameOf(title)}`;
    if (names.length + next.length > MOST_LATE) break;
    names += next;
    left -= 1;
  }
  return `The time ran out before the end of: ${names}${left > 0 ? `; and ${left} more` : ""}.\n`;
}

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
  const errors = failures.map(({ title, output }) => {
    const text = `\n${nameOf(title)}:\n${output}\n`;
    return text.length > share ? text.slice(0, share - CUT.length) + CUT : text;
  });
  return OPENING + errors.join("") + late + CLOSING;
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

  const reported = editsPath(sessionId).replace(/\.txt$/, ".reported");
  const outcome = await check(typecheckRuns(files), deadline);
  await checkAgain(outcome, readTold(reported), deadline);
  const { fresh, ranOut } = news(outcome, reported);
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
