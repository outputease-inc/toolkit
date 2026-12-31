/**
 * What a first setup does to each path (data-model §3; FR-006, FR-007, FR-012, FR-014, D10).
 *
 * The plan is the one list the rest of the run works from: the user agrees to it, the run carries
 * it out in its order, and the summary is printed from it. Making it reads the project and writes
 * nothing.
 *
 * What stands at a path is the user's, whatever it is, and is never written over. A folder that
 * cannot hold the workflow's files, or is two agents' at once, refuses the whole run instead: the
 * settings would name guards that are not there, and the rules text skills that are not there.
 */
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { SECRET_SCAN, scanVersion } from "../agents/secret-scan";
import { MARKER_FILENAME } from "../marker/schema";
import { MOST_CONFIG_BYTES, NotPlainFileError, readPlainFile } from "../plain-file";
import type { RenderedFile } from "../scaffold/renderer";
import { escapesTarget } from "../scaffold/writer";
import { isFile } from "../update/retired";
import type { WorkflowAgent } from "./allow-list";
import { WorkflowConfigSchema } from "./config-schema";
import { entryAt } from "./ignored";
import { valueAt } from "./merge/json-text";
import { type PlannedMerge, planMerges } from "./merge/merges";
import { configsFrom, readConfig } from "./merge/opencode-rules";
import { type ByHand, type MergeTarget, readMergeTarget } from "./merge/target";
import { asLines } from "./printable";
import { isKept, renderWorkflowFiles, renderWorkflowStarterFiles } from "./render";
import type { Refusal } from "./situation";

/** What the setup may do with a path. Each path has one rule, whatever is there. */
export type WriteRule =
  /** The toolkit's own file, which `outputease update` refreshes. */
  | "create"
  /** Written when there is none, and the user's from then on. */
  | "create-if-absent"
  /** The user's file, which gains the toolkit's entries. */
  | "merge"
  /** `.outputease`, which `saveWorkflowRecord` writes once the rest is there. */
  | "record";

interface Planned<Rule extends WriteRule, Outcome extends "write" | "keep" | "skip"> {
  readonly rule: Rule;
  /** What this run does: `keep` leaves what is there, and `skip` leaves something to the user. */
  readonly outcome: Outcome;
  /** Relative to the project, with forward slashes. A kept skill is its folder, `x/`. */
  readonly path: string;
}

/** What `writeMergeTarget` takes. It throws when `target` is not what is there any more. */
interface Write {
  readonly text: string;
  readonly target: MergeTarget;
}

/** Why a path is left as it is, in words that follow it. */
interface Told {
  readonly reason: string;
}

/**
 * The ids to record for a merged file (data-model §4), and what is left to the user of the entries
 * the file does not take. That can be about other files, which have no entry here for it: this run
 * neither writes those nor records them.
 */
interface Owned {
  readonly owned: readonly string[];
  readonly byHand?: readonly ByHand[];
}

export type PlanEntry =
  | (Planned<"create" | "create-if-absent", "write"> & Write)
  | (Planned<"create" | "create-if-absent", "keep"> & Told)
  /** `added` holds the ids of the entries the file gains. */
  | (Planned<"merge", "write"> & Write & Owned & { readonly added: readonly string[] })
  /** The file has every entry already, but for the ones in `byHand`. */
  | (Planned<"merge", "keep"> & Told & Owned)
  /** `add` is what the user adds by hand, over several lines, and `missing` its ids. */
  | (Planned<"merge", "skip"> &
      Told &
      Owned & { readonly add: string; readonly missing: readonly string[] })
  | Planned<"record", "write">;

export interface PlanInput {
  /** The project's folder, absolute. It may not exist yet. */
  readonly dir: string;
  readonly toolkitVersion: string;
  readonly agents: readonly WorkflowAgent[];
  /**
   * `primary` is the agent that spec-kit is, or will be, installed for. With spec-kit on, null says
   * that it is the project's own.
   */
  readonly specKit: { readonly enabled: boolean; readonly primary: WorkflowAgent | null };
  /** Whether the run starts with `git init`. */
  readonly gitInit: boolean;
}

export interface WorkflowPlan extends Omit<PlanInput, "toolkitVersion"> {
  readonly kind: "plan";
  /** Whether the run makes `dir`. */
  readonly newFolder: boolean;
  /** Whether the project has a CLAUDE.md or an AGENTS.md, where its own notes go (L11). */
  readonly hasNotes: boolean;
  /** One entry for each path, in the order the run carries them out. */
  readonly entries: readonly PlanEntry[];
}

