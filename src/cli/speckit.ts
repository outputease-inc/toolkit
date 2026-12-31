import { existsSync } from "node:fs";
import { join } from "node:path";
import { intro, log, outro } from "@clack/prompts";
import pkg from "../../package.json" with { type: "json" };
import {
  type GeneratedFile,
  keptFilesMessage,
  linkedFilesMessage,
  ownFilesMessage,
  readManifestTargets,
} from "../agents/generate";
import { isWorkflowProject } from "../agents/workflow-project";
import { MARKER_FILENAME } from "../marker/schema";
import { primarySpecKitIntegration } from "../scaffold/agent-seed";
import type { SpecKitResult } from "../schema/scaffold";
import { EVENTS_FILE, EVENTS_PLUGIN, eventHooks, isSpecKitThere } from "../speckit/events";
import { ensureSpecKit } from "../speckit/install";
import { noLongerMadeLines } from "../speckit/left-behind";
import { lookOutside, outsideNotice } from "../speckit/outside";
import { PRESET_HAS_OWN } from "../speckit/overlay";
import { SPECKIT_REF } from "../speckit/pin";
import { keptMergeMessages } from "../update/codex-reviewer";
import { ownCopyAdvice } from "../update/own-copy";
import type { WorkflowUpdate } from "../update/types";
import { updateWorkflow, type WorkflowUpdateRun } from "../update/workflow";
import { agentLabel } from "../workflow/agents";
import { leftOutOfGit, missingSubmodulesMessage } from "../workflow/ignored";
import { workflowPreflight } from "../workflow/preflight";
import { asLines, printable } from "../workflow/printable";
import {
  malformedRecordMessage,
  newerRecordMessage,
  type RecordState,
  readWorkflowRecord,
  specKitAgent,
  type WorkflowMarker,
} from "../workflow/record";
import {
  isPartLeft,
  isSpecKitFault,
  type PrepareSpecKit,
  runSpecKit,
  SPEC_KIT_OUTSIDE,
  SPEC_KIT_WRITES_AGAIN,
  specKitAgents,
  specKitPlaces,
  specKitToCome,
  verifySpecKit,
} from "../workflow/speckit";
import { leftOutLines, list, workflowUpdateLines } from "../workflow/summary";
import { SPECKIT_MODES } from "./commands/registry";

export type SpecKitCliMode = (typeof SPECKIT_MODES)[number];

export function isSpecKitCliMode(value: string): value is SpecKitCliMode {
  return SPECKIT_MODES.some((mode) => mode === value);
}

export interface SpecKitCliOptions {
  yes: boolean;
  dryRun: boolean;
  integration?: string;
}

/**
 * Which harness `specify init` should install commands for. Explicit flag wins; else
 * derive from the project's own generated manifest (a codex-only project must not get a
 * claude surface); else claude, the pre-feature default.
 */
export function resolveSpecKitIntegration(cwd: string, explicit?: string): string {
  if (explicit) return explicit;
  const agentsDir = join(cwd, ".agents");
  if (!existsSync(agentsDir)) return "claude";
  const targets = readManifestTargets(agentsDir);
  if (!targets) return "claude";
  return primarySpecKitIntegration(targets) ?? "claude";
}

/**
 * Says what became of the user's changes in generated files, and in spec-kit's own. `told` has the paths of kept files that the
 * caller names itself.
 */
export function tellEdits(result: SpecKitResult, told: ReadonlySet<string> = new Set()): void {
  const untold = (files: readonly GeneratedFile[] = []) =>
    files.filter(({ path }) => !told.has(path));
  const kept = untold(result.keptEdits);
  if (kept.length > 0) log.warn(keptFilesMessage(kept));
  const own = untold(result.notOurs);
  if (own.length > 0) log.warn(ownFilesMessage(own, false));
  const replaced = (result.replacedEdits ?? []).map((path) => `  ${path}`);
  if (replaced.length > 0) {
    log.warn(asLines(["Spec-kit wrote these again over your changes:", ...replaced]));
  }
}

