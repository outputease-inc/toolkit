import { closeSync, openSync, readSync } from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { costOf, MOST_BYTES, NotPlainFileError, readPlainStart } from "../plain-file";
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

/**
 * The most entries of a list in the manifest, but for `notOurs`. Each file has more than 110 bytes there with
 * its digest, so no list of them that is under `MOST_BYTES` has as many. Zod counts first, and looks at no
 * entry of a longer one: 5 MB of entries that are none took 2 GB.
 */
const MOST_ENTRIES = 50_000;

const recordedFilesSchema = z
  .array(recordedFileSchema.extend({ path: z.string() }))
  .max(MOST_ENTRIES);

/**
 * `notOurs`, which has paths without a digest, so that more than `MOST_ENTRIES` have room under `MOST_BYTES`.
 * `generate` would write such a list and not read it again. It has one fault at most, where an array of zod
 * has one for each wrong entry.
 */
const pathsSchema = z.custom<string[]>(
  (value) => Array.isArray(value) && value.every((entry) => typeof entry === "string"),
);

/** Loose, since the manifest can be of an older toolkit or a newer one. */
const recordSchema = z.object({
  targets: z.array(z.string()).max(MOST_ENTRIES).optional(),
  files: recordedFilesSchema,
  leftOut: recordedFilesSchema.optional(),
  notOurs: pathsSchema.optional(),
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
 * The most that a manifest may have with its `sources`, which would be more than 300,000 files. Those are not
 * read here, but `update` reads all of a file that it replaces, to put it back where it fails.
 */
const MOST_WITH_SOURCES = 64 * 1024 * 1024;

/** Where the `sources` start in the text that `generate` writes, or in one that git gave the line ends of Windows. */
const SOURCES = /,\r?\n {2}"sources": \[/;

/** The end of that text. A source has a path and a digest only, so none of the other lists ends like this. */
const END_OF_SOURCES =
  /\{\r?\n {6}"path": ".*",\r?\n {6}"sha256": ".*"\r?\n {4}\}\r?\n {2}\]\r?\n\}\s*$/;

/** The last 16 KB of the file at `path`, which has `size` bytes. That is room for the longest path. */
function endOf(path: string, size: number): string {
  const bytes = Buffer.alloc(16 * 1024);
  const from = openSync(path, "r");
  try {
    const length = readSync(from, bytes, 0, bytes.length, Math.max(0, size - bytes.length));
    return bytes.toString("utf-8", 0, length);
  } finally {
    closeSync(from);
  }
}

/** The way without the manifest. Whoever deletes it can lose files, so it says how to see which. */
const WITHOUT_IT =
  "delete it and run `outputease agents generate --targets <ids>` (for example `--targets claude codex`). Without a manifest, that run cannot tell your own files from generated ones and replaces them: add `--dry-run` first to see which";

/** What to do about a manifest that is not read, where the last commit can have the same fault. */
const TO_DO = `restore an older manifest from git, or ${WITHOUT_IT}`;

const refused = (manifest: string, issue: string): NotPlainFileError =>
  new NotPlainFileError(manifest, `${issue}. To put that right, ${TO_DO}`);

/** For a manifest that is no JSON. Git takes the last commit's in the middle of a merge too. */
const damaged = (manifest: string, issue: string): NotPlainFileError =>
  new NotPlainFileError(
    manifest,
    `${issue}. To put that right, take it from your last commit (\`git checkout HEAD .agents/generated.manifest.json\`), or ${WITHOUT_IT}`,
  );

/** The JSON in `text`, which is all or the first part of the manifest at `manifest`. */
function parsed(manifest: string, text: string): unknown {
  const issue = costOf(text, "json");
  if (issue) throw refused(manifest, issue);
  return JSON.parse(text);
}

/**
 * What the manifest at `manifest` has before its `sources`, where `start` is its first `MOST_BYTES`. Undefined
 * where that is no record, or is not all but the sources: what a program that sorts the keys put below them
 * would be lost without a word. So it is for a link: `generate` never writes through one, and has no record then.
 */
function beforeSources(manifest: string, start: string): unknown {
  const at = start.search(SOURCES);
  const entry = entryAt(manifest);
  if (at === -1 || !entry?.isFile() || entry.size > MOST_WITH_SOURCES) return undefined;
  if (!END_OF_SOURCES.test(endOf(manifest, entry.size))) return undefined;
  try {
    const json = parsed(manifest, `${start.slice(0, at)}}`);
    return recordSchema.safeParse(json).success ? json : undefined;
  } catch (err) {
    if (err instanceof NotPlainFileError) throw err;
    // As with a merge conflict in it.
    return undefined;
  }
}

/**
 * The JSON of the manifest at `manifest`. One over `MOST_BYTES` is read up to its `sources`. Every toolkit put
 * those last, and up to 0.7.2 there could be any number of them. No command needs them, as `generate` lists
 * them anew, so the project can get rid of such a manifest and keep its record. Where that part is not to be
 * had, or the file is no JSON, it throws a `NotPlainFileError` that says what to do.
 */
export function readManifest(manifest: string): unknown {
  let start: ReturnType<typeof readPlainStart>;
  try {
    start = readPlainStart(manifest);
  } catch (err) {
    throw err instanceof NotPlainFileError ? refused(manifest, err.issue) : err;
  }
  const text = start.bytes.toString("utf-8");
  if (start.isWhole) {
    try {
      return parsed(manifest, text);
    } catch (err) {
      if (err instanceof NotPlainFileError) throw err;
      const why = err instanceof Error ? err.message : String(err);
      throw damaged(manifest, `it is not valid JSON (${why}), as with a merge conflict in it`);
    }
  }
  const json = beforeSources(manifest, text);
  if (json !== undefined) return json;
  const size = `${MOST_BYTES / 1024 / 1024} MB`;
  throw new NotPlainFileError(
    manifest,
    `it is larger than ${size}. A folder in .agents/ with very many files, such as node_modules, makes it that large: move that out first. Then ${TO_DO}`,
  );
}

/**
 * The record in `.agents/`. Null where there is none, or a link, which `generate` never writes through, or
 * JSON that is no record: `update` asks about each file then. One that `readManifest` refuses, or that has too
 * long a list, throws and is named: without a record, `generate` would write over what the user edited.
 */
export function readGeneratedRecord(agentsDir: string): GeneratedRecord | null {
  const manifest = path.join(agentsDir, "generated.manifest.json");
  if (!entryAt(manifest)?.isFile()) return null;
  const parsed = recordSchema.safeParse(readManifest(manifest));
  if (!parsed.success) {
    const tooLong = parsed.error.issues.find((issue) => issue.code === "too_big");
    if (tooLong === undefined) return null;
    const list = tooLong.path.join(".");
    throw refused(manifest, `its list "${list}" has more than ${MOST_ENTRIES} entries`);
  }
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