/** Where a project's own notes can be. Claude Code reads a CLAUDE.md in its own folder too. */
const NOTES = ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"];
export const hasNotes = (dir: string): boolean => NOTES.some((path) => existsSync(join(dir, path)));

/**
 * What is kept or written together: the skill's folder for a file in one, else the file. Where the
 * folder holds a file of `recorded`, the toolkit's own paths, it is not the user's as a whole, and
 * each file in it stands for itself (L64).
 */
export function unitOf(path: string, recorded: readonly string[] = []): string {
  const skill = /^\.[a-z]+\/skills\/[^/]+\//.exec(path)?.[0];
  return skill === undefined || recorded.some((own) => own.startsWith(skill)) ? path : skill;
}

/** What stands at a path, a link as a link. `resolve`, because `x/` would follow one. */
const statOf = (dir: string, path: string) =>
  lstatSync(resolve(dir, path), { throwIfNoEntry: false });

/** Why `folder`, which is there, cannot hold the workflow's files, in words that follow it. */
function folderFault(dir: string, folder: string): string | null {
  const full = join(dir, folder);
  if (statSync(full, { throwIfNoEntry: false })?.isDirectory()) {
    return escapesTarget(realpathSync(full), realpathSync(dir))
      ? "is a link that leads out of the project"
      : null;
  }
  if (!lstatSync(full).isSymbolicLink()) return "is a file";
  return existsSync(full) ? "is a link to a file" : "is a link to nothing";
}

/**
 * The folder above `path` that the run cannot use, and why, or null. One that is not there yet is
 * no fault: the run makes it, in the closest one that is. The folder of a file that is there takes
 * a write only when the run `replaces` the file, because the new text goes beside the old one first.
 *
 * `isTheirs` tells something that the user has put there from a folder that cannot be used as it is.
 */
export function blockedBy(
  dir: string,
  path: string,
  replaces = false,
): { folder: string; why: string; isTheirs: boolean } | null {
  const names = path.replace(/\/$/, "").split("/").slice(0, -1);
  const above = ["", ...names.map((_name, at) => names.slice(0, at + 1).join("/"))];
  let closest: string | null = null;
  for (const folder of above) {
    try {
      if (statOf(dir, folder) === undefined) break;
      const why = folderFault(dir, folder);
      if (why !== null) return { folder, why, isTheirs: true };
      accessSync(join(dir, folder), constants.R_OK | constants.X_OK);
    } catch (err) {
      return { folder, why: `cannot be opened (${(err as Error).message})`, isTheirs: false };
    }
    closest = folder;
  }
  if (closest === null || (!replaces && statOf(dir, path) !== undefined)) return null;
  try {
    accessSync(join(dir, closest), constants.W_OK);
    return null;
  } catch (err) {
    const why = `cannot be written to (${(err as Error).message})`;
    return { folder: closest, why, isTheirs: false };
  }
}

/**
 * A file of the toolkit's that a killed run had not put in its place yet (`update/commit.ts`). In earlier
 * versions its name ends in a number.
 */
const HALF_PUT = /\.tmp-\d+-(\d+|[\da-f]{12})$/;

/**
 * Whether there is nothing in `folder`, or only what the toolkit leaves there. A run that took its files
 * back has made folders in folders, and so has one whose files the user deletes by name.
 */
function isEmpty(folder: string): boolean {
  try {
    return readdirSync(folder, { withFileTypes: true }).every((entry) =>
      entry.isDirectory() ? isEmpty(join(folder, entry.name)) : HALF_PUT.test(entry.name),
    );
  } catch {
    return false;
  }
}

/** The project's own settings for the commit check, among others. */
const CONFIG = ".outputease-workflow/config.json";

/**
 * Whether the commit check would stop at the settings file `full`, as `commit-msg.cjs` reads it. One that is
 * larger than that reads throws and is named, because no setup goes on with it.
 */
function blocksCommits(full: string): boolean {
  try {
    const entry = statSync(full, { throwIfNoEntry: false });
    // Behind a link to nothing there are no settings, which is no fault.
    if (entry === undefined) return false;
    if (!entry.isFile()) return true;
    const text = readPlainFile(full, MOST_CONFIG_BYTES, "json").toString("utf8");
    return !WorkflowConfigSchema.safeParse(JSON.parse(text)).success;
  } catch (err) {
    if (err instanceof NotPlainFileError) throw err;
    return true;
  }
}

