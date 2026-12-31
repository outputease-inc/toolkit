/**
 * Brings a project that `outputease workflow` set up, up to date (spec 016,
 * contracts/update-workflow.md §2 to §7; research R12, L64; FR-043).
 *
 * `outputease update` comes here for a record with a `workflow` entry, and prints what this returns
 * with the summary that an app scaffold gets. The order is: the toolkit's own files, its entries in
 * the user's files, the record, spec-kit, and the commit check in this clone.
 *
 * `outputease workflow` comes here too in such a project, with `setup` (data-model §8 "Change mode"): it
 * takes the same steps for a record with the agents and the spec-kit that the user added.
 *
 * What a project needs to be left with, whatever happens: every byte that is not the toolkit's, and a
 * record of what is there. So nothing is written before all the questions are answered and the files
 * are still what they were, and from the first write on a fault ends in a record and not in an
 * exception.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import pkg from "../../package.json" with { type: "json" };
import { MARKER_FILENAME } from "../marker/schema";
import { type RenderedFile, renderedFileData } from "../scaffold/renderer";
import { isSpecKitThere } from "../speckit/events";
import { agentLabel } from "../workflow/agents";
import { isGuard, type WorkflowAgent } from "../workflow/allow-list";
import {
  COMMIT_CHECK,
  COMMIT_CHECK_SETUP,
  commitCheckNotRun,
  probeCommitCheck,
  setUpCommitCheck,
} from "../workflow/commit-check";
import {
  entryAt,
  type IgnoreRule,
  type LeftOut,
  leftOutOfGit,
  missingSubmodulesMessage,
} from "../workflow/ignored";
import { CODEX_HOOKS, hasCodexHook } from "../workflow/merge/codex-hooks";
import { type PlannedMerge, planMerges } from "../workflow/merge/merges";
import { CLAUDE_SETTINGS, refusesWithout } from "../workflow/merge/settings";
import {
  type ByHand,
  type MergeTarget,
  messageOf,
  unwritten,
  writeMergeTarget,
} from "../workflow/merge/target";
import {
  besides,
  keptBy,
  refuseFolders,
  sharedFolders,
  standsAt,
  unitOf,
  type Written,
} from "../workflow/plan";
import { workflowPreflight } from "../workflow/preflight";
import { asLines, inWords, printable } from "../workflow/printable";
import {
  isSameRecord,
  readWorkflowRecord,
  saveWorkflowRecord,
  specKitAgent,
  type WorkflowMarker,
} from "../workflow/record";
import {
  currentId,
  isKept,
  renderWorkflowFiles,
  renderWorkflowMergeEntries,
  renderWorkflowStarterFiles,
} from "../workflow/render";
import type { Refusal } from "../workflow/situation";
import {
  missingFiles,
  type PrepareSpecKit,
  placesToCome,
  prepareCopies,
  runSpecKit,
  SPEC_KIT_OUTSIDE,
  SPEC_KIT_WRITES_AGAIN,
  type SpecKitRun,
  specKitAgents,
  specKitToCome,
  unreadCopies,
} from "../workflow/speckit";
import { baselineHash, nextBaseline } from "./baseline";
import { commitActions } from "./commit";
import { computeDiff, withLf } from "./diff";
import { WORKFLOW_UPDATE_SCOPE } from "./manifest";
import { type PromptDeps, resolveConflicts } from "./prompt";
import { isFile, stillThere } from "./retired";
import { createStagingDir, stageFile } from "./stage";
import { heldBackOf } from "./summary";
import type { PlannedAction, WorkflowUpdate } from "./types";

export interface WorkflowUpdateOptions {
  /** The project's folder, absolute. */
  readonly dir: string;
  /** What `readWorkflowRecord` gave for it. With `setup`, what the project is to have. */
  readonly record: WorkflowMarker;
  readonly dryRun: boolean;
  /** A run that cannot ask, or was told not to, keeps every file that both sides changed. */
  readonly nonInteractive: boolean;
  /** For a run of the setup in a project that has the workflow. */
  readonly setup?: SetupAgain;
}

/**
 * What a run of the setup does that an update does not: it adds what the user chose, and what a setup
 * that was stopped had not got to.
 */
export interface SetupAgain {
  /** What `readWorkflowRecord` gave for the project. */
  readonly onDisk: WorkflowMarker;
  /** False where the user has just said no to spec-kit: no more of it is put in. */
  readonly takesSpecKit: boolean;
  /**
   * Makes what the files go in, where that is not there: after the last question, and before the first
   * write. It returns why it could not, or null.
   */
  makePlace(): string | null;
  /** Called once, and only when spec-kit is to be downloaded. */
  beforeDownload(): void;
}

export interface WorkflowUpdateDeps {
  /** What the toolkit has for a project. The tests stand in for another version of it. */
  readonly render?: typeof renderWorkflowFiles;
  /** The ids of the entries that it has retired. Left out, they are the toolkit's own. */
  readonly retired?: readonly string[];
  /** Asks whether to run spec-kit. Without it, or where the run cannot ask, nothing is downloaded. */
  readonly confirm?: (question: string) => Promise<boolean>;
  /** Called right before that question, with what no later run can tell: an install can be stopped. */
  readonly beforeQuestion?: (
    told: Pick<WorkflowUpdate, "retired" | "retiredEdits" | "heldBack" | "hooksChanged">,
  ) => void;
  /** Left out, it is `prepareSpecKit`. The tests have others. */
  readonly prepare?: PrepareSpecKit;
  /** Left out, it is `setUpCommitCheck`. The tests of the setup have others. */
  readonly commitCheck?: typeof setUpCommitCheck;
  readonly prompt?: PromptDeps;
}

