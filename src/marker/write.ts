import { chmod, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { moveToNewPath } from "../scaffold/writer";
import { MARKER_FILENAME, type Marker, MarkerSchema, type ScaffoldRecord } from "./schema";

/**
 * Writes the marker whole, or not at all. With `mustBeNew` it throws `EEXIST` when there is one,
 * however late that one came in.
 */
export async function writeMarker(
  projectRoot: string,
  marker: Marker,
  { mustBeNew = false }: { mustBeNew?: boolean } = {},
): Promise<string> {
  const validated = MarkerSchema.parse(marker);
  const target = join(projectRoot, MARKER_FILENAME);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  const body = `${JSON.stringify(validated, null, 2)}\n`;
  try {
    // New, because a link that is there already would be written through.
    await writeFile(tmp, body, { encoding: "utf8", mode: 0o644, flag: "wx" });
    if (mustBeNew) moveToNewPath(tmp, target);
    else await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  await chmod(target, 0o644).catch(() => {
    // chmod may be a no-op on some Windows filesystems; ignore.
  });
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
