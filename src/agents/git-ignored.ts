import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { crossesLink } from "../scaffold/writer";
import { withAncestors } from "../upgrade/detect";
import { complaint, gitPosition, runGit } from "../workflow/git";

/** What git listed, or `fault`: why it did not, in its own words. */
type Answer = { listed: string[] } | { fault: string };

/**
 * Run git in `repoRoot` and split NUL-delimited stdout. Every call site passes
 * `-z`: git C-quotes paths containing non-ASCII or special bytes in its default
 * line output, which would break the path round-trip these comparisons depend on.
 */
function gitZ(repoRoot: string, args: string[], input?: string): Answer {
  const result = runGit(repoRoot, args, input);
  // check-ignore exits 1 when nothing matched — a valid empty answer. Anything
  // else (128 = not a work tree, null + error = no git) means "can't tell".
  if (result.status !== 0 && result.status !== 1) return { fault: complaint(result) };
  return { listed: result.stdout.split("\0").filter(Boolean) };
}

/** Whether `dir` is in a repository, also in one that git cannot read. */
export const isInRepository = (dir: string): boolean =>
  withAncestors(dir).some((folder) => existsSync(join(folder, ".git")));

/** What git has of a project, by path in there, or why it could not say. */
export type Index =
  | {
      tracked: ReadonlySet<string>;
      /** With a slash at the end. */
      submodules: string[];
      /**
       * The folders, with a slash at the end or empty for all, that git knows the rules of only from its
       * index: a sparse checkout can leave a `.gitignore` out. Or the project is in a submodule that is not
       * checked out, and git says so only with its index.
       */
      withIndex: string[];
    }
  | { fault: string };

export function indexOf(repoRoot: string): Index {
  // The way down from the top of the repository, whose rules hold for the project too.
  const way = runGit(repoRoot, ["rev-parse", "--show-prefix"]);
  if (way.status !== 0) return { fault: complaint(way) };
  const prefix = way.stdout.replace(/\r?\n$/, "");
  const index = gitZ(repoRoot, ["ls-files", "-s", "-t", "-z", "--full-name", "--", ":/"]);
  if ("fault" in index) return index;
  const tracked = new Set<string>();
  const submodules: string[] = [];
  const withIndex: string[] = [];
  /** For a folder of the repository: around the project, in it, or beside it. */
  const needsIndex = (folder: string) => {
    if (prefix.startsWith(folder)) withIndex.push("");
    else if (folder.startsWith(prefix)) withIndex.push(folder.slice(prefix.length));
  };
  for (const entry of index.listed) {
    // `<tag> <mode> <hash> <stage>\t<path>`
    const path = entry.slice(entry.indexOf("\t") + 1);
    const isSubmodule = entry.startsWith("160000 ", 2);
    if (isSubmodule && prefix.startsWith(`${path}/`)) needsIndex(`${path}/`);
    if (entry.startsWith("S ") && posix.basename(path) === ".gitignore") {
      needsIndex(path.slice(0, -".gitignore".length));
    }
    if (!path.startsWith(prefix)) continue;
    const own = path.slice(prefix.length);
    tracked.add(own);
    if (isSubmodule) submodules.push(`${own}/`);
  }
  return { tracked, submodules, withIndex };
}

/** The submodules in `repoRoot`, by path with a slash at the end. None where git cannot say. */
export function submodulesIn(repoRoot: string): string[] {
  const index = indexOf(repoRoot);
  return "fault" in index ? [] : index.submodules;
}

/**
 * Of the project paths `paths`, those that git ignores AND does not track, so that no commit
 * brings them to anybody else. A file in a submodule goes by the rules in there. None where git
 * cannot say: `onFault` gets its words then, unless there is no repository to ask about, or only a
 * submodule has the fault. Whoever asks more than once can pass the `index` along.
 */
export function ignoredByGit(
  repoRoot: string,
  paths: readonly string[],
  onFault: (said: string) => void = () => {},
  index?: Index,
): Set<string> {
  if (paths.length === 0) return new Set();
  const has = index ?? indexOf(repoRoot);
  const noAnswer = (said: string) => {
    if (isInRepository(repoRoot)) onFault(said);
    return new Set<string>();
  };
  if ("fault" in has) return noAnswer(has.fault);

  const own: string[] = [];
  const inSubmodules = new Map<string, string[]>(has.submodules.map((folder) => [folder, []]));
  for (const path of paths) {
    const folder = has.submodules.find((submodule) => path.startsWith(submodule));
    if (folder === undefined) own.push(path);
    else inSubmodules.get(folder)?.push(path.slice(folder.length));
  }

  // With its index, git compares each path with every file that it has, which in a large project takes
  // minutes.
  const needsIndex = has.withIndex.some((folder) => own.some((path) => path.startsWith(folder)));
  const ask = (asked: readonly string[]): Answer =>
    asked.length === 0
      ? { listed: [] }
      : gitZ(
          repoRoot,
          ["check-ignore", ...(needsIndex ? [] : ["--no-index"]), "-z", "--stdin"],
          asked.map((path) => `${path}\0`).join(""),
        );
  let answer = ask(own);
  if ("fault" in answer) {
    // git has no answer for a path behind a link, and then none for the others either.
    answer = ask(own.filter((path) => !crossesLink(repoRoot, posix.dirname(path))));
  }
  const ignored =
    "fault" in answer
      ? noAnswer(answer.fault)
      : new Set(answer.listed.filter((path) => !has.tracked.has(path)));

  for (const [folder, inside] of inSubmodules) {
    const dir = join(repoRoot, folder);
    if (inside.length === 0 || crossesLink(repoRoot, folder)) continue;
    // In one that is not checked out, git would answer for the project around it.
    if (gitPosition(dir).kind !== "top") continue;
    for (const path of ignoredByGit(dir, inside)) ignored.add(`${folder}${path}`);
  }
  return ignored;
}