/** What a run did to the files of the project, or on a dry run would do. */
export interface FileChanges {
  /** The toolkit's own files that were not there. */
  readonly created: readonly string[];
  /** The toolkit's own files that have its newer text now. */
  readonly refreshed: readonly string[];
  /** The files that a setup starts with, and that are the user's from now on. */
  readonly started: readonly string[];
  /** The files that both sides changed, where the user's stays. On a dry run they can still be asked. */
  readonly bothChanged: readonly string[];
  /** Files at a link, or below one that leads out of the project. Nothing is written there. */
  readonly unsafe: readonly string[];
  /** The toolkit's own files that were changed here. It has no newer text for them. */
  readonly edited: readonly string[];
  /** Those of its own files that are not here, but for what `ignored` has: the user has deleted them. */
  readonly gone: readonly string[];
  /** Whether the record says something else than before. */
  readonly record: boolean;
}

export type WorkflowUpdateRun =
  /**
   * Nothing was written. The message says why, and what to do next. `why` is that alone, for a caller
   * that had written something before and has a next step of its own.
   */
  | { readonly kind: "refused"; readonly message: string; readonly why?: string }
  /** The user stopped at a question, and nothing was written. */
  | {
      readonly kind: "aborted";
      readonly planned: PlannedAction[];
      readonly resolved: PlannedAction[];
    }
  | {
      readonly kind: "done";
      readonly actions: PlannedAction[];
      /** Every path that was written, but for the record. Not there on a dry run. */
      readonly written?: string[];
      readonly changes: FileChanges;
      /** What the record says now, or on a dry run would, but for spec-kit. */
      readonly record: WorkflowMarker;
      /** Whether the record on disk has each of the toolkit's own files as this run wrote it. */
      readonly isRecorded: boolean;
      /** Whether Codex has a hook of the toolkit's to trust. The user can have taken them all out. */
      readonly hasCodexHook: boolean;
      readonly workflow: WorkflowUpdate;
      /** For a run that stopped part way: why, what is done, and what to do next. */
      readonly fault: string | null;
    };

interface FilesPlan {
  readonly actions: PlannedAction[];
  /** The user's, found where the toolkit has a file: units (`unitOf`), in path order. */
  readonly newlyKept: WorkflowUpdate["newlyKept"];
  /**
   * What each file that can be written over says now, and null for the other actions. An edited file
   * that is saved again gives the same action, and the user has answered for the first text alone.
   */
  readonly said: (Buffer | null)[];
}

/** What the files step came to. */
interface FilesDone extends Pick<FilesPlan, "actions" | "newlyKept"> {
  readonly kind: "files";
  readonly rendered: readonly RenderedFile[];
  /** Empty on a dry run. */
  readonly written: readonly string[];
  /** For the record, `newlyKept` included. */
  readonly kept: readonly string[];
  /** What a setup starts with, and what of it is not there. None for an update. */
  readonly starters: readonly RenderedFile[];
  /** The files that the toolkit has no more, and that are still there. */
  readonly retired: readonly string[];
  /** Those of them that are not as it wrote them. */
  readonly retiredEdits: readonly string[];
  /** The files that the toolkit has another version of, and that stay as they are. */
  readonly heldBack: readonly string[];
  readonly ignored: WorkflowUpdate["ignored"];
  /** What git leaves out of a commit, of all that the run asked about. */
  readonly leftOut: LeftOut;
  readonly keptGuards: WorkflowUpdate["keptGuards"];
  readonly missingGuards: WorkflowUpdate["missingGuards"];
}

/** Whether an action, once its question is answered, gives the file the toolkit's text. */
const writes = (action: PlannedAction) =>
  action.kind === "add" || (action.kind === "update" && action.resolution === "overwrite");

/** Whether the project has a file now that `actions` are done, or on a dry run would have. */
const isThereAfter =
  (dir: string, dryRun: boolean, actions: readonly PlannedAction[]) =>
  (path: string): boolean =>
    isFile(join(dir, path)) ||
    (dryRun && actions.some((action) => action.targetPath === path && writes(action)));

/** Whether a folder stands where this file goes, or a file where a folder above it does. */
function isTaken(file: string): boolean {
  let nearest = file;
  while (!existsSync(nearest)) nearest = dirname(nearest);
  return statSync(nearest).isDirectory() === (nearest === file);
}

/**
 * What git ignores of the files that the record names and that are not here, by rule (contract §3).
 * `written` are the paths that this run writes, or would, or would ask about.
 */
function ignoredFiles(
  dir: string,
  { files = {}, workflow: { merged } }: WorkflowMarker,
  rules: readonly IgnoreRule[],
  written: readonly string[],
): WorkflowUpdate["ignored"] {
  const isMissing = (path: string) =>
    (Object.hasOwn(files, path) || (merged[path] ?? []).length > 0) &&
    !written.includes(path) &&
    entryAt(join(dir, path)) === undefined;
  return rules
    .map((rule) => ({ ...rule, paths: rule.paths.filter(isMissing) }))
    .filter(({ paths }) => paths.length > 0);
}

/** What of `leftOut` is about the paths that `isTold` is true for. */
function leftOutOf(leftOut: LeftOut, isTold: (path: string) => boolean): WorkflowUpdate["leftOut"] {
  if (leftOut.kind !== "known") return { rules: [], inner: [] };
  const only = <Of extends { readonly paths: readonly string[] }>(all: readonly Of[]) =>
    all
      .map((one) => ({ ...one, paths: one.paths.filter(isTold) }))
      .filter(({ paths }) => paths.length > 0);
  return { rules: only(leftOut.rules), inner: only(leftOut.inner) };
}

