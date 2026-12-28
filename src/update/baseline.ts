import { createHash } from "node:crypto";
import { type RenderedFile, renderedFileData } from "../scaffold/renderer";
import { isPathInScope, type UpdateScope } from "./manifest";
import type { PlannedAction } from "./types";
import { comparableContent, type OwnedKeys } from "./user-owned";

/** Project-relative path -> sha256 hex digest of the content the toolkit wrote there. */
export type Baseline = Record<string, string>;

/**
 * Stands in a baseline for a file that the toolkit wrote, or may have, with a text that nobody knows now. No
 * content has this hash, so the file counts as changed here, until it is the toolkit's newer one.
 */
export const UNKNOWN_HASH = "0".repeat(64);

/** Hex sha256 digest. A string hashes as its UTF-8 bytes, so it matches the file read back. */
export function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * The baseline hash of a file's content at a project path: the sha256 of its bytes, except
 * that a file with user-owned keys (`USER_OWNED_JSON_KEYS`) hashes without them, so the
 * same content hashes the same as written by the toolkit, rewritten by `claude plugin
 * install`, or read back from disk. `owned` is for a project where other keys are the user's.
 */
export function baselineHash(
  relativePath: string,
  content: string | Buffer,
  owned?: OwnedKeys,
): string {
  return sha256(comparableContent(relativePath, content, owned));
}

/**
 * The baseline a scaffold records in its marker: the hash of every rendered file that
 * is in the update scope AND that this run actually wrote (`written`). It hashes the
 * bytes the writer puts on disk (`renderedFileData`), so a base64 file hashes decoded. A file the run
 * kept or merged is the user's, so it has no baseline entry. A path rendered twice is
 * written twice, last content winning, so the last occurrence wins here too.
 */
export function baselineFor(
  files: readonly RenderedFile[],
  written: ReadonlySet<string>,
  scope: UpdateScope,
): Baseline {
  const baseline: Baseline = {};
  for (const file of files) {
    if (written.has(file.relativePath) && isPathInScope(file.relativePath, scope)) {
      baseline[file.relativePath] = baselineHash(file.relativePath, renderedFileData(file));
    }
  }
  return baseline;
}

/**
 * `recorded` with an entry too for each file that `agents migrate` moved, by where it is now. The migration
 * changes some texts, so the old hash says nothing of the new file. `sources` has what each generated file
 * comes from, by its path, which is the one that the file had before.
 */
export function withMovedFiles(
  recorded: Baseline,
  sources: Iterable<readonly [string, { readonly source: string }]>,
): Baseline {
  const moved: Baseline = {};
  for (const [path, { source }] of sources) {
    if (Object.hasOwn(recorded, path)) moved[source] = UNKNOWN_HASH;
  }
  return { ...moved, ...recorded };
}

/**
 * The baseline an applied update records: for each rendered (in-scope) path, the hash of
 * the rendered content when the run wrote it or found it already equal, otherwise the
 * previous entry, if any, because the user kept their own version (edited or deleted).
 * A kept file that no record could tell of, in a project from before there was one, is
 * recorded as that (`UNKNOWN_HASH`). Paths that are no longer rendered drop out. A path
 * rendered twice hashes its last content, which is the one staged on disk.
 */
export function nextBaseline(
  actions: readonly PlannedAction[],
  written: readonly string[],
  rendered: readonly RenderedFile[],
  previous: Baseline | undefined,
): Baseline {
  const current = new Set(written);
  const unknown = new Set<string>();
  for (const action of actions) {
    if (action.kind === "skip" && action.reason === "unchanged") current.add(action.targetPath);
    if (action.kind === "update" && !action.unrecorded) unknown.add(action.targetPath);
  }
  const next: Baseline = {};
  for (const file of rendered) {
    const path = file.relativePath;
    const kept = previous && Object.hasOwn(previous, path) ? previous[path] : undefined;
    if (current.has(path)) {
      next[path] = baselineHash(path, renderedFileData(file));
    } else if (kept !== undefined) {
      next[path] = kept;
    } else if (unknown.has(path)) {
      next[path] = UNKNOWN_HASH;
    }
  }
  return next;
}
