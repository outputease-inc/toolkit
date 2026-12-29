import { constants, realpathSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isExecutable, OWNER_CAN_START } from "../executable";
import { crossesLink, escapesTarget, missingDirs } from "../scaffold/writer";
import { printable } from "../workflow/printable";
import { isPathInScope, UPDATE_SCOPE, type UpdateScope } from "./manifest";
import type { PlannedAction } from "./types";

export type CommitOptions = {
  projectRoot: string;
  scope?: UpdateScope;
  /**
   * Stops the batch before the next file, and after the last one too, so that a stop always means
   * that nothing changed. The call then rejects with the signal's reason.
   */
  signal?: AbortSignal;
  /**
   * Target paths where no link may stand, nor on the way there, not even one to another place in the
   * project (`crossesLink`). A caller has to name each file whose text comes from the project itself, as
   * everything does that is generated from `.agents/`.
   */
  noLinks?: ReadonlySet<string>;
  /**
   * Fail where a path is not to be written because of a link, instead of leaving the file out. For a
   * caller whose plan has no such path: one that turns up was put there since.
   */
  strict?: boolean;
  /**
   * What `contentsAt` had when the batch was planned. The batch fails at a file that is another one now:
   * the user changed it since, as one can while a question is open, and the plan knows nothing of that.
   */
  seen?: ReadonlyMap<string, Buffer | undefined>;
  /** Called after each file is in place. Only tests use it, to stop or to break the batch there. */
  onFile?: (targetPath: string) => void;
};

export type CommitResult = {
  written: string[];
  skipped: string[];
};

/** An action that writes a file. */
export type WrittenAction = Exclude<PlannedAction, { kind: "skip" }>;

export const isWritten = (action: PlannedAction): action is WrittenAction =>
  action.kind === "add" || (action.kind === "update" && action.resolution === "overwrite");

/** Whether the project has the toolkit's text of a file, once the action is done. */
export const isAsRendered = (action: PlannedAction): boolean =>
  isWritten(action) || (action.kind === "skip" && action.reason === "unchanged");

/** What one step did, recorded so that a later failure can take it back. */
type Undo =
  | { kind: "created"; path: string }
  | { kind: "modified"; path: string; original: Buffer; mode: number }
  /** A folder that was not there. Its record is made first, so it can be missing. */
  | { kind: "dir"; path: string };

/** The batch failed, for the reason in `cause`, and not everything it did could be taken back. */
export class RollbackError extends Error {
  /** The project paths that are not as they were. */
  readonly notRestored: readonly string[];

  constructor(cause: unknown, notRestored: readonly string[]) {
    const why = cause instanceof Error ? cause.message : String(cause);
    super(printable(`Could not put back ${notRestored.join(", ")} after this error: ${why}`), {
      cause,
    });
    this.name = "RollbackError";
    this.notRestored = notRestored;
  }
}

/**
 * Apply the planned actions to the project tree as one batch: all of them, or none.
 *
 * Each write goes to a sibling temp file then `rename`s over the target (an
 * atomic replace on the same filesystem), so no target is ever observed
 * half-written. When a write fails or `signal` stops the batch, everything it did
 * is taken back, the last step first: changed files get their content and
 * permissions back, new files and temporary ones go, and so does each new folder
 * that nobody else put something in. Then the error goes on to the caller. What
 * cannot be taken back, as in a folder that has become read-only, is named in a
 * `RollbackError`.
 *
 * The limit is a process that ends at once, on a `kill -9` or a power cut. It takes
 * nothing back, so the project can be left with some files new and some old, and
 * with a temporary file.
 *
 * A target that is a symlink, or that resolves outside the project (a cloned
 * `.claude -> ~/.claude`), is skipped, as init's writer skips it (`escapesTarget`),
 * or fails the batch when the caller is `strict`. For one in `noLinks`, a link
 * inside the project is enough for that.
 */