/** Whether git leaves Claude Code's settings out of a commit. */
const leavesSettingsOut = (leftOut: LeftOut) =>
  leftOut.kind === "known" &&
  [...leftOut.rules, ...leftOut.inner].some(({ paths }) => paths.includes(CLAUDE_SETTINGS));

/**
 * Compares the staged files with the project's (contract §3). A file of the project's with no digest
 * is the toolkit's when it reads the same or `computeDiff` finds no edit in it, and is the user's
 * otherwise (D10, L64). In a skill with no digest at all, its SKILL.md says it for the whole folder: a
 * smaller file can read the same by chance. `taken` are the paths where no file can go (`isTaken`).
 * They are not staged, and are the user's change too.
 */
async function planFiles(
  projectRoot: string,
  stagedRoot: string,
  taken: readonly string[],
  { files: baseline = {}, workflow: { agentTargets } }: WorkflowMarker,
): Promise<FilesPlan> {
  const found = await computeDiff({
    projectRoot,
    stagedRoot,
    scope: WORKFLOW_UPDATE_SCOPE,
    baseline,
    ignoreLineEndings: true,
  });
  const recorded = Object.keys(baseline);
  const same = found
    .filter((action) =>
      action.kind === "update"
        ? !action.hadLocalEdits
        : action.kind === "skip" && action.reason === "unchanged",
    )
    .map(({ targetPath }) => targetPath);
  const inTheirs = (path: string) => {
    const unit = unitOf(path, recorded);
    const skill = `${unit}SKILL.md`;
    return unit.endsWith("/") && !same.includes(skill) && standsAt(projectRoot, skill) !== null;
  };
  const own = [...recorded, ...same.filter((path) => !inTheirs(path))];
  const kept = new Map<string, string>();
  const actions = [
    ...found,
    ...taken.map((targetPath) => ({ kind: "skip", targetPath, reason: "local-edit" }) as const),
  ]
    .filter(({ targetPath }) => {
      if (own.includes(targetPath)) return true;
      const unit = unitOf(targetPath, own);
      const reason = keptBy(projectRoot, unit, agentTargets, own);
      if (reason === null) return true;
      kept.set(unit, reason + besides(unit, agentTargets, own));
      return false;
    })
    // What goes with a kept one is not told.
    .filter(({ targetPath }) => own.includes(targetPath) || !isKept(targetPath, [...kept.keys()]));
  const said = actions.map((action) =>
    action.kind === "update" && !action.localDeleted
      ? readFileSync(join(projectRoot, action.targetPath))
      : null,
  );
  const newlyKept = [...kept]
    .map(([path, reason]) => ({ path, reason }))
    .sort((one, other) => (one.path < other.path ? -1 : 1));
  return { actions, newlyKept, said };
}

/** The agents that `record` has and `onDisk` has not. */
const addedAgents = (record: WorkflowMarker, onDisk: WorkflowMarker) =>
  record.workflow.agentTargets.filter((agent) => !onDisk.workflow.agentTargets.includes(agent));

/**
 * Whether a kept path is looked at again. Without Codex, a skill of the user's that OpenCode reads in
 * another place keeps the toolkit's out, with nothing at the path itself (L69). Codex reads no other
 * place, so once it is added the toolkit's is needed there.
 */
const isOpenAgain = (dir: string, entry: string, record: WorkflowMarker, onDisk: WorkflowMarker) =>
  onDisk.workflow.agentTargets.includes("opencode") &&
  addedAgents(record, onDisk).includes("codex") &&
  entry.startsWith(".agents/skills/") &&
  standsAt(dir, entry) === null;

/**
 * The user's skills that OpenCode has twice from now on, because an agent was `added`: theirs, and the
 * toolkit's or spec-kit's among `own`, the files that are there after this run. Theirs is one of `before`,
 * what was kept already, or in OpenCode's own folders. There it is told only where no command of the
 * toolkit's is among `kept` for it, which says the same.
 */
function nowTwice(
  dir: string,
  { workflow: { agentTargets } }: WorkflowMarker,
  added: readonly WorkflowAgent[],
  own: readonly string[],
  before: readonly string[],
  kept: readonly string[],
): WorkflowUpdate["newlyKept"] {
  if (added.length === 0) return [];
  const inItsOwn = (added.includes("opencode") ? own : []).flatMap((path) => {
    const name = /^\.agents\/skills\/([^/]+)\/SKILL\.md$/.exec(path)?.[1];
    if (name === undefined || isKept(`.opencode/commands/${name}.md`, kept)) return [];
    return [`.opencode/skills/${name}/`, `.opencode/skill/${name}/`];
  });
  return [...before, ...inItsOwn].flatMap((path) => {
    const more = besides(path, agentTargets, own);
    const stands = more === "" ? null : standsAt(dir, path);
    return stands === null ? [] : [{ path, reason: stands + more }];
  });
}

/** What the files of this run come to before the first question. */
interface FilesAhead {
  readonly actions: readonly PlannedAction[];
  readonly starters: readonly RenderedFile[];
  readonly merges: readonly PlannedMerge[];
}

/**
 * Why the files of the agents that a setup adds cannot go in, as at a first setup (L56, L65), or null. A
 * folder that cannot hold the toolkit's own file for an agent that was there already is the user's change,
 * and stops nothing (L66). What it would still put into a file of theirs has to go in, whoever it is for.
 */
