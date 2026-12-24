import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { moveToNewPath } from "../scaffold/writer";
import { MARKER_FILENAME, type Marker, MarkerSchema, type ScaffoldRecord } from "./schema";

/** What `.outputease` has in it. Throws on a marker that could not be read back. */
export function markerText(marker: Marker): string {
  return `${JSON.stringify(MarkerSchema.parse(marker), null, 2)}\n`;
}

/**
 * Writes the marker whole, or not at all. With `mustBeNew` it throws `EEXIST` when there is one,
 * however late that one came in. It has no pause, so that a stop (`onStop`) finds it there or not there,
 * and never half way with its temporary file.
 */
export async function writeMarker(
  projectRoot: string,
  marker: Marker,
  { mustBeNew = false }: { mustBeNew?: boolean } = {},
): Promise<string> {
  const body = markerText(marker);
  const target = join(projectRoot, MARKER_FILENAME);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  try {
    // New, because a link that is there already would be written through.
    writeFileSync(tmp, body, { encoding: "utf8", mode: 0o644, flag: "wx" });
    if (mustBeNew) moveToNewPath(tmp, target);
    else renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  try {
    chmodSync(target, 0o644);
  } catch {
    // chmod may be a no-op on some Windows filesystems; ignore.
  }
  return target;
}

export function buildMarker(input: {
  toolkitVersion: string;
  projectType: Marker["projectType"];
  scaffoldSeed: string;
  scaffoldedAt?: string;
  scaffold?: ScaffoldRecord;
  files?: Record<string, string>;
}): Marker {
  return MarkerSchema.parse({
    toolkitVersion: input.toolkitVersion,
    scaffoldedAt: input.scaffoldedAt ?? new Date().toISOString(),
    projectType: input.projectType,
    scaffoldSeed: input.scaffoldSeed,
    ...(input.scaffold !== undefined ? { scaffold: input.scaffold } : {}),
    ...(input.files !== undefined ? { files: input.files } : {}),
  });
}
