import { createHash } from "node:crypto";
import { type RenderedFile, renderedFileData } from "../scaffold/renderer";
import { isPathInScope, type UpdateScope } from "./manifest";
import type { PlannedAction } from "./types";
import { comparableContent } from "./user-owned";

/** Project-relative path -> sha256 hex digest of the content the toolkit wrote there. */
export type Baseline = Record<string, string>;

/** Hex sha256 digest. A string hashes as its UTF-8 bytes, so it matches the file read back. */
export function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * The baseline hash of a file's content at a project path: the sha256 of its bytes, except
 * that a file with user-owned keys (`USER_OWNED_JSON_KEYS`) hashes without them, so the
 * same content hashes the same as written by the toolkit, rewritten by `claude plugin
 * install`, or read back from disk.
 */
export function baselineHash(relativePath: string, content: string | Buffer): string {
  return sha256(comparableContent(relativePath, content));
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
 * The baseline an applied update records: for each rendered (in-scope) path, the hash of
 * the rendered content when the run wrote it or found it already equal, otherwise the
 * previous entry, if any, because the user kept their own version (edited or deleted).
 * Paths that are no longer rendered drop out. A path rendered twice hashes its last
 * content, which is the one staged on disk.
 */
export function nextBaseline(
  actions: readonly PlannedAction[],
  written: readonly string[],
  rendered: readonly RenderedFile[],
  previous: Baseline | undefined,
): Baseline {
  const current = new Set(written);
  for (const action of actions) {
    if (action.kind === "skip" && action.reason === "unchanged") current.add(action.targetPath);
  }
  const next: Baseline = {};
  for (const file of rendered) {
    const path = file.relativePath;
    const kept = previous && Object.hasOwn(previous, path) ? previous[path] : undefined;
    if (current.has(path)) {
      next[path] = baselineHash(path, renderedFileData(file));
    } else if (kept !== undefined) {
      next[path] = kept;
    }
  }
  return next;
}