function refuseAdded(
  dir: string,
  record: WorkflowMarker,
  onDisk: WorkflowMarker,
  { actions, starters, merges }: FilesAhead,
  render: typeof renderWorkflowFiles,
): Refusal | null {
  const added = addedAgents(record, onDisk);
  const filesFor = (agentTargets: WorkflowAgent[]) =>
    render(
      { ...record, workflow: { ...record.workflow, agentTargets, kept: [] } },
      pkg.version,
    ).map(({ relativePath }) => relativePath);
  const before = filesFor(onDisk.workflow.agentTargets);
  const newOnes = actions.filter(({ targetPath }) => !before.includes(targetPath));
  const written: Written[] = [
    ...newOnes.map(({ targetPath: path }) => ({ path, replaces: false })),
    ...starters.map(({ relativePath: path }) => ({ path, replaces: false })),
    ...merges
      .filter(({ result }) => writesMerge(result))
      .map(({ path }) => ({ path, replaces: true })),
    ...(added.length > 0 ? [{ path: MARKER_FILENAME, replaces: true }] : []),
  ];
  // The files that are recorded are the toolkit's as well as those that this run writes.
  const toolkits = new Set([
    ...Object.keys(record.files ?? {}),
    ...written.map(({ path }) => path),
  ]);
  const wereShared = sharedFolders(dir, before, toolkits);
  const now = filesFor(record.workflow.agentTargets);
  const shared = [...sharedFolders(dir, now, toolkits)].filter(
    ([folder]) => !wereShared.has(folder),
  );
  const names = new Intl.ListFormat("en").format(added.map(agentLabel));
  return refuseFolders(dir, written, new Map(shared), `leave ${names} out`);
}

/** Whether a merge changes its file. */
const writesMerge = (result: PlannedMerge["result"]) =>
  result.kind === "merged" && result.text !== null;

/**
 * Refreshes the toolkit's own files, once every question is answered. Whatever it returns or throws,
 * either all of them are written or none is. `onDisk` is the record as this run read it.
 */
async function updateFiles(
  { dir, record, dryRun, nonInteractive, setup }: WorkflowUpdateOptions,
  onDisk: WorkflowMarker,
  { render = renderWorkflowFiles, retired: retiredEntries, prompt }: WorkflowUpdateDeps,
): Promise<FilesDone | Exclude<WorkflowUpdateRun, { kind: "done" }>> {
  const baseline = record.files ?? {};
  const recorded = Object.keys(baseline);
  // With nothing kept, to tell a file that is the user's from one the toolkit has no more.
  const all = render({ ...record, workflow: { ...record.workflow, kept: [] } }, pkg.version);
  const has = (matches: (path: string) => boolean) =>
    all.some(({ relativePath }) => matches(relativePath));
  const kept = record.workflow.kept.filter(
    (entry) => has((path) => isKept(path, [entry])) && !isOpenAgain(dir, entry, record, onDisk),
  );
  const rendered = all.filter(({ relativePath }) => !isKept(relativePath, kept));
  const paths = rendered.map(({ relativePath }) => relativePath);
  const starters = (setup === undefined ? [] : renderWorkflowStarterFiles(record)).filter(
    ({ relativePath }) => standsAt(dir, relativePath) === null,
  );

  const { merged } = record.workflow;
  // As far as anybody can tell before the questions: one that was deleted can still come back.
  const isThere = (path: string) =>
    isFile(join(dir, path)) || (paths.includes(path) && !recorded.includes(path));
  const merges = planMerges(dir, record, isThere, merged, retiredEntries);
  const places = [...new Set([...paths, ...recorded, ...merges.map(({ path }) => path)])];
  const taken = places.filter((path) => isTaken(join(dir, path)));
  const found = leftOutOfGit(dir, [
    ...places.filter((path) => !taken.includes(path)),
    ...(setup?.takesSpecKit ? placesToCome(record.workflow) : []),
  ]);
  if (found.kind === "missing-submodules") {
    return { kind: "refused", message: missingSubmodulesMessage(dir, found) };
  }

  const staging = await createStagingDir();
  try {
    for (const file of rendered.filter(({ relativePath }) => !taken.includes(relativePath))) {
      await stageFile(staging, file.relativePath, renderedFileData(file));
    }
    const changed = taken.filter((path) => paths.includes(path));
    const look = () => planFiles(dir, staging.path, changed, record);
    const plan = await look();
    const refusal =
      setup === undefined
        ? null
        : refuseAdded(dir, record, onDisk, { actions: plan.actions, starters, merges }, render);
    if (refusal !== null) return { kind: "refused", message: refusal.message };
    const { resolved, aborted } = await resolveConflicts(
      plan.actions,
      {
        nonInteractive: nonInteractive || dryRun,
        projectRoot: dir,
        templatesVersion: pkg.version,
        ignoreLineEndings: true,
      },
      prompt,
    );
    if (aborted) return { kind: "aborted", planned: plan.actions, resolved };

    // Before the first write: from there on nothing here may throw. On a dry run it is still open what
    // the user will answer for a file.
    const asks = dryRun && !nonInteractive;
    const ignored = ignoredFiles(dir, record, found.kind === "known" ? found.rules : [], [
      ...resolved
        .filter((action) => writes(action) || (asks && action.kind === "update"))
        .map(({ targetPath }) => targetPath),
      ...merges.filter(({ result }) => writesMerge(result)).map(({ path }) => path),
    ]);
    const dropped = [
      ...recorded.filter((path) => !has((other) => other === path)),
      ...unreadCopies({ ...record.workflow, specKit: onDisk.workflow.specKit }),
    ];
    const retired = stillThere(dir, dropped, WORKFLOW_UPDATE_SCOPE);
    // A copy of spec-kit's that no agent reads has no hash, so nobody can tell.
    const retiredEdits = retired.filter((path) => {
      const last = Object.hasOwn(baseline, path) ? baseline[path] : undefined;
      const now = withLf(readFileSync(join(dir, path)));
      return last !== undefined && baselineHash(path, now) !== last;
    });

    let written: readonly string[] = [];
    if (!dryRun) {
      // An answer can take minutes. What was untouched then can have been edited since.
      const now = await readWorkflowRecord(dir, pkg.version);
      if (
        !isDeepStrictEqual(now, { kind: "workflow", record: onDisk }) ||
        !isDeepStrictEqual(await look(), plan)
      ) {
        return {
          kind: "refused",
          message:
            "The project changed while this command waited for an answer, for example by an editor or a `git pull`. This run changed nothing. Run this command again to start from what is there now.",
        };
      }
      const noPlace = setup?.makePlace() ?? null;
      if (noPlace !== null) return { kind: "refused", why: noPlace, message: noPlace };
      const scope = WORKFLOW_UPDATE_SCOPE;
      ({ written } = await commitActions(resolved, { projectRoot: dir, scope }));
    }
    const allKept = [...kept, ...plan.newlyKept.map(({ path }) => path)];
    const own = paths
      .filter((path) => !isKept(path, allKept))
      .concat(record.workflow.specKit.paths);
    const twice = nowTwice(dir, record, addedAgents(record, onDisk), own, kept, allKept);
    const isThereNow = isThereAfter(dir, dryRun, resolved);
    const guards = all.map(({ relativePath }) => relativePath).filter(isGuard);
    const keptGuards = guards
      .filter((path) => isKept(path, allKept))
      .map((path) => ({
        path,
        entries: kept.filter((entry) => isKept(path, [entry])),
        isThere: isThereNow(path),
      }));
    const missingGuards = guards.filter((path) => !isKept(path, allKept) && !isThereNow(path));
    return {
      kind: "files",
      actions: resolved,
      rendered,
      written,
      kept: allKept,
      starters,
      newlyKept: [...twice, ...plan.newlyKept],
      retired,
      retiredEdits,
      // What is in `kept` was the user's before the toolkit had one, and an entry can be a whole folder.
      heldBack: [
        ...heldBackOf(resolved),
        ...all.map(({ relativePath }) => relativePath).filter((path) => isKept(path, allKept)),
      ],
      ignored,
      leftOut: found,
      keptGuards,
      missingGuards,
    };
  } finally {
    // One that is left behind is no fault of the update, whose files can be written by now.
    await staging.cleanup().catch(() => {});
  }
}

