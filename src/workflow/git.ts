/**
 * The setups' own git calls: where a folder stands, `git init` (research R5; D7;
 * contracts/cli-workflow.md §3), and a new project's first commit.
 */
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { envWithKnownGitDirs } from "../platform";

const TIMEOUT_MS = 10_000;
/** A commit reads every file, and waits for the user's own hooks and signing program. */
const COMMIT_TIMEOUT_MS = 60_000;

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
 * What makes git read every path in one way, as `git --literal-pathspecs` does for its hooks. Then `:/` is a
 * file name, and `git check-ignore` stops with an error.
 */
const PATHSPEC_VARIABLES = [
  "GIT_LITERAL_PATHSPECS",
  "GIT_GLOB_PATHSPECS",
  "GIT_NOGLOB_PATHSPECS",
  "GIT_ICASE_PATHSPECS",
];

/**
 * Without these, git fetches an object that a partial clone left out as soon as it wants to read it,
 * and starts what the repository's own config names for that. An older git knows only the second.
 */
const NO_FETCH = { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" };

/**
 * The user's own environment, with git found where `isGitAvailable` finds it, and no repository but
 * the folder's own.
 */
function userEnv(): NodeJS.ProcessEnv {
  const env = envWithKnownGitDirs();
  for (const name of REPOSITORY_VARIABLES) delete env[name];
  return env;
}

/**
 * The environment for a git command about one folder: the user's, but nothing is fetched, paths are read as
 * git reads them by itself, and its messages are untranslated, because some are read here.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...userEnv(), ...NO_FETCH, LC_ALL: "C" };
  for (const name of PATHSPEC_VARIABLES) delete env[name];
  return env;
}

/**
 * Runs git in a folder, with `input` on its standard input. It never throws.
 *
 * Without the setting, git starts whatever program the repository's own config names there, as soon as a
 * command reads the index.
 */
export function runGit(
  cwd: string,
  args: readonly string[],
  input = "",
  { timeoutMs = TIMEOUT_MS, env = gitEnv() }: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): SpawnSyncReturns<string> {
  return spawnSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    env,
    encoding: "utf8",
    input,
    timeout: timeoutMs,
    // The default is less than the list of a large project's files.
    maxBuffer: Number.POSITIVE_INFINITY,
  });
}

/** Why git did not do it, in its own words where it has any. */
export function complaint(
  { error, status, stderr, stdout }: SpawnSyncReturns<string>,
  timeoutMs = TIMEOUT_MS,
): string {
  if (error !== undefined && error !== null) {
    if ((error as NodeJS.ErrnoException).code !== "ETIMEDOUT") return error.message;
    // A hook or a signing program may have said what it waits for.
    const words = stderr.trim();
    return `git did not finish within ${timeoutMs / 1000} seconds${words && `: ${words}`}`;
  }
  // "nothing to commit" goes to standard output.
  return stderr.trim() || stdout.trim() || `git exited with ${status}`;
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
  // What it wrote before it was stopped is no answer.
  if (run.status === null) return { kind: "fault", said };
  if (/^fatal: not a git repository \(or any /im.test(said)) return { kind: "outside" };
  if (/^fatal: this operation must be run in a work tree/im.test(said)) {
    return { kind: "no-work-tree" };
  }
  return { kind: "fault", said };
}

/**
 * Runs `git init` in an existing folder, which the caller has decided on. Returns null once git
 * accepts the folder as the top of a repository, else what git said.
 *
 * With `branch` the repository starts on it, whatever the user's `init.defaultBranch` says. That is
 * for a folder in no repository yet: in one with commits it would move HEAD.
 */
export function initRepository(dir: string, { branch }: { branch?: string } = {}): string | null {
  const run = runGit(dir, ["init"]);
  if (run.status !== 0) return complaint(run);
  // On a drive whose files all belong to somebody else, git init works and git then refuses it.
  const position = gitPosition(dir);
  if (position.kind === "fault") return position.said;
  if (position.kind !== "top") return "git init made no repository in this folder";
  if (branch === undefined) return null;
  // `git init -b` needs git 2.28.
  const head = runGit(dir, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
  return head.status === 0 ? null : complaint(head);
}

/** Without it, git makes a name and an email up from the machine's where the user has set none. */
const OWN_NAME_ONLY = ["-c", "user.useConfigOnly=true"];

/** Whether git knows whose name to put on a commit in this folder. */
export function hasIdentity(dir: string): boolean {
  return ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"].every(
    (name) => runGit(dir, [...OWN_NAME_ONLY, "var", name]).status === 0,
  );
}

/**
 * Commits everything in the repository that git does not ignore. `dir` is its top folder. Returns null
 * once the commit exists, else what git said. The files of a refused commit stay staged.
 *
 * The user's own hooks and signing settings apply: they may refuse the commit, and are never passed by.
 * They run in the user's own environment, as when the user commits by hand, so a hook may fetch. This
 * is for a repository that `initRepository` has made, whose config nobody else has written.
 */
export function commitAll(
  dir: string,
  message: string,
  { timeoutMs = COMMIT_TIMEOUT_MS }: { timeoutMs?: number } = {},
): string | null {
  const add = runGit(dir, ["add", "-A"], "", { timeoutMs });
  if (add.status !== 0) return complaint(add, timeoutMs);
  const commit = runGit(dir, [...OWN_NAME_ONLY, "commit", "-q", "-m", message], "", {
    timeoutMs,
    env: userEnv(),
  });
  return commit.status === 0 ? null : complaint(commit, timeoutMs);
}