export async function commitActions(
  actions: PlannedAction[],
  opts: CommitOptions,
): Promise<CommitResult> {
  const scope = opts.scope ?? UPDATE_SCOPE;
  const written: string[] = [];
  const skipped: string[] = [];
  const undo: Undo[] = [];
  // realpathSync, as writer.ts and escapesTarget use (see computeDiff).
  const realRoot = realpathSync(opts.projectRoot);

  try {
    for (const action of actions) {
      opts.signal?.throwIfAborted();
      if (!isPathInScope(action.targetPath, scope) || !isWritten(action)) {
        skipped.push(action.targetPath);
        continue;
      }

      const targetAbs = join(opts.projectRoot, action.targetPath);
      // Checked before mkdir, which follows a symlinked parent. The diff plans such a path
      // as kept already; this holds for any caller, and for a link made since the diff.
      const crosses =
        opts.noLinks?.has(action.targetPath) && crossesLink(opts.projectRoot, action.targetPath);
      if (crosses || escapesTarget(targetAbs, realRoot)) {
        if (opts.strict) {
          throw new Error(printable(`${action.targetPath} is a link or goes through one`));
        }
        skipped.push(action.targetPath);
        continue;
      }
      const folder = dirname(targetAbs);
      // Recorded before they are made, since mkdir can fail with only some of them there.
      for (const path of missingDirs(folder)) undo.push({ kind: "dir", path });
      await mkdir(folder, { recursive: true });

      const before = await fileBefore(targetAbs);
      if (
        opts.seen?.has(action.targetPath) &&
        !isDeepStrictEqual(before?.original, opts.seen.get(action.targetPath))
      ) {
        throw new Error(
          printable(
            `${action.targetPath} changed while this command ran. Run it again to start from what is there now.`,
          ),
        );
      }
      await replaceFile(action.sourcePath, targetAbs, before?.mode, undo);
      undo.push(
        before === undefined
          ? { kind: "created", path: targetAbs }
          : { kind: "modified", path: targetAbs, ...before },
      );
      written.push(action.targetPath);
      opts.onFile?.(action.targetPath);
    }
    opts.signal?.throwIfAborted();

    return { written, skipped };
  } catch (err) {
    const notRestored: string[] = [];
    for (const entry of undo.reverse()) {
      try {
        await takeBack(entry);
      } catch {
        // The others can still be put back.
        notRestored.push(relative(opts.projectRoot, entry.path).split(sep).join("/"));
      }
    }
    throw notRestored.length > 0 ? new RollbackError(err, notRestored) : err;
  }
}

/**
 * The content of the file at each of these project paths, or undefined where there is none. A path that
 * `commitActions` never writes to because of a link is left out.
 */
export async function contentsAt(
  projectRoot: string,
  paths: readonly string[],
): Promise<Map<string, Buffer | undefined>> {
  const contents = new Map<string, Buffer | undefined>();
  const realRoot = realpathSync(projectRoot);
  for (const path of paths) {
    const abs = join(projectRoot, path);
    if (!escapesTarget(abs, realRoot)) contents.set(path, (await fileBefore(abs))?.original);
  }
  return contents;
}

/** The content and the permissions of the file at `path`, or undefined when there is none. */
async function fileBefore(path: string): Promise<{ original: Buffer; mode: number } | undefined> {
  try {
    return { original: await readFile(path), mode: (await stat(path)).mode & 0o777 };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/**
 * Puts a copy of `source` at `target` in one step, with the permissions `mode` when it is given. One that
 * can be started where it was staged can be started here too.
 */
async function replaceFile(
  source: string,
  target: string,
  mode: number | undefined,
  undo: Undo[],
): Promise<void> {
  // A cloned repository can bring a link at a name it can guess, and a plain copy writes to where
  // that leads.
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomUUID().slice(-12)}`;
  try {
    await copyFile(source, tmp, constants.COPYFILE_EXCL);
    // The copy has the source's permissions, and a hook that can be run has to stay one.
    if (mode !== undefined) {
      const wanted = isExecutable(source) ? mode | OWNER_CAN_START : mode;
      await chmod(tmp, wanted).catch((err: unknown) => {
        if (process.platform !== "win32") throw err;
      });
    }
    await rename(tmp, target);
  } catch (err) {
    // With EEXIST what stands there is not this run's.
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      // One that cannot be removed now is tried again with the rest, and named if that fails too.
      await rm(tmp, { force: true }).catch(() => undo.push({ kind: "created", path: tmp }));
    }
    throw err;
  }
}

async function takeBack(entry: Undo): Promise<void> {
  if (entry.kind === "created") {
    await rm(entry.path, { force: true });
  } else if (entry.kind === "dir") {
    await rmdir(entry.path).catch((err: NodeJS.ErrnoException) => {
      // It was never made, or somebody else has put something in it.
      if (err.code !== "ENOENT" && err.code !== "ENOTEMPTY") throw err;
    });
  } else {
    const isReadOnly = (entry.mode & 0o200) === 0;
    if (isReadOnly) await chmod(entry.path, entry.mode | 0o200);
    // In place, which needs no more room than there was: a full disk can be what stopped the batch.
    await writeFile(entry.path, entry.original);
    // Also where the batch made it a file that can be started.
    await chmod(entry.path, entry.mode);
  }
}
