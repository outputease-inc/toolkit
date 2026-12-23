import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { confirm, intro, isCancel, log, outro } from "@clack/prompts";
import pkg from "../../package.json" with { type: "json" };
import { linkedFilesMessage } from "../agents/generate";
import { maybeRegenerate } from "../agents/regenerate";
import { readMarker } from "../marker/read";
import type { ScaffoldRecord } from "../marker/schema";
import { writeMarker } from "../marker/write";
import { type RenderedFile, renderedFileData } from "../scaffold/renderer";
import {
  buildScaffoldPlan,
  type RenderAgentFilesOptions,
  renderScaffoldAgentFiles,
} from "../scaffold/scaffold-plan";
import type { SpecKitResult } from "../schema/scaffold";
import { ensureSpecKit } from "../speckit/install";
import { SPECKIT_REF } from "../speckit/pin";
import { getPreset } from "../tree/presets";
import { type Baseline, nextBaseline } from "../update/baseline";
import { commitActions } from "../update/commit";
import { computeDiff } from "../update/diff";
import { fetchLatestVersion } from "../update/fetch";
import { deriveLegacyScaffold } from "../update/legacy-scaffold";
import {
  isPathInScope,
  MULTI_AGENT_UPDATE_SCOPE,
  UPDATE_SCOPE,
  updateScopeFor,
} from "../update/manifest";
import { noNeutralSourceMessage, readNeutralSourceTargets } from "../update/neutral-source";
import { stalenessNudge } from "../update/nudge";
import { type PromptDeps, resolveConflicts } from "../update/prompt";
import { createStagingDir, type StagingDir, stageFile } from "../update/stage";
import { appliedVerb, plannedVerb, renderSummary } from "../update/summary";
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
import { isSpecKitFault } from "../workflow/speckit";
import { resolveSpecKitIntegration } from "./speckit";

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
  if (!existsSync(join(cwd, ".specify"))) {
    log.info("spec-kit not installed — `outputease speckit init` to add it.");
    return { action: "absent" };
  }
  if (options.dryRun) {
    log.info(`[dry run] would offer to refresh spec-kit from upstream (${SPECKIT_REF}).`);
    return { action: "dry-run" };
  }
  const interactive = deps.interactive ?? (!options.yes && Boolean(process.stdin.isTTY));
  if (!interactive) {
    log.info(
      `spec-kit left untouched — run \`outputease speckit refresh\` to move to ${SPECKIT_REF}.`,
    );
    return { action: "declined", reason: "non-interactive" };
  }

  const message = `Refresh spec-kit from upstream (${SPECKIT_REF}) and re-apply archive-aware numbering?`;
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
   * a dry run, and awaited for at most 3 s when the summary prints. Any failure is ignored.
   */
  latestVersion?: () => Promise<{ version: string }>;
  /** Override the stdin TTY sniff so the interactive branch is testable. `--yes` still wins. */
  stdinIsTTY?: boolean;
  /** Conflict-prompt primitives, forwarded to `resolveConflicts`. */
  prompt?: PromptDeps;
  /** spec-kit refresh primitives. Interactivity is not among them: it follows the conflict prompt's. */
  speckit?: Omit<SpecKitRefreshDeps, "interactive">;
  /** What only a workflow project's update takes. Its questions are `prompt`'s. */
  workflow?: Omit<WorkflowUpdateDeps, "prompt">;
  /** Where `--verbose` lines go, one call per line. Default: clack's `log.message`. */
  print?: (line: string) => void;
  /** Where the closing summary goes. Default: clack's `outro`. */
  outro?: (text: string) => void;
};

/** Whether a planned action is a locally edited file the user is asked about. */
const isConflict = (a: PlannedAction): boolean => a.kind === "update" && a.hadLocalEdits;

