import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { confirm, intro, isCancel, log, outro } from "@clack/prompts";
import pkg from "../../package.json" with { type: "json" };
import { claudeVersionWarning } from "../agents/claude-version";
import { codexGuardsWarning } from "../agents/codex-guards";
import {
  type GeneratedFile,
  linkedFilesMessage,
  MANIFEST_PATH,
  ownFilesMessage,
} from "../agents/generate";
import { readGeneratedRecord } from "../agents/record";
import { SECRET_SCAN, secretScanAdded, secretScanWarning } from "../agents/secret-scan";
import { sourceNotes } from "../agents/source-notes";
import { readMarker } from "../marker/read";
import { MARKER_FILENAME, type Marker, type ScaffoldRecord } from "../marker/schema";
import { markerText, writeMarker } from "../marker/write";
import { MOST_BYTES, NotPlainFileError, readPlainFile } from "../plain-file";
import { type RenderedFile, renderedFileData } from "../scaffold/renderer";
import {
  buildScaffoldPlan,
  type RenderAgentFilesOptions,
  renderScaffoldAgentFiles,
} from "../scaffold/scaffold-plan";
import { crossesLink, escapesTarget } from "../scaffold/writer";
import type { AgentTargetId } from "../schema/agent-targets";
import type { SpecKitResult } from "../schema/scaffold";
import { isSpecKitThere } from "../speckit/events";
import { ensureSpecKit } from "../speckit/install";
import { lookOutside, outsideNotice } from "../speckit/outside";
import { SPECKIT_REF, SPECKIT_VERSION } from "../speckit/pin";
import { onStop, STOP_EXIT, type StopSignal } from "../stop-signals";
import { getPreset } from "../tree/presets";
import { type Baseline, nextBaseline, withMovedFiles } from "../update/baseline";
import { keptMergeMessages, keptReviewerMessage } from "../update/codex-reviewer";
import {
  commitActions,
  contentsAt,
  isAsRendered,
  isWritten,
  RollbackError,
} from "../update/commit";
import { hookConfigFor, hookEntryAdvice, movedCheckMessage } from "../update/commit-check";
import { computeDiff } from "../update/diff";
import { fetchLatestVersion } from "../update/fetch";
import { planGenerated, recordFiles } from "../update/generated";
import { changesHooks, keptOpenGuards, openGuardsMessage } from "../update/hook-settings";
import {
  packagesPutBack,
  putBackMessage,
  putBackPackages,
  withoutPackageQuestions,
} from "../update/hooks-package";
import { deriveLegacyScaffold } from "../update/legacy-scaffold";
import {
  isPathInScope,
  MULTI_AGENT_UPDATE_SCOPE,
  UPDATE_SCOPE,
  type UpdateScope,
  updateScopeFor,
} from "../update/manifest";
import {
  CLAUDE_SETTINGS_PATHS,
  leaveOutHooks,
  leftOutHooksMessage,
  missingHooks,
} from "../update/missing-hooks";
import { noNeutralSourceMessage, readNeutralSourceTargets } from "../update/neutral-source";
import { stalenessNudge } from "../update/nudge";
import { ownCopyAdvice } from "../update/own-copy";
import { type PromptDeps, resolveConflicts } from "../update/prompt";
import { findRetired } from "../update/retired";
import { createStagingDir, type StagingDir, stageFile } from "../update/stage";
import {
  appliedVerb,
  heldBackOf,
  onceLists,
  plannedVerb,
  renderSummary,
  withoutOnce,
} from "../update/summary";
import type {
  PlannedAction,
  UpdateCliOptions,
  UpdateExitCode,
  UpdateRunSummary,
} from "../update/types";
import { hasUserOwnedKeys, withLocalOwnedKeys } from "../update/user-owned";
import { updateWorkflow, type WorkflowUpdateDeps } from "../update/workflow";
import { compareSemver } from "../version/compare";
import { asLines, printable } from "../workflow/printable";
import {
  malformedRecordMessage,
  readWorkflowRecord,
  type WorkflowMarker,
} from "../workflow/record";
import { isSpecKitFault, SPEC_KIT_WRITES_AGAIN } from "../workflow/speckit";
import {
  resolveSpecKitIntegration,
  tellEdits,
  tellEventHooks,
  tellLeftBehind,
  tellPreset,
} from "./speckit";

export type UpdateActionResult = {
  exitCode: UpdateExitCode;
  summary?: UpdateRunSummary;
};

export type SpecKitRefreshDecision =
  | { action: "absent" }
  | { action: "dry-run" }
  | { action: "declined"; reason: "non-interactive" | "user" }
  | { action: "refreshed"; result: SpecKitResult };

export interface SpecKitRefreshDeps {
  /** Override the TTY sniff so the prompt path is testable. */
  interactive?: boolean;
  /** Called right before the question, for what cannot wait: a refresh can take minutes, or be stopped. */
  beforeQuestion?: () => void;
  /** `tellEdits`: the kept files that the update names itself. */
  told?: ReadonlySet<string>;
  /** Left out, it is `lookOutside`, which starts the user's `specify`. */
  look?: typeof lookOutside;
  confirm?: (message: string) => Promise<boolean>;
  ensure?: typeof ensureSpecKit;
}