/**
 * What of the user's stands at `unit`, which `unitOf` gave, in words, or null when nothing does. Null
 * too below a folder that cannot be used: what a link out of the project leads to is not in it. Throws for
 * settings of the commit check that are too large to read (`blocksCommits`).
 */
export function standsAt(dir: string, unit: string): string | null {
  const entry = blockedBy(dir, unit) === null ? statOf(dir, unit) : undefined;
  if (entry === undefined) return null;
  if (unit.endsWith("/")) {
    if (existsSync(join(dir, unit, "SKILL.md"))) return "a skill of yours with the same name";
    if (entry.isDirectory()) {
      return isEmpty(join(dir, unit))
        ? null
        : "a folder of yours with the same name, where no SKILL.md was found";
    }
  }
  const kind = entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "folder" : "file";
  return unit === CONFIG && blocksCommits(join(dir, unit))
    ? `a ${kind} of yours that the commit check cannot read. It blocks every commit until the file is repaired`
    : `a ${kind} of yours with the same name`;
}

/** Whether one of the toolkit's files, whose paths are `own`, is in `folder`. */
const isIn = (folder: string, own: readonly string[]) =>
  own.some((path) => path.startsWith(folder));

/**
 * What OpenCode has of the user's under the name of `unit`, a file or a skill's folder of the
 * toolkit's, from another place, and what follows from that, or null. It takes one of the two, and not
 * always the same one. `own` are the paths of the toolkit's files.
 */
function inOpencode(
  dir: string,
  unit: string,
  agents: readonly WorkflowAgent[],
  own: readonly string[],
): { readonly theirs: string; readonly so: string } | null {
  const command = /^\.opencode\/commands\/(.+)\.md$/.exec(unit)?.[1];
  const skill = /^\.agents\/skills\/([^/]+)\/$/.exec(unit)?.[1];
  const isThere = (path: string) => existsSync(join(dir, path));
  /** The skill's folder in one of these places, where it is the user's. */
  const theirsIn = (places: readonly string[], name: string) =>
    places
      .map((place) => `${place}${name}/`)
      .find((folder) => !own.includes(`${folder}SKILL.md`) && isThere(`${folder}SKILL.md`));
  const places = [".opencode/skills/", ".opencode/skill/"];
  if (skill !== undefined) {
    const hasCodex = agents.includes("codex");
    // It reads Claude Code's as well. Codex does not, and has no other place for the toolkit's.
    const theirs = theirsIn(hasCodex ? places : [...places, ".claude/skills/"], skill);
    const so = hasCodex ? ". Codex then has no skill of that name" : "";
    return theirs === undefined ? null : { theirs, so };
  }
  if (command === undefined) return null;
  const file = `.opencode/command/${command}.md`;
  if (isThere(file)) return { theirs: file, so: "" };
  const config = configsFrom().find(
    (path) => valueAt(readConfig(readMergeTarget(dir, path)), ["command", command]) !== undefined,
  );
  if (config !== undefined) return { theirs: `"command.${command}" in ${config}`, so: "" };
  // The toolkit's skill of that name can be there for Codex from before, and then it stays. The command
  // would start that one where the user means their own.
  const ours = `.agents/skills/${command}/`;
  const theirs = isIn(ours, own) ? theirsIn(places, command) : undefined;
  return theirs === undefined
    ? null
    : { theirs, so: `. OpenCode can use either that skill or the toolkit's in ${ours}` };
}

/**
 * Why the toolkit's `unit`, which `unitOf` gave, is not written for these agents, in words that follow
 * it, or null: what stands there, or what OpenCode has under its name from another place. `own` are the
 * paths of the toolkit's files that are there already, and a first setup has none.
 */
export function keptBy(
  dir: string,
  unit: string,
  agents: readonly WorkflowAgent[],
  own: readonly string[] = [],
): string | null {
  const stands = standsAt(dir, unit);
  if (stands !== null || !agents.includes("opencode")) return stands;
  const other = inOpencode(dir, unit, agents, own);
  return other === null
    ? null
    : `left out: ${other.theirs} is yours, and has the same name in OpenCode${other.so}`;
}

/**
 * What more there is to say of the user's `unit`, in words that go on from `standsAt`'s, or nothing.
 * OpenCode reads its own skills and Claude Code's as well, and two of one name are one to it. `own` are
 * the toolkit's files that are there, or will be.
 */