/**
 * Names the agents whose commands of spec-kit's this run did not bring to its version, and what does. The
 * copies that Codex has beside the ones of this run are named too, and the files that this version of spec-kit
 * does not have any more, since none ever will.
 */
export function tellLeftBehind(result: SpecKitResult): void {
  const { leftBehind = [], noLongerMade = [], codexTwice = [], upstreamRef } = result;
  for (const { integration, folders } of leftBehind) {
    const where = list(folders.map((folder) => `${folder}/`));
    log.warn(
      `Spec-kit's files for ${integration}, in ${where}, were left as they are, from another version of it. To bring them to ${upstreamRef} too, run \`outputease speckit refresh --integration ${integration}\`.`,
    );
  }
  if (noLongerMade.length > 0) log.warn(asLines(noLongerMadeLines(noLongerMade)));
  if (codexTwice.length > 0) {
    log.warn(
      asLines([
        "Codex has these skills of spec-kit's twice now: in .agents/skills/, where this run put them, and in .codex/skills/, as copies of Claude Code's that no refresh for Codex brings up to date. Delete them in .agents/targets/codex/skills/ and in .codex/skills/, then run `outputease agents generate`:",
        ...codexTwice.map((name) => `  ${name}`),
      ]),
    );
  }
}

/** Says what a preset's own text for one of spec-kit's commands lacks. */
export function tellPreset({ overlay }: SpecKitResult): void {
  if (overlay.some(({ outcome }) => outcome === "preset")) log.warn(PRESET_HAS_OWN);
}

/**
 * Names the agents' files that have event hooks of spec-kit's. The toolkit turns those off where it can, so
 * they are the user's own choice, or come of a file of theirs that leaves an agent out.
 */
export function tellEventHooks(cwd: string, isVerify = false): void {
  const files = eventHooks(cwd);
  if (files.length === 0) {
    if (isVerify) log.info("Spec-kit's event hooks are off: no agent's settings has one.");
    return;
  }
  log.warn(
    asLines([
      "Spec-kit's event hooks are on in these files, and start the script of an extension by themselves:",
      ...files.map((path) => `  ${path}`),
      `To turn them off for an agent, give it \`events: {}\` in ${EVENTS_FILE}, then add the extension again with \`specify extension add <extension> --force\`.`,
      ...(files.includes(EVENTS_PLUGIN)
        ? [`Then delete ${EVENTS_PLUGIN}: specify leaves it there, and OpenCode still starts it.`]
        : []),
    ]),
  );
}

export interface SpecKitCliDeps {
  /** For a workflow project. Left out, it is `prepareSpecKit`. The tests have others. */
  readonly prepare?: PrepareSpecKit;
  /** For any other project. Left out, it is `ensureSpecKit`, which can install programs. */
  readonly ensure?: typeof ensureSpecKit;
  /** For any other project too. Left out, it is `lookOutside`, which starts the user's `specify`. */
  readonly look?: typeof lookOutside;
}

/** 3: refused, in a project that `outputease workflow` set up. Nothing was written. */
type SpecKitExit = { exitCode: 0 | 1 | 2 | 3 };

type WorkflowState = Exclude<RecordState, { kind: "absent" | "not-workflow" }>;

/** An app project has a file in this folder too, but not this one. */
const WORKFLOW_RULES = ".outputease-workflow/workflow-rules.md";

/** What `.outputease` says, where `cwd` is a project that `outputease workflow` set up, else null. */
async function workflowStateOf(cwd: string): Promise<WorkflowState | null> {
  const state = await readWorkflowRecord(cwd, pkg.version);
  if (state.kind === "absent" || state.kind === "not-workflow") return null;
  // A record that nobody can read says no more whose it is, for example one with a merge conflict in
  // it. The rules do: only a workflow project has them. An app scaffold goes on without a record.
  const isKnown = state.kind !== "malformed" || isWorkflowProject(cwd);
  return isKnown || existsSync(join(cwd, WORKFLOW_RULES)) ? state : null;
}