interface MergesDone {
  readonly told: WorkflowUpdate["merged"];
  readonly lacking: WorkflowUpdate["lacking"];
  /** For the record. A file that was not reached keeps the ids it had. */
  readonly merged: Record<string, string[]>;
  readonly written: string[];
  /** Whether one of the toolkit's hooks is in Codex's file now, or on a dry run would be. */
  readonly hasCodexHook: boolean;
  /** Whether Claude Code's file got a hook, or another form of one. */
  readonly hooksChanged: boolean;
  /** What that file says now, or on a dry run would: "" where there is none, null where it cannot be read. */
  readonly claudeSettings: string | null;
  /** What was not reached, and why. */
  readonly left: readonly string[];
  readonly fault: string | null;
}

/** What is left to the user of a file, as the summary has it. */
const leftToUser = ({ path, reason, add, missing }: ByHand): MergesDone["told"][number] => ({
  path,
  added: [],
  removed: [],
  refreshed: [],
  skipped: { reason, add, missing },
});

/** What follows `reason` where a file was not merged into and the record has all its entries. */
function unmerged(path: string, target: MergeTarget, reason: string): string {
  const isReadOnly = target.kind === "unusable" && target.text !== undefined;
  // One that is read only, or full, and nothing else was read, and it has some that are older.
  if (isReadOnly && reason === target.reason) {
    return `, so no run can bring the toolkit's entries in it up to date. Make it ${target.isFull ? "smaller" : "writable"}, then run this command again`;
  }
  const form = path.endsWith(".json") ? "JSON" : path.endsWith(".toml") ? "TOML" : "text";
  const isTooMuch = target.kind === "unusable" && target.isTooMuch;
  const cure = isTooMuch
    ? "smaller"
    : `a plain ${form} file${isReadOnly ? " that can be written" : ""}`;
  return `. Whether the toolkit's entries are in it cannot be told. To find out, make it ${cure}, then run this command again`;
}

/** Contract §4. It stops at the first file that cannot be written. A dry run writes none. */
function mergeFiles(
  dir: string,
  record: WorkflowMarker,
  dryRun: boolean,
  isThere: (path: string) => boolean,
  retired: WorkflowUpdateDeps["retired"],
): MergesDone {
  const merged = { ...record.workflow.merged };
  const told: MergesDone["told"] = [];
  const lacking: MergesDone["lacking"] = [];
  const written: string[] = [];
  const planned = planMerges(dir, record, isThere, record.workflow.merged, retired);
  const hooks = renderWorkflowMergeEntries(record).find(({ path }) => path === CODEX_HOOKS);
  let isHooked = false;
  let hooksChanged = false;
  let claudeSettings: string | null = "";
  for (const [at, { path, target, result }] of planned.entries()) {
    const before = target.kind === "absent" ? "" : (target.text ?? null);
    if (path === CLAUDE_SETTINGS) claudeSettings = before;
    if (result.kind === "skipped") {
      // With nothing to add, all of them are recorded.
      const more = result.add === "" ? unmerged(path, target, result.reason) : "";
      // As after a first setup, a file that nothing could go into is named too (L57).
      merged[path] = [...result.owned];
      told.push(leftToUser({ ...result, path, reason: result.reason + more }));
    } else {
      const { text, owned, added, removed, refreshed } = result;
      if (text !== null && !dryRun) {
        try {
          writeMergeTarget(dir, path, target, text);
        } catch (err) {
          const left = planned.slice(at).map((file) => file.path);
          return {
            ...{ told, lacking, merged, written, left, hasCodexHook: isHooked, hooksChanged },
            claudeSettings,
            fault: unwritten(path, err),
          };
        }
        written.push(path);
      }
      if (path === hooks?.path) isHooked = hasCodexHook(text ?? before ?? "", hooks);
      if (path === CLAUDE_SETTINGS) {
        hooksChanged = [...added, ...refreshed].some((id) => id.startsWith("hooks."));
        claudeSettings = text ?? before;
      }
      const recorded = merged[path] ?? [];
      merged[path] = [...owned];
      told.push({ path, added, removed, refreshed });
      // By the ids that the record has, which on a dry run are still the ones that it had.
      const missing = dryRun
        ? recorded.filter((id) => result.lacking.includes(currentId(id)))
        : result.lacking;
      if (missing.length > 0) {
        const hooks = missing.filter((id) => id.startsWith("hooks.PreToolUse=")).length;
        const all = missing.length === owned.length - added.length;
        lacking.push({ path, missing, hooks, all });
      }
    }
    // Only told, whichever file it is about: the record has the ids of `path` already.
    told.push(...(result.byHand ?? []).map(leftToUser));
  }
  return {
    ...{ told, lacking, merged, written, left: [], fault: null },
    ...{ hasCodexHook: isHooked, hooksChanged, claudeSettings },
  };
}

