/**
 * Sets up the workflow in a folder, from the user's flags to the summary (data-model §8 "Fresh
 * setup"; contracts/cli-workflow.md §2 and §4; research L49).
 *
 * `outputease workflow` and `init`'s "Just the workflow" both come through `runWorkflow`. It holds
 * the order of things and nothing else: each part has a module of its own, and what differs
 * between the two commands and the tests is passed in.
 *
 * Nothing is written before the user has agreed to the plan, nor when a record came in meanwhile.
 * After that the record goes out as soon as the files are there, and also when one of them failed,
 * because a file of the toolkit's that no record names is the user's to the next run, and is never
 * refreshed again.
 *
 * In a project that has the workflow, the questions are the same, and what follows is an update for a
 * record with what the user added (data-model §8 "Change mode"; FR-045). That finishes a setup that was
 * stopped, too.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { claudeVersionWarning } from "../agents/claude-version";
import { MARKER_FILENAME } from "../marker/schema";
import { keptMergeMessages } from "../update/codex-reviewer";
import type { PromptDeps } from "../update/prompt";
import { isIdle, updateWorkflow, type WorkflowUpdateRun } from "../update/workflow";
import { parseAgents } from "./agents";
import type { WorkflowAgent } from "./allow-list";
import {
  type CommitCheck,
  type CommitCheckNotRun,
  probeCommitCheck,
  setUpCommitCheck,
} from "./commit-check";
import { gitsWords, initRepository } from "./git";
import { type LeftOut, leftOutOfGit, missingSubmodulesMessage } from "./ignored";
import { messageOf, unwritten, writeMergeTarget } from "./merge/target";
import { hasNotes, planWorkflow, recordedKeeps, toolkitFiles, type WorkflowPlan } from "./plan";
import { workflowPreflight } from "./preflight";
import { asLines, printable } from "./printable";
import {
  freshWorkflowRecord,
  normaliseAgents,
  readWorkflowRecord,
  saveWorkflowRecord,
  specKitAgent,
  type WorkflowEntry,
  type WorkflowMarker,
} from "./record";
import { type Ahead, notRemoved, type Unwanted } from "./removal";
import { evaluateSituation, type Refusal, type Situation } from "./situation";
import {
  type PrepareSpecKit,
  runSpecKit,
  SPEC_KIT_OUTSIDE,
  type SpecKitStatus,
  specKitPlaces,
  specKitToCome,
} from "./speckit";
import { type Change, renderChange, renderPlan, renderSummary, type StoppedRun } from "./summary";

/** What a first setup proposes, and what one that cannot ask takes. */
const PROPOSED = { agents: ["claude"], specKit: true } as const;

export interface WorkflowOptions {
  /** The folder as the user gave it. */
  readonly dir: string;
  /** `--agents` as the user gave it. Left out, the user is asked. */
  readonly agents?: string;
  /** `--speckit` or `--no-speckit`. Left out, the user is asked. */
  readonly speckit?: boolean;
  readonly gitInit: boolean;
  readonly dryRun: boolean;
}

/** Every question a setup can ask. */
export interface WorkflowPrompts {
  /** `question` is the whole text. False for a no, and when the user cancels. */
  gitInit(question: string): Promise<boolean>;
  /** Null when the user cancels, here and for spec-kit. */
  agents(proposed: readonly WorkflowAgent[]): Promise<WorkflowAgent[] | null>;
  specKit(proposed: boolean): Promise<boolean | null>;
  /**
   * Whether to carry out the plan, which is on screen, for a first setup or for a change of one. False
   * for a no or a cancel.
   */
  proceed(what: "setup" | "change"): Promise<boolean>;
  /** How the user is asked about each file that both they and the toolkit changed. Left out, with clack. */
  readonly aboutFiles?: PromptDeps;
}

/** The two steps after the files. The tests have others than the real ones. */
export interface WorkflowSteps {
  /**
   * Downloads spec-kit and works out what of it goes into the project. Called only when spec-kit is on
   * and the project has none of its own. Left out, it is `prepareSpecKit`.
   */
  readonly specKit?: PrepareSpecKit;
  /**
   * Sets up the commit check in this clone, and never throws: one that fails is told, and is no
   * fault of the setup. Left out, it is `setUpCommitCheck`.
   */
  commitCheck?(dir: string): CommitCheck;
}

