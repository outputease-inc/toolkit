/**
 * A workflow project's record, `.outputease` (data-model §1 and §8; research R11, L49).
 *
 * The one place it is read, built and saved. `src/marker/` holds the file's schema and writer,
 * shared with app scaffolds; what is particular to a workflow record is here: the rules its parts
 * must satisfy together, the order its agents are kept in, and saving only a real change.
 */
import { randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { readMarker } from "../marker/read";
import {
  MARKER_FILENAME,
  type Marker,
  type ScaffoldRecord,
  type WorkflowRecord,
  WorkflowRecordSchema,
} from "../marker/schema";
import { buildMarker, writeMarker } from "../marker/write";
import { type RenderedFile, renderedFileData } from "../scaffold/renderer";
import { baselineHash } from "../update/baseline";
import { compareSemver } from "../version/compare";
import { type WorkflowAgent, workflowAgentSchema } from "./allow-list";
import { asLines, printable } from "./printable";

/** A `workflow` entry whose every value this version knows (data-model §1, rule 5; L53). */
const workflowEntrySchema = WorkflowRecordSchema.extend({
  agentTargets: z.array(workflowAgentSchema),
  specKit: WorkflowRecordSchema.shape.specKit.extend({
    installedBy: z.enum(["toolkit", "existing"]).nullable(),
    primary: workflowAgentSchema.nullable(),
  }),
});

export type WorkflowEntry = z.infer<typeof workflowEntrySchema>;

/** A record with a `workflow` entry and no `scaffold` one. It is also a `WorkflowRenderRecord`. */
export interface WorkflowMarker extends Marker {
  workflow: WorkflowEntry;
  scaffold?: undefined;
}

/** What `.outputease` says about a folder. */
export type RecordState =
  | { kind: "absent" }
  /**
   * A workflow record that a later toolkit saved. That one may follow other rules, so nothing else
   * about it is looked at, and nothing is wrong with it.
   */
  | { kind: "newer"; toolkitVersion: string }
  /** Not a record this toolkit can act on. Each problem is one line for the user. */
  | { kind: "malformed"; problems: string[] }
  /** An app scaffold's record, or one older than either entry. */
  | { kind: "not-workflow" }
  | { kind: "workflow"; record: WorkflowMarker };

/** What a run says of a malformed record before it stops. */
export function malformedRecordMessage(dir: string, problems: readonly string[]): string {
  return asLines([
    `The record of this project's setup, ${join(dir, MARKER_FILENAME)}, cannot be used:`,
    ...problems.map((problem) => `  ${problem}`),
    "Nothing was changed. Correct the file, or put back an earlier copy, for example from git. Then run this command again.",
  ]);
}

/** What a run says of a record that a later version of the toolkit saved, before it stops. */
export const newerRecordMessage = (dir: string, theirs: string, ours: string): string =>
  printable(
    `The workflow in ${dir} was last changed by version ${theirs} of the toolkit, and this is version ${ours}. Run \`outputease upgrade\`, then run this command again.`,
  );

/** The agents in the order the record keeps them, each once. */
export function normaliseAgents(agents: readonly WorkflowAgent[]): WorkflowAgent[] {
  return workflowAgentSchema.options.filter((agent) => agents.includes(agent));
}

/**
 * The agent spec-kit is installed for, or would be: the first in the record's order, and the same one
 * for good once it is installed (D14). Null where spec-kit is off, and where it is the project's own,
 * for nobody recorded whose that is.
 */
export function specKitAgent({
  agentTargets,
  specKit: { enabled, installedBy, primary },
}: {
  readonly agentTargets: readonly WorkflowAgent[];
  readonly specKit: Pick<WorkflowEntry["specKit"], "enabled" | "installedBy" | "primary">;
}): WorkflowAgent | null {
  if (!enabled || installedBy === "existing") return null;
  return primary ?? normaliseAgents(agentTargets)[0] ?? null;
}

/** A value this version does not know, as `inconsistencies` words a problem. */
function unknownValue(issue: z.core.$ZodIssue): string {
  const known = issue.code === "invalid_value" ? issue.values : [];
  const list = new Intl.ListFormat("en").format(known.map((value) => JSON.stringify(value)));
  const field = ["workflow", ...issue.path].join(".");
  return `${field}: this version of the toolkit does not know ${JSON.stringify(issue.input)}, only ${list}`;
}

/**
 * The rules a record's parts must satisfy together (data-model §1, rules 1 to 4), as problems in
 * `readMarker`'s `field: what is wrong` form. The schema accepts all of these on purpose: see
 * `WorkflowRecordSchema`.
 */
function inconsistencies(workflow: WorkflowRecord, scaffold: ScaffoldRecord | undefined): string[] {
  const { enabled, installedBy, primary, paths } = workflow.specKit;
  const problems: string[] = [];
  if (scaffold !== undefined) {
    problems.push("scaffold, workflow: a project has one of these entries, never both");
  }
  if (!enabled && (installedBy !== null || primary !== null || paths.length > 0)) {
    problems.push(
      "workflow.specKit: installedBy and primary must be null, and paths empty, when enabled is false",
    );
  }
  if (installedBy === "toolkit" && (!primary || !workflow.agentTargets.includes(primary))) {
    problems.push(
      'workflow.specKit.primary: must be one of agentTargets when installedBy is "toolkit"',
    );
  }
  if (installedBy === "existing" && (primary !== null || paths.length > 0)) {
    problems.push(
      'workflow.specKit: primary must be null, and paths empty, when installedBy is "existing"',
    );
  }
  return problems;
}

/**
 * What a record that passed its schema is to `toolkitVersion`, the running toolkit. Every reader
 * goes through this, so everywhere a later toolkit's record is told as newer before anything in it
 * is judged, a contradictory one is refused, and `agentTargets` is in order.
 */
export function interpretRecord(
  marker: Marker,
  toolkitVersion: string,
): Exclude<RecordState, { kind: "absent" }> {
  const { scaffold, workflow, ...rest } = marker;
  if (workflow === undefined) return { kind: "not-workflow" };
  if (compareSemver(marker.toolkitVersion, toolkitVersion) > 0) {
    return { kind: "newer", toolkitVersion: marker.toolkitVersion };
  }
  const known = workflowEntrySchema.safeParse(workflow, { reportInput: true });
  const problems = inconsistencies(workflow, scaffold);
  if (!known.success) problems.push(...known.error.issues.map(unknownValue));
  if (!known.success || problems.length > 0) return { kind: "malformed", problems };
  const agentTargets = normaliseAgents(known.data.agentTargets);
  return { kind: "workflow", record: { ...rest, workflow: { ...known.data, agentTargets } } };
}

/**
 * Reads a folder's `.outputease`, for the toolkit of that version. Read-only; a folder that does
 * not exist has no record, and neither has a file.
 */
export async function readWorkflowRecord(
  projectRoot: string,
  toolkitVersion: string,
): Promise<RecordState> {
  try {
    // Before reading: a link to nothing reads as absent, and saving would then replace the link.
    if (!(await lstat(join(projectRoot, MARKER_FILENAME))).isFile()) {
      return { kind: "malformed", problems: ["it is a folder or a link, not a file"] };
    }
    const read = await readMarker(projectRoot);
    if (read.ok) return interpretRecord(read.marker, toolkitVersion);
    if (read.reason === "absent") return { kind: "absent" };
    return {
      kind: "malformed",
      problems:
        read.reason === "malformed-json" ? [`it is not valid JSON (${read.error})`] : read.issues,
    };
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
    return { kind: "malformed", problems: [`it cannot be read (${message})`] };
  }
}

/** What a fresh setup knows once its files and merges are done, or have failed part way. */
export interface FreshRecordInput {
  readonly toolkitVersion: string;
  readonly agents: readonly WorkflowAgent[];
  readonly specKit: WorkflowEntry["specKit"];
  /** The toolkit's own files, as `renderWorkflowFiles` gave them. */
  readonly files: readonly RenderedFile[];
  /** Every path this run has written so far, by any rule, with forward slashes. */
  readonly written: ReadonlySet<string>;
  /** Merged file -> the ids of the entries this run added to it. */
  readonly merged: Readonly<Record<string, readonly string[]>>;
  readonly kept: readonly string[];
}

/**
 * The record of a first setup, with a new seed and the current time. `files` gets a digest only
 * for a file that is the toolkit's own and was written: a digest for any other path would let
 * `outputease update` overwrite a file of the user's.
 *
 * To save it again once spec-kit is installed, change `workflow.specKit` on the record this
 * returned. A second call here would give the project another seed and another time.
 */
export function freshWorkflowRecord(input: FreshRecordInput): WorkflowMarker {
  const { toolkitVersion, agents, specKit, files, written, merged, kept } = input;
  const { scaffold: _none, ...marker } = buildMarker({
    toolkitVersion,
    // An existing type: 0.6.0 and 0.6.1 reject a record with one they do not know (R11).
    projectType: "library",
    scaffoldSeed: randomBytes(6).toString("hex"),
    files: Object.fromEntries(
      files
        .filter((file) => written.has(file.relativePath))
        .map((file) => [
          file.relativePath,
          baselineHash(file.relativePath, renderedFileData(file)),
        ]),
    ),
  });
  return {
    ...marker,
    workflow: {
      agentTargets: normaliseAgents(agents),
      specKit: { ...specKit, paths: [...specKit.paths] },
      merged: Object.fromEntries(Object.entries(merged).map(([path, ids]) => [path, [...ids]])),
      kept: [...kept],
    },
  };
}

/** Whether two records of this version say the same. Layout, key order and repeated agents do not count. */
export const isSameRecord = (one: WorkflowMarker, other: WorkflowMarker): boolean =>
  isDeepStrictEqual(
    interpretRecord(one, one.toolkitVersion),
    interpretRecord(other, other.toolkitVersion),
  );

/**
 * Saves the record when it says something the one on disk does not, and returns whether it wrote.
 * A difference in layout, key order or repeated agents is none, so a run that changes nothing
 * leaves the file's bytes and time alone.
 *
 * `lastSeen` is the record this run read there or saved there, or null where it found none. It
 * throws, and writes nothing, when that is not what is there now: a run can wait minutes for an
 * answer or a download, and what came in meanwhile, by a `git pull` or another run, is as good as
 * this record and names other files. It throws too for a record the next run would refuse.
 */
export async function saveWorkflowRecord(
  projectRoot: string,
  record: WorkflowMarker,
  lastSeen: WorkflowMarker | null,
): Promise<boolean> {
  // The version that saves a record is the one in it, so neither of this run's two is newer.
  const { toolkitVersion } = record;
  const next = interpretRecord(record, toolkitVersion);
  if (next.kind !== "workflow") {
    const why = next.kind === "malformed" ? next.problems.join("; ") : "it has no workflow entry";
    throw new Error(`The new ${MARKER_FILENAME} record would not be valid: ${why}.`);
  }
  const current = await readWorkflowRecord(projectRoot, toolkitVersion);
  const expected =
    lastSeen === null ? { kind: "absent" } : interpretRecord(lastSeen, toolkitVersion);
  if (isDeepStrictEqual(current, expected)) {
    if (isDeepStrictEqual(current, next)) return false;
    try {
      await writeMarker(projectRoot, next.record, { mustBeNew: lastSeen === null });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new Error(
    `${MARKER_FILENAME} changed while this command ran, so nothing was saved over it. Check that file, then run the command again.`,
  );
}