/** `speckit verify` in a workflow project. It writes nothing. */
function lookAtSpecKit(cwd: string, { workflow }: WorkflowMarker, dryRun: boolean): SpecKitExit {
  if (dryRun) {
    log.info(
      "[dry run] would look whether the toolkit's changes to spec-kit are in place, under .specify/ and in the skills that the record lists.",
    );
    outro("[dry run] no changes applied.");
    return { exitCode: 0 };
  }
  if (!isSpecKitThere(cwd)) {
    log.warn("Its .specify/ folder is gone. To install it again, run `outputease speckit init`.");
    outro("Spec-kit is not installed.");
    return { exitCode: 1 };
  }
  const { looked, faults, hasPreset } = verifySpecKit(cwd, workflow);
  log.info(asLines(["Looked at:", ...looked.map((path) => `  ${path}`)]));
  for (const fault of faults) log.error(printable(fault));
  if (hasPreset) log.warn(PRESET_HAS_OWN);
  tellEventHooks(cwd, true);
  const isFine = faults.length === 0;
  outro(
    isFine
      ? "The toolkit's changes to spec-kit are all in place."
      : "Some of the toolkit's changes to spec-kit are not in place.",
  );
  return { exitCode: isFine ? 0 : 1 };
}

/** What the toolkit's own files came to once spec-kit was on, but for what the summary says of them. */
function tellFiles(run: WorkflowUpdateRun): void {
  if (run.kind !== "done") {
    // Its message is about a run of `update` that changed nothing. Here spec-kit is in by now.
    const why = run.kind === "refused" && run.why !== undefined ? [run.why] : [];
    log.error(asLines(["The workflow's own files were not brought up to date for it.", ...why]));
    return;
  }
  const { actions, written = [], fault } = run;
  const isWritten = (path: string) => written.includes(path);
  const changed = actions.filter(({ kind }) => kind !== "skip").map(({ targetPath }) => targetPath);
  const tell = (say: (text: string) => void, title: string, paths: string[], after: string[]) => {
    if (paths.length > 0) say(asLines([title, ...paths.map((path) => `  ${path}`), ...after]));
  };
  tell(
    log.info,
    "The workflow's own files, brought up to date for it:",
    changed.filter(isWritten),
    [],
  );
  tell(
    log.warn,
    "These files were changed in this project, so they stay as they are, without what the toolkit has new for them:",
    changed.filter((path) => !isWritten(path)),
    ["To compare each with the toolkit's and choose, run `outputease update` in a terminal."],
  );
  if (fault !== null) log.error(fault);
}

/**
 * `outputease speckit` in a project that `outputease workflow` set up (spec 016,
 * contracts/cli-workflow.md §8, data-model §8; FR-037, FR-039, FR-040, L5, L68). There, spec-kit is for
 * the agent that the record has, and nothing is written to `.agents/targets/` or generated from it.
 */