export interface WorkflowDeps {
  /** Null for a run that cannot ask: it takes the defaults, or is refused. */
  readonly prompts: WorkflowPrompts | null;
  readonly steps: WorkflowSteps;
  print(text: string): void;
  /** For a refusal, and for a run that stopped. */
  printError(text: string): void;
}

export type WorkflowResult =
  | Refusal
  | { readonly kind: "cancelled" }
  /** A dry run. */
  | { readonly kind: "planned" }
  /** `specKit` is null when it is off. That it would not install is no fault of the setup (L10). */
  | {
      readonly kind: "done";
      readonly specKit: SpecKitStatus | null;
      readonly commitCheck: CommitCheck;
    }
  /** The same, in a project that had the workflow. The check's own script can be gone there. */
  | {
      readonly kind: "changed";
      readonly specKit: SpecKitStatus | null;
      readonly commitCheck: CommitCheck | CommitCheckNotRun | null;
    }
  | { readonly kind: "failed"; readonly error: string };

export interface WorkflowRun {
  readonly exitCode: 0 | 1 | 2 | 3 | 130;
  readonly result: WorkflowResult;
}

const SPEC_KIT = "spec-kit";
const COMMIT_CHECK = "the commit check";

/** Writes the plan's files in its order, up to the first that fails, and returns why it did. */
function writeFiles(plan: WorkflowPlan, written: Set<string>): string | null {
  for (const entry of plan.entries) {
    if (entry.outcome !== "write" || entry.rule === "record") continue;
    try {
      writeMergeTarget(plan.dir, entry.path, entry.target, entry.text);
    } catch (err) {
      return unwritten(entry.path, err);
    }
    written.add(entry.path);
  }
  return null;
}

/** The record of what `written` says is there, with spec-kit still to come. */
function recordOf(
  plan: WorkflowPlan,
  specKit: WorkflowEntry["specKit"],
  written: ReadonlySet<string>,
): WorkflowMarker {
  // Every merged file is named, also one that gained nothing: the toolkit owns no entry in it, and
  // `outputease update` adds what is missing to the files named here.
  const merged = plan.entries.flatMap((entry) =>
    entry.rule === "merge" ? [[entry.path, written.has(entry.path) ? entry.owned : []]] : [],
  );
  return freshWorkflowRecord({
    toolkitVersion: pkg.version,
    agents: plan.agents,
    specKit,
    files: toolkitFiles(plan),
    written,
    merged: Object.fromEntries(merged),
    kept: recordedKeeps(plan),
  });
}

type CarriedOut = { readonly specKit: SpecKitStatus | null } & (
  | { readonly stopped: null; readonly commitCheck: CommitCheck }
  | { readonly stopped: StoppedRun; readonly commitCheck: null }
);

/**
 * Steps 7 to 11 of data-model §8. It stops at the first fault, and then `stopped` says what was
 * done. Whatever happens, the record on disk is of what is there. `beforeDownload` is called once,
 * and only when spec-kit is to be downloaded.
 */
async function carryOut(
  plan: WorkflowPlan,
  specKit: WorkflowEntry["specKit"],
  steps: WorkflowSteps,
  beforeDownload: () => void,
): Promise<CarriedOut> {
  const { dir } = plan;
  const written = new Set<string>();
  const faults: string[] = [];

  const fault = writeFiles(plan, written);
  if (fault !== null) faults.push(fault);
  const record = recordOf(plan, specKit, written);
  // With no file written there is nothing to remember, and the next run is a first setup again.
  if (fault === null || written.size > 0) {
    try {
      await saveWorkflowRecord(dir, record, null);
      written.add(MARKER_FILENAME);
    } catch (err) {
      faults.push(unwritten(MARKER_FILENAME, err));
    }
  }

  const isToCome = plan.specKit.primary !== null;
  let status: SpecKitStatus | null =
    specKit.installedBy === "existing" ? { kind: "existing" } : null;
  if (faults.length === 0 && isToCome) {
    beforeDownload();
    const run = await runSpecKit(dir, record, record, steps.specKit);
    status = run.status;
    if (run.error !== null) faults.push(run.error);
  }
  if (faults.length === 0) {
    const commitCheck = (steps.commitCheck ?? setUpCommitCheck)(dir);
    return { stopped: null, specKit: status, commitCheck };
  }
  const error = faults.join(" ").replace(/\s+/g, " ");
  // Where some of spec-kit is there already, a refresh of it finishes it, and not another setup.
  const unfinished = [...(isToCome && status === null ? [SPEC_KIT] : []), COMMIT_CHECK];
  return { stopped: { error, written, unfinished }, specKit: status, commitCheck: null };
}

