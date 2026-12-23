/**
 * The setup's own git calls: where a folder stands, and `git init` (research R5; D7;
 * contracts/cli-workflow.md §3).
 */
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { envWithKnownGitDirs } from "../speckit/install";

const TIMEOUT_MS = 10_000;

/** What points git at a repository other than the folder's own. Git sets these for its hooks. */
const REPOSITORY_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
];

/**
 * Without these, git fetches an object that a partial clone left out as soon as it wants to read it,
 * and starts what the repository's own config names for that. An older git knows only the second.
 */
const NO_FETCH = { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" };

/**
 * The environment for a git command about one folder: git found where `isGitAvailable` finds it,
 * no repository but the folder's own, nothing fetched, and git's messages untranslated, because
 * some are read here.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  const env = envWithKnownGitDirs();
  for (const name of REPOSITORY_VARIABLES) delete env[name];
  return { ...env, ...NO_FETCH, LC_ALL: "C" };
}

/**
 * Runs git in a folder, with `input` on its standard input. It never throws.
 *
 * Without the setting, git starts whatever program the repository's own config names there, as soon as a
 * command reads the index.
 */
export function runGit(cwd: string, args: readonly string[], input = ""): SpawnSyncReturns<string> {
  return spawnSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    env: gitEnv(),
    encoding: "utf8",
    input,
    timeout: TIMEOUT_MS,
    // The default is less than the list of a large project's files.
    maxBuffer: Number.POSITIVE_INFINITY,
  });
}

/** Why git did not do it, in its own words where it has any. */
function complaint({ error, status, stderr }: SpawnSyncReturns<string>): string {
  if (error !== undefined && error !== null) return error.message;
  return stderr.trim() || `git exited with ${status}`;
}

/**
 * git's one complaint with a command in it for the user: somebody else owns the folder. On Windows it
 * also says who does. No name in it has a line break, or it would not fit: git has the name in it at
 * the start and at the end.
 */
const NOT_THE_OWNER =
  /^fatal: detected dubious ownership in repository at '.*'\n(?:'.*' is owned by:\n\t.*\nbut the current user is:\n\t.*\n|'.*' is on a file system that does not record ownership\n)?To add an exception for this directory, call:\n\n\tgit config --global --add safe\.directory .*$/;

/**
 * What git said, as lines of a message, each set in. Only the lines that are known to be git's own
 * are kept apart. A name in its words can hold a line break too, and what comes after that, for
 * example a command to copy, must not pass for advice.
 */
export function gitsWords(said: string): string[] {
  const lines = NOT_THE_OWNER.test(said) ? said.split("\n") : [said];
  return lines.map((line) => `  ${line.replace(/^\t/, "  ")}`.trimEnd());
}

/** Where a folder stands in git. */
export type GitPosition =
  /** In no repository. The one answer that may lead to `git init` without a question. */
  | { kind: "outside" }
  | { kind: "top"; top: string }
  /** Below the top folder of a work tree. */
  | { kind: "inside"; top: string }
  /** In a bare repository, or inside a `.git` folder. */
  | { kind: "no-work-tree" }
  /** git would not say, for example because somebody else owns the repository. */
  | { kind: "fault"; said: string };

/**
 * Asks git where a folder stands. The folder must exist.
 *
 * Only the words git uses for "none here, and none above" count as outside. Any other failure is a
 * repository git found and would not open, where `git init` could write into it.
 */
export function gitPosition(dir: string): GitPosition {
  // The way up comes first: it is empty at the top folder, and holds no line break even when the
  // folder's name does. Comparing the two paths instead would trip over links, letter case and
  // Windows' short names.
  const run = runGit(dir, ["rev-parse", "--show-cdup", "--show-toplevel"]);
  if (run.status === 0) {
    const firstBreak = run.stdout.indexOf("\n");
    const up = run.stdout.slice(0, firstBreak).trim();
    const top = run.stdout.slice(firstBreak + 1).replace(/\r?\n$/, "");
    return { kind: up === "" ? "top" : "inside", top };
  }
  const said = complaint(run);
  if (/^fatal: not a git repository \(or any /im.test(said)) return { kind: "outside" };
  if (/^fatal: this operation must be run in a work tree/im.test(said)) {
    return { kind: "no-work-tree" };
  }
  return { kind: "fault", said };
}

/**
 * Runs `git init` in an existing folder, which the caller has decided on. Returns null once git
 * accepts the folder as the top of a repository, else what git said.
 */
export function initRepository(dir: string): string | null {
  const run = runGit(dir, ["init"]);
  if (run.status !== 0) return complaint(run);
  // On a drive whose files all belong to somebody else, git init works and git then refuses it.
  const position = gitPosition(dir);
  if (position.kind === "top") return null;
  return position.kind === "fault" ? position.said : "git init made no repository in this folder";
}