/**
 * Rebuild what this project's scaffold would write from the installed toolkit's templates
 * and the marker's `scaffold` record (no download), then compare three ways against the
 * `files` baseline: a file the user never touched is refreshed, a local edit or deletion the
 * toolkit has nothing new for is kept, and a file both sides changed is a conflict (prompted,
 * or kept under `--yes` and on a dry run). An applied run records the new baseline.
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
  let applied: { actions: PlannedAction[]; written: string[] } | undefined;

  const summarize = (
    actions: PlannedAction[],
    result: UpdateRunSummary["result"],
    extra: Pick<UpdateRunSummary, "written" | "conflicts" | "workflow"> = {},
  ): UpdateRunSummary => ({
    installedToolkitVersion: pkg.version,
    templatesVersion: pkg.version,
    markerVersion: marker.toolkitVersion,
    versionDiverged,
    dryRun: options.dryRun,
    actions,
    ...(extra.written !== undefined ? { written: extra.written } : {}),
    ...(extra.conflicts !== undefined ? { conflicts: extra.conflicts } : {}),
    ...(extra.workflow !== undefined ? { workflow: extra.workflow } : {}),
    startedAt,
    completedAt: new Date().toISOString(),
    result,
  });

  // Best effort and offline-safe: whether a newer toolkit is published. Read only in a
  // terminal and never on a dry run; started before the render, it is awaited only when the
  // summary prints, for at most LATEST_VERSION_WAIT_MS.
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

  /** Print a run's summary, naming the latest published version when the read answered. */
  const report = async (summary: UpdateRunSummary): Promise<UpdateRunSummary> => {
    await settleLatest();
    const shown = latestVersion !== undefined ? { ...summary, latestVersion } : summary;
    outroImpl(renderSummary(shown));
    return shown;
  };

  // What it says can have text of the project's in it, which a repository chooses.
  const fail = async (message: string): Promise<UpdateActionResult> => {
    log.error(asLines(message.split("\n")));
    const summary = await report(
      applied
        ? summarize(applied.actions, "error", { written: applied.written })
        : summarize([], "error"),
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

  /** What a dry run says of its plan, before the summary. */
  const tellPlanned = (resolved: PlannedAction[]): void => {
    const pending = nonInteractive ? [] : resolved.filter(isConflict);
    if (options.verbose) {
      for (const action of resolved) {
        print(`  ${plannedVerb(action, !nonInteractive).padEnd(13)}  ${action.targetPath}`);
      }
    }
    if (pending.length > 0) {
      const named = pending.map((a) => a.targetPath).join(", ");
      log.info(
        pending.length === 1
          ? `[dry run] 1 file changed both here and in the toolkit's templates, so a real run asks about it (--yes keeps it): ${named}.`
          : `[dry run] ${pending.length} files changed both here and in the toolkit's templates, so a real run asks about each (--yes keeps them): ${named}.`,
      );
    }
    log.info("[dry run] No changes applied. Re-run without --dry-run to commit.");
  };

  /** `--verbose`: what an applied run did with each file. */
  const tellApplied = (resolved: PlannedAction[], paths: string[]): void => {
    if (!options.verbose) return;
    const written = new Set(paths);
    for (const action of resolved) {
      print(`  ${appliedVerb(action, written).padEnd(9)}  ${action.targetPath}`);
    }
    print(`Finished in ${Date.now() - t0} ms`);
  };

  /**
   * Record this version, the scaffold inputs and the baseline in the marker. An idempotent
   * re-run writes nothing, the marker included (Windows E2E checks that by mtime).
   */
  const saveMarker = async (record: ScaffoldRecord, files: Baseline): Promise<void> => {
    const current =
      marker.toolkitVersion === pkg.version &&
      isDeepStrictEqual(marker.scaffold, record) &&
      isDeepStrictEqual(marker.files, files);
    if (!current) {
      await writeMarker(cwd, { ...marker, toolkitVersion: pkg.version, scaffold: record, files });
    }
  };

  /** The spec-kit offer, then the summary. A refresh that reports errors fails the run. */
  const finish = async (summary: UpdateRunSummary): Promise<UpdateActionResult> => {
    const speckit = await maybeRefreshSpecKit(cwd, options, {
      ...deps.speckit,
      interactive: !nonInteractive,
    });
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
   * `saveMarker` would add a `scaffold` entry, and nothing is regenerated: its agent files are plain
   * files, with no source in `.agents/`.
   */
  const updateWorkflowProject = async (record: WorkflowMarker): Promise<UpdateActionResult> => {
    const run = await updateWorkflow(
      { dir: cwd, record, dryRun: options.dryRun, nonInteractive },
      { confirm: confirmSpecKit, ...deps.workflow, prompt: deps.prompt },
    );
    if (run.kind === "refused") return await fail(run.message);
    if (run.kind === "aborted") return await stopAtQuestion(run.planned, run.resolved);
    const { actions, written, workflow, fault } = run;
    warnOfUnsafePaths(actions);
    if (written === undefined) tellPlanned(actions);
    else tellApplied(actions, written);
    if (fault !== null) log.error(fault);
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
  }

  if (!options.dryRun && stdinIsTTY) {
    const readLatest = deps.latestVersion ?? fetchLatestVersion;
    latestRead = (async () => readLatest())().catch(() => null);
  }

  let staging: StagingDir | undefined;
  try {
    // Before the inputs of a scaffold are read or inferred: this project has none.
    if (workflowRecord) return await updateWorkflowProject(workflowRecord);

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
    // has no baseline entry, so it gets the no-baseline rules (any difference is an edit).
    // `.agents/` is that source only with a manifest or instructions (`readNeutralSourceTargets`);
    // a hand-made `.agents/skills/` is not, and the record's targets stand.
    let sourceTargets: string[] | null;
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

    const scope = neutralSource ? MULTI_AGENT_UPDATE_SCOPE : recordedScope;
    if (!scope) {
      log.info(
        "No agent targets recorded for this project, so there are no agent files to refresh.",
      );
      // The record and version still advance, so a legacy marker is inferred only once and
      // an older CLI meets the downgrade guard.
      if (!options.dryRun) await saveMarker(record, {});
      return await finish(summarize([], "success", { written: [] }));
    }
    // Same decision as the scope: only a Claude-only project has no neutral source.
    const multiAgent = scope !== UPDATE_SCOPE;

    let rendered: RenderedFile[];
    try {
      const render: NonNullable<UpdateDeps["render"]> =
        deps.render ?? ((r, opts) => renderScaffoldAgentFiles(r, pkg.version, opts));
      rendered = render(record, { neutralSource }).filter((f) =>
        isPathInScope(f.relativePath, scope),
      );
    } catch (err) {
      return await fail(`Could not rebuild this project's agent files: ${errorMessage(err)}`);
    }

    // Stage the render at project-relative paths so the diff view and commit read files. A
    // file with user-owned keys is staged with their local values, so a refresh or an
    // overwrite keeps them (the baseline and the comparison leave them out).
    staging = await createStagingDir();
    for (const file of rendered) {
      const data = renderedFileData(file);
      await stageFile(
        staging,
        file.relativePath,
        hasUserOwnedKeys(file.relativePath)
          ? withLocalOwnedKeys(file.relativePath, data, await readLocal(cwd, file.relativePath))
          : data,
      );
    }

    const planned = await computeDiff({
      projectRoot: cwd,
      stagedRoot: staging.path,
      scope,
      baseline: marker.scaffold ? (marker.files ?? {}) : undefined,
    });
    warnOfUnsafePaths(planned);

    // A dry run never prompts: it resolves as a non-interactive run would, and reports the
    // conflicts a real run would ask about as pending.
    const { resolved, aborted } = await resolveConflicts(
      planned,
      {
        nonInteractive: nonInteractive || options.dryRun,
        projectRoot: cwd,
        templatesVersion: pkg.version,
      },
      deps.prompt,
    );

    if (aborted) return await stopAtQuestion(planned, resolved);

    if (options.dryRun) {
      tellPlanned(resolved);
      if (multiAgent) log.info("[dry run] would regenerate agent configs from .agents/.");
      return await finish(summarize(resolved, "success"));
    }

    const commit = await commitActions(resolved, { projectRoot: cwd, scope });
    applied = { actions: resolved, written: commit.written };
    tellApplied(resolved, commit.written);
    const files = nextBaseline(
      resolved,
      commit.written,
      rendered,
      marker.scaffold ? marker.files : undefined,
    );
    await saveMarker(record, files);

    const regen = maybeRegenerate(cwd, { multiAgent, dryRun: false });
    if (regen.linked) log.warn(linkedFilesMessage(regen.linked, "update"));
    if (regen.reason === "no-manifest") {
      log.warn(
        "Refreshed the neutral source, but found no .agents/generated.manifest.json — run `outputease agents generate` to regenerate agent configs.",
      );
    } else if (regen.reason) {
      log.error(asLines(`Agent config regeneration failed: ${regen.reason}`.split("\n")));
      const summary = await report(summarize(resolved, "error", { written: commit.written }));
      return { exitCode: 1, summary };
    } else if (regen.regenerated !== null) {
      log.success(`Regenerated ${regen.regenerated} agent config file(s) from .agents/.`);
    }

    return await finish(summarize(resolved, "success", { written: commit.written }));
  } catch (err) {
    const why = errorMessage(err);
    return await fail(`Unexpected error: ${printable(why)}`);
  } finally {
    await staging?.cleanup();
  }
}

/** How long the summary waits for the latest-version read before printing without it. */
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

/** The project file at `relativePath` as bytes, or undefined when there is none to read. */
async function readLocal(cwd: string, relativePath: string): Promise<Buffer | undefined> {
  try {
    return await readFile(join(cwd, ...relativePath.split("/")));
  } catch {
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
