import { existsSync, realpathSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import type { GeneratedFile } from "../agents/generate";
import { escapesTarget } from "../scaffold/writer";
import { type Baseline, baselineHash } from "./baseline";
import { isAsRendered } from "./commit";
import { contentAfter, startedHooks } from "./hook-settings";
import { isPathInScope, type UpdateScope } from "./manifest";
import type { PlannedAction } from "./types";

export const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();

/**
 * Those of `paths` that are a file in the project still, in path order. They are files that the toolkit
 * wrote once and has no more: an update deletes nothing, so it names them. The paths are from the
 * project's record, which can say anything, so one where the toolkit never writes is left out.
 */
export function stillThere(
  projectRoot: string,
  paths: readonly string[],
  scope: UpdateScope,
): string[] {
  const realRoot = realpathSync(projectRoot);
  return paths
    .filter(
      (path) =>
        posix.normalize(path.replaceAll("\\", "/")) === path &&
        isPathInScope(path, scope) &&
        isFile(join(projectRoot, path)) &&
        !escapesTarget(resolve(projectRoot, path), realRoot),
    )
    .sort();
}

export interface RetiredOptions {
  projectRoot: string;
  /** The record of what the toolkit wrote here. */
  previous: Baseline;
  /** The paths that it writes now. */
  shipped: ReadonlySet<string>;
  scope: UpdateScope;
  /** What is generated from `.agents/`, where the project has it. */
  generated: readonly GeneratedFile[];
  actions: readonly PlannedAction[];
}

export interface Retired {
  /** For the summary, in path order: the files, and what is generated from them. */
  retired: string[];
  /** Those of them that the user changed. An edit in `.agents/` is not told of its copy too. */
  retiredEdits: string[];
  /**
   * The recorded hooks that the project still starts, so that nobody is told to delete one that is in use.
   * They have to stay in the record, for the run after which nothing starts them.
   */
  inUse: Baseline;
}

/** What an app project has of files that the toolkit has no more, once `actions` are done. */
export async function findRetired(opts: RetiredOptions): Promise<Retired> {
  const { projectRoot, previous, shipped, scope, generated, actions } = opts;
  // A record from before `agents migrate` has a file by the path of what is generated from it now.
  const sourceOf = new Map(generated.map(({ path, source }) => [path, source]));
  const recorded = new Map(
    Object.entries(previous).map(([path, hash]) => [sourceOf.get(path) ?? path, { path, hash }]),
  );
  const dropped = [...recorded.keys()].filter((path) => !shipped.has(path));
  const files = stillThere(projectRoot, dropped, scope);
  const copies = generated.filter(({ source }) => files.includes(source));
  const paths = [...files, ...copies.map(({ path }) => path)];
  const started = await startedHooks(projectRoot, paths, actions);
  // A hook in .agents/ is started by way of its copy.
  const sources = copies.filter(({ path }) => started.includes(path)).map(({ source }) => source);
  const used = new Set([...started, ...sources]);
  const retired = paths.filter((path) => !used.has(path)).sort();

  // A copy with an edit of its own is one that this run keeps.
  const kept = actions.filter((action) => !isAsRendered(action)).map((action) => action.targetPath);
  const edited = new Set(kept.filter((path) => copies.some((copy) => copy.path === path)));
  for (const file of files) {
    const last = recorded.get(file);
    if (!last) continue;
    // By the path that it was recorded for: what `agents migrate` made of its text is no edit.
    const content = await contentAfter(projectRoot, last.path, actions);
    if (content && baselineHash(last.path, content) !== last.hash) edited.add(file);
  }
  return {
    retired,
    retiredEdits: retired.filter((path) => edited.has(path)),
    inUse: Object.fromEntries(
      [...recorded].flatMap(([file, { hash }]) =>
        files.includes(file) && used.has(file) ? [[file, hash]] : [],
      ),
    ),
  };
}