/** A no, unless the user says otherwise: running spec-kit is never what an update is for. */
async function confirmSpecKit(message: string): Promise<boolean> {
  const answer = await confirm({ message, initialValue: false });
  return !isCancel(answer) && answer === true;
}

/**
 * `.specify/` left both update scopes with the payload-hygiene gate (spec 2026-07-24 5.7),
 * so `outputease update` no longer refreshes spec-kit implicitly. Offer it explicitly
 * instead, so a spec-kit project still learns that a refresh exists.
 *
 * `--yes` / non-TTY declines, matching the keep-local default at `update/prompt.ts:32-34`.
 */
export async function maybeRefreshSpecKit(
  cwd: string,
  options: UpdateCliOptions,
  deps: SpecKitRefreshDeps = {},
): Promise<SpecKitRefreshDecision> {
  if (!isSpecKitThere(cwd)) {
    log.info("spec-kit is not installed. To add it, run `outputease speckit init`.");
    return { action: "absent" };
  }
  if (options.dryRun) {
    log.info(`[dry run] would offer to refresh spec-kit from upstream (${SPECKIT_REF}).`);
    return { action: "dry-run" };
  }
  const interactive = deps.interactive ?? (!options.yes && Boolean(process.stdin.isTTY));
  if (!interactive) {
    log.info(
      `spec-kit left untouched. To move it to ${SPECKIT_REF}, run \`outputease speckit refresh\`.`,
    );
    return { action: "declined", reason: "non-interactive" };
  }

  deps.beforeQuestion?.();
  const outside = outsideNotice((deps.look ?? lookOutside)());
  const message = `Bring spec-kit to ${SPECKIT_VERSION}, the release this toolkit is tested with? ${SPEC_KIT_WRITES_AGAIN} ${outside}`;
  if (!(await (deps.confirm ?? confirmSpecKit)(message))) {
    log.info("spec-kit left untouched.");
    return { action: "declined", reason: "user" };
  }

  const ensureImpl = deps.ensure ?? ensureSpecKit;
  const result = await ensureImpl({
    targetDir: cwd,
    integration: resolveSpecKitIntegration(cwd),
    mode: "refresh",
  });
  for (const err of result.errors) log.error(err);
  if (result.linked) log.warn(linkedFilesMessage(result.linked, "update"));
  tellPreset(result);
  tellEdits(result, deps.told);
  tellLeftBehind(result);
  tellEventHooks(cwd);
  if (result.errors.length === 0) {
    log.success(`spec-kit refreshed at ${result.upstreamRef}.`);
  }
  return { action: "refreshed", result };
}

export type UpdateDeps = {
  /** The agent files a scaffold with this record writes. Default: the installed toolkit's templates. */
  render?: (record: ScaffoldRecord, opts: RenderAgentFilesOptions) => RenderedFile[];
  /**
   * The latest published version, for the staleness note: read only in a terminal and never on
   * a dry run, and awaited for at most 3 s before anything is written. Any failure is ignored.
   */
  latestVersion?: () => Promise<{ version: string }>;
  /** Override the stdin TTY sniff so the interactive branch is testable. `--yes` still wins. */
  stdinIsTTY?: boolean;
  /** Conflict-prompt primitives, forwarded to `resolveConflicts`. */
  prompt?: PromptDeps;
  /** spec-kit refresh primitives. Interactivity is not among them: it follows the conflict prompt's. */
  speckit?: Pick<SpecKitRefreshDeps, "look" | "confirm" | "ensure">;
  /** What only a workflow project's update takes. Its questions are `prompt`'s. */
  workflow?: Omit<WorkflowUpdateDeps, "prompt">;
  /** Where `--verbose` lines go, one call per line. Default: clack's `log.message`. */
  print?: (line: string) => void;
  /** Where the closing summary goes. Default: clack's `outro`. */
  outro?: (text: string) => void;
  /** `CommitOptions.onFile`, for tests. A workflow project's update has none. */
  onFile?: (targetPath: string) => void;
};

/** Whether a planned action is a locally edited file the user is asked about. */
const isConflict = (a: PlannedAction): boolean => a.kind === "update" && a.hadLocalEdits;

const pathsOf = (actions: readonly PlannedAction[]): string[] => actions.map((a) => a.targetPath);

/**
 * Rebuild what this project's scaffold would write from the installed toolkit's templates
 * and the marker's `scaffold` record (no download), then compare three ways against the
 * `files` baseline: a file the user never touched is refreshed, a local edit or deletion the
 * toolkit has nothing new for is kept, and a file both sides changed is a conflict (prompted,
 * or kept under `--yes` and on a dry run). Two deleted files come back all the same: the package.json
 * that the hooks need (`putBackPackages`) and the secret scan (`computeDiff`). In a project with `.agents/`, the files generated
 * from it are compared the same way, against the manifest of `agents generate`. A project from
 * before 0.7 gets one file that is no agent's, for its commit check (`hookConfigFor`). Everything is
 * written as one batch, the record of it included: all of it, or nothing. A stop (`onStop`) is one more
 * way to nothing.
 */
