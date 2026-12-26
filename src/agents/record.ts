import * as path from "node:path";
import { z } from "zod";
import { readPlainFile } from "../plain-file";
import { entryAt } from "../scaffold/writer";
import { baselineHash, sha256 } from "../update/baseline";
import type { OwnedKeys } from "../update/user-owned";
import type { GeneratedManifest } from "./source-schemas";

/**
 * What `generate` last wrote, read back from its manifest. It is how a file that the user edited is
 * told from one that is only behind its source.
 */

const recordedFileSchema = z.object({
  sha256: z.string(),
  source: z.string(),
  baseline: z.string().optional(),
  target: z.string(),
});

const recordedFilesSchema = z.array(recordedFileSchema.extend({ path: z.string() }));

/** Loose, since the manifest can be of an older toolkit or a newer one. */
const recordSchema = z.object({
  targets: z.array(z.string()).optional(),
  files: recordedFilesSchema,
  leftOut: recordedFilesSchema.optional(),
  notOurs: z.array(z.string()).optional(),
});

export type RecordedFile = z.infer<typeof recordedFileSchema>;

export interface GeneratedRecord {
  /** The agents of the last run. */
  targets: ReadonlySet<string>;
  /** By project path. */
  files: ReadonlyMap<string, RecordedFile>;
  /** `GeneratedManifest.leftOut`, by project path. */
  leftOut: ReadonlyMap<string, RecordedFile>;
  /** `GeneratedManifest.notOurs`. */
  notOurs: ReadonlySet<string>;
}

/**
 * The record in `.agents/`. Null where there is none, or none that can be read, or a link, which
 * `generate` never writes through.
 */
export function readGeneratedRecord(agentsDir: string): GeneratedRecord | null {
  const manifest = path.join(agentsDir, "generated.manifest.json");
  if (!entryAt(manifest)?.isFile()) return null;
  let json: unknown;
  try {
    json = JSON.parse(readPlainFile(manifest).toString("utf-8"));
  } catch {
    return null;
  }
  const parsed = recordSchema.safeParse(json);
  if (!parsed.success) return null;
  const { files, leftOut = [], notOurs = [] } = parsed.data;
  // A manifest from before `targets` names its agents only in its files.
  const targets = parsed.data.targets ?? files.map((file) => file.target);
  return {
    targets: new Set(targets.filter((target) => target !== "shared")),
    files: new Map(files.map((file) => [file.path, file])),
    leftOut: new Map(leftOut.map((file) => [file.path, file])),
    notOurs: new Set(notOurs),
  };
}

/**
 * Whether `local` is what the toolkit last wrote at `path`, apart from the user's own keys. A record without
 * a `baseline`, from an older toolkit, cannot tell those keys from an edit.
 */
export function isAsWritten(
  path: string,
  local: Buffer,
  recorded: RecordedFile,
  owned: OwnedKeys,
): boolean {
  return (
    sha256(local) === recorded.sha256 || baselineHash(path, local, owned) === recorded.baseline
  );
}

/**
 * The manifest once the files in `kept` and `linked` were not written. Each has the hash of what was last
 * written there, so that it still counts as edited on the next run, or no entry when nothing ever was.
 * A kept one without an entry is the user's own, and is noted as that. What the record has of agents that
 * this run leaves out goes to `leftOut`.
 */
export function manifestKeeping(
  manifest: GeneratedManifest,
  record: GeneratedRecord | null,
  { kept, linked }: { kept: ReadonlySet<string>; linked: ReadonlySet<string> },
): GeneratedManifest {
  const notOurs: string[] = [];
  const files = manifest.files.flatMap((file) => {
    if (!kept.has(file.path) && !linked.has(file.path)) return [file];
    const before = record?.files.get(file.path);
    if (before) {
      const { baseline: _ofThisRun, ...entry } = file;
      const { baseline } = before;
      return [{ ...entry, sha256: before.sha256, ...(baseline ? { baseline } : {}) }];
    }
    if (kept.has(file.path)) notOurs.push(file.path);
    return [];
  });
  const here = new Set<string>(manifest.targets);
  const generated = new Set(manifest.files.map((file) => file.path));
  const leftOut = [...new Map([...(record?.leftOut ?? []), ...(record?.files ?? [])])]
    .filter(([path, { target }]) => !here.has(target) && !generated.has(path))
    .map(([path, file]) => ({ path, ...file }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const { sources, ...rest } = manifest;
  return {
    ...rest,
    files,
    ...(leftOut.length > 0 ? { leftOut } : {}),
    ...(notOurs.length > 0 ? { notOurs } : {}),
    sources,
  };
}
