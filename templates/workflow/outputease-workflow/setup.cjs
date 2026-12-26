"use strict";
/**
 * Per-clone setup for the commit message check, dependency free.
 *
 *   node .outputease-workflow/setup.cjs [--dry-run] [--json]
 *
 * It installs a commit-msg hook launcher in this clone's git hooks folder, with the clone's own
 * copy of the check beside it, so every commit in the clone (in all its worktrees) is checked.
 * When another tool already runs the clone's hooks, it changes nothing and prints the lines to add
 * to that tool instead, or that they are there already. It never sets core.hooksPath and never edits
 * another tool's files.
 *
 * The first matching step decides the outcome:
 *   1. git is missing, or this is not a work tree: failed. So is a project in a subfolder of another
 *      repository, whose every commit the check would stop, and a run in another repository than the
 *      project's, also by a .git file or link that leads to another project's .git folder.
 *   2. core.hooksPath is set, from any scope: skipped. husky when its last folder is named _ and
 *      holds husky's h runner (husky 9 index.js sets core.hooksPath to .husky/_). Skipped too when the
 *      clone's own hooks folder is a link that leads out of its git folder, or to nothing.
 *   3. A hook manager's files are at the top folder: simple-git-hooks, husky, lefthook, or
 *      pre-commit: skipped.
 *   4. The project's own commitlint configuration is at the top folder, by the search places of
 *      @commitlint/load 21.3.0 (lib/utils/load-config.js): skipped.
 *   5. The hooks folder's commit-msg is this setup's launcher: already installed. The clone's copy is
 *      rewritten when its bytes differ, and the launcher only when a release wrote the text it has.
 *      Any other text is the user's, who may have added a command: git has one commit-msg hook.
 *   6. The hooks folder's commit-msg carries a manager's marker: skipped.
 *   7. Any other commit-msg: skipped.
 *   8. Otherwise: installed.
 *
 * Before a skip prints lines, the file they would go in is read. "There already" tells the user that
 * nothing is left to do, so it is said only of a line in a form that is known to run on the message
 * file and to stop the commit. Any other form, also one that may well do so, gets the lines: adding
 * them twice does no harm. The project's files are only read as text, and nothing in them is run.
 *
 * A hook can serve other repositories too, a stranger's clone among them. A file that a repository
 * brings along cannot say that the user wants its code to run. So the line for such a hook does nothing
 * in a clone whose own git config does not turn it on. The message gives the command for that. This
 * setup reads the key and never sets it.
 *
 * The project's own commitlint comes first. Wherever its configuration is there, whichever step
 * decided, the lines run that in place of the toolkit's check, and a file that runs the toolkit's
 * check is told apart, because the two do not accept the same messages.
 *
 * When step 2, 3, 4, or 6 skips while a launcher from an earlier run is still in the clone's own
 * hooks folder (as commit-msg, or as commit-msg.old where lefthook moves a hook, or as
 * commit-msg.legacy where pre-commit moves one), the message names it and the copy beside it as
 * the files to delete. Nothing is deleted. One at commit-msg is named before the lines and before a
 * manager's own step, because that step puts the manager's hook in the launcher's place. When
 * core.hooksPath names that folder itself, its commit-msg is the hook git runs, so only the two moved
 * names are looked at, and a launcher at commit-msg is reported as already running the check.
 *
 * --json prints one JSON object on standard output and the human text on standard error. On a skip
 * it also names the project's own commitlint configuration, whichever step decided, and has the
 * command that turns the line on where that is still to be run.
 * --dry-run writes nothing and reports would-install, already-installed, or would-skip.
 * Exit codes: 0 installed, already installed, or skipped; 1 failed; 2 usage.
 *
 * Node.js 18 APIs only, and no network.
 */

const { spawnSync } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CHECK_NAME = "commit message check";
const AGAIN = "Fix that, then run this setup again.";
const USAGE = "usage: node .outputease-workflow/setup.cjs [--dry-run] [--json]";
const CONFIG_DISPLAY = ".outputease-workflow/config.json";
/** Where a project has this script, in its top folder. */
const WORKFLOW_FOLDER = ".outputease-workflow";

/**
 * The folder of the project whose script this is, or null for the copy that the toolkit starts. The
 * name it was started by comes first: a project's workflow folder can be a link, and __dirname then
 * names the folder it leads to.
 */
const PROJECT = (() => {
  const folders = [path.dirname(process.argv[1] ?? ""), __dirname];
  const own = folders.find((folder) => path.basename(folder) === WORKFLOW_FOLDER);
  return own === undefined ? null : path.dirname(own);
})();

/** The check this setup copies into the hooks folder: the one beside this script. */
const CHECK_SOURCE = path.join(__dirname, "commit-msg.cjs");

/**
 * The launcher's marker comment. Step 5 and the stale launcher check match it, so it never
 * changes: a launcher written by an older release must still be recognised.
 */
const LAUNCHER_MARKER = "# commit-msg launcher written by .outputease-workflow/setup.cjs";

/** The clone's copy of the check: not a hook name, so git never runs it by itself. */
const COPY_NAME = "outputease-workflow-commit-msg.cjs";

/** The branch's own check, by its path from the top folder, where git and every manager run hooks. */
const CHECK_PATH = ".outputease-workflow/commit-msg.cjs";
const RUN_CHECK = `node ${CHECK_PATH}`;
/** The commitlint that the project installs, as commitlint's own guide has it in a hook. */
const RUN_COMMITLINT = "npx --no -- commitlint --edit";

/**
 * The launcher. It carries no manager's marker (LEFTHOOK, SKIP_SIMPLE_GIT_HOOKS,
 * SIMPLE_GIT_HOOKS_RC, pre-commit's generated line, or its ID hashes), so no manager takes it
 * for its own file. It asks git for no path: $( ) drops a line break at the end of a folder's name,
 * and what is left can be the name of another folder.
 */
const LAUNCHER = [
  "#!/bin/sh",
  LAUNCHER_MARKER,
  "# It runs the commit message check on each commit in this clone. Git does not track this file.",
  "# Running .outputease-workflow/setup.cjs again brings it up to date, unless you have changed it.",
  "if ! command -v node >/dev/null 2>&1; then",
  '  echo "commit message check: this commit is blocked, because Node.js was not found on the PATH that git uses." >&2',
  '  echo "The check runs on Node.js. Install Node.js 20 or later, or add the folder that holds node to that PATH, then commit again." >&2',
  "  exit 1",
  "fi",
  "# Git runs this in the top folder of the work tree.",
  `if [ -f ${CHECK_PATH} ]; then`,
  `  exec ${RUN_CHECK} "$1"`,
  "fi",
  "# This branch has no check of its own, so the clone's copy beside this file checks it.",
  'case "$0" in',
  '  */*) here="${0%/*}" ;;',
  "  *) here=. ;;",
  "esac",
  `exec node "$here/${COPY_NAME}" "$1"`,
  "",
].join("\n");

/**
 * The SHA-256 of each launcher text that a release wrote, oldest first. Only such a text is brought up to
 * date. When the text above changes, add its digest at the end and keep the others.
 */
const LAUNCHER_DIGESTS = ["dadb252648210bb1d3bd4852431ab5cabd0f05b61c70dee4b1a35acfe3366d7e"];

/** What the check is called in the file of a manager that names each command. */
const ENTRY_NAME = "commit-message-check";

// The lines to add to another tool, per tool. `run` is what they run on the message file.
const hookLine = (run) => `${run} "$1"`;
// In a hook that is there already. Without set -e, a failing command that is not the last one would
// be ignored, so this exits on a block itself.
const existingHookLine = (run) => `${hookLine(run)} || exit 1`;
/** The clone's own switch for a line in a hook that other repositories run too. */
const TURN_ON_KEY = "outputease.commit-check";
const TURN_ON = `git config --local ${TURN_ON_KEY} on`;
// In such a hook. It does nothing in a clone where the user has not turned it on, or without `there`.
// --local reads no file that the config includes, so nothing that a clone brings along can set the key.
const guardedLine = (there, run) =>
  `if [ "$(git config --local --get ${TURN_ON_KEY})" = on ] && ${there}; then ${existingHookLine(run)}; fi`;
const GUARDED_CHECK = guardedLine(`[ -f ${CHECK_PATH} ]`, RUN_CHECK);
const lefthookYaml = (run) => [
  "commit-msg:",
  "  commands:",
  `    ${ENTRY_NAME}:`,
  `      run: ${run} {1}`,
];
const lefthookToml = (run) => [`[commit-msg.commands.${ENTRY_NAME}]`, `run = "${run} {1}"`];
const lefthookJson = (run) => [
  '"commit-msg": {',
  '  "commands": {',
  `    "${ENTRY_NAME}": {`,
  `      "run": "${run} {1}"`,
  "    }",
  "  }",
  "}",
];
const preCommitLines = (run) => [
  "  - repo: local",
  "    hooks:",
  `      - id: ${ENTRY_NAME}`,
  "        name: commit message check",
  `        entry: ${run}`,
  "        language: system",
  "        stages: [commit-msg]",
  "        always_run: true",
];
const simpleGitHooksJson = (run) => `"commit-msg": ${JSON.stringify(hookLine(run))}`;
const simpleGitHooksJs = (run) => `"commit-msg": '${hookLine(run)}',`;

/**
 * Where a line added to an existing hook goes: first, so an exec or an exit further down the hook
 * cannot skip it.
 */
const FIRST_COMMAND = "as its first command (after the #! line, if it has one)";

/** simple-git-hooks's config files, in the order it reads them (2.12.1 and later; 2.11 reads six). */
const SIMPLE_GIT_HOOKS_FILES = [
  ".simple-git-hooks.cjs",
  ".simple-git-hooks.js",
  ".simple-git-hooks.mjs",
  "simple-git-hooks.cjs",
  "simple-git-hooks.js",
  "simple-git-hooks.mjs",
  ".simple-git-hooks.json",
  "simple-git-hooks.json",
];

/** lefthook's config names (lefthook 2.3.3 internal/config/loader.go): main names, then local. */
const LEFTHOOK_FILES = [
  "lefthook",
  ".lefthook",
  ".config/lefthook",
  "lefthook-local",
  ".lefthook-local",
  ".config/lefthook-local",
].flatMap((name) => [".yml", ".yaml", ".json", ".jsonc", ".toml"].map((ext) => `${name}${ext}`));

const PRE_COMMIT_CONFIG = ".pre-commit-config.yaml";