async function speckitInWorkflow(
  mode: SpecKitCliMode,
  cwd: string,
  state: WorkflowState,
  { integration, dryRun }: SpecKitCliOptions,
  prepare: PrepareSpecKit | undefined,
): Promise<SpecKitExit> {
  const refuse = (exitCode: 1 | 2 | 3, message: string): SpecKitExit => {
    log.error(message);
    return { exitCode };
  };
  if (state.kind === "malformed") return refuse(2, malformedRecordMessage(cwd, state.problems));
  if (state.kind === "newer") {
    return refuse(1, newerRecordMessage(cwd, state.toolkitVersion, pkg.version));
  }
  const { record } = state;
  const { agentTargets, specKit: recorded, kept } = record.workflow;
  const isRefresh = recorded.installedBy === "toolkit";
  // Recorded as the project's own, it is that also where it is missing: git can ignore it, and then an
  // install here would have a refresh in another copy of the project write over the user's there.
  const isOwn = recorded.installedBy === "existing";
  const isToCome = !isRefresh && !isOwn;
  const specKit = { ...recorded, ...(isToCome ? specKitToCome(cwd, true) : {}) };
  const wanted: WorkflowMarker = {
    ...record,
    toolkitVersion: pkg.version,
    workflow: { ...record.workflow, specKit },
  };
  const primary = specKitAgent(wanted.workflow);
  const marker = join(cwd, MARKER_FILENAME);
  if (primary === null) {
    return refuse(
      3,
      asLines([
        `The spec-kit in this project is yours: by its record, ${marker}, the toolkit did not install it. So \`outputease speckit ${mode}\` leaves it alone. Nothing was changed.`,
        ...(isSpecKitThere(cwd)
          ? []
          : [
              "Its `.specify/` is not in this copy of the project. Another copy can still have it, for example where git ignores it.",
            ]),
        "To bring it up to date, use spec-kit's own command, `specify`.",
        `To have the toolkit's instead, move \`.specify/\` and your copies of spec-kit's skills out of every copy of the project. ${isOwn ? `In ${MARKER_FILENAME}, replace \`"installedBy": "existing"\` with \`"installedBy": null\`. ` : ""}Then run \`outputease speckit init\`.`,
      ]),
    );
  }
  if (integration !== undefined) {
    return refuse(
      3,
      printable(
        `\`--integration\` has no use in this project. Its record, ${marker}, says which agent spec-kit is for: ${agentLabel(primary)}. Nothing was changed. Run \`outputease speckit ${mode}\` without \`--integration\`.`,
      ),
    );
  }
  if (!isRefresh && mode !== "init") {
    return refuse(
      mode === "verify" ? 1 : 3,
      printable(
        `This project has no spec-kit yet, by its record, ${marker}. Nothing was changed. To install it, run \`outputease speckit init\`.`,
      ),
    );
  }

  const title = `outputease speckit ${mode} (spec-kit ${SPECKIT_REF})`;
  if (mode === "verify") {
    intro(title);
    return lookAtSpecKit(cwd, record, dryRun);
  }
  const unready = workflowPreflight();
  if (unready !== null) return refuse(3, unready.message);
  // The toolkit's own files too, because an init brings those up to date as well.
  const places = [...specKitPlaces(primary, agentTargets), ...Object.keys(record.files ?? {})];
  const ahead = leftOutOfGit(cwd, places);
  if (ahead.kind === "missing-submodules") return refuse(3, missingSubmodulesMessage(cwd, ahead));

  intro(title);
  const agents = list(specKitAgents(primary, agentTargets).map(agentLabel));
  // An init that was stopped after spec-kit was in has not brought in the toolkit's own files for it,
  // of which its archive skill is one. The same command goes on from there.
  const hasFiles = [...Object.keys(record.files ?? {}), ...kept].some((path) =>
    path.includes("/speckit-archive"),
  );
  const bringsFiles = !isRefresh || (mode === "init" && !hasFiles);
  const effects = isRefresh ? `${SPEC_KIT_OUTSIDE} ${SPEC_KIT_WRITES_AGAIN}` : SPEC_KIT_OUTSIDE;
  if (dryRun) {
    const what = isRefresh ? "bring spec-kit up to date" : "install spec-kit";
    const then = bringsFiles
      ? " The workflow's own files are then brought up to date for it, as `outputease update --yes` does."
      : "";
    log.info(`[dry run] would ${what} for ${agents}. ${effects}${then}`);
    outro("[dry run] no changes applied.");
    return { exitCode: 0 };
  }

  log.info(`${isRefresh ? "Bringing spec-kit up to date" : "Installing spec-kit"}. ${effects}`);
  const { status, error, record: saved } = await runSpecKit(cwd, wanted, record, prepare);
  if (error !== null) log.error(printable(error));
  const isIn = status?.kind === "done";
  const update =
    isIn && bringsFiles
      ? await updateWorkflow({ dir: cwd, record: saved, dryRun: false, nonInteractive: true })
      : null;
  if (update !== null) tellFiles(update);
  const NOTHING: WorkflowUpdate = {
    ...{ merged: [], lacking: [], keptGuards: [], missingGuards: [], stillStarted: [] },
    ...{ unsharedGuards: { rules: [], inner: [] }, leftOut: { rules: [], inner: [] } },
    hooksChanged: false,
    ...{ ignored: [], newlyKept: [], retired: [] },
  };
  const told = update?.kind === "done" ? update.workflow : NOTHING;
  for (const message of await keptMergeMessages(cwd, told.heldBack ?? [])) log.warn(message);
  // Asked once for spec-kit's new files and the toolkit's own, so that a rule for both is named once.
  const own = [...told.leftOut.rules, ...told.leftOut.inner].flatMap(({ paths }) => paths);
  const found = isIn && !isRefresh ? leftOutOfGit(cwd, [...status.files, ...own]) : null;
  const { rules, inner } = told.unsharedGuards;
  const leftOut =
    found === null || found.kind === "missing-submodules"
      ? null
      : leftOutLines(found, "done", rules.length + inner.length > 0);
  const lines = workflowUpdateLines({ ...told, specKit: status ?? undefined }, "done", {
    ...{ tellsTrust: false, leftOut, byHand: [] },
  });
  if (lines.length > 0) log.message(asLines(lines));
  tellEventHooks(cwd);

  const isUpdated = update === null || (update.kind === "done" && update.fault === null);
  if (isIn && !isUpdated) {
    outro("Spec-kit is installed. For the workflow's own files, run `outputease update`.");
  } else if (isIn && isSpecKitFault(status)) {
    outro("Spec-kit is there, but not all of it works as it should. What to do is said above.");
  } else if (isIn && isRefresh && isPartLeft(status)) {
    outro("Part of spec-kit was left as it was. What to do is said above, under Kept.");
  } else if (isIn) {
    outro(
      isRefresh
        ? "Spec-kit is up to date. To see what changed, run `git diff`. Then commit it."
        : "Spec-kit is installed. Commit the new files, then start a new agent session.",
    );
  } else if (status?.kind === "stopped") {
    const rest = isRefresh ? "" : ", and then `outputease update` for the workflow's own files";
    outro(`Spec-kit is only partly there. Run \`outputease speckit refresh\`${rest}.`);
  } else {
    outro(
      `Spec-kit was not ${isRefresh ? "brought up to date" : "installed"}. Nothing in this project was changed.`,
    );
  }
  return { exitCode: isIn && isUpdated && !isSpecKitFault(status) ? 0 : 1 };
}

