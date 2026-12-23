import { realpathSync } from "node:fs";
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { escapesTarget } from "../scaffold/writer";
import { isText } from "../workflow/merge/target";
import { type Baseline, baselineHash } from "./baseline";
import { isPathInScope, type UpdateScope } from "./manifest";
import type { PlannedAction } from "./types";
import { comparableContent } from "./user-owned";

export type DiffOptions = {
  projectRoot: string;
  /** The rendered files, staged at their project-relative paths. */
  stagedRoot: string;
  scope: UpdateScope;
  /**
   * What the toolkit last wrote, from the marker's `files`. Absent for a marker that
   * predates the baseline, so every difference counts as a local edit.
   */
  baseline?: Baseline;
  /**
   * Read the local file with each CRLF as LF, the only line ending the toolkit writes. For a
   * workflow project: git can check its files out with CRLF, and it has no `.gitattributes` of the
   * toolkit's to say otherwise, so every file would read as edited (research L54). Left out, the
   * comparison is exact.
   */
  ignoreLineEndings?: boolean;
};

/** The options plus the project root's real path, for the symlink rule. */
type DiffContext = DiffOptions & { realRoot: string };

/**
 * Plan one action per staged (rendered, in-scope) file. Only the staged tree is walked, so
 * a local file the render does not produce gets no action: it is never added or deleted.
 * A project path that is a symlink or resolves outside the project (`escapesTarget`, the
 * writer's rule) is planned as an `unsafe-path` skip: kept, never read or written through.
 */
export async function computeDiff(opts: DiffOptions): Promise<PlannedAction[]> {
  const actions: PlannedAction[] = [];
  // realpathSync, as writer.ts and escapesTarget use: on Windows the promise form can expand
  // 8.3 short names the sync form keeps, and then every path would read as escaping.
  const ctx: DiffContext = { ...opts, realRoot: realpathSync(opts.projectRoot) };

  for (const dir of ctx.scope.directories) {
    await walkAndCompare(ctx, dir, actions);
  }
  for (const file of ctx.scope.rootFiles) {
    await compareFile(ctx, file, actions);
  }

  return actions;
}

async function walkAndCompare(
  opts: DiffContext,
  scopeDir: string,
  actions: PlannedAction[],
): Promise<void> {
  await walkStaged(join(opts.stagedRoot, scopeDir), async (stagedAbs) => {
    const rel = toPosix(relative(opts.stagedRoot, stagedAbs));
    if (!isPathInScope(rel, opts.scope)) {
      actions.push({ kind: "skip", targetPath: rel, reason: "out-of-scope" });
      return;
    }
    await classifyFile(opts, stagedAbs, rel, actions);
  });
}

async function compareFile(
  opts: DiffContext,
  rel: string,
  actions: PlannedAction[],
): Promise<void> {
  if (!isPathInScope(rel, opts.scope)) {
    return;
  }
  const stagedAbs = join(opts.stagedRoot, rel);
  if (!(await pathExists(stagedAbs))) {
    return;
  }
  await classifyFile(opts, stagedAbs, rel, actions);
}

/**
 * Three-way classification: the local file against the staged render and against the
 * baseline hash of what the toolkit last wrote there.
 */
async function classifyFile(
  opts: DiffContext,
  stagedAbs: string,
  rel: string,
  actions: PlannedAction[],
): Promise<void> {
  const projectAbs = join(opts.projectRoot, rel);
  if (escapesTarget(projectAbs, opts.realRoot)) {
    actions.push({ kind: "skip", targetPath: rel, reason: "unsafe-path" });
    return;
  }
  const recorded =
    opts.baseline && Object.hasOwn(opts.baseline, rel) ? opts.baseline[rel] : undefined;
  const stagedBuf = await readFile(stagedAbs);
  // The toolkit renders what it last wrote here, so it has nothing new for this file: a local
  // edit or deletion is simply the user's, kept without a conflict or a prompt.
  const templateUnchanged = recorded !== undefined && recorded === baselineHash(rel, stagedBuf);
  if (!(await pathExists(projectAbs))) {
    if (templateUnchanged) {
      actions.push({ kind: "skip", targetPath: rel, reason: "local-edit" });
    } else if (recorded !== undefined) {
      // The toolkit wrote it, the user deleted it, and the template changed since: a local
      // edit, never a silent restore.
      actions.push({
        kind: "update",
        targetPath: rel,
        sourcePath: stagedAbs,
        hadLocalEdits: true,
        localDeleted: true,
        resolution: "skip",
      });
    } else {
      actions.push({ kind: "add", targetPath: rel, sourcePath: stagedAbs });
    }
    return;
  }
  const onDisk = await readFile(projectAbs);
  const localBuf = opts.ignoreLineEndings ? withLf(onDisk) : onDisk;
  // Compared without user-owned keys (`comparableContent`), as the baseline is hashed.
  if (comparableContent(rel, localBuf).equals(comparableContent(rel, stagedBuf))) {
    actions.push({ kind: "skip", targetPath: rel, reason: "unchanged" });
    return;
  }
  if (recorded !== undefined && recorded === baselineHash(rel, localBuf)) {
    actions.push({
      kind: "update",
      targetPath: rel,
      sourcePath: stagedAbs,
      hadLocalEdits: false,
      resolution: "overwrite",
    });
    return;
  }
  if (templateUnchanged) {
    actions.push({ kind: "skip", targetPath: rel, reason: "local-edit" });
    return;
  }
  // Both sides changed since the toolkit last wrote it: a conflict.
  actions.push({
    kind: "update",
    targetPath: rel,
    sourcePath: stagedAbs,
    hadLocalEdits: true,
    resolution: "skip",
  });
}

/** `data` with LF line endings, or as it is when it is not text: there the bytes are no such thing. */
function withLf(data: Buffer): Buffer {
  return isText(data) ? Buffer.from(data.toString("utf8").replaceAll("\r\n", "\n")) : data;
}

async function walkStaged(
  startAbs: string,
  visit: (absPath: string) => Promise<void>,
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(startAbs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw err;
  }
  for (const name of entries) {
    const abs = join(startAbs, name);
    // lstat (not stat) so a symlink is detected, not dereferenced. A symlink in the
    // staged tree pointing at an out-of-tree host file (~/.ssh/id_rsa, .env) would
    // otherwise copy that file's content into the project. Skip symlinks entirely,
    // mirroring the other walkers.
    const info = await lstat(abs);
    if (info.isSymbolicLink()) {
      continue;
    }
    if (info.isDirectory()) {
      await walkStaged(abs, visit);
    } else if (info.isFile()) {
      await visit(abs);
    }
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

function toPosix(p: string): string {
  return p.split(sep).join("/");
}