export async function updateAction(
  cwd: string = process.cwd(),
  options: UpdateCliOptions = { yes: false, dryRun: false, verbose: false },
  deps: UpdateDeps = {},
): Promise<UpdateActionResult> {
  const t0 = Date.now();
  const startedAt = new Date(t0).toISOString();
  const print = deps.print ?? ((line: string) => log.message(line));
  const outroImpl = deps.outro ?? outro;
  intro(`outputease update v${pkg.version}`);

  const read = await readMarker(cwd).catch(errorMessage);
  if (typeof read === "string") {
    log.error(
      printable(
        `The .outputease marker at ${cwd} cannot be read: ${read}. Nothing was changed. Put the project's own copy back, then run this command again.`,
      ),
    );
    return { exitCode: 2 };
  }
  if (!read.ok) {
    if (read.reason === "absent") {
      log.error(
        `No .outputease marker found at ${printable(cwd)}. Not a toolkit-scaffolded project, or marker was deleted. Re-scaffold or retrofit a marker manually.`,
      );
    } else if (read.reason === "malformed-json") {
      log.error(`Marker file is not valid JSON: ${printable(read.error)}`);
    } else {
      const issues = read.issues.map((issue) => `  ${issue}`);
      log.error(asLines(["Marker file failed schema validation:", ...issues]));
    }
    return { exitCode: 2 };
  }
  const marker = read.marker;

  const projectType = marker.workflow === undefined ? marker.projectType : "Workflow only";
  log.info(`Detected project type: ${projectType}`);
  log.info(`Marker toolkitVersion: ${marker.toolkitVersion}`);
  const versionDiverged = marker.toolkitVersion !== pkg.version;
  if (versionDiverged) {
    log.info(`Marker version (${marker.toolkitVersion}) differs from installed (${pkg.version})`);
  }

  const stdinIsTTY = deps.stdinIsTTY ?? Boolean(process.stdin.isTTY);
  const nonInteractive = options.yes || !stdinIsTTY;
  // Once the commit has run, what it wrote, so an error after it never claims no writes.
  let applied:
    | Pick<
        UpdateRunSummary,
        | "actions"
        | "written"
        | "retired"
        | "retiredEdits"
        | "hooksChanged"
        | "movedCheck"
        | "hookEntry"
      >
    | undefined;
  // Nothing in a workflow project runs a toolkit that is installed there.
  const ownCopy = marker.workflow === undefined ? ownCopyAdvice(cwd, pkg.version) : null;

  const summarize = (
    actions: PlannedAction[],
    result: UpdateRunSummary["result"],
    extra: Pick<
      UpdateRunSummary,
      | "written"
      | "retired"
      | "retiredEdits"
      | "hooksChanged"
      | "movedCheck"
      | "hookEntry"
      | "conflicts"
      | "workflow"
      | "notRestored"
    > = {},
  ): UpdateRunSummary => ({
    installedToolkitVersion: pkg.version,
    templatesVersion: pkg.version,
    markerVersion: marker.toolkitVersion,
    versionDiverged,
    dryRun: options.dryRun,
    actions,
    ...(extra.written !== undefined ? { written: extra.written } : {}),
    ...(extra.retired !== undefined ? { retired: extra.retired } : {}),
    ...(extra.retiredEdits !== undefined ? { retiredEdits: extra.retiredEdits } : {}),
    ...(extra.hooksChanged !== undefined ? { hooksChanged: extra.hooksChanged } : {}),
    ...(extra.movedCheck !== undefined ? { movedCheck: extra.movedCheck } : {}),
    ...(extra.hookEntry !== undefined ? { hookEntry: extra.hookEntry } : {}),
    ...(ownCopy !== null ? { ownCopy } : {}),
    ...(extra.conflicts !== undefined ? { conflicts: extra.conflicts } : {}),
    ...(extra.workflow !== undefined ? { workflow: extra.workflow } : {}),
    ...(extra.notRestored !== undefined ? { notRestored: extra.notRestored } : {}),
    startedAt,
    completedAt: new Date().toISOString(),
    result,
  });

  // Best effort and offline-safe: whether a newer toolkit is published. Read only in a
  // terminal and never on a dry run; started before the render, it is awaited right before the first
  // write, or by the summary of a run that comes to none, for at most LATEST_VERSION_WAIT_MS. Not
  // after a write: a stop while the screen stands still would leave an updated project, and no word.
  let latestRead: Promise<{ version: string } | null> | undefined;
  let latestVersion: string | undefined;
  const settleLatest = async (): Promise<void> => {
    const pending = latestRead;
    latestRead = undefined;
    if (!pending) return;
    const latest = await withTimeout(pending, LATEST_VERSION_WAIT_MS);
    if (!latest) return;
    latestVersion = latest.version;
    const nudge = stalenessNudge(pkg.version, latest.version);
    if (nudge) log.warn(nudge);
  };

  /** Whether `onceLists` was printed before the summary, which then leaves it out. */
  let isOnceTold = false;
  /**
   * For right before the question about spec-kit: nothing listens for a stop any more, so one during
   * what a yes starts leaves no summary.
   */
  const tellOnce = (lists: readonly string[]): void => {
    if (lists.length > 0) log.info(lists.join("\n\n"));
    isOnceTold = true;
  };

  /** Print a run's summary, naming the latest published version when the read answered. */
  const report = async (summary: UpdateRunSummary): Promise<UpdateRunSummary> => {
    await settleLatest();
    const shown = latestVersion !== undefined ? { ...summary, latestVersion } : summary;
    outroImpl(renderSummary(isOnceTold ? withoutOnce(shown) : shown));
    return shown;
  };

  // What it says can have text of the project's in it, which a repository chooses.
  const fail = async (
    message: string,
    notRestored?: readonly string[],
  ): Promise<UpdateActionResult> => {
    log.error(asLines(message.split("\n")));
    const summary = await report(
      applied
        ? summarize(applied.actions, "error", applied)
        : summarize([], "error", notRestored && { notRestored: [...notRestored] }),
    );
    return { exitCode: 1, summary };
  };

  const warnOfUnsafePaths = (planned: PlannedAction[]): void => {
    const unsafe = planned.filter((a) => a.kind === "skip" && a.reason === "unsafe-path");
    if (unsafe.length === 0) return;
    const named = unsafe.slice(0, 3).map((a) => a.targetPath);
    const more = unsafe.length > named.length ? `, and ${unsafe.length - named.length} more` : "";
    log.warn(
      `Kept ${unsafe.length} file(s) whose path is a symlink or leads outside the project, which update never writes through: ${named.join(", ")}${more}.`,
    );
  };

  const stopAtQuestion = async (
    planned: PlannedAction[],
    resolved: PlannedAction[],
  ): Promise<UpdateActionResult> => {
    log.warn("Aborted by user before commit. Project tree untouched.");
    const summary = await report(
      summarize(resolved, "aborted", {
        conflicts: {
          reviewed: resolved.filter(isConflict).length,
          total: planned.filter(isConflict).length,
        },
      }),
    );
    return { exitCode: 4, summary };
  };

  /** After a signal stopped the batch, and everything was put back. */
  const stopped = async (signal: StopSignal): Promise<UpdateActionResult> => {
    log.warn("Stopped. Every file is back as it was.");
    const summary = await report(summarize([], "aborted"));
    return { exitCode: STOP_EXIT[signal], summary };
  };

  /** What a dry run says of its plan, before the summary. */
  const tellPlanned = (resolved: PlannedAction[]): void => {
    const pending = nonInteractive ? [] : resolved.filter(isConflict);
    if (options.verbose) {
      for (const action of resolved) {
        const verb = plannedVerb(action, !nonInteractive).padEnd(13);
        print(printable(`  ${verb}  ${action.targetPath}`));
      }
    }
    const isOwn = (a: PlannedAction) => a.kind === "update" && a.unrecorded === true;
    const groups = [
      // Not that it is the toolkit's: a generated file has a newer version too when the user
      // changed its source.
      {
        files: pending.filter((a) => !isOwn(a)),
        one: "was changed here and has a newer version",
        several: "were changed here and have a newer version",
      },
      {
        files: pending.filter(isOwn),
        one: "is here already, and update has another one for its place",
        several: "are here already, and update has others for their places",
      },
    ];
    for (const { files, one, several } of groups) {
      if (files.length === 0) continue;
      const so =
        files.length === 1
          ? `1 file ${one}, so a real run asks about it (--yes keeps it)`
          : `${files.length} files ${several}, so a real run asks about each (--yes keeps them)`;
      log.info(printable(`[dry run] ${so}: ${pathsOf(files).join(", ")}.`));
    }
    tellScan(resolved);
    log.info("[dry run] No changes applied. Re-run without --dry-run to commit.");
  };

  const tellScan = (resolved: PlannedAction[]): void => {
    const isAdded = resolved.some((a) => a.kind === "add" && a.targetPath === SECRET_SCAN);
    if (isAdded) log.info(secretScanAdded(options.dryRun));
  };

  /** `--verbose`: what an applied run did with each file. */
  const tellApplied = (resolved: PlannedAction[], paths: string[]): void => {
    if (!options.verbose) return;
    const written = new Set(paths);
    for (const action of resolved) {
      print(printable(`  ${appliedVerb(action, written).padEnd(9)}  ${action.targetPath}`));
    }
    print(`Finished in ${Date.now() - t0} ms`);
  };

  /**
   * The marker with this version, the scaffold inputs and the baseline, or null when it says all
   * that. An idempotent re-run writes nothing, the marker included (Windows E2E checks that by mtime).
   */
  const nextMarker = (record: ScaffoldRecord, files: Baseline): Marker | null => {
    const next = { ...marker, toolkitVersion: pkg.version, scaffold: record, files };
    return isDeepStrictEqual(next, marker) ? null : next;
  };

  let staging: StagingDir | undefined;
  let stopListening = (): void => {};
  /** Once nothing is left to put back or to clean up, a stop needs no handler. Until then it has one. */
  const settle = (): void => {
    try {
      staging?.cleanupSync();
    } catch {
      // A temporary folder that stays takes nothing from what was updated.
    }
    stopListening();
  };

  /** Of the agents' settings as they are now, which the update wrote or kept. */
  const tellGuards = (): void => {
    for (const warning of [
      claudeVersionWarning(cwd),
      codexGuardsWarning(cwd),
      secretScanWarning(cwd),
    ]) {
      if (warning !== null) log.warn(warning);
    }
  };

  /** The spec-kit offer, then the summary. A refresh that reports errors fails the run. */
  const finish = async (updated: UpdateRunSummary): Promise<UpdateActionResult> => {
    let summary = updated;
    const speckit = await maybeRefreshSpecKit(cwd, options, {
      ...deps.speckit,
      interactive: !nonInteractive,
      told: new Set(pathsOf(updated.actions.filter((action) => !isAsRendered(action)))),
      // Nothing listens for a stop any more, so one during the refresh leaves no summary.
      beforeQuestion: () => tellOnce(onceLists(summary)),
    });
    if (speckit.action === "refreshed" && speckit.result.replacedEdits) {
      // The update kept these, but they are spec-kit's text by now, and that was said.
      const replaced = new Set(speckit.result.replacedEdits);
      const actions = updated.actions.filter((action) => !replaced.has(action.targetPath));
      summary = { ...updated, actions };
    }
    if (speckit.action === "refreshed" && speckit.result.errors.length > 0) {
      // Each error is already logged; what must not happen is a success summary over them.
      const wrote = (summary.written?.length ?? 0) > 0;
      log.error(
        wrote
          ? "spec-kit refresh failed. The toolkit files above were updated; fix the errors, then run `outputease speckit refresh`."
          : "spec-kit refresh failed. Fix the errors, then run `outputease speckit refresh`.",
      );
      const failed = await report({ ...summary, result: "error" });
      return { exitCode: 1, summary: failed };
    }
    return { exitCode: 0, summary: await report(summary) };
  };

  /**
   * A project that `outputease workflow` set up. `updateWorkflow` saves its record, because
   * `nextMarker` would add a `scaffold` entry, and nothing is generated: its agent files are plain
   * files, with no source in `.agents/`.
   */
  const updateWorkflowProject = async (record: WorkflowMarker): Promise<UpdateActionResult> => {
    await settleLatest();
    const run = await updateWorkflow(
      { dir: cwd, record, dryRun: options.dryRun, nonInteractive },
      {
        confirm: confirmSpecKit,
        beforeQuestion: (told) => tellOnce(onceLists(told, true)),
        ...deps.workflow,
        prompt: deps.prompt,
      },
    );
    if (run.kind === "refused") return await fail(run.message);
    if (run.kind === "aborted") return await stopAtQuestion(run.planned, run.resolved);
    const { actions, written, workflow, fault } = run;
    warnOfUnsafePaths(actions);
    for (const message of await keptMergeMessages(cwd, workflow.heldBack ?? [])) {
      log.warn(message);
    }
    if (written === undefined) tellPlanned(actions);
    else {
      tellApplied(actions, written);
      tellScan(actions);
      tellGuards();
    }
    if (fault !== null) log.error(fault);
    if (workflow.specKit?.kind === "done") tellEventHooks(cwd);
    // The summary says what became of spec-kit. The rest of the update does not wait for it.
    const isFailed = fault !== null || isSpecKitFault(workflow.specKit);
    const result = isFailed ? "error" : "success";
    const summary = await report(summarize(actions, result, { written, workflow }));
    return { exitCode: isFailed ? 1 : 0, summary };
  };

  // An older CLI would render older templates over every file still pristine, and lower the
  // marker's version: a downgrade the team sees only in the git diff. Refuse before anything.
  if (compareSemver(marker.toolkitVersion, pkg.version) > 0) {
    return await fail(
      `This project was last updated by @outputease/toolkit ${marker.toolkitVersion} (this CLI is ${pkg.version}). Run \`outputease upgrade\` first, then \`outputease update\`.`,
    );
  }

  // Judged here and not in `readMarker`, which has no rules for what a record's parts say together.
  let workflowRecord: WorkflowMarker | undefined;
  if (marker.workflow !== undefined) {
    const state = await readWorkflowRecord(cwd, pkg.version);
    if (state.kind !== "workflow") {
      const problems =
        state.kind === "malformed" ? state.problems : ["it changed while this command ran"];
      log.error(malformedRecordMessage(cwd, problems));
      return { exitCode: 2 };
    }
    workflowRecord = state.record;
  } else if (crossesLink(cwd, MARKER_FILENAME)) {
    // The update could not save its record, which it should not find out only at the end.
    log.error(malformedRecordMessage(cwd, ["it is a link, not a file"]));
    return { exitCode: 2 };
  }

  if (!options.dryRun && stdinIsTTY) {
    const readLatest = deps.latestVersion ?? fetchLatestVersion;
    latestRead = (async () => readLatest())().catch(() => null);
  }

  try {
    // Before the inputs of a scaffold are read or inferred: this project has none. Nor does it get the
    // handler below: it records what it wrote, and the next run finishes a stopped one (spec 016, L49).
    if (workflowRecord) return await updateWorkflowProject(workflowRecord);

    const batch = new AbortController();
    let isWriting = false;
    let stoppedBy: StopSignal | undefined;
    stopListening = onStop((signal) => {
      if (isWriting) {
        stoppedBy ??= signal;
        batch.abort(new Error(`${signal} came`));
        return;
      }
      // Nothing in the project is touched. It has to end here, because a signal with a handler ends
      // nothing by itself, and a question can be open that nobody answers any more.
      settle();
      process.exit(STOP_EXIT[signal]);
    });

    // The inputs to rebuild from: the recorded ones, or for a pre-record marker, inferred.
    let record: ScaffoldRecord;
    try {
      record = marker.scaffold ?? deriveLegacyScaffold(cwd, marker);
    } catch (err) {
      return await fail(errorMessage(err));
    }
    if (!marker.scaffold) {
      const { leafId, pm, agentTargets: targets, specKit } = record;
      // The backend the rebuild uses, not the inferred one: a platform without a backend
      // choice (a CLI tool, a library) ignores it.
      let backend: string | undefined;
      try {
        backend = buildScaffoldPlan(record, pkg.version).effectiveBackend;
      } catch (err) {
        return await fail(`Could not rebuild this project's agent files: ${errorMessage(err)}`);
      }
      log.warn(
        printable(
          `This project's marker predates scaffold records. Inferred: ${leafId}, ${pm}, agents ${targets.join(", ") || "none"}, backend ${backend ?? "none"}, spec-kit ${specKit ? "yes" : "no"}. This update treats every changed file as an edit and adds back any file that is missing.`,
        ),
      );
    }
    // A project that keeps a neutral source is refreshed through `.agents/` (its `.claude/` is
    // generated), and its manifest names the targets: `agents migrate` and `agents generate
    // --targets` change them without touching the marker. A path the old record never covered
    // has no hash in the baseline, so any difference is an edit.
    // `.agents/` is that source only with a manifest or instructions (`readNeutralSourceTargets`);
    // a hand-made `.agents/skills/` is not, and the record's targets stand.
    let sourceTargets: AgentTargetId[] | null;
    try {
      sourceTargets = readNeutralSourceTargets(cwd);
    } catch (err) {
      return await fail(errorMessage(err));
    }
    const neutralSource = sourceTargets !== null;
    if (sourceTargets !== null && !sameMembers(sourceTargets, record.agentTargets)) {
      log.info(
        printable(
          `.agents/generated.manifest.json targets ${sourceTargets.join(", ")}, but the marker records ${record.agentTargets.join(", ") || "none"}. Updating for the manifest's targets, and recording them.`,
        ),
      );
      record = { ...record, agentTargets: sourceTargets };
    }
    // A multi-agent project's agent files all come from its neutral source. Without one there
    // is nothing to refresh them through, and writing part of one would only mislead.
    const recordedScope = updateScopeFor(record.agentTargets);
    if (!neutralSource && recordedScope !== null && recordedScope !== UPDATE_SCOPE) {
      return await fail(
        noNeutralSourceMessage(record.agentTargets, existsSync(join(cwd, ".agents"))),
      );
    }

    if (record.preset && !getPreset(record.preset)) {
      log.warn(
        printable(
          `The recorded preset "${record.preset}" is not one toolkit ${pkg.version} knows, so the files are rebuilt without its choices. Run \`outputease upgrade\` if a newer toolkit scaffolded this project.`,
        ),
      );
    }

    // The marker can lack either: one from before 0.5 has none, and the steps of
    // `noNeutralSourceMessage` take its `files` out. Then nobody can tell what was the toolkit's.
    const recorded = marker.scaffold ? marker.files : undefined;
    const hookConfig = hookConfigFor(cwd, record, recorded);

    const agentScope = neutralSource ? MULTI_AGENT_UPDATE_SCOPE : recordedScope;
    if (!agentScope) {
      log.info(
        "No agent targets recorded for this project, so there are no agent files to refresh.",
      );
    }
    if (!agentScope && !hookConfig) {
      // The record and version still advance, so a legacy marker is inferred only once and
      // an older CLI meets the downgrade guard.
      const next = nextMarker(record, {});
      if (next && !options.dryRun) {
        await settleLatest();
        await writeMarker(cwd, next);
      }
      const hookEntry = hookEntryAdvice(cwd, record);
      return await finish(summarize([], "success", { written: [], hookEntry }));
    }
    const scope: UpdateScope = {
      directories: agentScope?.directories ?? [],
      rootFiles: [
        ...(agentScope?.rootFiles ?? []),
        ...(hookConfig ? [hookConfig.relativePath] : []),
      ],
    };

    let rendered: RenderedFile[];
    try {
      const render: NonNullable<UpdateDeps["render"]> =
        deps.render ?? ((r, opts) => renderScaffoldAgentFiles(r, pkg.version, opts));
      const agentFiles = agentScope ? render(record, { neutralSource }) : [];
      rendered = [
        ...agentFiles.filter((f) => isPathInScope(f.relativePath, scope)),
        ...(hookConfig ? [hookConfig] : []),
      ];
    } catch (err) {
      return await fail(`Could not rebuild this project's agent files: ${errorMessage(err)}`);
    }

    const lastGenerated = neutralSource ? readGeneratedRecord(join(cwd, ".agents")) : null;
    const baseline =
      recorded &&
      withMovedFiles(recorded, [
        ...(lastGenerated?.leftOut ?? []),
        ...(lastGenerated?.files ?? []),
      ]);

    // Stage the render at project-relative paths so the diff view and commit read files. A
    // file with user-owned keys is staged with their local values, so a refresh or an
    // overwrite keeps them (the baseline and the comparison leave them out).
    const staged = await createStagingDir();
    staging = staged;
    const planSources = async (): Promise<PlannedAction[]> => {
      for (const file of rendered) {
        const data = renderedFileData(file);
        await stageFile(
          staged,
          file.relativePath,
          hasUserOwnedKeys(file.relativePath)
            ? withLocalOwnedKeys(file.relativePath, data, readLocal(cwd, file.relativePath))
            : data,
        );
      }
      return withoutPackageQuestions(
        await computeDiff({ projectRoot: cwd, stagedRoot: staged.path, scope, baseline }),
      );
    };
    let planned = await planSources();
    warnOfUnsafePaths(planned);

    // The settings that are written start no hook that is not there.
    const withAllHooks = rendered;
    const missing = missingHooks(cwd, rendered, planned);
    const planWithout = async (hooks: readonly string[]): Promise<PlannedAction[]> => {
      rendered = leaveOutHooks(withAllHooks, hooks);
      return await planSources();
    };
    if (missing.length > 0) planned = await planWithout(missing);

    // An answer can take minutes. What was untouched then can have been edited since, so the write
    // looks at each file once more.
    const seen = new Map<string, Buffer | undefined>();
    const look = async (paths: readonly string[]): Promise<void> => {
      const unseen = paths.filter((path) => !seen.has(path));
      for (const [path, content] of await contentsAt(cwd, unseen)) seen.set(path, content);
    };
    await look([MARKER_FILENAME, ...pathsOf(planned.filter((a) => a.kind !== "skip"))]);

    // A dry run never prompts: it resolves as a non-interactive run would, and reports the
    // conflicts a real run would ask about as pending.
    const ask = (actions: PlannedAction[]) =>
      resolveConflicts(
        actions,
        {
          nonInteractive: nonInteractive || options.dryRun,
          projectRoot: cwd,
          templatesVersion: pkg.version,
        },
        deps.prompt,
      );
    // The missing hooks first, because the settings start only those that the user brings back.
    const isMissingHook = (a: PlannedAction) => missing.includes(a.targetPath);
    const hooks = await ask(planned.filter(isMissingHook));
    if (hooks.aborted) return await stopAtQuestion(planned, hooks.resolved);
    const back = pathsOf(hooks.resolved.filter(isWritten));
    const leftOut = missing.filter((path) => !back.includes(path));
    if (back.length > 0) {
      planned = await planWithout(leftOut);
      await look(pathsOf(planned.filter((a) => a.kind !== "skip")));
    }
    const others = await ask(planned.filter((a) => !isMissingHook(a)));
    const source = { ...others, resolved: [...hooks.resolved, ...others.resolved] };
    if (source.aborted) return await stopAtQuestion(planned, source.resolved);
    const settings = source.resolved.find((a) => CLAUDE_SETTINGS_PATHS.includes(a.targetPath));
    // Settings that the user keeps start what they say.
    if (leftOut.length > 0 && settings && isAsRendered(settings)) {
      log.warn(leftOutHooksMessage(settings.targetPath, leftOut, options.dryRun));
    }

    let sources = await putBackPackages(cwd, staged.path, source.resolved);
    await look(pathsOf(sources.filter(isWritten)));

    // Then what is generated from `.agents/`, asked about in a second round: the answers of the
    // first decide what these files will be.
    let generated: PlannedAction[] = [];
    let copies: GeneratedFile[] = [];
    let ownFiles: string[] = [];
    // The toolkit's own notes of the run, which no summary counts among the files.
    const records: PlannedAction[] = [];
    if (sourceTargets !== null) {
      const plan = await planGenerated({
        projectRoot: cwd,
        staging,
        sourceActions: sources,
        targets: sourceTargets,
      });
      if ("errors" in plan) {
        return await fail(`Agent config generation failed: ${plan.errors.join("; ")}`);
      }
      await look([MANIFEST_PATH, ...pathsOf(plan.actions.filter((a) => a.kind !== "skip"))]);
      const answered = await ask(plan.actions);
      generated = answered.resolved;
      if (answered.aborted) {
        return await stopAtQuestion(
          [...planned, ...plan.actions],
          [...source.resolved, ...generated],
        );
      }

      // A policy that the user deleted is there again, because nothing can be generated without it.
      const again = new Set(pathsOf(generated));
      sources = sources.filter((action) => !again.has(action.targetPath));

      const { actions, linked } = await recordFiles(plan.generated, generated);
      records.push(...actions);
      if (linked.length > 0) log.warn(linkedFilesMessage(linked, "update"));
      if (plan.notOurs.length > 0) log.warn(ownFilesMessage(plan.notOurs, options.dryRun));
      for (const { text, isMinor } of sourceNotes(plan.notes)) {
        if (isMinor) log.info(text);
        else log.warn(text);
      }
      copies = plan.files;
      ownFiles = plan.notOurs.map(({ path }) => path);
    }

    const resolved = [...sources, ...generated];
    const putBack = packagesPutBack(resolved, baseline ?? {});
    if (putBack.length > 0) log.warn(putBackMessage(putBack, options.dryRun));
    const openGuards = await keptOpenGuards(cwd, resolved);
    if (openGuards !== null) log.warn(openGuardsMessage(openGuards));
    const reviewer = await keptReviewerMessage(cwd, resolved, ownFiles);
    if (reviewer !== null) log.warn(reviewer);
    const kept = [...heldBackOf(resolved), ...ownFiles];
    for (const message of await keptMergeMessages(cwd, kept)) log.warn(message);
    // What the toolkit has no more leaves the record on this run, so this is the one that names it.
    const { retired, retiredEdits, inUse } = await findRetired({
      projectRoot: cwd,
      previous: recorded ?? {},
      shipped: new Set(rendered.map((file) => file.relativePath)),
      scope,
      generated: copies,
      actions: resolved,
    });
    const told = {
      ...{ retired, retiredEdits, hooksChanged: await changesHooks(cwd, resolved) },
      movedCheck: movedCheckMessage(record.pm, resolved, options.dryRun),
      hookEntry: hookEntryAdvice(cwd, record, resolved),
    };
    if (options.dryRun) {
      tellPlanned(resolved);
      return await finish(summarize(resolved, "success", told));
    }

    const willWrite = pathsOf(resolved.filter(isWritten));
    const files = { ...nextBaseline(resolved, willWrite, rendered, baseline), ...inUse };
    const next = nextMarker(record, files);
    if (next) {
      await stageFile(staging, MARKER_FILENAME, markerText(next));
      // Last, so that it never says more than what is there.
      records.push({
        kind: "update",
        targetPath: MARKER_FILENAME,
        sourcePath: join(staging.path, MARKER_FILENAME),
        hadLocalEdits: false,
        resolution: "overwrite",
      });
    }

    // Their text comes from the project, or says what is in it.
    const noLinks = pathsOf([...generated, ...records]);
    await settleLatest();
    try {
      isWriting = true;
      await commitActions([...resolved, ...records], {
        projectRoot: cwd,
        scope: { ...scope, rootFiles: [...scope.rootFiles, ...noLinks] },
        noLinks: new Set(noLinks),
        strict: true,
        seen,
        signal: batch.signal,
        onFile: deps.onFile,
        // Before anything is said or asked, which can take long.
      }).finally(settle);
    } catch (err) {
      const why = printable(errorMessage(err));
      if (err instanceof RollbackError) return await fail(why, err.notRestored);
      if (stoppedBy && err === batch.signal.reason) return await stopped(stoppedBy);
      return await fail(`Nothing was updated: ${why}`);
    }
    applied = { actions: resolved, written: willWrite, ...told };
    tellApplied(resolved, willWrite);
    tellScan(resolved);
    tellGuards();
    return await finish(summarize(resolved, "success", applied));
  } catch (err) {
    const why = printable(errorMessage(err));
    return await fail(err instanceof NotPlainFileError ? why : `Unexpected error: ${why}`);
  } finally {
    settle();
  }
}

/** How long a run waits for the latest-version read before it goes on without it. */
const LATEST_VERSION_WAIT_MS = 3_000;

/** `promise`'s value, or null when it has not settled within `ms`. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The project's JSON file at `relativePath` as bytes, or undefined when there is none to read, or when a link leads
 * elsewhere there: no update writes to such a path, and what is behind it is not the project's. One that is
 * no plain file, or too large, throws and is named.
 */
function readLocal(cwd: string, relativePath: string): Buffer | undefined {
  const path = join(cwd, ...relativePath.split("/"));
  if (escapesTarget(path, realpathSync(cwd))) return undefined;
  try {
    return readPlainFile(path, MOST_BYTES, "json");
  } catch (err) {
    if (err instanceof NotPlainFileError) throw err;
    return undefined;
  }
}

/** Whether two target lists name the same targets, in any order. */
function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  const set = new Set(a);
  return set.size === new Set(b).size && b.every((x) => set.has(x));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