/** Writes what a setup starts with, up to the first that cannot be written. A dry run writes none. */
function startFiles(
  dir: string,
  starters: readonly RenderedFile[],
  dryRun: boolean,
): Pick<MergesDone, "written" | "left" | "fault"> {
  const paths = starters.map(({ relativePath }) => relativePath);
  for (const [at, { relativePath: path, content }] of (dryRun ? [] : starters).entries()) {
    try {
      writeMergeTarget(dir, path, { kind: "absent" }, content);
    } catch (err) {
      return { written: paths.slice(0, at), left: paths.slice(at), fault: unwritten(path, err) };
    }
  }
  return { written: paths, left: [], fault: null };
}

/** Contract §6. The script is the package's own, whatever the project has in its place (L58). */
function checkCommits(
  dir: string,
  dryRun: boolean,
  { actions, kept }: FilesDone,
  setUp = setUpCommitCheck,
) {
  const isThere = isThereAfter(dir, dryRun, actions);
  if (!isThere(COMMIT_CHECK_SETUP)) return commitCheckNotRun(COMMIT_CHECK_SETUP, kept);
  const check = dryRun ? probeCommitCheck({ dir, gitInit: false }) : setUp(dir);
  // The line for another tool's hook starts the project's file, and without it stops every commit.
  return check.kind === "skip" && check.ownCommitlint === null && !isThere(COMMIT_CHECK)
    ? commitCheckNotRun(COMMIT_CHECK, kept)
    : check;
}

/** What to say of the project's own check, where the hook runs one that is not the toolkit's. */
function ownCheckOf(dir: string, { actions, kept }: FilesDone): WorkflowUpdate["ownCheck"] {
  // Without the file, the hook runs the clone's copy of the toolkit's.
  if (!isFile(join(dir, COMMIT_CHECK))) return undefined;
  if (kept.includes(COMMIT_CHECK)) return "kept";
  const isToolkits = (action: PlannedAction) =>
    action.kind === "skip" ? action.reason === "unchanged" : writes(action);
  return actions.some((action) => action.targetPath === COMMIT_CHECK && !isToolkits(action))
    ? "edited"
    : undefined;
}

/**
 * What a run of the setup puts in of spec-kit, or null for nothing: an install that is to come, or the
 * copies that an added agent lacks. It asks nothing, because the user has agreed to the plan, and it
 * writes over no file.
 */
async function addSpecKit(
  { dir, dryRun }: WorkflowUpdateOptions,
  record: WorkflowMarker,
  { onDisk, beforeDownload }: SetupAgain,
  prepare: PrepareSpecKit | undefined,
): Promise<SpecKitRun | null> {
  const { agentTargets, specKit } = record.workflow;
  const primary = specKitAgent(record.workflow);
  if (primary === null) return null;
  const planned = (how: "installed" | "copied", agents: readonly WorkflowAgent[]) => {
    const places = placesToCome(record.workflow);
    return { status: { kind: "planned", how, agents, places } as const, error: null, record };
  };
  if (specKit.installedBy === null) {
    if (dryRun) return planned("installed", specKitAgents(primary, agentTargets));
    beforeDownload();
    return await runSpecKit(dir, record, record, prepare);
  }
  const copies = await prepareCopies(dir, record);
  // Where the user has skills of those names, that is told when the agent is added, and not each time.
  const isNews = addedAgents(record, onDisk).length > 0;
  if (copies === null || (copies.kind === "ready" && copies.files.length === 0 && !isNews)) {
    return null;
  }
  if (dryRun && copies.kind === "ready") {
    const { agents, files, kept, faults } = copies;
    if (files.length > 0) return planned("copied", agents);
    return {
      status: { kind: "done", how: "copied", agents, files, kept, faults },
      error: null,
      record,
    };
  }
  return await runSpecKit(dir, record, record, async () => copies, "copied");
}

/**
 * Contract §5. `record` is on disk by now, because a download can take minutes. Where the user is not
 * asked, or says no, the summary has the command.
 */
