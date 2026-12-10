import { z } from "zod";

export const PlannedActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("add"),
    targetPath: z.string(),
    sourcePath: z.string(),
  }),
  z.object({
    kind: z.literal("update"),
    targetPath: z.string(),
    sourcePath: z.string(),
    hadLocalEdits: z.boolean(),
    /** The toolkit wrote this file before and the user has since deleted it. */
    localDeleted: z.boolean().optional(),
    resolution: z.enum(["overwrite", "skip"]),
  }),
  z.object({
    kind: z.literal("skip"),
    targetPath: z.string(),
    /**
     * `unsafe-path`: the project path is a symlink or resolves outside the project (a
     * cloned `.claude -> ~/.claude`), so update never writes it. Reported as kept.
     * `local-edit`: the user edited or deleted the file and the template is the one the
     * toolkit last wrote, so there is nothing to offer: kept without a prompt.
     */
    reason: z.enum(["unchanged", "user-skipped", "out-of-scope", "unsafe-path", "local-edit"]),
  }),
]);

export type PlannedAction = z.infer<typeof PlannedActionSchema>;

export const UpdateRunSummarySchema = z.object({
  installedToolkitVersion: z.string(),
  /** The toolkit version whose templates this run rendered: always the installed package. */
  templatesVersion: z.string(),
  markerVersion: z.string(),
  versionDiverged: z.boolean(),
  /** The latest published version, when the best-effort registry read answered. */
  latestVersion: z.string().optional(),
  /** `--dry-run`: the actions are a plan and nothing was written. */
  dryRun: z.boolean(),
  actions: z.array(PlannedActionSchema),
  /** Project-relative paths this run wrote. Absent when the run never reached the write step. */
  written: z.array(z.string()).optional(),
  /** An aborted run: how many locally edited files the user answered, of how many. */
  conflicts: z
    .object({ reviewed: z.number().int().nonnegative(), total: z.number().int().nonnegative() })
    .optional(),
  startedAt: z.string(),
  completedAt: z.string().optional(),
  result: z.enum(["success", "aborted", "error"]),
});

export type UpdateRunSummary = z.infer<typeof UpdateRunSummarySchema>;

export type UpdateExitCode = 0 | 1 | 2 | 3 | 4 | 5;

export type UpdateCliOptions = {
  yes: boolean;
  dryRun: boolean;
  verbose: boolean;
};
