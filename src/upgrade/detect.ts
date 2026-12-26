import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";

/** The install that the running CLI is part of. For a project's own copy, `dir` is that project. */
export type Install =
  | { kind: "project"; dir: string }
  | { kind: "bun" | "npm" | "pnpm" | "yarn" | "bunx" | "npx" | "unknown" };

/** Where a project has its own copy of the toolkit. */
export const PACKAGE_DIR = "node_modules/@outputease/toolkit";

/** How each tool lays out what it installs or runs, in a path with forward slashes. */
const LAYOUTS: readonly [RegExp, Exclude<Install["kind"], "project" | "unknown">][] = [
  [/\/\.bun\/install\/global\//, "bun"],
  [/\/bunx-[^/]*\//, "bunx"],
  [/\/_npx\//, "npx"],
  // The second is where newer versions keep the files that a global install links to.
  [/\/pnpm\/(global|store)\//, "pnpm"],
  // On Windows it is `Yarn/Data/global`.
  [/\/yarn\/(data\/)?global\//i, "yarn"],
  // The second is npm's own folder on Windows, which has no `lib`.
  [/\/(lib|npm)\/node_modules\/@outputease\/toolkit\//, "npm"],
];

const withSlashes = (path: string) => path.replace(/\\/g, "/");

/** `dir` and every folder above it, nearest first. */
export function withAncestors(dir: string): string[] {
  const parent = dirname(dir);
  return parent === dir ? [dir] : [dir, ...withAncestors(parent)];
}

/**
 * Which install the module at `runningPath` is part of, by where it is. That is a guess, except for Bun
 * and for a project's own copy, so a caller prints a command for the others and runs none.
 *
 * The project comes first: with pnpm its copy can be a link into the store that global installs use.
 */
export function detectInstall(
  runningPath: string,
  deps: { cwd: string; realpath?: (path: string) => string },
): Install {
  const path = withSlashes(runningPath);
  const end = path.lastIndexOf(`/${PACKAGE_DIR}/`);
  // A clone of the repository, or a link to one.
  if (end === -1) return { kind: "unknown" };

  // The native one, because on Windows it gives the letters of a path as the disk has them.
  const realpath = deps.realpath ?? realpathSync.native;
  const realDir = (dir: string) => {
    try {
      return withSlashes(realpath(dir));
    } catch {
      return undefined;
    }
  };
  const running = realDir(`${path.slice(0, end)}/${PACKAGE_DIR}`);
  if (running !== undefined) {
    const holdsIt = (dir: string) => realDir(join(dir, PACKAGE_DIR)) === running;
    const dir = withAncestors(deps.cwd).find(holdsIt);
    if (dir !== undefined) return { kind: "project", dir };
  }
  return { kind: LAYOUTS.find(([layout]) => layout.test(path))?.[1] ?? "unknown" };
}