/** The search places of @commitlint/load 21.3.0 (lib/utils/load-config.js), in its order. */
const COMMITLINT_PLACES = [
  "package.json",
  "package.yaml",
  ".commitlintrc",
  ".commitlintrc.json",
  ".commitlintrc.yaml",
  ".commitlintrc.yml",
  ".commitlintrc.js",
  ".commitlintrc.cjs",
  ".commitlintrc.mjs",
  "commitlint.config.js",
  "commitlint.config.cjs",
  "commitlint.config.mjs",
  ".commitlintrc.ts",
  ".commitlintrc.cts",
  ".commitlintrc.mts",
  "commitlint.config.ts",
  "commitlint.config.cts",
  "commitlint.config.mts",
];

/** pre-commit's hook ID hashes, current and prior (pre_commit/commands/install_uninstall.py). */
const PRE_COMMIT_HASHES = [
  "138fd403232d2ddd5efb44317e38bf03",
  "4d9958c90bc262f47553e2c073f14cfe",
  "d8ee923c46731b42cd95cc869add4062",
  "49fd668cb42069aa1b6048464be5d395",
  "79f09a650522a87b0da915d0d983b2de",
  "e358c9dae00eac5d06b38dfdb1e33a8c",
];

// The step that makes each manager pick a line up.
const LEFTHOOK_STEP = "lefthook install (npx lefthook install for the npm package)";
const PRE_COMMIT_STEP = "pre-commit install --hook-type commit-msg";
const SIMPLE_GIT_HOOKS_STEP = "npx simple-git-hooks (run it again whenever a command changes)";
const SIMPLE_GIT_HOOKS_THEN = `If commit-msg already has a command, join the two with &&. Then run: ${SIMPLE_GIT_HOOKS_STEP}.`;

/**
 * Control characters, whatever else can break a line, and what turns the direction of a text. Also the
 * bracket of ##[, which starts a command in the log of GitHub Actions, wherever in a line it stands.
 */
const UNSEEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]|(?<=##)\[/gu;

/**
 * One line of text with each of those as its code, \u001b, its line breaks too. A cloned project
 * chooses some of the values in a message, and could rewrite with them what the user reads.
 */
function printable(line) {
  return line.replace(UNSEEN, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * A value from a file of the project's, from git's config, or with a folder's name in it, inside a
 * sentence. Without quotes it could go on as the message does, and send the user anywhere. It has none
 * of its own, so its end can be seen.
 */
const quoted = (value) => `"${value.replace(/"/g, "\\u0022")}"`;

/**
 * What to start for git, or null where there is none. By its bare name Windows looks in the folder this
 * runs in before it looks in the PATH, and a project can bring a git.exe. So there it is the first one in
 * the PATH, by its full path. An entry that is that folder, or relative to it, is passed over.
 */
function findGit({ platform, env, cwd, exists }) {
  if (platform !== "win32") return "git";
  const { isAbsolute, join, resolve } = path.win32;
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH");
  const here = resolve(cwd).toLowerCase();
  const files = (env[key] ?? "")
    .split(";")
    .map((entry) => entry.replace(/^"(.*)"$/, "$1"))
    .filter((folder) => isAbsolute(folder) && resolve(folder).toLowerCase() !== here)
    .map((folder) => join(folder, "git.exe"));
  return files.find(exists) ?? null;
}

/**
 * Run git in the working directory, or in `cwd`, quietly, keeping what it printed. Its own words are not
 * translated, because some are read here.
 */
function runGit(args, cwd) {
  const { env, platform } = process;
  const git = findGit({ platform, env, cwd: process.cwd(), exists: isFile });
  if (git === null) {
    return { error: Object.assign(new Error("there is no git.exe"), { code: "ENOENT" }) };
  }
  return spawnSync(git, args, {
    cwd,
    env: { ...env, LC_ALL: "C" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

/** git's first line of complaint, or how it exited. */
function gitFault(run) {
  if (run.error) return run.error.message;
  const said = (run.stderr || "").split(/\r?\n/).find((line) => line.trim() !== "");
  return said === undefined ? `git exited with ${run.status}` : said.trim();
}

/**
 * git's one complaint with a command in it for the user: somebody else owns the folder. On Windows it
 * also says who does. No name in it has a line break, or it would not fit: git has the name in it at
 * the start and at the end.
 */
const NOT_THE_OWNER =
  /^fatal: detected dubious ownership in repository at '.*'\n(?:'.*' is owned by:\n\t.*\nbut the current user is:\n\t.*\n|'.*' is on a file system that does not record ownership\n)?To add an exception for this directory, call:\n\n\tgit config --global --add safe\.directory .*$/;

/**
 * What git said, as lines of a message, each set in. Only the lines that are known to be git's own are
 * kept apart. A name in its words can hold a line break too, and what comes after that, for example a
 * command to copy, must not pass for advice.
 */
function gitsWords(run) {
  const said = run.stderr.trim() || gitFault(run);
  const lines = NOT_THE_OWNER.test(said) ? said.split("\n") : [said];
  return lines.filter((line) => line !== "").map((line) => `  ${line.replace(/^\t/, "  ")}`);
}

/** A path as git prints it, without the line's end. Outside Windows a name can end in a return. */
function chomp(text) {
  return text.replace(process.platform === "win32" ? /\r?\n$/ : /\n$/, "");
}

/** An absolute path from git, with --path-format=absolute where git has it (2.31 and later). */
function gitAbsolutePath(args, cwd = process.cwd()) {
  const run = runGit(["rev-parse", "--path-format=absolute", ...args], cwd);
  if (!run.error && run.status === 0) return { path: chomp(run.stdout) };
  const plain = runGit(["rev-parse", ...args], cwd);
  if (plain.error || plain.status !== 0) return { fault: gitFault(plain) };
  return { path: path.resolve(cwd, chomp(plain.stdout)) };
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isDirectory(file) {
  try {
    return fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
}

/** The most that is read of a file of the project's: 1 MB. */
const READ_LIMIT = 1024 * 1024;

/**
 * The bytes of a plain file, or of the one a link leads to. A cloned project can put anything under a
 * name that is looked for. A pipe would keep this waiting, and a device or a huge file would fill the
 * memory, so for those it throws. What counts is what is read, because some files of the system tell no
 * size.
 */
function readPlainFile(file) {
  if (!fs.statSync(file).isFile()) throw new Error("is not a plain file");
  const from = fs.openSync(file, "r");
  try {
    const bytes = Buffer.alloc(READ_LIMIT + 1);
    let length = 0;
    let read = -1;
    while (read !== 0 && length < bytes.length) {
      read = fs.readSync(from, bytes, length, bytes.length - length, null);
      length += read;
    }
    if (length > READ_LIMIT) throw new Error("is larger than 1 MB");
    return bytes.subarray(0, length);
  } finally {
    fs.closeSync(from);
  }
}

function readText(file) {
  try {
    return readPlainFile(file).toString("utf8");
  } catch {
    return null;
  }
}

/** A top-level key of package.json, or undefined when the file or the key is absent. */
function packageJsonKey(top, key) {
  const text = readText(path.join(top, "package.json"));
  if (text === null) return undefined;
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value[key]
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A path to compare, and not to show: the system's own answer, which on Windows also settles short names
 * and letter case. On some RAM disks there is none.
 */
function identity(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return fs.realpathSync(file);
  }
}

/** Whether two paths are the same folder, by whatever names. A path that cannot be resolved is none. */
function sameFolder(a, b) {
  try {
    return identity(a) === identity(b);
  } catch {
    return false;
  }
}

function isLink(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Whether a path leads into one of these folders, through every link on its way. For one that is not
 * there yet, what counts is where it would be. A link to nothing leads into none.
 */
function leadsInto(file, folders) {
  let there = file;
  let below = "";
  for (;;) {
    try {
      there = identity(there);
      break;
    } catch (error) {
      const up = path.dirname(there);
      if (up === there || isLink(there) || !/^ENO(?:ENT|TDIR)$/.test(error.code)) return false;
      below = path.join(path.basename(there), below);
      there = up;
    }
  }
  const real = path.join(there, below);
  return folders.some((folder) => {
    try {
      const way = path.relative(identity(folder), real);
      return !path.isAbsolute(way) && way.split(path.sep)[0] !== "..";
    } catch {
      return false;
    }
  });
}

/** Whether other repositories may run this hook too: it is in none of the clone's own folders. */
function isShared({ top, common }, hookFile) {
  if (leadsInto(hookFile, [top, common])) return false;
  // From a linked worktree, the main one is the project's too.
  const main = mainWorktree();
  return main === null || !leadsInto(hookFile, [main]);
}

/** Whether the user has turned on, in this clone, the line for a hook that others run too. */
function isTurnedOn() {
  const run = runGit(["config", "--local", "--get", TURN_ON_KEY]);
  return !run.error && run.status === 0 && chomp(run.stdout) === "on";
}

/**
 * Where the clone's hooks folder leads when it is a link out of its git folder, or to nothing, else null.
 * git copies such a link from a template into every repository that it makes.
 */
function linkedHooks(common) {
  const hooks = path.join(common, "hooks");
  if (!isLink(hooks) || leadsInto(hooks, [common])) return null;
  try {
    return fs.realpathSync(hooks);
  } catch {
    return path.resolve(common, fs.readlinkSync(hooks));
  }
}

/** The main worktree's top folder (the first one git lists), or null when git cannot say. */
function mainWorktree() {
  const run = runGit(["worktree", "list", "--porcelain"]);
  if (run.error || run.status !== 0) return null;
  const first = run.stdout.split(/\r?\n/).find((line) => line.startsWith("worktree "));
  return first === undefined ? null : first.slice("worktree ".length);
}

/** Whether the toolkit's launcher is the commit-msg hook in a folder. */
function holdsLauncher(folder) {
  return (readText(path.join(folder, "commit-msg")) ?? "").includes(LAUNCHER_MARKER);
}

/** A core.hooksPath value as git reads it: ~ is the home folder, a relative value the top folder. */
function resolveHooksPath(top, value) {
  if (value === "~" || value.startsWith("~/")) return path.join(os.homedir(), value.slice(1));
  return path.resolve(top, value);
}

/** The effective core.hooksPath and the scope it came from, or null when it is not set. */
function readHooksPath() {
  let run = runGit(["config", "--show-scope", "--get", "core.hooksPath"]);
  let scoped = true;
  if (!run.error && run.status === 129) {
    // git before 2.26 has no --show-scope.
    run = runGit(["config", "--get", "core.hooksPath"]);
    scoped = false;
  }
  if (run.error) return { fault: gitFault(run) };
  if (run.status === 1) return { value: null };
  if (run.status !== 0) return { fault: gitFault(run) };
  const line = chomp(run.stdout);
  if (!scoped) return { value: line, scope: "unknown" };
  const tab = line.indexOf("\t");
  return tab === -1
    ? { value: line, scope: "unknown" }
    : { value: line.slice(tab + 1), scope: line.slice(0, tab) };
}

/** The project's own commitlint configuration at the top folder, by commitlint's search places. */
function findOwnCommitlint(top) {
  for (const place of COMMITLINT_PLACES) {
    if (place === "package.json") {
      if (packageJsonKey(top, "commitlint") !== undefined) return place;
    } else if (place === "package.yaml") {
      const text = readText(path.join(top, place));
      if (text !== null && /^(?:commitlint|"commitlint"|'commitlint')\s*:/m.test(text)) {
        return place;
      }
    } else if (isFile(path.join(top, place))) {
      return place;
    }
  }
  return null;
}

/**
 * What to take out of a text to be rid of its comments. What is in quotes, or escaped, is none, and
 * nor is one that does not end. In SLASH_COMMENTS a string that does not end is taken to the end of its
 * line all the same. Each later quote in it would start another look at the rest, which takes minutes.
 */
const HASH_COMMENTS = /("(?:\\.|[^"\\\n])*"|'[^'\n]*'|\\.)|(?<![^\s;])#.*/g;
const SLASH_COMMENTS =
  /("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\])*`?|\/\*(?![\s\S]*?\*\/)[\s\S]*)|\/\/.*|\/\*[\s\S]*?\*\//g;

function withoutComments(text, comments) {
  return text.replace(comments, (_all, quoted) => quoted ?? "");
}

/**
 * The next mark (1) or word (2) of a shell script, past blanks and comments. A word keeps its
 * quotes, so what is in them is never taken for a mark. A here document is neither.
 */
const SHELL_TOKEN =
  /(?:[ \t]|\\\n|#[^\n]*)*(?:(\n|;;|;|&&|&>>?|&|\|\||\||[<>]&|>>|>\||>|<(?!<)|[()])|((?:\\[^\n]|"(?:\\[\s\S]|[^"\\])*"|'[^']*'|`[^`]*`|\$\([^()]*\)|[^\s;&|<>()"'\\`])+)|$)/y;
/** What starts a compound command, with what ends it. */
const COMPOUND = new Map([
  ["(", ")"],
  ["if", "fi"],
  ["case", "esac"],
  ["for", "done"],
  ["while", "done"],
  ["until", "done"],
  ["{", "}"],
]);
const COMPOUND_ENDS = new Set(COMPOUND.values());
/** The compound command that a command is, or an empty list. */
const compoundOf = (command) =>
  command.length === 1 && Array.isArray(command[0]) ? command[0] : [];
/** What a command goes on after, although the line ends there. */
const GOES_ON = new Set(["&&", "||", "|", ";", ";;", "&", "(", "{", "then", "else", "do"]);

/**
 * The commands of a shell script, each as its words and marks, with a compound command as one list
 * inside it. `whole` is false when the script goes on in a way this does not know. The commands
 * before that are given all the same, because a shell runs them before it reads on.
 */
function shellCommands(script) {
  const text = script.replace(/\r\n/g, "\n");
  const token = new RegExp(SHELL_TOKEN);
  const commands = [[]];
  const open = [];
  /** Whether a word here would be a command's first. */
  let first = true;
  let whole = false;
  for (;;) {
    const [found, mark, word] = token.exec(text) ?? [];
    if (found === undefined || (first && word === "function")) break;
    const outer = open.at(-1);
    const list = outer ?? commands.at(-1);
    if (mark === undefined && word === undefined) {
      whole = outer === undefined;
      break;
    }
    if (mark === "(" || (first && COMPOUND.has(word))) {
      const inner = [mark ?? word];
      list.push(inner);
      open.push(inner);
      first = word !== "for" && word !== "case";
    } else if (mark === ")" || (first && COMPOUND_ENDS.has(word))) {
      const opener = outer?.[0];
      list.push(mark ?? word);
      first = true;
      // In a case, a `)` ends a pattern.
      if (mark === ")" && opener === "case") continue;
      // It ends what is not open, so this has read the script wrongly.
      if (COMPOUND.get(opener) !== (mark ?? word)) return { commands: [], whole: false };
      open.pop();
    } else if (word !== undefined) {
      list.push(word);
      first = first && /^(?:then|else|elif|do|!)$/.test(word);
    } else if (outer === undefined && /^[;&\n]$/.test(mark)) {
      if (mark === "\n" && GOES_ON.has(list.at(-1))) continue;
      if (mark === "&") list.push(mark);
      commands.push([]);
      first = true;
    } else {
      if (mark === "\n" && GOES_ON.has(list.at(-1))) continue;
      list.push(mark === "\n" ? ";" : mark);
      first = !/[<>]/.test(mark);
    }
  }
  // One that is not at its end yet can still go on in any way.
  if (!whole) commands.pop();
  return { commands: commands.filter((command) => command.length > 0), whole };
}

/** A list of words and marks, cut at each `mark`. */
function cutAt(list, mark) {
  const parts = [[]];
  for (const item of list) {
    if (item === mark) parts.push([]);
    else parts.at(-1).push(item);
  }
  return parts;
}

const wordsOf = (list) => list.flat(Number.POSITIVE_INFINITY).join(" ");

/** The message file, as a hook or a manager's own placeholder hands it over. */
const MESSAGE_FILE = String.raw`["']?(?:\$[1@*]|\$\{1\}|\{[01]\}|[^\s"']*COMMIT_EDITMSG)["']?`;
const IS_MESSAGE_FILE = new RegExp(`^${MESSAGE_FILE}$`);
const RUNS_COMMITLINT = new RegExp(
  String.raw`^(cat ${MESSAGE_FILE} \| )?(?:(?:npx|pnpx|bunx|npm|pnpm|yarn|bun|node|exec|run|dlx|x|-[\w.=-]*) )*["']?(?:[^\s"']*/)?commitlint(?:\.\w+)?["']?((?: [^\s|<>&]+)*)$`,
);
const COMMITLINT_EDITS = new RegExp(` (?:--edit|-e)(?:[ =]${MESSAGE_FILE})?(?= -|$)`);
/** These have commitlint read a range of commits, or no message at all. */
const COMMITLINT_ELSE = / (?:--(?:from|to|last|version|help|print-config)|-[ftlvh])(?=[ =]|$)/;

/** The words of a line that is one command. */
const lineWords = (line) => wordsOf(shellCommands(line).commands);
/** What each hook of simple-git-hooks starts with (2.11 to 2.14): the user's way to turn it off. */
const SIMPLE_GIT_HOOKS_SWITCH = lineWords(
  `if [ "$SKIP_SIMPLE_GIT_HOOKS" = "1" ]; then
    echo "[INFO] SKIP_SIMPLE_GIT_HOOKS is set to 1, skipping hook."
    exit 0
fi`,
);

/** Whether a command is this line of the setup's own, which does nothing in a clone before it is on. */
const isLine = (line) => {
  const words = lineWords(line);
  return (command) => wordsOf(command) === words;
};
const isGuardedCheck = isLine(GUARDED_CHECK);

/** Whether a command is the toolkit's check on the message file, and nothing else. */
function runsCheck(command) {
  const [program, script, file] = command;
  return (
    command.length === 3 &&
    /^(?:\S*\/)?(?:node|nodejs|bun)(?:\.exe)?$/.test(program) &&
    /^(?:.*[\\/]|["'])?\.outputease-workflow[\\/]commit-msg\.cjs["']?$/.test(script) &&
    IS_MESSAGE_FILE.test(file)
  );
}

/** The same for commitlint, which takes the message by an option or on its input. */
function runsCommitlint(command) {
  const [, input, options] = RUNS_COMMITLINT.exec(wordsOf(command)) ?? [];
  return (
    options !== undefined &&
    (input !== undefined || COMMITLINT_EDITS.test(options)) &&
    !COMMITLINT_ELSE.test(options)
  );
}

/** An exit status that is a failure. A shell cuts a larger number down, 256 to 0. */
const FAILURE = /^(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])$/;

/** Whether a list of commands has one that can end the script with no failure. */
function canEndWell(list) {
  return list.flat(Number.POSITIVE_INFINITY).some((word, at, words) => {
    const next = words[at + 1] ?? "";
    // An exec with no command only moves the script's input or output.
    if (word === "exec") return !/^(?:\d+|&?[<>]+[&|]?)$/.test(next);
    return word === "trap" || (/^(?:exit|return)$/.test(word) && !FAILURE.test(next));
  });
}

/** Whether the commands in a block always end the script with a failure, by an exit at its end. */
function endsInFailure(block) {
  const commands = cutAt(block, ";").filter((command) => command.length > 0);
  const [exit, status, ...more] = commands.pop() ?? [];
  return exit === "exit" && FAILURE.test(status) && more.length === 0 && !commands.some(canEndWell);
}

/**
 * Whether a command of a script runs what `runs` knows in a way that ends the script with a failure
 * when that fails. `stops`: the script ends at a command that fails. `last`: none comes after it.
 */
function stopsOnFailure(command, runs, stops, last) {
  const group = compoundOf(command);
  if (group.length > 0) {
    if (runs(group)) return true;
    const then = group.indexOf("then");
    return (
      group[0] === "if" &&
      group[1] === "!" &&
      runs(group.slice(2, then - 1)) &&
      endsInFailure(group.slice(then + 1, -1))
    );
  }
  if (command.includes("&")) return false;
  const or = command.indexOf("||");
  const parts = cutAt(or === -1 ? command : command.slice(0, or), "&&");
  const at = parts.findIndex((part) => runs(part[0] === "exec" ? part.slice(1) : part));
  if (at === -1 || parts.slice(0, at).some(canEndWell)) return false;
  if (or !== -1) {
    const otherwise = command.slice(or + 1);
    const block = compoundOf(otherwise);
    return block[0] === "{"
      ? endsInFailure(block.slice(1, -1))
      : /^exit(?: "?\$\?"?)?$/.test(wordsOf(otherwise)) || endsInFailure(otherwise);
  }
  // sh -e goes on after an && that was not met.
  return last || (parts.length === 1 && (stops || command[0] === "exec"));
}

/**
 * Whether a shell script runs what `runs` knows and ends with a failure when that fails. Only a
 * command in a form that is known to do so counts, with nothing above it that can end the script
 * well, other than simple-git-hooks's own switch. `stops`: it runs with sh -e, as husky has it.
 */
function scriptRuns(script, runs, stops = false) {
  if (/^#!(?!.*sh\b)/.test(script)) return false;
  const { commands, whole } = shellCommands(script);
  // Git for Windows starts the shell without the options in the first line.
  let withE = stops || (process.platform !== "win32" && /^#!.*\s-\w*e/.test(script));
  for (const [at, command] of commands.entries()) {
    if (stopsOnFailure(command, runs, withE, whole && at === commands.length - 1)) return true;
    const words = wordsOf(command);
    if (canEndWell(command) && words !== SIMPLE_GIT_HOOKS_SWITCH) return false;
    if (/^set -(?=\w*e)[\w ]*$/.test(words)) withE = true;
    if (/(?:^| )set \+/.test(words)) withE = false;
  }
  return false;
}

/** Whether the hook in a file runs what `runs` knows, and stops the commit when that fails. */
function hookRuns(file, runs, stops) {
  return scriptRuns(readText(file) ?? "", runs, stops);
}

/** A JSON file's value, with comments and a comma before a closing bracket allowed, or undefined. */
function readJson(text) {
  const plain = withoutComments(text.replace(/^\uFEFF/, ""), SLASH_COMMENTS);
  try {
    return JSON.parse(
      plain.replace(/("(?:\\.|[^"\\])*"?)|,(?=\s*[}\]])/g, (_all, quoted) => quoted ?? ""),
    );
  } catch {
    return undefined;
  }
}

/** simple-git-hooks's commit-msg command in a config file, or in the value of its package.json key. */
function simpleGitHooksCommand(config) {
  const value = config?.["commit-msg"];
  return typeof value === "string" ? [value] : [];
}

/** The start of a JavaScript file that does nothing but export one object. */
const JS_EXPORT =
  /^\s*(?:(?:"use strict"|'use strict')\s*(?:;\s*)?)?(?:module\.exports\s*=|export\s+default\b)\s*\{\s*/;
/** An entry of that object with a plain value: its name in quotes (2), and its text (5). */
const JS_ENTRY =
  /(?:(["'])([^"'\\\n]*)\1|([\w$]+))\s*:\s*(?:(["'`])((?:\\.|\$(?!\{)|(?!\4)[^\\$])*)\4|true|false|\[[^[\]]*\])\s*(?:,\s*)?/y;

/** The same in a JavaScript file, which is read and never run. One that does more gives none. */
function simpleGitHooksCommandsInScript(text) {
  const script = withoutComments(text, SLASH_COMMENTS);
  const entries = new RegExp(JS_ENTRY);
  let end = JS_EXPORT.exec(script)?.[0].length ?? script.length;
  let command;
  for (;;) {
    entries.lastIndex = end;
    const found = entries.exec(script);
    if (found === null) break;
    end = entries.lastIndex;
    // Of two with the same name, JavaScript takes the last.
    if (found[2] === "commit-msg") command = found[5];
  }
  return command !== undefined && /^\}\s*(?:;\s*)?$/.test(script.slice(end))
    ? [command.replace(/\\(.)/g, "$1")]
    : [];
}

/** The line at `at` and those below it that are further in than `column`. */
function blockAt(lines, at, column) {
  let end = at + 1;
  while (end < lines.length && lines[end].search(/\S/) > column) end++;
  return lines.slice(at, end);
}

/** The lines of a YAML or TOML file, without comments and blank lines. */
function configLines(text) {
  return withoutComments(text, HASH_COMMENTS)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "");
}

/** What stands in quotes, or the text itself. */
function unquoted(value) {
  const inside = /^(["'])(.*)\1$/.exec(value.trim());
  return inside === null ? value : inside[2].replace(/\\(.)/g, "$1");
}

/** The text of `key` when it is on the line at `at` of a YAML file, or null. */
function yamlValue(lines, at, key) {
  const found = new RegExp(String.raw`^([\s-]*)${key}\s*:(.*)$`).exec(lines[at]);
  if (found === null) return null;
  const below = blockAt(lines, at, found[1].length).slice(1);
  // Below a | each line is one of its own. In any other form they are folded into one.
  if (/^\s*\|[-+\d]*\s*$/.test(found[2])) return below.join("\n");
  const here = /^\s*>[-+\d]*\s*$/.test(found[2]) ? "" : found[2];
  return below.length === 0
    ? unquoted(here)
    : [here, ...below].map((line) => line.trim()).join(" ");
}

/**
 * lefthook's keys that can leave a command out (lefthook 2.3.3 schema.json; its filters by file
 * are all here, although only `files` was seen to do so on commit-msg), or that hold steps whose
 * failure stops nothing, and YAML's way to bring in keys from elsewhere.
 */
const LEFTHOOK_LEAVES_OUT =
  /(?:^|[\s{,.["'-])(?:skip|only|files|file_types|glob|exclude|exclude_tags|setup|<<)["']?\s*[:=.\]]/m;
/** Its keys for other files, which override this one. A return starts a line here too. */
const LEFTHOOK_ELSEWHERE = /(?:^|[{,[])[ \t]*["']?(?:extends|remotes?)["']?\s*[:=\]]/m;

/**
 * Where lefthook looks for a command to run: one with a name under commands, or an item of a list of
 * jobs, also of a group's. A `run` anywhere else is passed over, or stops lefthook itself.
 */
const LEFTHOOK_RUN = /^commit-msg\/(?:commands\/[^/]+|jobs(?:(?:\/-)?\/group\/jobs)*\/-)\/run$/;

/** A key's name. None that is looked for is long, and a long one would be in the place of every line. */
const keyName = (key) => unquoted(key.trim()).slice(0, 99);

/**
 * Where each line of a YAML file that starts with a key is: the keys from the outside in, with - for
 * an item of a list. Any other line has "".
 */
function yamlPlaces(lines) {
  const open = [];
  return lines.map((line) => {
    const [, start, key] = /^((?:\s|-(?=\s|$))*)(?:(.*?):(?=\s|$))?/.exec(line);
    const marks = [...start.matchAll(/-/g)].map(({ index }) => ({ column: index, name: "-" }));
    if (key !== undefined) marks.push({ column: start.length, name: keyName(key) });
    for (const { column, name } of marks) {
      // A list can be as far out as the key it is under.
      const isUnder = (outer) =>
        outer.column < column || (outer.column === column && name === "-" && outer.name !== "-");
      while (open.length > 0 && !isUnder(open.at(-1))) open.pop();
      open.push({ column, name });
    }
    return key === undefined ? "" : open.map(({ name }) => name).join("/");
  });
}

/** The commit-msg hook in lefthook's file: its text, and what each of its commands runs. */
function lefthookHook(file, text) {
  if (/\.jsonc?$/i.test(file)) {
    const runsIn = (value, place) =>
      value === null || typeof value !== "object"
        ? []
        : Object.entries(value).flatMap(([key, inner]) => {
            const at = `${place}/${Array.isArray(value) ? "-" : key}`;
            if (typeof inner !== "string") return runsIn(inner, at);
            return LEFTHOOK_RUN.test(at) ? [inner] : [];
          });
    const hook = readJson(text)?.["commit-msg"] ?? {};
    return { text: JSON.stringify(hook), scripts: runsIn(hook, "commit-msg") };
  }
  const lines = configLines(text);
  if (/\.toml$/i.test(file)) {
    let isHook = false;
    let hasRun = false;
    const hook = [];
    const scripts = [];
    for (const line of lines) {
      const [, bracket, name] = /^\s*(\[\[?)([^\]]+)\]/.exec(line) ?? [];
      if (name !== undefined) {
        // Once for the table, whose name can be as long as all of its lines.
        const keys = name.split(".").map(keyName);
        isHook = keys[0] === "commit-msg";
        hasRun = LEFTHOOK_RUN.test(`${keys.join("/")}${bracket === "[[" ? "/-" : ""}/run`);
      }
      if (!isHook && !/^\s*["']?commit-msg\b/.test(line)) continue;
      hook.push(line);
      const run = /^\s*run\s*=\s*(".*"|'.*')\s*$/.exec(line)?.[1];
      if (run !== undefined && hasRun) scripts.push(unquoted(run));
    }
    return { text: hook.join("\n"), scripts };
  }
  const at = lines.findIndex((line) => /^(["']?)commit-msg\1\s*:/.test(line));
  const hook = at === -1 ? [] : blockAt(lines, at, 0);
  const scripts = yamlPlaces(hook).flatMap((place, i) =>
    LEFTHOOK_RUN.test(place) ? [yamlValue(hook, i, "run")] : [],
  );
  return { text: hook.join("\n"), scripts: scripts.filter((run) => run !== null) };
}

/** Whether a script is the toolkit's check on the message file, and nothing else. */
function isOnlyCheck(script) {
  const { commands } = shellCommands(script);
  return commands.length === 1 && runsCheck(commands[0]);
}

/** Whether lefthook's file has a commit-msg command that `runs` knows, and that always runs. */
function lefthookRuns(file, text, runs) {
  const hook = lefthookHook(file, text);
  return (
    !LEFTHOOK_LEAVES_OUT.test(hook.text) &&
    !LEFTHOOK_ELSEWHERE.test(withoutComments(text, HASH_COMMENTS)) &&
    hook.scripts.some((script) => scriptRuns(script, runs))
  );
}

/**
 * Whether pre-commit's file has a hook whose entry is what `runs` knows. pre-commit adds the message
 * file to it. As in the lines this setup gives, the stage and always_run have to be there: without
 * them the file's own defaults and filters decide.
 */
function preCommitRuns(text, runs) {
  const lines = configLines(text);
  /** The last entry above. A hook has one, so what is above that is of another hook. */
  let above = -1;
  return yamlPlaces(lines).some((place, at) => {
    if (place !== "repos/-/hooks/-/entry") return false;
    const line = lines[at];
    const entry = yamlValue(lines, at, "entry");
    const from = above;
    above = at;
    // It starts the entry itself, with no shell, so a second command would be an argument.
    const { commands } = shellCommands(`${entry.trim()} "$1"`);
    if (commands.length !== 1 || !runs(commands[0])) return false;
    // The rest of this hook: from the dash above it, or before it, to the next one.
    const column = line.indexOf("entry");
    const dash = (other) => /^\s*-(?:\s|$)/.test(other) && other.indexOf("-") < column;
    let start = at;
    while (start > from && !dash(lines[start])) start--;
    if (start === from) return false;
    const hook = blockAt(lines, start, lines[start].indexOf("-")).join("\n");
    const stages =
      /^[ \t-]*stages\s*:\s*(\[[^[\]]*\]|-\s*\S+(?:\s*-\s*\S+)*)/m.exec(hook)?.[1] ?? "";
    return (
      (stages.match(/[\w-]+/g) ?? []).includes("commit-msg") &&
      /^[ \t-]*always_run\s*:\s*true\s*$/m.test(hook) &&
      !/(?:^|\s)(?:args|<<)\s*:|\bpass_filenames\s*:\s*false\b/.test(hook)
    );
  });
}

/**
 * A path as one word of a shell command, as the toolkit's own messages have it. One of letters,
 * digits, spaces, and plain marks is in double quotes, the only ones that cmd knows. One that
 * `printable` would change, or that quotes do not hold in every shell, is in the codes of printf.
 */
function shellWord(text) {
  if (/^[\w@%+=:,./-]+$/.test(text)) return text;
  if (/^[\p{Lu}\p{Ll}\p{Lo}\p{M}\p{N} _@%+=:,./~()-]+$/u.test(text)) return `"${text}"`;
  if (printable(text) === text && !/['\u2018-\u201b&|<>`]/.test(text)) return `'${text}'`;
  const codes = Array.from(Buffer.from(text), (byte) => {
    const char = String.fromCharCode(byte);
    return /[\w./]/.test(char) ? char : `\\0${byte.toString(8).padStart(3, "0")}`;
  });
  return `"$(printf %b '${codes.join("")}')"`;
}

function chmodCommand(file) {
  return `chmod +x ${shellWord(file)}`;
}

/** What to do about a hook that is there and that git does not run. */
function whenNotExecutable(hookFile) {
  return !isFile(hookFile) || isExecutable(hookFile)
    ? []
    : [`git skips that hook until it is executable. To make it so, run: ${chmodCommand(hookFile)}`];
}

/**
 * What the lines run, in the words of the messages: the toolkit's check, or the project's own
 * commitlint where it has a configuration, because its rules come first.
 */
function chooseCheck(own) {
  if (own === null) {
    return {
      run: RUN_CHECK,
      runs: runsCheck,
      purpose: "To check each commit message",
      name: "the line for the check",
      note: [],
      guarded: GUARDED_CHECK,
    };
  }
  // Every project can have a package file, so there the guard looks for the key in it. With its
  // quotes, because a dependency on @commitlint/cli alone is no configuration, and commitlint would
  // stop every commit there. In YAML the key can be written with or without them.
  const key = own === "package.json" ? "'\"commitlint\"'" : "commitlint";
  const there = /^package\./.test(own) ? `grep -qs ${key} ${own}` : `[ -f ${own} ]`;
  return {
    run: RUN_COMMITLINT,
    runs: runsCommitlint,
    purpose: "To run the project's commitlint on each commit message",
    name: "a line that runs commitlint",
    note: [
      "npx runs the commitlint the project installs. With another package manager, run commitlint through it the same way.",
    ],
    guarded: guardedLine(there, RUN_COMMITLINT),
  };
}

/** simple-git-hooks's lines for a config file, by its format. */
function simpleGitHooksFileLines(file, run) {
  return [/\.json$/i.test(file) ? simpleGitHooksJson(run) : simpleGitHooksJs(run)];
}

// What to do for each manager. `check` is what its lines run, `has` tells whether its file runs what a
// predicate knows, and `entry` is what of that file has to go to be rid of the toolkit's check.
function lefthookAdvice(check, found, file, text = "") {
  const json = /\.jsonc?$/i.test(file);
  const lines = json ? lefthookJson : /\.toml$/i.test(file) ? lefthookToml : lefthookYaml;
  const where = json ? `this top-level key to ${file}` : `these lines to ${file}`;
  return {
    manager: "lefthook",
    found,
    file,
    has: (runs) => lefthookRuns(file, text, runs),
    step: LEFTHOOK_STEP,
    lines: lines(check.run),
    before: [
      `${check.purpose}, add ${where}. If commit-msg is already configured there, add only the ${ENTRY_NAME} entry under its commands:`,
    ],
    after: [`Then run: ${LEFTHOOK_STEP}.`],
    // One that runs more than the check has something of the project's in it.
    entry: () =>
      lefthookHook(file, text).scripts.some(isOnlyCheck)
        ? { what: "the whole command", with: "name" }
        : { what: "the part of the command" },
  };
}

function preCommitAdvice(check, found, file, text = "") {
  return {
    manager: "pre-commit",
    found,
    file,
    has: (runs) => preCommitRuns(text, runs),
    step: PRE_COMMIT_STEP,
    lines: preCommitLines(check.run),
    before: [`${check.purpose}, add these lines under repos: in ${file}:`],
    after: [
      `Then add commit-msg to default_install_hook_types in the same file (when that key is absent, add default_install_hook_types: [pre-commit, commit-msg] at the top level), and run: ${PRE_COMMIT_STEP}`,
    ],
    entry: () => ({
      what: "the whole hook",
      with: "id",
      also: " If no other hook is left under its repo entry, take out that entry too.",
    }),
  };
}

// husky 9's runner runs the file with sh -e, so the line stays bare; an exec above it would still
// skip it, so it goes first all the same.
function huskyAdvice(check, found, userFile, fullPath, shared = false) {
  return {
    manager: "husky",
    found,
    file: userFile,
    shared,
    has: (runs) => hookRuns(fullPath, runs, true),
    lines: [shared ? check.guarded : hookLine(check.run)],
    before: [
      `${check.purpose}, add this line to ${userFile}, ${FIRST_COMMAND}, so it runs before anything that file already runs. Create the file if it does not exist:`,
    ],
    after: ["husky runs that file on every commit once the project's install step has run."],
  };
}

/** The commit-msg entry goes in `target`, which is in `file` and has `commands` for it now. */
function simpleGitHooksAdvice(check, found, file, target, lines, commands) {
  return {
    manager: "simple-git-hooks",
    found,
    file,
    has: (runs) => commands.some((command) => scriptRuns(command, runs)),
    step: SIMPLE_GIT_HOOKS_STEP,
    lines,
    before: [`${check.purpose}, add this commit-msg entry to ${target}:`],
    after: [SIMPLE_GIT_HOOKS_THEN],
    entry: () => ({ what: "the command" }),
  };
}

/** `shown` is the file's name in a message. */
function simpleGitHooksFileAdvice({ top, check }, found, file, shown = file) {
  const text = readText(path.resolve(top, file)) ?? "";
  return simpleGitHooksAdvice(
    check,
    found,
    shown,
    /\.json$/i.test(file) ? shown : `the object ${shown} exports`,
    simpleGitHooksFileLines(file, check.run),
    /\.json$/i.test(file)
      ? simpleGitHooksCommand(readJson(text))
      : simpleGitHooksCommandsInScript(text),
  );
}

/** Step 3: a hook manager's files at the top folder. */
function findManagerFiles(context) {
  const { top, check } = context;
  const full = (file) => path.join(top, file);
  for (const file of SIMPLE_GIT_HOOKS_FILES) {
    if (isFile(full(file))) return simpleGitHooksFileAdvice(context, `found ${file}`, file);
  }
  const key = packageJsonKey(top, "simple-git-hooks");
  const foundKey = "found the simple-git-hooks key in package.json";
  // The key can name a file instead. A clone's can name anything, on the whole machine.
  if (typeof key === "string") {
    const named = path.resolve(top, key);
    if (isFile(named) && leadsInto(named, [top])) {
      const shown = quoted(key);
      return simpleGitHooksFileAdvice(context, `${foundKey}, naming ${shown}`, key, shown);
    }
  }
  if (key !== undefined) {
    const advice = simpleGitHooksAdvice(
      check,
      foundKey,
      "package.json",
      "the simple-git-hooks key in package.json",
      [simpleGitHooksJson(check.run)],
      simpleGitHooksCommand(key),
    );
    if (typeof key === "string") {
      advice.found = `${foundKey}, which names no file in this project`;
      advice.before = [
        `${check.purpose}, correct that name, then add this commit-msg entry to the file that it names:`,
      ];
    }
    return advice;
  }
  if (isDirectory(full(".husky"))) {
    const file = ".husky/commit-msg";
    const shared = isShared(context, full(file));
    return huskyAdvice(check, "found the .husky folder", file, full(file), shared);
  }
  const [file, ...others] = LEFTHOOK_FILES.filter((name) => isFile(full(name)));
  if (file !== undefined) {
    // A local file can turn off anything that is in this one.
    const alone = !others.some((name) => /-local\.\w+$/.test(name));
    return lefthookAdvice(check, `found ${file}`, file, alone ? (readText(full(file)) ?? "") : "");
  }
  if (isFile(full(PRE_COMMIT_CONFIG))) {
    const text = readText(full(PRE_COMMIT_CONFIG)) ?? "";
    return preCommitAdvice(check, `found ${PRE_COMMIT_CONFIG}`, PRE_COMMIT_CONFIG, text);
  }
  return null;
}

/** Step 6: a manager's marker in the hooks folder's commit-msg. */
function managerByMarker({ check }, text, hookFile) {
  const found = `its hook is installed at ${quoted(hookFile)}`;
  if (text.includes("SKIP_SIMPLE_GIT_HOOKS") || text.includes("SIMPLE_GIT_HOOKS_RC")) {
    // Its hook holds the command itself. The other two managers' hooks only start the manager.
    const block = ['"simple-git-hooks": {', `  ${simpleGitHooksJson(check.run)}`, "}"];
    const advice = simpleGitHooksAdvice(check, found, quoted(hookFile), "", block, [text]);
    advice.before = [
      "To check each commit message, add this to package.json, or add its commit-msg entry to the simple-git-hooks config file the project uses. If the simple-git-hooks key is already there, add only the commit-msg entry inside it:",
    ];
    return advice;
  }
  if (text.includes("LEFTHOOK")) {
    const advice = lefthookAdvice(check, found, "lefthook.yml");
    advice.before = [
      `To check each commit message, add these lines to the project's lefthook configuration (lefthook.yml by default). If commit-msg is already configured there, add only the ${ENTRY_NAME} entry under its commands:`,
    ];
    return advice;
  }
  if (
    text.includes("# File generated by pre-commit") &&
    PRE_COMMIT_HASHES.some((hash) => text.includes(hash))
  ) {
    const advice = preCommitAdvice(check, found, PRE_COMMIT_CONFIG);
    advice.before = [
      `To check each commit message, add these lines under repos: in the project's pre-commit configuration (${PRE_COMMIT_CONFIG} by default):`,
    ];
    return advice;
  }
  return null;
}

/** Launchers from an earlier run, left in the clone's own hooks folder. */
function findStaleLaunchers(commonHooks, managerOwnsCommitMsg) {
  const names = managerOwnsCommitMsg
    ? ["commit-msg.old", "commit-msg.legacy"]
    : ["commit-msg", "commit-msg.old", "commit-msg.legacy"];
  return names
    .map((name) => path.join(commonHooks, name))
    .filter((file) => {
      const text = readText(file);
      return text !== null && text.includes(LAUNCHER_MARKER);
    });
}

function sameBytes(file, bytes) {
  try {
    return readPlainFile(file).equals(bytes);
  } catch {
    return false;
  }
}

function isExecutable(file) {
  if (process.platform === "win32") return true;
  try {
    return (fs.statSync(file).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/**
 * Write a file by writing a temporary one beside it, which `place` then puts there. Renamed, it takes the
 * place of what is there.
 */
function writeFile(file, bytes, mode, place = fs.renameSync) {
  const temp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
  );
  try {
    fs.writeFileSync(temp, bytes, { flag: "wx", mode });
    fs.chmodSync(temp, mode);
    place(temp, file);
  } finally {
    discard(temp);
  }
}

/** Delete a file of this setup's own, which may be gone already. */
function discard(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    // Nothing was left behind.
  }
}

/** Put a file where there is none. When another tool has just made one there, that stays (EEXIST). */
function placeNew(temp, file) {
  try {
    fs.linkSync(temp, file);
  } catch (error) {
    if (error.code === "EEXIST") throw error;
    // Not every drive has links.
    fs.copyFileSync(temp, file, fs.constants.COPYFILE_EXCL);
  }
}

const UNWRITABLE = new Set(["EACCES", "EPERM", "EROFS", "ENOTDIR", "EEXIST", "EISDIR", "ENOENT"]);

function writeFailure(error, hooksDir) {
  const code = (error && error.code) || "write failed";
  if (UNWRITABLE.has(code)) {
    return failed(
      "hooks-dir-unwritable",
      hooksDir,
      [
        `${CHECK_NAME}: not set up, because the hooks folder ${quoted(hooksDir)} cannot be written (${code}).`,
        "Make that folder writable, then run this setup again.",
      ],
      hooksDir,
    );
  }
  return failed(
    "write-failed",
    hooksDir,
    [
      `${CHECK_NAME}: not set up, because a write in ${quoted(hooksDir)} failed: ${(error && error.message) || code}`,
      AGAIN,
    ],
    hooksDir,
  );
}

function failed(reason, detail, text, hooksDir) {
  return { outcome: "failed", reason, detail, hooksDir, lines: [], staleLauncher: false, text };
}

function readCheck() {
  try {
    return { bytes: readPlainFile(CHECK_SOURCE) };
  } catch (error) {
    return {
      result: failed("check-missing", CHECK_SOURCE, [
        `${CHECK_NAME}: not set up, because the check ${quoted(CHECK_SOURCE)} cannot be read (${error.code ?? `it ${error.message}`}).`,
        "It belongs beside this setup script. Restore it, then run this setup again.",
      ]),
    };
  }
}

/**
 * Step 8: write the clone's copy first, then the launcher, so the launcher never lacks it. Null when
 * another tool has put a hook there since this setup looked.
 */
function install(hooksDir, dryRun) {
  const launcherFile = path.join(hooksDir, "commit-msg");
  const copyFile = path.join(hooksDir, COPY_NAME);
  const check = readCheck();
  if (check.result) return check.result;
  if (dryRun) {
    return {
      outcome: "would-install",
      hooksDir,
      lines: [],
      staleLauncher: false,
      text: [
        `${CHECK_NAME}: would install the hook launcher at ${quoted(launcherFile)}, with the clone's copy of the check beside it at ${quoted(copyFile)}.`,
        "Dry run: nothing was written.",
      ],
    };
  }
  const hadCopy = fs.existsSync(copyFile);
  try {
    fs.mkdirSync(hooksDir, { recursive: true });
    writeFile(copyFile, check.bytes, 0o644);
  } catch (error) {
    return writeFailure(error, hooksDir);
  }
  try {
    writeFile(launcherFile, Buffer.from(LAUNCHER, "utf8"), 0o755, placeNew);
  } catch (error) {
    // Without the launcher nothing runs the copy.
    if (!hadCopy) discard(copyFile);
    return error.code === "EEXIST" ? null : writeFailure(error, hooksDir);
  }
  return {
    outcome: "installed",
    hooksDir,
    lines: [],
    staleLauncher: false,
    text: [
      `${CHECK_NAME}: installed.`,
      `The hook launcher is ${quoted(launcherFile)}, and the clone's copy of the check is beside it at ${quoted(copyFile)}.`,
      `Every commit in this clone, in all its worktrees, is checked from now on. The check reads the scope list in ${CONFIG_DISPLAY}.`,
    ],
  };
}

/**
 * Step 5: refresh the clone's copy when its bytes differ, and the launcher when it has a text that a
 * release wrote and is not as it would be written now.
 */
function refresh(hooksDir, dryRun) {
  const launcherFile = path.join(hooksDir, "commit-msg");
  const copyFile = path.join(hooksDir, COPY_NAME);
  const check = readCheck();
  if (check.result) return check.result;
  const launcherBytes = Buffer.from(LAUNCHER, "utf8");
  const digest = createHash("sha256")
    .update(readText(launcherFile) ?? "")
    .digest("hex");
  const isUsers = !LAUNCHER_DIGESTS.includes(digest);
  const copyCurrent = sameBytes(copyFile, check.bytes);
  const launcherCurrent =
    isUsers || (sameBytes(launcherFile, launcherBytes) && isExecutable(launcherFile));
  const text = [`${CHECK_NAME}: already installed. The hook launcher is ${quoted(launcherFile)}.`];
  if (dryRun) {
    text.push(
      copyCurrent
        ? `The clone's copy of the check at ${quoted(copyFile)} is already current.`
        : `The clone's copy of the check at ${quoted(copyFile)} differs from the current check and would be refreshed.`,
    );
    if (!launcherCurrent) {
      text.push("The launcher differs from the current one and would be rewritten.");
    }
  } else {
    try {
      if (!copyCurrent) writeFile(copyFile, check.bytes, 0o644);
      if (!launcherCurrent) writeFile(launcherFile, launcherBytes, 0o755);
    } catch (error) {
      return writeFailure(error, hooksDir);
    }
    text.push(
      copyCurrent
        ? `The clone's copy of the check at ${quoted(copyFile)} is already current.`
        : `The clone's copy of the check at ${quoted(copyFile)} was refreshed.`,
    );
    if (!launcherCurrent) text.push("The launcher was rewritten to the current version.");
  }
  if (isUsers) {
    text.push(
      "The launcher's text is not one that this setup knows, so it was changed by hand or comes from a newer version. It was left as it is.",
      ...whenNotExecutable(launcherFile),
    );
  }
  if (dryRun) text.push("Dry run: nothing was written.");
  return { outcome: "already-installed", hooksDir, lines: [], staleLauncher: false, text };
}

/**
 * What to say of launchers from an earlier run, and whether it comes before the lines. It does for
 * one at commit-msg: a manager's step puts the manager's own hook there, and moves the launcher or
 * writes over it, so deleting that file afterwards would leave the commits unchecked.
 */
function staleAdvice(commonHooks, { staleCheck, lines, after }) {
  const hookInUse = staleCheck === "beside-manager";
  const stale = staleCheck ? findStaleLaunchers(commonHooks, hookInUse) : [];
  if (stale.length === 0) return { found: false, first: false, text: [] };
  const found = `A launcher from an earlier run of this setup is still at ${stale.map(quoted).join(" and at ")}`;
  if (hookInUse && holdsLauncher(commonHooks)) {
    // The launcher git runs falls back on the clone's copy, so the copy stays.
    const files = stale.length === 1 ? "that file" : "those files";
    return {
      found: true,
      first: false,
      text: [
        `${found}. Delete only ${files}: the launcher git runs there uses the clone's copy of the check. This setup deleted nothing.`,
      ],
    };
  }
  const first = stale.includes(path.join(commonHooks, "commit-msg"));
  const files = stale.length === 1 ? "both files" : "those files";
  const order = first && lines.length + after.length > 0 ? " first" : "";
  const text = [
    `${found}, with the clone's copy of the check beside it at ${quoted(path.join(commonHooks, COPY_NAME))}. Delete ${files}${order}: this setup deleted nothing.`,
  ];
  if (stale.some((file) => file.endsWith(".legacy"))) {
    const twice =
      lines.length === 0
        ? "each message is checked twice"
        : `once the lines ${first ? "below" : "above"} are added each message would be checked twice`;
    text.push(
      `pre-commit still runs commit-msg.legacy on every commit, so ${twice} until it is deleted.`,
    );
  }
  return { found: true, first, text };
}

/** A skip: what was found, that nothing changed, the lines to add, and any stale launcher. */
function skip(context, skipped) {
  const { dryRun, commonHooks } = context;
  const status = skipped.status ?? "not installed";
  const stale = staleAdvice(commonHooks, skipped);
  const text = [
    `${CHECK_NAME}: ${status}, because ${skipped.why}.`,
    "Nothing was changed.",
    ...(stale.first ? stale.text : []),
    ...skipped.before,
    ...skipped.lines.map((line) => `    ${line}`),
    ...skipped.after,
    ...(stale.first ? [] : stale.text),
  ];
  if (dryRun) text.push("Dry run: nothing was written.");
  return {
    outcome: dryRun ? "would-skip" : "skipped",
    reason: skipped.reason,
    detail: skipped.detail,
    hooksDir: skipped.hooksDir,
    lines: skipped.lines,
    turnOn: skipped.turnOn,
    ownCommitlint: context.own ?? undefined,
    staleLauncher: stale.found,
    text,
  };
}

/**
 * What to say of the line for a hook that others run too, by whether it is in the file already, and the
 * command that is still to be run in this clone.
 */
function turnOnAdvice(isThere) {
  const others = "In any other repository the line runs nothing.";
  if (isTurnedOn()) {
    return {
      after: isThere
        ? []
        : [
            `This clone has that line turned on already. Each further clone whose commits are to be checked needs this command: ${TURN_ON}. ${others}`,
          ],
    };
  }
  const further = "Each further clone whose commits are to be checked needs that command too.";
  return {
    turnOn: TURN_ON,
    after: isThere
      ? [further]
      : [`To turn that line on in this clone, run: ${TURN_ON}`, `${further} ${others}`],
  };
}

/**
 * A skip with the lines for `file`, or with word that it has them already: `has` tells whether it
 * runs what a predicate knows. In a hook that is `shared` with other repositories, the toolkit's
 * line can be another project's, so it is never said to go.
 */
function skipForFile(context, skipped, { file, has: runsIt, entry, shared = false }) {
  const { own, check } = context;
  const has = (runs) => {
    try {
      return runsIt(runs);
    } catch {
      // Brackets in brackets, too many for the stack: not a file this can read for certain.
      return false;
    }
  };
  const found =
    own === null || skipped.reason === "own-commitlint"
      ? []
      : [`This project has its own commitlint configuration (${own}), and its rules come first.`];
  const isPlain = has(check.runs);
  const isGuarded = !isPlain && has(isLine(check.guarded));
  const isThere = isPlain || isGuarded;
  const { turnOn, after: turning } =
    isGuarded || (shared && !isThere) ? turnOnAdvice(isThere) : { after: [] };
  const toolkitsToo = own !== null && (has(runsCheck) || has(isGuardedCheck));
  const takeOut = toolkitsToo && !shared ? [takeOutAdvice(file, entry?.(), !isThere)] : [];
  const passBoth =
    toolkitsToo && shared
      ? [
          `That hook also runs ${CHECK_PATH} in this repository, so a message here has to pass both that check and commitlint.`,
        ]
      : [];
  if (!isThere) {
    return skip(context, {
      ...skipped,
      turnOn,
      before: [...found, ...takeOut, ...skipped.before],
      after: [...skipped.after, ...turning, ...check.note, ...passBoth],
    });
  }
  const after = skipped.whenThere ?? skipped.after;
  const isOn = isGuarded && turnOn === undefined;
  const state = isOn ? ", and it is turned on in this clone" : "";
  return skip(context, {
    ...skipped,
    status: "left as it is",
    turnOn,
    lines: [],
    before: [
      turnOn === undefined
        ? `${file} already has ${check.name}${state}, so there is nothing to add.`
        : `${file} already has ${check.name}, but it is not turned on in this clone, so it checks nothing here. To turn it on, run: ${turnOn}`,
      ...(isOn && after.length === 0 ? ["It runs on each commit in this clone."] : []),
      ...turning,
      ...(takeOut.length > 0 ? [...found, ...takeOut] : passBoth),
    ],
    after,
  });
}

/**
 * What to take out of a file that runs the toolkit's check. Where a manager has more than one line for
 * a command, it is all of them: with its command gone, the rest stops every commit.
 */
function takeOutAdvice(file, entry, linesFollow) {
  const { what = "the line", with: name, also = "" } = entry ?? {};
  const whole =
    name === undefined
      ? ""
      : ` with its ${name} (${ENTRY_NAME} in the lines this setup gives) and its settings,`;
  const replaced = name !== undefined && linesFollow ? " The lines below replace it." : "";
  return `Take out ${what} in ${file} that runs ${CHECK_PATH},${whole} because it blocks messages that the project's own rules accept.${replaced}${also}`;
}

function managerSkip(context, advice, staleCheck, hooksDir) {
  const { manager, found, file, has, entry, shared, step, lines, before, after } = advice;
  return skipForFile(
    context,
    {
      reason: "hook-manager",
      detail: manager,
      why: `${manager} runs this repository's git hooks (${found})`,
      staleCheck,
      hooksDir,
      lines,
      before,
      after,
      whenThere: step === undefined ? after : [`If ${manager} does not run it yet, run: ${step}`],
    },
    { file, has, entry, shared },
  );
}

/**
 * Step 2: core.hooksPath is set. Or, with the scope "link", the clone's hooks folder is a link out of its
 * git folder, and `value` is where it leads.
 */
function hooksPathSkip(context, setting) {
  const { top, own, check, commonHooks } = context;
  const value = setting.value;
  const isLinked = setting.scope === "link";
  const setTo = isLinked
    ? `this clone's hooks folder ${quoted(commonHooks)} is a link to`
    : "core.hooksPath is set to";
  const folder = value.replace(/[\\/]+$/, "");
  const resolved = resolveHooksPath(top, folder === "" ? value : folder);
  // The clone's own hooks folder can still be in use although core.hooksPath is set: the value
  // names it, from here or (a relative value) from the main worktree, or the value is seen by one
  // worktree or one command only. Its commit-msg is then a hook git runs, not a launcher left
  // behind, so as beside a manager only the names a hook is moved to are looked at for one.
  const ownFolder = sameFolder(resolved, commonHooks);
  const relative = folder !== "" && !path.isAbsolute(folder) && !/^~(\/|$)/.test(folder);
  const mainTop = relative && !ownFolder ? mainWorktree() : null;
  const ownFolderFromMain =
    mainTop !== null && sameFolder(path.resolve(mainTop, folder), commonHooks);
  const partial = setting.scope === "worktree" || setting.scope === "command";
  // The launcher blocks messages that a commitlint of the project's own accepts, so beside one it is
  // to be replaced. Behind a link it can be another clone's.
  const launcherThere = ownFolder && holdsLauncher(resolved);
  const replaced = launcherThere && own !== null && !isLinked;
  const inUse = ownFolder || ownFolderFromMain || partial;
  const staleCheck = inUse && !replaced ? "beside-manager" : "own-folder";
  const machineWide = !["local", "worktree", "link"].includes(setting.scope);
  if (path.basename(resolved) === "_" && isFile(path.join(resolved, "h"))) {
    const parent = path.posix.dirname(folder.replace(/\\/g, "/"));
    const userFile = parent === "." ? "commit-msg" : `${parent}/commit-msg`;
    const fullPath = path.join(path.dirname(resolved), "commit-msg");
    return managerSkip(
      context,
      huskyAdvice(
        check,
        isLinked ? `${setTo} ${quoted(value)}` : `core.hooksPath is ${quoted(value)}`,
        quoted(userFile),
        fullPath,
        machineWide || isShared(context, fullPath),
      ),
      staleCheck,
      undefined,
    );
  }
  const base = { reason: "hooks-path", detail: value, staleCheck, after: [] };
  const once = isLinked
    ? "once that link is replaced by a folder"
    : "once core.hooksPath is unset or points at a folder";
  const noFolder = [
    own === null
      ? `There is no line to add. The check runs ${once}, and this setup is run again.`
      : `There is no line to add. This project has its own commitlint configuration (${own}), and its rules come first. Run this setup again ${once}: it then says how to run that commitlint on each commit message.`,
  ];
  if (value === "/dev/null") {
    return skip(context, {
      ...base,
      why: `${setTo} /dev/null, which turns git hooks off here on purpose`,
      lines: [],
      before: noFolder,
    });
  }
  if (value === "") {
    // git joins the value and the hook name, so an empty value names a file at the root.
    return skip(context, {
      ...base,
      why: "core.hooksPath is set to an empty value, which names no hooks folder",
      lines: [],
      before: noFolder,
    });
  }
  const hookDisplay = quoted(`${folder === "" ? value : folder}/commit-msg`);
  const hookFile = path.join(resolved, "commit-msg");
  const hookExists = !replaced && fs.existsSync(hookFile);
  const outside = !machineWide && isShared(context, hookFile);
  const shared = machineWide || outside;
  const source =
    setting.scope === "local" || setting.scope === "worktree"
      ? "in this repository's git config"
      : setting.scope === "global" || setting.scope === "system"
        ? `in the ${setting.scope} git config`
        : setting.scope === "command"
          ? "on the command line or in the environment"
          : "";
  const found = `${setTo} ${quoted(value)}${source === "" ? "" : ` ${source}`}`;
  const forOthers = outside
    ? ", which is outside this project, so other repositories can use it too"
    : "";
  const why = machineWide
    ? `${found}, so git runs hooks from that folder for every repository on this machine that has no setting of its own`
    : !isLinked
      ? `${found}, so git runs this clone's hooks from that folder${forOthers}`
      : isDirectory(resolved)
        ? `${found}, so git runs hooks from that folder${outside ? ", and other repositories can use it too" : ""}`
        : `${found}, which does not exist`;
  if (ownFolderFromMain && !fs.existsSync(resolved)) {
    return skip(context, {
      ...base,
      why: `${found}, which names no folder in this linked worktree`,
      lines: [],
      before: [
        "git runs no commit-msg hook for commits made in this worktree, so their messages are not checked.",
        "In the main worktree core.hooksPath names the folder git uses anyway, so unsetting it makes git use that folder in every worktree. Then run this setup again.",
      ],
    });
  }
  if (launcherThere && own === null) {
    return skip(context, {
      ...base,
      status: "not refreshed",
      why,
      lines: [],
      before: [
        "That folder is this clone's own hooks folder, and the launcher an earlier run of this setup wrote there already runs the check on each commit.",
        isLinked
          ? "This setup keeps the clone's copy of the check there current only in the clone that the folder belongs to."
          : machineWide
            ? "This setup keeps the clone's copy of the check there current only when core.hooksPath is unset, and other repositories may use that setting too."
            : "core.hooksPath names the folder git uses anyway, so unsetting it lets this setup keep the clone's copy of the check there current.",
      ],
    });
  }
  // A line added to an existing hook exits on a block itself and goes first: without set -e a
  // failing command that is not the last one is ignored, and an exec further down would skip it.
  // A created file is just the two lines, so the check's exit is the hook's exit.
  const lines = hookExists
    ? [shared ? check.guarded : existingHookLine(check.run)]
    : ["#!/bin/sh", shared ? check.guarded : hookLine(check.run)];
  const before = hookExists
    ? `${check.purpose}, add this line to ${hookDisplay}, ${FIRST_COMMAND}, so it runs before anything that hook already runs:`
    : `${check.purpose}, create ${hookDisplay} with these lines and make it executable (${chmodCommand(hookFile)}), since git ignores a hook that is not executable:`;
  return skipForFile(
    context,
    {
      ...base,
      why,
      lines,
      before: [before],
      after: hookExists ? whenNotExecutable(hookFile) : [],
    },
    {
      file: hookDisplay,
      has: (runs) => hookExists && hookRuns(hookFile, runs),
      shared,
    },
  );
}

/**
 * Why a run in the work tree `top`, of the clone whose git folder is `common`, may not set up the
 * check of the project in `project`, or null. The hook stops every commit in the clone it is put in, so
 * that has to be the project's own, in any of its worktrees.
 */
function failedElsewhere(project, top, common) {
  // The way up from the project comes first. It is empty at a top folder, and has no line break.
  const place = runGit(["rev-parse", "--show-cdup", "--show-toplevel"], project).stdout || "";
  const up = place.indexOf("\n");
  if (up > 0) {
    const around = chomp(place.slice(up + 1));
    const here = sameFolder(process.cwd(), project);
    // The words are `outputease update`'s for the same case.
    return failed("not-the-top-folder", around, [
      `${CHECK_NAME}: not set up, because ${here ? "this folder" : quoted(project)} is inside the git repository ${quoted(around)}, and the check would apply to every commit there.`,
      `If this project should be a repository of its own, run \`git init\` in ${here ? "this folder" : "the project's folder"} first.`,
      "If it belongs to that repository, set the workflow up in its top folder instead.",
    ]);
  }
  if (sameFolder(gitAbsolutePath(["--git-common-dir"], project).path, common)) return null;
  return failed("not-the-top-folder", top, [
    `${CHECK_NAME}: not set up, because it was started in the git repository ${quoted(top)}, and this script belongs to another project.`,
    `Start it in that project's folder instead: ${quoted(project)}`,
  ]);
}

/**
 * The same where the .git at the top is a file or a link that leads to the .git folder of another
 * project. A linked worktree has a git folder of its own in there, a submodule's has another name, and so
 * most often has one that the user keeps elsewhere. One with the name .git counts as this project's when
 * its own config names this folder as its work tree. A downloaded folder cannot bring that along.
 */
function failedByLink(top, common) {
  try {
    if (fs.lstatSync(path.join(top, ".git")).isDirectory()) return null;
    const real = fs.realpathSync(common);
    const other = path.dirname(real);
    if (path.basename(identity(common)) !== ".git" || sameFolder(other, top)) return null;
    if (!sameFolder(gitAbsolutePath(["--git-dir"]).path, real)) return null;
    const named = runGit(["config", "--local", "--get", "core.worktree"]);
    if (named.status === 0 && sameFolder(path.resolve(real, chomp(named.stdout)), top)) return null;
    return failed("not-the-top-folder", other, [
      `${CHECK_NAME}: not set up, because the .git in ${quoted(top)} leads to the .git folder in ${quoted(other)}, which looks like another project's, and the check would apply to every commit there.`,
      `If you keep this project's own git folder there, say so with this command, then run this setup again: git config core.worktree ${shellWord(top)}`,
      "If this project should be a repository of its own, remove that .git, run `git init` in this folder, then run this setup again.",
      `If it belongs to that repository, set the workflow up in ${quoted(other)} instead.`,
    ]);
  } catch {
    return null;
  }
}

/** Detection steps 1 to 8. */
function decide(dryRun) {
  const inside = runGit(["rev-parse", "--is-inside-work-tree"]);
  if (inside.error) {
    const missing = inside.error.code === "ENOENT";
    return failed(missing ? "git-missing" : "git-failed", gitFault(inside), [
      missing
        ? `${CHECK_NAME}: not set up, because git was not found on the PATH. Install git, or put it on the PATH, then run this setup again.`
        : `${CHECK_NAME}: not set up, because git could not run: ${gitFault(inside)}`,
      ...(missing ? [] : [AGAIN]),
    ]);
  }
  // These are its words for none here and none above. Any other is about one that it would not open.
  if (inside.status !== 0 && !inside.stderr.includes("not a git repository (or any ")) {
    return failed("git-failed", gitFault(inside), [
      `${CHECK_NAME}: not set up, because git could not work in ${quoted(process.cwd())}.`,
      "It said:",
      ...gitsWords(inside),
      AGAIN,
    ]);
  }
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return failed("not-a-work-tree", process.cwd(), [
      `${CHECK_NAME}: not set up, because ${quoted(process.cwd())} is not inside a git work tree.`,
      "Run this setup from the project's folder, in a git repository with a work tree.",
    ]);
  }
  const topRun = runGit(["rev-parse", "--show-toplevel"]);
  if (topRun.error || topRun.status !== 0) {
    return failed("git-failed", gitFault(topRun), [
      `${CHECK_NAME}: not set up, because git could not name the top folder: ${gitFault(topRun)}`,
      AGAIN,
    ]);
  }
  const top = chomp(topRun.stdout);
  const common = gitAbsolutePath(["--git-common-dir"]);
  if (common.fault) {
    return failed("git-failed", common.fault, [
      `${CHECK_NAME}: not set up, because git could not name the clone's git folder: ${common.fault}`,
      AGAIN,
    ]);
  }
  if (PROJECT !== null && !sameFolder(PROJECT, top)) {
    const elsewhere = failedElsewhere(PROJECT, top, common.path);
    if (elsewhere !== null) return elsewhere;
  }
  const byLink = failedByLink(top, common.path);
  if (byLink !== null) return byLink;
  const own = findOwnCommitlint(top);
  const commonHooks = path.join(common.path, "hooks");
  const context = {
    dryRun,
    top,
    common: common.path,
    commonHooks,
    own,
    check: chooseCheck(own),
  };

  // Step 2, before the hooks folder is resolved: a set core.hooksPath moves it.
  const setting = readHooksPath();
  if (setting.fault) {
    return failed("git-failed", setting.fault, [
      `${CHECK_NAME}: not set up, because git could not read core.hooksPath: ${setting.fault}`,
      AGAIN,
    ]);
  }
  if (setting.value !== null) return hooksPathSkip(context, setting);
  const linked = linkedHooks(common.path);
  if (linked !== null) return hooksPathSkip(context, { value: linked, scope: "link" });

  const hooks = gitAbsolutePath(["--git-path", "hooks"]);
  if (hooks.fault) {
    return failed("git-failed", hooks.fault, [
      `${CHECK_NAME}: not set up, because git could not name the hooks folder: ${hooks.fault}`,
      AGAIN,
    ]);
  }
  const hooksDir = hooks.path;
  const hookFile = path.join(hooksDir, "commit-msg");
  // A hook in this clone can be a link to a file that other repositories run too.
  const shared = isShared(context, hookFile);
  const { guarded, run } = context.check;
  const line = shared ? guarded : existingHookLine(run);

  // Step 3.
  const managerFiles = findManagerFiles(context);
  if (managerFiles !== null) return managerSkip(context, managerFiles, "own-folder", hooksDir);

  // Step 4.
  if (own !== null) {
    const chmod = `make it executable (${chmodCommand(hookFile)})`;
    const replaced = holdsLauncher(hooksDir);
    const before = replaced
      ? `${context.check.purpose}, create ${quoted(hookFile)} with these lines and ${chmod}:`
      : `${context.check.purpose}, put these lines in ${quoted(hookFile)} and ${chmod}. If a commit-msg hook is already there, add only the second line to it, ${FIRST_COMMAND}, so it runs before anything that hook already runs:`;
    return skipForFile(
      context,
      {
        reason: "own-commitlint",
        detail: own,
        why: `this project has its own commitlint configuration (${own}), and its rules come first`,
        staleCheck: "own-folder",
        hooksDir,
        // The second line is also the one for an existing hook.
        lines: ["#!/bin/sh", line],
        before: [before],
        after: [],
        whenThere: whenNotExecutable(hookFile),
      },
      { file: quoted(hookFile), has: (runs) => !replaced && hookRuns(hookFile, runs), shared },
    );
  }

  // Steps 5 to 7: what is already in the hooks folder's commit-msg.
  let present = false;
  try {
    fs.lstatSync(hookFile);
    present = true;
  } catch {
    present = false;
  }
  if (present) {
    const text = readText(hookFile) ?? "";
    if (text.includes(LAUNCHER_MARKER)) return refresh(hooksDir, dryRun);
    const marked = managerByMarker(context, text, hookFile);
    if (marked !== null) return managerSkip(context, marked, "beside-manager", hooksDir);
    return skipForFile(
      context,
      {
        reason: "foreign-hook",
        detail: hookFile,
        why: `${quoted(hookFile)} is a commit-msg hook this setup did not write`,
        hooksDir,
        lines: [line],
        before: [
          `To check each commit message, add this line to that hook, ${FIRST_COMMAND}, so it runs before anything the hook already runs:`,
        ],
        after: whenNotExecutable(hookFile),
      },
      { file: "That hook", has: (runs) => hookRuns(hookFile, runs), shared },
    );
  }

  // Step 8. Where another tool was faster, its hook decides.
  return install(hooksDir, dryRun) ?? decide(dryRun);
}

/** --dry-run and --json; anything else is a usage fault. Returns the options, with any fault. */
function parseArgs(args) {
  const options = { dryRun: false, json: false };
  for (const arg of args) {
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--json") {
      options.json = true;
    } else {
      const fault = arg.startsWith("-") ? `unknown option ${arg}` : `unexpected argument ${arg}`;
      return { ...options, fault };
    }
  }
  return options;
}

function report(result, json) {
  const human = `${result.text.map(printable).join("\n")}\n`;
  if (json) {
    const out = { outcome: result.outcome };
    if (result.reason !== undefined) out.reason = result.reason;
    if (result.detail !== undefined) out.detail = result.detail;
    if (result.hooksDir !== undefined) out.hooksDir = result.hooksDir;
    out.lines = result.lines;
    if (result.turnOn !== undefined) out.turnOn = result.turnOn;
    if (result.ownCommitlint !== undefined) out.ownCommitlint = result.ownCommitlint;
    out.staleLauncher = result.staleLauncher;
    // In JSON those codes are the characters themselves.
    process.stdout.write(`${printable(JSON.stringify(out))}\n`);
    process.stderr.write(human);
  } else if (result.outcome === "failed") {
    process.stderr.write(human);
  } else {
    process.stdout.write(human);
  }
}

function main(args) {
  const options = parseArgs(args);
  if (options.fault !== undefined) {
    report(
      failed("usage", options.fault, [`${CHECK_NAME} setup: ${options.fault}`, USAGE]),
      options.json,
    );
    return 2;
  }
  const result = decide(options.dryRun);
  report(result, options.json);
  return result.outcome === "failed" ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  const why = error && error.message ? error.message : String(error);
  process.stderr.write(`${printable(`${CHECK_NAME} setup could not run: ${why}`)}\n${AGAIN}\n`);
  process.exitCode = 1;
}