async function updateSpecKit(
  options: WorkflowUpdateOptions,
  record: WorkflowMarker,
  { confirm, prepare }: WorkflowUpdateDeps,
): Promise<SpecKitRun> {
  const { dir, dryRun, nonInteractive, setup } = options;
  const primary = specKitAgent(record.workflow);
  if (primary === null) {
    const isOwn = record.workflow.specKit.enabled;
    return { status: isOwn ? { kind: "existing" } : null, error: null, record };
  }
  const run = setup?.takesSpecKit ? await addSpecKit(options, record, setup, prepare) : null;
  if (run !== null) return run;
  const isThere = isSpecKitThere(dir);
  // One that the toolkit put there and that is gone was deleted by the user, who is not asked again.
  const isDeleted = !isThere && record.workflow.specKit.installedBy === "toolkit";
  const mayAsk = confirm !== undefined && !nonInteractive && !isDeleted;
  const question = isThere
    ? `Bring spec-kit up to date? ${SPEC_KIT_OUTSIDE} ${SPEC_KIT_WRITES_AGAIN}`
    : `Install spec-kit for ${agentLabel(primary)}? ${SPEC_KIT_OUTSIDE}`;
  if (mayAsk && !dryRun && (await confirm(question))) {
    return await runSpecKit(dir, record, record, prepare);
  }
  const missing = isThere ? missingFiles(dir, record.workflow) : 0;
  const asks = mayAsk && dryRun;
  const status = { kind: "left", isThere, asks, ...(missing > 0 ? { missing } : {}) } as const;
  return { status, error: null, record };
}

/** What a run that stopped after its first write had done. */
interface PartDone {
  /** How many files it wrote. */
  readonly size: number;
  /** How the record has those, in the word before "recorded". */
  readonly isRecorded: "" | "not all " | "not ";
  /** The entries that it put into the user's files and that the record does not have, by file. */
  readonly orphans: readonly { readonly path: string; readonly id: string }[];
}

/** What the user is told of it. `again` follows "Clear up what stopped it". */
function stoppedPartWay(
  what: "run" | "update",
  faults: readonly string[],
  { size, isRecorded, orphans }: PartDone,
  left: readonly string[],
  again: string,
): string {
  const files =
    size === 1
      ? "one file written before that is"
      : `${inWords(size)} files written before that are`;
  return asLines([
    `The ${what} stopped part way. ${faults.join(" ")}`,
    size === 0
      ? "No file was written before that."
      : `The ${files} ${isRecorded}recorded in ${MARKER_FILENAME}.`,
    `Not done: ${left.join(", ")}.`,
    ...(orphans.length === 0
      ? [`Clear up what stopped it, then ${again}.`]
      : [
          "Clear up what stopped it. Then take these entries, which this run added, out of their files, or the next run takes them for yours:",
          // The next run knows the toolkit's own files by their text. An entry has no such mark, and
          // elsewhere the summary only counts them.
          ...orphans.map(({ path, id }) => `  ${path}   ${id.replace("=", ": ")}`),
          `Then ${again}.`,
        ]),
  ]);
}