/**
 * `outputease speckit <init|refresh|verify>` — the refresh channel that replaces
 * `.specify` delivery in `outputease update` (spec 2026-07-24 5.7). Without it, opted-in
 * projects freeze at scaffold time once the payload stops carrying spec-kit.
 *
 * This is the path that legitimately self-bootstraps uv and git: it calls `ensureSpecKit`
 * directly and may be the first toolkit command a machine ever runs.
 *
 * Exit codes: 0 ok, 1 spec-kit setup or a step after it failed, or verification, 2 bad usage. A project that
 * `outputease workflow` set up has a way of its own, `speckitInWorkflow`, and one more code.
 */
export async function speckitAction(
  mode: string,
  cwd: string = process.cwd(),
  options: SpecKitCliOptions = { yes: false, dryRun: false },
  deps: SpecKitCliDeps = {},
): Promise<SpecKitExit> {
  if (!isSpecKitCliMode(mode)) {
    log.error(`Unknown mode "${mode}". Expected one of: ${SPECKIT_MODES.join(", ")}.`);
    return { exitCode: 2 };
  }

  const workflow = await workflowStateOf(cwd);
  if (workflow !== null) {
    return await speckitInWorkflow(mode, cwd, workflow, options, deps.prepare);
  }

  let integration: string;
  try {
    integration = resolveSpecKitIntegration(cwd, options.integration);
  } catch (err) {
    log.error(printable(err instanceof Error ? err.message : String(err)));
    return { exitCode: 1 };
  }
  intro(
    `outputease speckit ${mode} (github/spec-kit ${SPECKIT_REF}, --integration ${integration})`,
  );

  // Told and not asked: the command names spec-kit, so the user has said yes.
  if (mode !== "verify") {
    log.info(outsideNotice((deps.look ?? lookOutside)()));
    // Any of them is the user's to change, and only git can bring a change back.
    if (isSpecKitThere(cwd)) log.info(SPEC_KIT_WRITES_AGAIN);
  }

  if (options.dryRun) {
    log.info(
      mode === "verify"
        ? "[dry run] would probe .specify/ for the archive-aware numbering patches."
        : `[dry run] would install specify-cli at ${SPECKIT_REF}, run \`specify init --force\`, apply the numbering overlay, re-bridge codex, and regenerate agent configs.`,
    );
    outro("[dry run] no changes applied.");
    return { exitCode: 0 };
  }

  const ensure = deps.ensure ?? ensureSpecKit;
  const result = await ensure({ targetDir: cwd, integration, mode });

  for (const err of result.errors) log.error(err);
  if (result.linked) log.warn(linkedFilesMessage(result.linked, "speckit"));
  tellPreset(result);
  tellEdits(result);
  tellLeftBehind(result);
  if (mode !== "verify" || result.initialized) tellEventHooks(cwd, mode === "verify");

  // Per-site overlay outcomes. This is the ONLY enumeration of OutputEase's spec-kit
  // customization sites an operator ever needs: the instruction block deliberately does
  // not restate them, because a second list is a hand-maintained fact that goes stale
  // (Principle VI). It is derived from OVERLAY_RULES on every run, so a rule added or
  // removed shows up here without anyone updating prose.
  if (result.overlay.length > 0) {
    log.info(
      [`Customization sites (${result.overlay.length}):`]
        .concat(result.overlay.map((o) => `  ${o.outcome.padEnd(13)} ${o.file}`))
        .join("\n"),
    );
  }

  if (result.refreshedSkills.length > 0) {
    log.success(
      `Advanced ${result.refreshedSkills.length} spec-kit skill(s) in .agents/targets/claude/.`,
    );
  }
  if (result.bridgedSkills.length > 0) {
    log.success(
      `Bridged ${result.bridgedSkills.length} spec-kit skill(s) to .agents/targets/codex/.`,
    );
  }
  if (result.regenerated !== null) {
    log.success(`Regenerated ${result.regenerated} agent config file(s) from .agents/.`);
  }

  const overlayOk = result.overlay.every(
    (o) => o.outcome !== "anchorMissing" && o.outcome !== "verifyFailed",
  );

  if (mode === "verify") {
    if (!result.initialized) {
      log.warn("There is no .specify/ in this project. To add it, run `outputease speckit init`.");
      outro("spec-kit not installed.");
      return { exitCode: 1 };
    }
    const ok = overlayOk && result.errors.length === 0;
    outro(ok ? "spec-kit verified." : "spec-kit verification failed.");
    return { exitCode: ok ? 0 : 1 };
  }

  // Like an update, this can have generated files as only this toolkit writes them.
  const ownCopy = result.regenerated === null ? null : ownCopyAdvice(cwd, pkg.version, "speckit");
  if (ownCopy !== null) log.warn(ownCopy);

  // Spec-kit can be in, and its files not reach the agents.
  const ok = result.initialized && overlayOk && result.errors.length === 0;
  outro(
    ok
      ? `spec-kit ${mode === "init" ? "installed" : "refreshed"} at ${result.upstreamRef}.`
      : `spec-kit ${mode} incomplete: see the errors above.`,
  );
  return { exitCode: ok ? 0 : 1 };
}