/** Makes the folder and its repository where the plan says so, and returns why it could not. */
function makePlace({
  dir,
  newFolder,
  gitInit,
}: Pick<WorkflowPlan, "dir" | "newFolder" | "gitInit">): string | null {
  try {
    if (newFolder) mkdirSync(dir, { recursive: true });
  } catch (err) {
    return printable(`The folder ${dir} could not be made (${messageOf(err)}).`);
  }
  const said = gitInit ? initRepository(dir) : null;
  return said === null
    ? null
    : asLines([`git init did not work in ${dir}. git said:`, "", ...gitsWords(said)]);
}

/** What a run says that ends before the workflow's files, because there is no place for them. */
const withoutPlace = (why: string) =>
  `The setup stopped, and none of the workflow's files were written. ${why}\n\nFix that, then run this command again.`;

/** The ways a run ends without being done, each with what it prints. */
const endingsOf = ({ print, printError }: WorkflowDeps) => ({
  refuse: (refusal: Refusal): WorkflowRun => {
    printError(refusal.message);
    return { exitCode: refusal.exitCode, result: refusal };
  },
  cancel: (): WorkflowRun => {
    print("Cancelled. Nothing was changed.");
    return { exitCode: 130, result: { kind: "cancelled" } };
  },
  fail: (error: string, text: string): WorkflowRun => {
    printError(text);
    return { exitCode: 1, result: { kind: "failed", error } };
  },
});

/**
 * What a commit leaves out of these paths, once a run is over. A submodule that was emptied since: too
 * late to refuse, and no clone can be promised the files.
 */
function leftOutNow(dir: string, paths: readonly string[]): LeftOut {
  const found = leftOutOfGit(dir, paths);
  return found.kind === "missing-submodules" ? { kind: "unknown" } : found;
}

/** What the user wants, by a flag or an answer. */
interface Wanted {
  readonly agents: readonly WorkflowAgent[];
  readonly specKit: boolean;
}

/**
 * Change mode (data-model §8). What the user added goes into the record, and an update for that record
 * does the rest. What they left out stays, and is told. Without a flag, and with the answers that were
 * proposed, `wanted` is what is recorded, and then nothing is asked for.
 */