/** Runs the whole update. It prints nothing but its questions. */
export async function updateWorkflow(
  options: WorkflowUpdateOptions,
  deps: WorkflowUpdateDeps = {},
): Promise<WorkflowUpdateRun> {
  const { dir, dryRun, setup } = options;
  const onDisk = setup?.onDisk ?? options.record;
  const unready = workflowPreflight();
  if (unready !== null) return { kind: "refused", message: unready.message };

  // Before anything is rendered, because the texts are for the agent that spec-kit is installed for.
  const { workflow: wanted } = options.record;
  const isToCome = wanted.specKit.enabled && wanted.specKit.installedBy === null;
  // By the agents that were there: for one that is added, a copy that was theirs to delete is made again.
  const unread = unreadCopies(onDisk.workflow);
  const specKit = {
    ...wanted.specKit,
    paths: wanted.specKit.paths.filter((path) => !unread.includes(path)),
    ...(isToCome ? specKitToCome(dir, true) : {}),
  };
  const record = { ...options.record, workflow: { ...wanted, specKit } };

  let files: Awaited<ReturnType<typeof updateFiles>>;
  try {
    files = await updateFiles({ ...options, record }, onDisk, deps);
  } catch (err) {
    const why = messageOf(err).replace(/\.?$/, ".");
    return {
      kind: "refused",
      why,
      message: printable(
        `The workflow was not brought up to date, and nothing was changed. ${why} Fix that, then run this command again.`,
      ),
    };
  }
  if (files.kind !== "files") return files;
  const { actions, rendered, kept, newlyKept, retired, retiredEdits, ignored, starters } = files;
  const { heldBack } = files;
  const { keptGuards, missingGuards } = files;
  const isDone = (action: PlannedAction) =>
    dryRun ? writes(action) : files.written.includes(action.targetPath);
  const pathsOf = (matches: (action: PlannedAction) => boolean) =>
    actions
      .filter(matches)
      .map(({ targetPath }) => targetPath)
      .sort();

  const isThere = isThereAfter(dir, dryRun, actions);
  const merges = mergeFiles(dir, record, dryRun, isThere, deps.retired);
  const { hooksChanged, claudeSettings } = merges;
  /** Whether Claude Code refuses calls once this guard is gone, or null where nobody can tell. */
  const refuses = (path: string) =>
    path.startsWith(".claude/") && isGuard(path) && refusesWithout(path, claudeSettings);
  const goneGuards = [
    ...missingGuards,
    ...keptGuards.flatMap((guard) => (guard.isThere ? [] : [guard.path])),
  ];
  const started =
    merges.fault === null
      ? startFiles(dir, starters, dryRun)
      : { written: [], left: starters.map(({ relativePath }) => relativePath), fault: null };
  const written = [...files.written, ...merges.written, ...started.written];
  const faults = [merges.fault, started.fault].filter((fault) => fault !== null);
  const left = [...merges.left, ...started.left];

  let isSaved = true;
  const next: WorkflowMarker = {
    ...record,
    toolkitVersion: pkg.version,
    files: nextBaseline(actions, pathsOf(isDone), rendered, record.files),
    workflow: { ...record.workflow, merged: merges.merged, kept: [...kept] },
  };
  if (!dryRun) {
    try {
      await saveWorkflowRecord(dir, next, onDisk);
    } catch (err) {
      isSaved = false;
      faults.push(unwritten(MARKER_FILENAME, err));
    }
  }

  const goesOn = faults.length === 0;
  const { confirm } = deps;
  const askAfterTelling =
    confirm &&
    ((question: string) => {
      deps.beforeQuestion?.({ retired, retiredEdits, heldBack, hooksChanged });
      return confirm(question);
    });
  const {
    status,
    error,
    record: last,
  } = await updateSpecKit(
    {
      ...options,
      nonInteractive: options.nonInteractive || !goesOn,
      setup: goesOn ? setup : undefined,
    },
    next,
    { ...deps, confirm: askAfterTelling },
  );
  if (error !== null) faults.push(error);
  const isNotReached = !goesOn && setup?.takesSpecKit && placesToCome(next.workflow).length > 0;
  if (error !== null || isNotReached) left.push("spec-kit");

  // Another run can have saved a record of its own since. What that one has of this run is what counts.
  const isAsSaved = dryRun || (isSaved && error === null);
  const now = isAsSaved ? null : await readWorkflowRecord(dir, pkg.version);
  const saved = now === null ? next : now.kind === "workflow" ? now.record : undefined;
  const isRecorded = files.written.every((path) => saved?.files?.[path] === next.files?.[path]);
  const orphans = merges.told.flatMap(({ path, added }) =>
    added.filter((id) => !saved?.workflow.merged[path]?.includes(id)).map((id) => ({ path, id })),
  );
  const isAllRecorded = isRecorded && orphans.length === 0;
  // The record cannot name what an install did not get to, so another run would take it for whole.
  const again =
    setup === undefined
      ? "run `outputease update` to finish"
      : status?.kind === "stopped" && status.how !== "copied"
        ? "run `outputease speckit refresh` to finish spec-kit, and this command again for the rest"
        : "run this command again to finish";

  // What is there of it, also where it stopped part way. On a dry run that is nothing.
  if (status !== null && "files" in status) written.push(...status.files);

  const isLocal = (action: PlannedAction) =>
    action.kind === "skip" && action.reason === "local-edit";
  const isGone = (path: string) => entryAt(join(dir, path)) === undefined;
  const isIgnored = (path: string) => ignored.some(({ paths }) => paths.includes(path));

  const stopped = faults.length > 0;
  // A clone that gets the settings and not a guard that they start has a hook that cannot start (contract §3).
  const isUnsharedGuard = (path: string) =>
    !leavesSettingsOut(files.leftOut) && isThere(path) && refuses(path) !== false;
  const isNew = (path: string) =>
    actions.some(
      (action) =>
        action.targetPath === path &&
        (action.kind === "add" || (action.kind === "update" && action.localDeleted === true)) &&
        isDone(action),
    ) || merges.told.some((file) => file.path === path && file.added.length > 0);
  const workflow: WorkflowUpdate = {
    merged: merges.told,
    lacking: merges.lacking.filter(({ path }) => !isIgnored(path)),
    keptGuards,
    missingGuards,
    stillStarted: goneGuards.flatMap((path) => {
      const so = refuses(path);
      return so === false ? [] : [{ path, isSure: so === true }];
    }),
    unsharedGuards: leftOutOf(files.leftOut, isUnsharedGuard),
    leftOut: leftOutOf(files.leftOut, (path) => isNew(path) || isUnsharedGuard(path)),
    hooksChanged,
    ignored,
    ...(status === null ? {} : { specKit: status }),
    ...(stopped ? {} : { commitCheck: checkCommits(dir, dryRun, files, deps.commitCheck) }),
    ownCheck: ownCheckOf(dir, files),
    newlyKept,
    retired,
    retiredEdits,
    heldBack,
  };
  return {
    kind: "done",
    actions,
    ...(dryRun ? {} : { written }),
    changes: {
      created: pathsOf((action) => action.kind === "add" && isDone(action)),
      refreshed: pathsOf((action) => action.kind === "update" && isDone(action)),
      started: started.written,
      bothChanged: pathsOf((action) => action.kind === "update" && !isDone(action)),
      unsafe: pathsOf((action) => action.kind === "skip" && action.reason === "unsafe-path"),
      edited: pathsOf((action) => isLocal(action) && !isGone(action.targetPath)),
      gone: pathsOf(isLocal).filter((path) => isGone(path) && !isIgnored(path)),
      record: isAllRecorded && (status?.kind === "planned" || !isSameRecord(last, onDisk)),
    },
    record: last,
    isRecorded,
    hasCodexHook: merges.hasCodexHook,
    workflow,
    fault: stopped
      ? stoppedPartWay(
          setup === undefined ? "update" : "run",
          faults,
          {
            size: written.length,
            isRecorded: isAllRecorded ? "" : isSaved ? "not all " : "not ",
            orphans,
          },
          [...left, "the commit check"],
          again,
        )
      : null,
  };
}

/**
 * Whether a run changed nothing, in the project or in this clone, or on a dry run would not. Spec-kit's
 * files change the record with them. The toolkit's own can come back with the record as it was.
 */
export function isIdle({
  changes: { created, refreshed, started, record },
  workflow: { merged, commitCheck },
  fault,
}: Extract<WorkflowUpdateRun, { kind: "done" }>): boolean {
  const touched = merged.flatMap((file) => [...file.added, ...file.removed, ...file.refreshed]);
  const files = [...created, ...refreshed, ...started, ...touched];
  return fault === null && files.length === 0 && !record && commitCheck?.kind !== "install";
}