export function besides(
  unit: string,
  agents: readonly WorkflowAgent[],
  own: readonly string[],
): string {
  const twin = unit.replace(/^\.(claude\/skills|opencode\/skills?)\//, ".agents/skills/");
  return twin !== unit && agents.includes("opencode") && isIn(twin, own)
    ? `. OpenCode reads it too, and can use the toolkit's from ${twin} in its place`
    : "";
}

function mergeEntry({ path, target, result }: PlannedMerge): PlanEntry {
  const { owned, byHand } = result;
  const own: Owned = { owned, ...(byHand === undefined ? {} : { byHand }) };
  if (result.kind === "skipped") {
    const { reason, add, missing } = result;
    return { rule: "merge", outcome: "skip", path, reason, add, missing, ...own };
  }
  const { text, added } = result;
  const isShort = byHand?.some(({ add }) => add !== "") ?? false;
  const what = path === ".gitignore" ? "line" : isShort ? "other entry" : "entry";
  return text === null
    ? {
        rule: "merge",
        outcome: "keep",
        path,
        reason: `it already has every ${what} the workflow needs`,
        ...own,
      }
    : { rule: "merge", outcome: "write", path, text, target, added, ...own };
}

/**
 * Where a file at `full` is, or would be, once every link on the way is followed, also one to
 * something that is not there yet. After `links` of those it gives up, because links can go round.
 */
function placeOf(full: string, links = 40): string {
  try {
    return realpathSync(full);
  } catch {
    const folder = placeOf(dirname(full), links);
    if (links === 0 || !entryAt(full)?.isSymbolicLink()) return join(folder, basename(full));
    return placeOf(resolve(folder, readlinkSync(full)), links - 1);
  }
}

/**
 * The folders of Claude Code's that are another agent's too, by a link, each with that in words that
 * follow it. The same file has another text for Claude Code than for the other agents, so the second
 * one written there would meet the first (L65). `paths` are the toolkit's own files, and `writes` what
 * this run writes: where it writes neither of the two, both are the user's, who may well share them.
 */
export function sharedFolders(
  dir: string,
  paths: readonly string[],
  writes: ReadonlySet<string>,
): Map<string, string> {
  const placed = (folders: RegExp) =>
    paths
      .filter((path) => folders.test(path))
      .map((path) => [placeOf(join(dir, path)), path] as const);
  const claudes = new Map(placed(/^\.claude\//));
  const shared = new Map<string, string>();
  for (const [place, path] of placed(/^\.(agents|codex|opencode)\//)) {
    const twin = claudes.get(place);
    if (twin === undefined || (!writes.has(path) && !writes.has(twin))) continue;
    // From the file up to the link that makes them one.
    let [one, other] = [twin, path];
    const areOne = (a: string, b: string) =>
      a !== b && placeOf(join(dir, a)) === placeOf(join(dir, b));
    while (areOne(dirname(one), dirname(other))) [one, other] = [dirname(one), dirname(other)];
    const what = other === path ? "file" : "folder";
    if (!entryAt(join(dir, one))?.isSymbolicLink()) [one, other] = [other, one];
    shared.set(
      one,
      `is the same ${what} as ${other}, by a link, and your agents need different files there`,
    );
  }
  return shared;
}

/** A path that a run writes. `replaces` is for one where the file can be there already. */
export interface Written {
  readonly path: string;
  readonly replaces: boolean;
}

/**
 * The refusal of a run that would write these paths where a folder cannot hold them, or null.
 * `shared` is what `sharedFolders` found, and `instead` what the user can do about that but for making
 * the link a folder.
 */
export function refuseFolders(
  dir: string,
  written: readonly Written[],
  shared: ReadonlyMap<string, string>,
  instead: string,
): Refusal | null {
  const blocked = new Map<string, string>();
  for (const { path, replaces } of written) {
    // For the file itself, because a skill's own folder can be there and empty.
    const fault = blockedBy(dir, path, replaces);
    if (fault !== null) blocked.set(fault.folder, fault.why);
  }
  for (const [folder, why] of shared) blocked.set(folder, why);
  if (blocked.size === 0) return null;
  const wayOut =
    shared.size === 0
      ? "Make each one a folder in this project that you can write to, then run this command again."
      : `Make each one a folder of its own in this project that you can write to, or ${instead}. Then run this command again.`;
  return {
    kind: "refuse",
    exitCode: 3,
    message: asLines([
      `The workflow's files cannot go in ${dir}, because of these folders:`,
      ...[...blocked].map(([folder, why]) => `  ${folder || "The project's own folder"} ${why}`),
      `Nothing was changed. ${wayOut}`,
    ]),
  };
}

/**
 * The plan for a folder with no record yet, or a refusal when a folder in the project cannot hold
 * the workflow's files, or its settings are too large to read. Read-only.
 */
export function planWorkflow(input: PlanInput): WorkflowPlan | Refusal {
  const { toolkitVersion, ...choices } = input;
  const { dir, agents, specKit } = choices;
  const installedBy = specKit.enabled && specKit.primary === null ? "existing" : null;
  const record = {
    workflow: { agentTargets: agents, specKit: { ...specKit, installedBy }, kept: [] },
  } as const;

  const fileEntries = (
    rule: "create" | "create-if-absent",
    files: readonly RenderedFile[],
  ): PlanEntry[] => {
    const written = new Set<string>();
    const kept: string[] = [];
    return files.flatMap(({ relativePath: path, content: text }): PlanEntry[] => {
      // Told once, for all that is kept with it.
      if (isKept(path, kept)) return [];
      const unit = unitOf(path);
      // A new member of a workspace brings the workspace this one before it has the workflow.
      const target = path === SECRET_SCAN ? readMergeTarget(dir, path) : undefined;
      if (target?.kind === "text" && scanVersion(target.text) !== -1) {
        return [{ rule, outcome: "write", path, text, target }];
      }
      const why = written.has(unit) ? null : keptBy(dir, unit, agents);
      if (why !== null) {
        kept.push(unit);
        const reason = why + besides(unit, agents, [...written]);
        return [{ rule, outcome: "keep", path: unit, reason }];
      }
      written.add(unit);
      return [{ rule, outcome: "write", path, text, target: { kind: "absent" } }];
    });
  };

  const own = renderWorkflowFiles(record, toolkitVersion);
  const files = fileEntries("create", own);
  let starters: PlanEntry[];
  try {
    starters = fileEntries("create-if-absent", renderWorkflowStarterFiles(record));
  } catch (err) {
    if (!(err instanceof NotPlainFileError)) throw err;
    const message = `${err.message}. Nothing was changed. Make the file smaller, then run this command again.`;
    return { kind: "refuse", exitCode: 3, message };
  }
  // What stands in the place of a guard can be a folder, or a link to nothing.
  const isThere = (path: string) =>
    files.some((entry) => entry.path === path && entry.outcome === "write") ||
    isFile(join(dir, path));
  const entries: PlanEntry[] = [
    ...files,
    ...starters,
    ...planMerges(dir, record, isThere).map(mergeEntry),
    { rule: "record", outcome: "write", path: MARKER_FILENAME },
  ];
  const newFolder = !existsSync(dir);
  const written = entries.flatMap(({ rule, outcome, path }): Written[] =>
    outcome === "write" ? [{ path, replaces: rule === "merge" || rule === "record" }] : [],
  );
  const ownPaths = own.map(({ relativePath }) => relativePath);
  // In a new folder nothing leads anywhere.
  const shared = newFolder
    ? new Map<string, string>()
    : sharedFolders(dir, ownPaths, new Set(written.map(({ path }) => path)));
  const refusal = refuseFolders(
    dir,
    written,
    shared,
    "choose agents that use only one of the two, for example with `--agents claude`",
  );
  if (refusal !== null) return refusal;
  return {
    kind: "plan",
    ...choices,
    newFolder,
    hasNotes: hasNotes(dir),
    entries,
  };
}

/** The toolkit's own files this plan writes, in the form `freshWorkflowRecord` takes. */
export function toolkitFiles(plan: WorkflowPlan): RenderedFile[] {
  return plan.entries.flatMap((entry) =>
    entry.rule === "create" && entry.outcome === "write"
      ? [{ relativePath: entry.path, content: entry.text }]
      : [],
  );
}

/**
 * The paths for the record's `kept`: where the toolkit would have a file of its own. A `HANDOFF.md`
 * or a merged file that is left as it is does not count, as `update` never refreshes one.
 */
export function recordedKeeps(plan: WorkflowPlan): string[] {
  return plan.entries
    .filter(({ rule, outcome }) => rule === "create" && outcome === "keep")
    .map(({ path }) => path);
}
