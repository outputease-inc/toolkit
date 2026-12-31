import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { readPlainFile } from "../plain-file";
import type { NoCommitCheck, PackageManagerName } from "../schema/scaffold";
import { runGit } from "../workflow/git";
import { PACKAGE_MANAGERS } from "./context";
import { type RenderedFile, renderTemplate } from "./renderer";
import { commitCheckCommand } from "./template-tokens";
import { entryAt } from "./writer";

/** What simple-git-hooks reads first in a project: its commit check, and that all other hooks stay. */
export const HOOK_CONFIG = ".simple-git-hooks.cjs";

/** That file as a new project on this package manager gets it, for one that has none yet. */
export const renderHookConfig = (pm: PackageManagerName): RenderedFile => ({
  relativePath: HOOK_CONFIG,
  content: renderTemplate(`automation/${HOOK_CONFIG}.eta`, {
    commitCheck: commitCheckCommand(PACKAGE_MANAGERS[pm]),
  }),
});

/** What each hook of simple-git-hooks has in it (2.11 to 2.14): the user's way to turn it off. */
const SIMPLE_GIT_HOOKS_MARK = "SKIP_SIMPLE_GIT_HOOKS";

/** A line that runs commitlint. One that only names it in a comment does not. */
const RUNS_COMMITLINT = /^[^#\n]*commitlint/m;

/** The text of a hook that simple-git-hooks did not write. One that cannot be read is somebody's too. */
function usersHook(hook: string): string | undefined {
  try {
    if (entryAt(hook) === undefined) return undefined;
    const text = readPlainFile(hook).toString("utf8");
    return text.includes(SIMPLE_GIT_HOOKS_MARK) ? undefined : text;
  } catch {
    return "";
  }
}

/**
 * Why the project has no commit check of its own in the repository whose top folder is `dir`. The path
 * counts from there where it is below it, and is whole where it is not.
 *
 * The project's `.simple-git-hooks.cjs` finds the same at each install, and sets nothing up: a change to one
 * of the two has to be made in the other.
 */
export function whyNoCommitCheck(dir: string): NoCommitCheck | undefined {
  const gitDir = join(dir, ".git");
  if (entryAt(gitDir) === undefined) return undefined;
  const folderOf = (...question: string[]): string | undefined => {
    const run = runGit(dir, ["--git-dir", gitDir, ...question]);
    return run.status === 0 ? resolve(dir, run.stdout.replace(/\r?\n$/, "")) : undefined;
  };
  // With core.hooksPath, git reads its hooks from another folder than the one in .git.
  const read = folderOf("rev-parse", "--git-path", "hooks");
  const common = folderOf("rev-parse", "--git-common-dir");
  if (read === undefined || common === undefined) return undefined;
  const usual = join(common, "hooks");

  const found = (why: NoCommitCheck["why"], path: string): NoCommitCheck => {
    const below = relative(dir, path);
    const isBelow = below.split(sep)[0] !== ".." && !isAbsolute(below);
    return { why, path: isBelow ? below.replaceAll(sep, "/") : path };
  };
  const [hook, other] = [join(read, "commit-msg"), join(usual, "commit-msg")];
  const text = usersHook(hook);
  if (text !== undefined) return found(RUNS_COMMITLINT.test(text) ? "own-check" : "own-hook", hook);
  // simple-git-hooks knows the repository's own core.hooksPath, and no other.
  if (read !== usual && read !== folderOf("config", "--local", "core.hooksPath")) {
    return found("other-folder", read);
  }
  // An older one writes there, whatever core.hooksPath says.
  return usersHook(other) === undefined ? undefined : found("own-hook", other);
}
