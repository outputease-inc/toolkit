import { z } from "zod";
import { packageManagerNameSchema, scaffoldScopeSchema } from "../schema/scaffold";

export const MARKER_FILENAME = ".outputease";

export const ProjectTypeSchema = z.enum([
  "web-app",
  "content-site",
  "mobile-app",
  "desktop-app",
  "cli",
  "library",
]);

export type ProjectType = z.infer<typeof ProjectTypeSchema>;

const SEMVER_RE = /^\d+\.\d+\.\d+(-[\w.]+)?$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SCAFFOLD_SEED_RE = /^[0-9a-f]{12}$/;

/**
 * The inputs `init` resolved, recorded so `outputease update` can rebuild the same
 * scaffold plan. `backend` is the raw `--backend` choice; a preset's own routes are
 * re-derived from `preset`. `pm` is the package manager after init's defaulting.
 * Loose like the marker: `outputease update` rewrites the record it parsed, so an input a
 * newer toolkit recorded must survive an older toolkit's update rather than be stripped.
 */
export const ScaffoldRecordSchema = z.looseObject({
  projectName: z.string().min(1),
  leafId: z.string().min(1),
  preset: z.string().optional(),
  runtime: z.string().optional(),
  backend: z.string().optional(),
  pm: packageManagerNameSchema,
  scope: scaffoldScopeSchema,
  agentTargets: z.array(z.string()),
  specKit: z.boolean(),
});

export type ScaffoldRecord = z.infer<typeof ScaffoldRecordSchema>;

/**
 * Project-relative path -> sha256 hex digest of the content the toolkit wrote there, or `UNKNOWN_HASH`
 * (src/update/baseline.ts) where nobody knows it.
 */
export const MarkerFilesSchema = z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/));

/**
 * What `outputease workflow` set up, recorded so a later run and `outputease update` know what
 * the toolkit owns (spec 016, data-model §1). Loose at both levels, like the scaffold record.
 *
 * Some records parse here and are still refused, because their parts contradict each other or hold
 * a value this version does not know. That check is code, `interpretRecord` in
 * `src/workflow/record.ts`, and never a refine or a closed list: `readMarker` would call the record
 * invalid, and `init`'s rerun guard would then take the folder for one the toolkit never set up. A
 * later version's record with an agent of its own would read as malformed, and not as newer (L53).
 * Read a workflow record through that module, which also gives its values their types.
 */
export const WorkflowRecordSchema = z.looseObject({
  /** The chosen agents. Stored once each, in `workflowAgentSchema`'s order. */
  agentTargets: z.array(z.string()).min(1),
  specKit: z.looseObject({
    enabled: z.boolean(),
    /**
     * `toolkit`, or `existing`: `.specify/` was there before the setup. Null: off, or not
     * installed yet.
     */
    installedBy: z.string().nullable(),
    /** The agent the toolkit installed spec-kit for, pinned once. */
    primary: z.string().nullable(),
    /** Spec-kit's own files in the agents' folders, and the toolkit's copies of them. */
    paths: z.array(z.string()),
  }),
  /** Merged file -> the ids of the entries the toolkit owns in it. */
  merged: z.record(z.string(), z.array(z.string())),
  /** Paths found already there and left to the user. One ending in `/` is a whole folder. */
  kept: z.array(z.string()),
});

export type WorkflowRecord = z.infer<typeof WorkflowRecordSchema>;

/**
 * The `.outputease` marker. Loose on purpose: a marker written by a newer toolkit (or an
 * older one that carried a since-removed key such as `specKit`) must still parse under an
 * installed `outputease update`, and its unknown keys are kept on the parsed data.
 * `scaffold` and `files` are optional because markers written before they existed lack them.
 * A project has `scaffold` or `workflow`, never both, and a marker older than either has neither.
 */
export const MarkerSchema = z.looseObject({
  toolkitVersion: z.string().regex(SEMVER_RE, "toolkitVersion must be semver (e.g. 0.2.0)"),
  scaffoldedAt: z
    .string()
    .regex(ISO_UTC_RE, "scaffoldedAt must be ISO 8601 UTC (YYYY-MM-DDTHH:mm:ss.sssZ)"),
  projectType: ProjectTypeSchema,
  scaffoldSeed: z.string().regex(SCAFFOLD_SEED_RE, "scaffoldSeed must be 12 lowercase hex chars"),
  scaffold: ScaffoldRecordSchema.optional(),
  files: MarkerFilesSchema.optional(),
  workflow: WorkflowRecordSchema.optional(),
});

export type Marker = z.infer<typeof MarkerSchema>;
