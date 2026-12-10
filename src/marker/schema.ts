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

/** Project-relative path -> sha256 hex digest of the content the toolkit wrote there. */
export const MarkerFilesSchema = z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/));

/**
 * The `.outputease` marker. Loose on purpose: a marker written by a newer toolkit (or an
 * older one that carried a since-removed key such as `specKit`) must still parse under an
 * installed `outputease update`, and its unknown keys are kept on the parsed data.
 * `scaffold` and `files` are optional because markers written before they existed lack them.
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
});

export type Marker = z.infer<typeof MarkerSchema>;