async function changeSetup(
  { dir, gitInit, record: onDisk }: Extract<Situation, { kind: "change" }>,
  wanted: Wanted,
  isDryRun: boolean,
  deps: WorkflowDeps,
): Promise<WorkflowRun> {
  const { prompts, steps } = deps;
  const { refuse, cancel, fail } = endingsOf(deps);
  const { agentTargets: had, specKit: recorded } = onDisk.workflow;
  const record: WorkflowMarker = {
    ...onDisk,
    workflow: {
      ...onDisk.workflow,
      agentTargets: normaliseAgents([...had, ...wanted.agents]),
      specKit: { ...recorded, enabled: recorded.enabled || wanted.specKit },
    },
  };
  const unwanted: Unwanted = {
    agents: had.filter((agent) => !wanted.agents.includes(agent)),
    specKit: recorded.enabled && !wanted.specKit,
  };
  const makesRepository = gitInit !== "none";
  /** Why there is no place for the files, or null where there is one. Undefined before that is known. */
  let noPlace: string | null | undefined;

  const update = (dryRun: boolean) =>
    updateWorkflow(
      {
        dir,
        record,
        dryRun,
        nonInteractive: prompts === null,
        setup: {
          onDisk,
          takesSpecKit: wanted.specKit,
          makePlace: () => {
            noPlace = makePlace({ dir, newFolder: false, gitInit: makesRepository });
            return noPlace;
          },
          beforeDownload: () => tellDownload(deps),
        },
      },
      { prepare: steps.specKit, commitCheck: steps.commitCheck, prompt: prompts?.aboutFiles },
    );
  /** For a run that ended before it wrote anything of the workflow's. */
  const end = (run: Exclude<WorkflowUpdateRun, { kind: "done" }>): WorkflowRun => {
    if (run.kind === "aborted") return cancel();
    if (typeof noPlace === "string") return fail(noPlace, withoutPlace(noPlace));
    if (run.why === undefined) return refuse({ kind: "refuse", exitCode: 3, message: run.message });
    const isNew = makesRepository && noPlace === null;
    return fail(run.why, `${run.message}${isNew ? " Only `git init` was done here." : ""}`);
  };
  const show = (run: Change["run"], tense: "will" | "would" | "done", isUnchanged: boolean) => {
    const { changes, workflow, written } = run;
    const merged = workflow.merged.filter(({ added }) => added.length > 0).map(({ path }) => path);
    // Of a run that is over, all of it is there.
    const ahead: Ahead =
      written === undefined
        ? {
            files: [...changes.created, ...changes.started, ...merged],
            places: workflow.specKit?.kind === "planned" ? workflow.specKit.places : [],
          }
        : { files: [], places: [] };
    // The first run that is done in this clone, for example after one that stopped, or on a teammate's
    // machine. What a setup says of clones was not said here before.
    const isFirst = makesRepository || workflow.commitCheck?.kind === "install";
    // Also where this run does not write them: the settings that it commits start them.
    const { rules, inner } = workflow.unsharedGuards;
    const unshared = [...rules, ...inner].flatMap(({ paths }) => paths);
    return renderChange(
      {
        dir,
        gitInit: makesRepository,
        added: record.workflow.agentTargets.filter((agent) => !had.includes(agent)),
        run,
        isIdle: isUnchanged,
        asks: prompts !== null,
        leftOut: leftOutNow(dir, [
          ...(written ?? [...ahead.files, ...ahead.places]),
          ...unshared,
          ...(changes.record ? [MARKER_FILENAME] : []),
        ]),
        clones: isFirst
          ? {
              leftOut: leftOutNow(dir, Object.keys(run.record.files ?? {})),
              hasNotes: hasNotes(dir),
            }
          : null,
        wantsSpecKit: wanted.specKit,
        notRemoved: notRemoved(dir, run.record, unwanted, ahead),
      },
      tense,
    );
  };

  if (isDryRun || prompts !== null) {
    const plan = await update(true);
    if (plan.kind !== "done") return end(plan);
    const asksAboutFiles = prompts !== null && plan.changes.bothChanged.length > 0;
    const isUnchanged = isIdle(plan) && !makesRepository && !asksAboutFiles;
    if (isDryRun) {
      deps.print(show(plan, "would", isUnchanged));
      await tellKeptRules(dir, plan.workflow.heldBack, deps);
      return { exitCode: 0, result: { kind: "planned" } };
    }
    if (prompts !== null && !isUnchanged) {
      deps.print(show(plan, "will", false));
      if (!(await prompts.proceed("change"))) return cancel();
    }
  }
  const run = await update(false);
  if (run.kind !== "done") return end(run);
  const text = show(run, "done", isIdle(run) && !makesRepository);
  if (run.fault !== null) return fail(run.fault, text);
  deps.print(text);
  await tellKeptRules(dir, run.workflow.heldBack, deps);
  tellClaudeVersion(dir, deps);
  const { specKit = null, commitCheck = null } = run.workflow;
  return { exitCode: 0, result: { kind: "changed", specKit, commitCheck } };
}

/** A user who could answer has read it in the plan. */
function tellDownload({ prompts, print }: WorkflowDeps): void {
  if (prompts === null) print(`Installing spec-kit. ${SPEC_KIT_OUTSIDE}`);
}

/** Where Codex does not ask before a merge, because the user's own file with its rules stays as it is. */
async function tellKeptRules(
  dir: string,
  kept: readonly string[] | undefined,
  { print }: WorkflowDeps,
): Promise<void> {
  for (const message of await keptMergeMessages(dir, kept ?? [])) print(`\n${message}`);
}

/** Last, where the Claude Code here is too old for the guards that this run put in, or found. */
function tellClaudeVersion(dir: string, { print }: WorkflowDeps): void {
  const tooOld = claudeVersionWarning(dir);
  if (tooOld !== null) print(`\n${tooOld}`);
}

