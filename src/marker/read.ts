import { closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { MARKER_FILENAME, type Marker, MarkerSchema } from "./schema";

export type ReadMarkerResult =
  | { ok: true; marker: Marker; path: string }
  | { ok: false; reason: "absent"; path: string }
  | { ok: false; reason: "malformed-json"; path: string; error: string }
  | { ok: false; reason: "schema-invalid"; path: string; issues: string[] };

/** The most that is read of a record, and many times what any has: 1 MB. */
const MOST_BYTES = 1024 * 1024;

/**
 * The record's text, or why it is none. A cloned project can have anything under its name. A pipe would keep
 * this waiting, and a device or a huge file would fill the memory. What counts is what is read, because
 * some files of the system tell no size. A folder throws, as reading one does.
 */
function readText(path: string): { text: string } | { issue: string } {
  const entry = statSync(path);
  if (!entry.isFile() && !entry.isDirectory()) return { issue: "it is not a plain file" };
  const from = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(MOST_BYTES + 1);
    let length = 0;
    let read = -1;
    while (read !== 0 && length < bytes.length) {
      read = readSync(from, bytes, length, bytes.length - length, null);
      length += read;
    }
    return length > MOST_BYTES
      ? { issue: "it is larger than 1 MB, and no record is" }
      : { text: bytes.toString("utf8", 0, length) };
  } finally {
    closeSync(from);
  }
}

export async function readMarker(projectRoot: string): Promise<ReadMarkerResult> {
  return readMarkerSync(projectRoot);
}

/** `readMarker` for code that is not async. */
export function readMarkerSync(projectRoot: string): ReadMarkerResult {
  const path = join(projectRoot, MARKER_FILENAME);
  let raw: string;
  try {
    const read = readText(path);
    if ("issue" in read) return { ok: false, reason: "schema-invalid", path, issues: [read.issue] };
    raw = read.text;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: false, reason: "absent", path };
    }
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      reason: "malformed-json",
      path,
      error: (err as Error).message,
    };
  }

  const result = MarkerSchema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      reason: "schema-invalid",
      path,
      issues: result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    };
  }

  return { ok: true, marker: result.data, path };
}
