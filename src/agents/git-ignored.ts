import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { crossesLink } from "../scaffold/writer";
import { withAncestors } from "../upgrade/detect";
import { complaint, runGit } from "../workflow/git";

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

const isInRepository = (dir: string): boolean =>
  withAncestors(dir).some((folder) => existsSync(join(folder, ".git")));

/** The submodules in `repoRoot`, by path with a slash at the end. None where git cannot say. */
export function submodulesIn(repoRoot: string): string[] {
  const index = gitZ(repoRoot, ["ls-files", "-s", "-z"]);
  // `160000 <commit> 0\t<path>`
  return ("listed" in index ? index.listed : [])
    .filter((line) => line.startsWith("160000 "))
    .map((line) => `${line.slice(line.indexOf("\t") + 1)}/`);
}

/**
 * Those of `paths` that this repository can have. git has no answer for one in a submodule or behind a
 * link, and then none for the others either.
 */
function ownPaths(repoRoot: string, paths: readonly string[]): string[] {
  const submodules = submodulesIn(repoRoot);
  return paths.filter(
    (path) =>
      !submodules.some((folder) => path.startsWith(folder)) &&
      !crossesLink(repoRoot, posix.dirname(path)),
  );
}

/**
 * Of the project paths `paths`, those that git ignores AND does not track, so that no commit
 * brings them to anybody else. None where git cannot say: `onFault` gets its words then, unless
 * there is no repository to ask about.
 *
 * `git check-ignore` is already index-aware and won't report a tracked path, so
 * `ls-files` is defense in depth for a `!` un-ignore whitelist or a `git add -f`.
 */
export function ignoredByGit(
  repoRoot: string,
  paths: readonly string[],
  onFault: (said: string) => void = () => {},
): Set<string> {
  const ask = (asked: readonly string[]): Answer =>
    asked.length === 0
      ? { listed: [] }
      : gitZ(
          repoRoot,
          ["check-ignore", "-z", "--stdin"],
          asked.map((path) => `${path}\0`).join(""),
        );
  let answer = ask(paths);
  if ("fault" in answer) {
    if (!isInRepository(repoRoot)) return new Set();
    answer = ask(ownPaths(repoRoot, paths));
  }
  if ("fault" in answer) {
    onFault(answer.fault);
    return new Set();
  }
  const { listed } = answer;
  if (listed.length === 0) return new Set();
  const inIndex = gitZ(repoRoot, ["ls-files", "-z", "--", ...listed]);
  const tracked = new Set("listed" in inIndex ? inIndex.listed : []);
  return new Set(listed.filter((rel) => !tracked.has(rel)));
}