/** Runs the whole setup. The caller only exits with `exitCode`: everything is printed by then. */
export async function runWorkflow(opts: WorkflowOptions, deps: WorkflowDeps): Promise<WorkflowRun> {
  const { prompts, steps } = deps;
  const { refuse, cancel, fail } = endingsOf(deps);

  const flag = opts.agents === undefined ? null : parseAgents(opts.agents);
  if (flag?.kind === "refuse") return refuse(flag);
  const unready = workflowPreflight();
  if (unready !== null) return refuse(unready);
  const situation = await evaluateSituation({
    dir: opts.dir,
    toolkitVersion: pkg.version,
    interactive: prompts !== null,
    gitInit: opts.gitInit,
  });
  if (situation.kind === "refuse") return refuse(situation);
  const { dir, gitInit } = situation;
  const proposed: Wanted =
    situation.kind === "change"
      ? {
          agents: situation.record.workflow.agentTargets,
          specKit: situation.record.workflow.specKit.enabled,
        }
      : PROPOSED;

  if (typeof gitInit === "object" && !(await prompts?.gitInit(gitInit.ask))) return cancel();
  const agents =
    flag?.agents ?? (prompts ? await prompts.agents(proposed.agents) : proposed.agents);
  if (agents === null) return cancel();
  const enabled =
    opts.speckit ?? (prompts ? await prompts.specKit(proposed.specKit) : proposed.specKit);
  if (enabled === null) return cancel();
  if (situation.kind === "change") {
    return await changeSetup(situation, { agents, specKit: enabled }, opts.dryRun, deps);
  }

  const specKit = specKitToCome(dir, enabled);
  const primary = specKitAgent({ agentTargets: agents, specKit });
  const plan = planWorkflow({
    dir,
    toolkitVersion: pkg.version,
    agents,
    specKit: { enabled, primary },
    gitInit: gitInit !== "none",
  });
  if (plan.kind === "refuse") return refuse(plan);
  const toWrite = plan.entries.filter(({ outcome }) => outcome === "write").map(({ path }) => path);
  const ahead = leftOutOfGit(dir, [
    ...toWrite,
    ...(primary === null ? [] : specKitPlaces(primary, agents)),
  ]);
  if (ahead.kind === "missing-submodules") {
    return refuse({ kind: "refuse", exitCode: 3, message: missingSubmodulesMessage(dir, ahead) });
  }
  const showPlan = (tense: "will" | "would") =>
    deps.print(renderPlan(plan, tense, { leftOut: ahead, commitCheck: probeCommitCheck(plan) }));
  if (opts.dryRun) {
    showPlan("would");
    await tellKeptRules(dir, recordedKeeps(plan), deps);
    return { exitCode: 0, result: { kind: "planned" } };
  }
  if (prompts !== null) {
    showPlan("will");
    if (!(await prompts.proceed("setup"))) return cancel();
  }

  // The plan can be minutes old by now, and a setup that came in meanwhile owns its files (L56).
  // `saveWorkflowRecord` looks again, for one that comes in from here on.
  if ((await readWorkflowRecord(dir, pkg.version)).kind !== "absent") {
    return refuse({
      kind: "refuse",
      exitCode: 3,
      message: printable(
        `${join(dir, MARKER_FILENAME)}, the record of a setup, was added while this command ran, for example by another run or a \`git pull\`. Nothing was changed. Run this command again to start from what is there now.`,
      ),
    });
  }

  const noPlace = makePlace(plan);
  if (noPlace !== null) return fail(noPlace, withoutPlace(noPlace));
  const done = await carryOut(plan, specKit, steps, () => tellDownload(deps));
  const { stopped, specKit: status } = done;
  // Asked again, because there may have been no repository before, rules can have changed since, and
  // spec-kit's files have names now.
  const leftOut = leftOutNow(dir, [
    ...(stopped === null ? toWrite : stopped.written),
    ...(status !== null && "files" in status ? status.files : []),
  ]);
  const facts = { leftOut, specKit: status, commitCheck: done.commitCheck };
  if (stopped !== null) return fail(stopped.error, renderSummary(plan, facts, stopped));
  deps.print(renderSummary(plan, facts));
  await tellKeptRules(dir, recordedKeeps(plan), deps);
  tellClaudeVersion(dir, deps);
  return {
    exitCode: 0,
    result: { kind: "done", specKit: status, commitCheck: done.commitCheck },
  };
}
