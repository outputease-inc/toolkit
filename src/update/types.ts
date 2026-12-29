import { z } from "zod";
import type { STOP_EXIT, StopSignal } from "../stop-signals";
import { commitCheckNotRunSchema, commitCheckSchema } from "../workflow/commit-check";
import { specKitStatusSchema } from "../workflow/speckit";

/** For a file that is generated from `.agents/`: where in there a change to it belongs. */
const generatedFrom = z.string().optional();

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
    /**
     * The file is here, and the record of what was written has nothing for it: perhaps it never was the
     * toolkit's. Absent where there is no such record, since nobody can tell then.
     */
    unrecorded: z.boolean().optional(),
    resolution: z.enum(["overwrite", "skip"]),
    source: generatedFrom,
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
    source: generatedFrom,
  }),
]);

export type PlannedAction = z.infer<typeof PlannedActionSchema>;

const texts = z.array(z.string()).readonly();

/** What an `IgnoreRule` (workflow/ignored.ts) says. */
const ignoreRules = z.array(
  z.object({
    /** Relative to the project, or as git names it where it is `outside`. */
    file: z.string(),
    line: z.number(),
    pattern: z.string(),
    outside: z.boolean(),
    paths: texts,
  }),
);

/** What an `InnerRepository` (workflow/ignored.ts) says. */
const innerRepositories = z.array(
  z.object({
    folder: z.string(),
    kind: z.enum(["submodule", "repository"]),
    paths: texts,
  }),
);

/** What only a workflow project's update has to tell (spec 016, contracts/update-workflow.md §8). */
export const WorkflowUpdateSchema = z.object({
  /**
   * One for each merged file: the ids of the entries it gained, lost and had replaced. OpenCode's push
   * rules that are left to the user have one more for each file they are for: that same one, or a
   * configuration of the project's that the toolkit does not change.
   */
  merged: z.array(
    z.object({
      path: z.string(),
      added: texts,
      removed: texts,
      refreshed: texts,
      /**
       * Why the file was left as it is, the text the user adds by hand, and the ids in that. No ids
       * beside a text: it is needed only once the user changes the setting that `reason` names.
       */
      skipped: z.object({ reason: z.string(), add: z.string(), missing: texts }).optional(),
    }),
  ),
  /**
   * For each merged file, the recorded entries that the toolkit still has and that are not in it. No run
   * puts them back. A file that is not here at all lacks all of them, but not one that `ignored` has.
   */
  lacking: z.array(
    z.object({
      path: z.string(),
      /** Their ids. */
      missing: texts,
      /** How many of them start a guard. */
      hooks: z.number(),
      /** Whether that is all that the record has for the file. */
      all: z.boolean(),
    }),
  ),
  /**
   * The guards that are in `kept`: a file of the user's is in their place, or none is. `entries` are those
   * of the list that keep one out since an earlier run, which can be its folder. One that is kept from this
   * run on has none, because the way back is told with it.
   */
  keptGuards: z.array(z.object({ path: z.string(), entries: texts, isThere: z.boolean() })),
  /** The guards that are the toolkit's and are not here: the user deleted them, or `ignored` has them. */
  missingGuards: texts,
  /**
   * Those of the guards that are not here for which Claude Code still refuses calls: its settings start them
   * by a hook that is not the toolkit's to take out, or that no run can. Not `isSure` where the settings
   * cannot be read as JSON, so that nobody can tell what is a comment in them.
   */
  stillStarted: z.array(z.object({ path: z.string(), isSure: z.boolean() })),
  /**
   * The guards that are here, that Claude Code's settings start, and that git keeps out of each clone but not
   * the settings: by the rule, or by the other repository that they are in. Claude Code refuses every call in
   * such a clone.
   */
  unsharedGuards: z.object({ rules: ignoreRules, inner: innerRepositories }),
  /**
   * What a clone does not get, by the same rules: those guards, and the files that this run made, brought back
   * or put entries into, or would. Not spec-kit's files, and nothing where git gives no answer.
   */
  leftOut: z.object({ rules: ignoreRules, inner: innerRepositories }),
  /** Whether this run gave Claude Code guards that need a newer version of it, or would. */
  hooksChanged: z.boolean(),
  /** What git ignores of the recorded files that are missing, by rule: this clone never had them. */
  ignored: ignoreRules,
  /** How it stands with spec-kit. Absent where it is off. */
  specKit: specKitStatusSchema.optional(),
  /** Absent when the run stopped before it. */
  commitCheck: z.union([commitCheckSchema, commitCheckNotRunSchema]).optional(),
  /**
   * What the project's `COMMIT_CHECK` is where it is there and not the toolkit's, so that nobody can
   * tell which messages it lets through: `kept` when it is in the record's list of that name, and
   * `edited` when the toolkit wrote it and it was changed since.
   */
  ownCheck: z.enum(["kept", "edited"]).optional(),
  /** The paths that joined the record's `kept` on this run, and why, in words that follow the path. */
  newlyKept: z.array(z.object({ path: z.string(), reason: z.string() })),
  /** The files the toolkit had and has no more, left on disk and taken out of the record. */
  retired: texts,
  /** Those of `retired` that were changed here since the toolkit wrote them. */
  retiredEdits: texts.optional(),
  /** The files that the toolkit has another version of, and that the run left as they are. */
  heldBack: texts.optional(),
});

export type WorkflowUpdate = z.infer<typeof WorkflowUpdateSchema>;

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
  /** After a write that failed: the paths that could not be put back as they were. */
  notRestored: z.array(z.string()).optional(),
  /**
   * The files that the toolkit wrote here before and has no more, and what is generated from them: left as
   * they are. Absent in a workflow project, where `workflow` has them, and when nothing was planned.
   */
  retired: z.array(z.string()).optional(),
  /** Those of `retired` that were changed here since the toolkit wrote them. */
  retiredEdits: z.array(z.string()).optional(),
  /** Whether this run gave Claude Code other hooks, with guards that need a newer version, or would. */
  hooksChanged: z.boolean().optional(),
  /** `movedCheckMessage`. Only on the run that adds the file. */
  movedCheck: z.string().optional(),
  /** `hookEntryAdvice`. Absent when there is none to give, and in a workflow project. */
  hookEntry: z.string().optional(),
  /** `ownCopyAdvice`. Absent when there is none to give, and in a workflow project. */
  ownCopy: z.string().optional(),
  /** An aborted run: how many locally edited files the user answered, of how many. */
  conflicts: z
    .object({ reviewed: z.number().int().nonnegative(), total: z.number().int().nonnegative() })
    .optional(),
  /** Only for a workflow project, and only once something was planned there. */
  workflow: WorkflowUpdateSchema.optional(),
  startedAt: z.string(),
  completedAt: z.string().optional(),
  result: z.enum(["success", "aborted", "error"]),
});

export type UpdateRunSummary = z.infer<typeof UpdateRunSummarySchema>;

export type UpdateExitCode = 0 | 1 | 2 | 3 | 4 | 5 | (typeof STOP_EXIT)[StopSignal];

export type UpdateCliOptions = {
  yes: boolean;
  dryRun: boolean;
  verbose: boolean;
};
