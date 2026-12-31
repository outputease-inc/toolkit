/**
 * Spec-kit in a project that `outputease workflow` set up (spec 016, data-model §7 and §8; FR-012,
 * FR-036 to FR-039; research D14, D15, L4, L10, L68).
 *
 * `specify init --force` writes over a skill of the user's that has one of its names. So it runs in a
 * temporary folder, with a copy of the project's `.specify/` where the toolkit put that there, and the
 * toolkit's changes and copies are made there too. What goes into the project is worked out before
 * anything does, so the caller can save it in the record first: files that no record names would be
 * the user's to every later run (L49). A download that fails leaves nothing.
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { MARKER_FILENAME } from "../marker/schema";
import { MOST_CONFIG_BYTES, readPlainFile, refusalOf } from "../plain-file";
import type { SpecKitResult } from "../schema/scaffold";
import { isSpecKitThere } from "../speckit/events";
import { ensureSpecKit, type SpecKitTools, specifyInitArgs } from "../speckit/install";
import {
  NUMBERING_RULES,
  numberingCoverageError,
  type OverlayStatus,
  verifyOverlay,
  WORKFLOW_OVERLAY_RULES,
} from "../speckit/overlay";
import { SPECKIT_REF, specKitInstallArgs } from "../speckit/pin";
import { createStagingDir } from "../update/stage";
import { agentLabel } from "./agents";
import { type WorkflowAgent, workflowAgentSchema } from "./allow-list";
import {
  copyForOthers,
  copyOf,
  needsCopies,
  SPEC_KIT_FOLDERS,
  specKitsListed,
  specKitsOwn,
} from "./bridge";
import { entryAt } from "./ignored";
import { NOT_AN_OBJECT, NOT_JSON } from "./merge/json-text";
import {
  isText,
  type MergeTarget,
  messageOf,
  NOT_TEXT,
  readMergeTarget,
  unwritten,
  writeMergeTarget,
} from "./merge/target";
import { blockedBy, keptBy, sharedFolders, unitOf } from "./plan";
import { inWords, printable } from "./printable";
import {
  normaliseAgents,
  saveWorkflowRecord,
  specKitAgent,
  type WorkflowEntry,
  type WorkflowMarker,
} from "./record";

type SpecKitRecord = WorkflowEntry["specKit"];

export const SPECIFY_FOLDER = ".specify";

/**
 * What the record says of spec-kit while the toolkit has not installed it: it is off, still to come, or
 * the project's own. A `.specify/` that is there is the project's own, because the toolkit's is in the
 * record before it is in the project (D15, L68).
 */
export function specKitToCome(dir: string, enabled: boolean): SpecKitRecord {
  const isOwn = enabled && isSpecKitThere(dir);
  return { enabled, installedBy: isOwn ? "existing" : null, primary: null, paths: [] };
}

/** Its files in each place, with a `*` for what only its release knows. */
export const SPEC_KIT_PLACES = {
  project: `${SPECIFY_FOLDER}/*`,
  claude: `${SPEC_KIT_FOLDERS.claude}speckit-*/SKILL.md`,
  codex: `${SPEC_KIT_FOLDERS.codex}speckit-*/SKILL.md`,
  opencode: `${SPEC_KIT_FOLDERS.opencode}speckit.*.md`,
} as const;

/** Whether a file, or a folder of one skill, is in this one of its places. */
export const isInPlace = (place: string, path: string): boolean =>
  path.startsWith(place.slice(0, place.indexOf("*")));

/** Where an install for `primary` puts files in a project of these agents. */
export function specKitPlaces(
  primary: WorkflowAgent,
  agents: readonly WorkflowAgent[],
): readonly string[] {
  const { project, codex, [primary]: own } = SPEC_KIT_PLACES;
  return [project, own, ...(needsCopies(primary, agents) ? [codex] : [])];
}

/** The agents that have spec-kit's skills once it is installed for `primary`: it, and those after it. */
export function specKitAgents(
  primary: WorkflowAgent,
  agents: readonly WorkflowAgent[],
): WorkflowAgent[] {
  const inOrder = normaliseAgents(agents);
  return inOrder.slice(inOrder.indexOf(primary));
}

/** What an install or a refresh does outside the project, for the user to know before it starts. */
export const SPEC_KIT_OUTSIDE = `Its release ${SPECKIT_REF} is downloaded from GitHub, and uv puts its \`specify\` command on this machine, in place of any other version. uv itself is installed first where it is missing. This can take a few minutes.`;
/** What a refresh does to the user's changes. Since 0.16.1 specify puts a preset's own texts back itself. */
export const SPEC_KIT_WRITES_AGAIN = `Its own skills or commands in your agents' folders, and its templates and scripts under ${SPECIFY_FOLDER}/, are written again. Changes made to them here are lost. An installed spec-kit preset is applied again. The constitution stays as it is.`;

/** What a run of spec-kit came to. Nothing is in the project yet. */
export type SpecKitStep =
  | {
      readonly kind: "failed";
      /** Why, in words that follow "because", without a full stop at the end. */
      readonly reason: string;
      /** What was said, and what to do before trying again, line by line. It can be empty. */
      readonly advice: readonly string[];
    }
  | {
      readonly kind: "ready";
      /** For the record, which has to be saved before `place` is called. */
      readonly specKit: SpecKitRecord;
      /** The files that `place` writes. */
      readonly files: readonly string[];
      /** The agents that have its skills then. */
      readonly agents: readonly WorkflowAgent[];
      /** What is the user's and stays as it is, and why, in path order. */
      readonly kept: readonly { readonly path: string; readonly reason: string }[];
      /** What did not work and stops nothing, a sentence or more for each. */
      readonly faults: readonly string[];
      /** What the record has from an older spec-kit, and this one does not make. It stays, and is the user's then. */
      readonly noLongerMade: readonly string[];
      /** Whether a preset's own text keeps a change of the toolkit's out (`PRESET_HAS_OWN`). No fault. */
      readonly hasPreset: boolean;
      /**
       * Writes the files, up to the first that cannot be written. Then `error` says why, as a sentence,
       * and `left` has that one and those after it. A later refresh finishes it, except where
       * `isTheirs`: a `.specify/` of the user's is there by now, and none of the files was written.
       */
      place(): {
        readonly error: string;
        readonly left: readonly string[];
        readonly isTheirs: boolean;
      } | null;
    };

interface File {
  readonly bytes: Buffer;
  /** Whether it is a script that can be run. Never so on Windows. */
  readonly runs: boolean;
}

interface Tree {
  readonly files: Map<string, File>;
  readonly links: string[];
}

export const TO_REFRESH = "run `outputease speckit refresh`";
/** For a folder where spec-kit has files, and the user has something else. */
const LEFT_OUT = `so nothing of spec-kit's was put there. Make it a folder of its own in this project, then ${TO_REFRESH}`;

const runsAt = (full: string) => (statSync(full).mode & 0o100) !== 0;

/**
 * The files of `.specify/` in `root`, and the links in it, of which none is followed. Throws for one of the
 * project's `SETTINGS` that is too large, or takes too much to parse, before anything is downloaded. What this run
 * made in its stage has no limit here: `keepSettings` holds it to those for the project's files.
 */
function specifyTree(root: string, whose: "project" | "stage"): Tree {
  const tree: Tree = { files: new Map(), links: [] };
  const visit = (path: string) => {
    const full = join(root, path);
    const entry = entryAt(full);
    if (entry?.isSymbolicLink()) tree.links.push(path);
    else if (entry?.isDirectory()) {
      for (const name of readdirSync(full).sort()) visit(`${path}/${name}`);
    } else if (entry?.isFile()) {
      const bytes =
        whose === "project" && path in SETTINGS
          ? readPlainFile(full, MOST_CONFIG_BYTES, "json")
          : readPlainFile(full, Number.POSITIVE_INFINITY);
      tree.files.set(path, { bytes, runs: runsAt(full) });
    }
  };
  visit(SPECIFY_FOLDER);
  return tree;
}

const isSame = (one: File | undefined, other: File) =>
  one?.runs === other.runs && one.bytes.equals(other.bytes);

/** Whether one of the project's `SETTINGS`, at `full`, says what it said when this run read it. */
function isStill(full: string, { bytes }: File): boolean {
  try {
    return readPlainFile(full, MOST_CONFIG_BYTES).equals(bytes);
  } catch {
    return false;
  }
}

/** What one of `SETTINGS` has to be. */
const settingsSchema = z.record(z.string(), z.unknown());
type Settings = z.infer<typeof settingsSchema>;

/**
 * `.specify/integration.json` as specify reads it (`integration_state.py`): what is not in its form counts for
 * nothing, and a name can have spaces around it.
 */
const integrationsSchema = z.object({
  installed_integrations: z.array(z.unknown()).catch([]),
  default_integration: z.unknown().optional(),
  integration: z.unknown().optional(),
  integration_settings: settingsSchema.catch({}),
});
const namesIn = (values: readonly unknown[]): string[] =>
  values.flatMap((value) => (typeof value === "string" ? value.trim() || [] : []));
/** The agents that it has spec-kit for. The default one is among them, and an older spec-kit wrote no other. */
function integrationsIn(settings: Settings): string[] {
  const { installed_integrations, default_integration, integration } =
    integrationsSchema.parse(settings);
  const [byDefault] = namesIn([default_integration, integration]);
  return namesIn([...installed_integrations, byDefault]);
}

/** What a settings file comes to: `fresh`, spec-kit's new one, with what stays of `theirs`. */
type Settle = (theirs: Settings, fresh: Settings) => Settings;
/**
 * The project's settings in `.specify/` that a run of `specify init` puts back to their defaults: how
 * specs are numbered, which spec-kit's own skill reads there, and the agents that the user added with
 * `specify integration install`, which specify could not bring up to date or take out afterwards.
 */
const SETTINGS: Readonly<Record<string, Settle>> = {
  [`${SPECIFY_FOLDER}/init-options.json`]: (theirs, fresh) => ({
    ...fresh,
    // The second is the older name of the first, and spec-kit goes by it where the first is not there.
    feature_numbering:
      theirs.feature_numbering ?? theirs.branch_numbering ?? fresh.feature_numbering,
  }),
  [`${SPECIFY_FOLDER}/integration.json`]: (theirs, fresh) => {
    const [had, now] = [theirs, fresh].map(
      (settings) => integrationsSchema.parse(settings).integration_settings,
    );
    return {
      ...fresh,
      installed_integrations: [...new Set([...integrationsIn(fresh), ...integrationsIn(theirs)])],
      integration_settings: { ...had, ...now },
    };
  },
};

/** Whether something that the project has set stays in this file, whatever a refresh writes there. */
export const keepsSettings = (path: string): boolean => path in SETTINGS;

/** The settings in `text`, or why there are none, as a clause that follows the file's name. */
function settingsIn(text: string): Settings | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return NOT_JSON;
  }
  return settingsSchema.safeParse(value).data ?? NOT_AN_OBJECT;
}

/** The text of a settings file, without the byte order mark that some editors put at the start. */
const textOf = (bytes: Buffer): string => bytes.toString("utf8").replace(/^\ufeff/, "");

/**
 * One of the project's `SETTINGS` as it goes into the stage: in a form that specify can read, since it ends at any
 * other, or null where there is none. `keepSettings` goes by the file itself, and says what is wrong with it.
 */
function readable(bytes: Buffer): string | null {
  const settings = isText(bytes) ? settingsIn(textOf(bytes)) : NOT_TEXT;
  if (typeof settings === "string") return null;
  // It ends at a higher number than its own, too.
  const { integration_state_schema: _form, ...rest } = settings;
  return JSON.stringify(rest);
}

/** Whether `theirs` is from a spec-kit after the one of `fresh`, by its number for the form of the file. */
function isNewer(theirs: Settings, fresh: Settings): boolean {
  const [had, now] = [theirs.integration_state_schema, fresh.integration_state_schema];
  return typeof had === "number" && typeof now === "number" && Number.isInteger(had) && had > now;
}

/**
 * Puts the project's own settings back into what specify wrote in `stage`. `before` has them. Returns what to say
 * of each file that has to stay as it is: one that specify cannot read, so that nobody knows what would be lost
 * with it, and one that the next refresh would refuse with both parts in it. An empty one has nothing to keep.
 */
function keepSettings(stage: string, before: Tree): Map<string, string> {
  const refused = new Map<string, string>();
  for (const [path, settle] of Object.entries(SETTINGS)) {
    const full = join(stage, path);
    const had = before.files.get(path)?.bytes;
    if (had === undefined || entryAt(full) === undefined) continue;
    const text = readFileSync(full, "utf8");
    const fresh = settingsIn(text);
    if (typeof fresh === "string") {
      throw new Error(`${path}, as spec-kit ${SPECKIT_REF} has it, cannot be used: ${fresh}`);
    }
    const refuse = (why: string, first: string) =>
      refused.set(path, `${path} stays as it was, because ${why}. ${first}, then ${TO_REFRESH}.`);
    if (!isText(had)) {
      refuse(NOT_TEXT, "Save it as UTF-8, or delete it to get spec-kit's own");
      continue;
    }
    // specify cannot read a file with a byte order mark, so what is written has none.
    const mine = textOf(had);
    if (mine.trim() === "") continue;
    const theirs = settingsIn(mine);
    if (typeof theirs === "string") {
      refuse(theirs, "Correct it, or delete it to get spec-kit's own");
      continue;
    }
    if (isNewer(theirs, fresh)) {
      const why = `it is from a newer spec-kit, and ${SPECKIT_REF} cannot read it`;
      refuse(why, `To go on with ${SPECKIT_REF}, delete it`);
      continue;
    }
    const settled = settle(theirs, fresh);
    // Another layout alone is no reason to write the project's file.
    if (isDeepStrictEqual(settled, theirs)) {
      writeFileSync(full, mine);
      continue;
    }
    const end = text.endsWith("\n") ? "\n" : "";
    const json = JSON.stringify(settled);
    const issue = refusalOf(`${json}${end}`, MOST_CONFIG_BYTES, "json");
    if (issue !== null) {
      const why = `with what spec-kit ${SPECKIT_REF} puts there ${issue}, and the next refresh could not read it`;
      refuse(why, "Make it smaller");
      continue;
    }
    // With a line for each value, a file within the limit can go over it. That is 24 MB at most, by its levels.
    const inLines = `${JSON.stringify(settled, null, 2)}${end}`;
    const hasRoom = Buffer.byteLength(inLines) <= MOST_CONFIG_BYTES;
    writeFileSync(full, hasRoom ? inLines : `${json}${end}`);
  }
  return refused;
}

/** The steps that can fail, in order, with what each says of itself. */
const STEPS = {
  uv: {
    who: "uv's installer",
    failed: "uv, the program that installs spec-kit, could not be installed",
    next: () => "If this goes on, install uv yourself first: https://docs.astral.sh/uv/",
  },
  install: {
    who: "uv",
    failed: `uv could not install spec-kit ${SPECKIT_REF}`,
    next: () => `To see all that uv says, run \`uv ${specKitInstallArgs().join(" ")}\`.`,
  },
  init: {
    who: "specify",
    failed: "spec-kit's own command, specify, did not work",
    next: (agent: WorkflowAgent) =>
      // Without `--force`, so that in a folder that is not empty it asks first.
      `To see all that specify says, run \`specify ${specifyInitArgs(agent)
        .filter((arg) => arg !== "--force")
        .join(" ")}\` in an empty folder.`,
  },
} as const;

/** More than the last lines tells the user nothing: uv starts with its progress, specify with a banner. */
const LAST_LINES = 5;
const LONGEST_LINE = 200;

/**
 * The failure of the step that `result` stopped at. An error there has a line about how the program
 * ended, and then what it wrote, under `stdout:` and `stderr:`. `stage` is the folder specify ran in,
 * which the user never sees, and `isRefresh` says whether files of the project were in it.
 */
function failure(
  result: SpecKitResult,
  agent: WorkflowAgent,
  stage: string,
  isRefresh: boolean,
): SpecKitStep {
  const { uvReady, installed, initialized, errors } = result;
  if (initialized) {
    // It worked, by its own word, and its list has no file that can be used.
    const reason = `specify ${SPECKIT_REF} did not say which files it made for ${agentLabel(agent)}`;
    return { kind: "failed", reason, advice: [STEPS.init.next(agent)] };
  }
  const { who, failed, next } = STEPS[!uvReady ? "uv" : !installed ? "install" : "init"];
  const said = (errors[0] ?? "").split(/\r?\n/);
  const ended = /\bexit=.* signal=/.test(said[0] ?? "") ? said.shift() : undefined;
  const words = said
    .map((line) => line.trim().replaceAll(`${stage}${sep}`, ""))
    // A line that still names that folder tells the user nothing: it is gone by now.
    .filter((line) => /[\p{L}\p{N}]/u.test(line) && !line.includes(basename(stage)))
    .filter((line) => line !== "stdout:" && line !== "stderr:")
    .slice(-LAST_LINES)
    .map(printable)
    .map((line) => (line.length > LONGEST_LINE ? `${line.slice(0, LONGEST_LINE)} ...` : line));
  const isLate = /\bsignal=SIG/.test(ended ?? "");
  return {
    kind: "failed",
    reason: isLate ? `${failed}, because it took too long and was stopped` : failed,
    advice: [
      ...(words.length === 0
        ? [`${who} said nothing about why.`]
        : [`The last that ${who} said:`, ...words.map((line) => `  ${line}`)]),
      // In an empty folder it would work, and show nothing of what stopped it here.
      isRefresh && installed
        ? "It ran on a copy of this project's `.specify/`, so what it names there can be yours. Move that out of `.specify/` before you try again."
        : next(agent),
    ],
  };
}

const NUMBERS =
  "It does not count the specs in archive/specs/, and a new spec can get the number of an archived one.";

/** What to say of a script of spec-kit's git extension that cannot take the toolkit's change. */
const editedScript = (file: string) =>
  `${file} is not as spec-kit ${SPECKIT_REF} has it, so the toolkit leaves it as it is. ${NUMBERS} To change that, put the original back with \`specify extension add git --force\`, then ${TO_REFRESH}.`;

/** The files of spec-kit's extensions. A run of specify leaves those as they are. */
const isOfExtension = (file: string) => file.startsWith(`${SPECIFY_FOLDER}/extensions/`);

/** What to say of each file that did not take the toolkit's change (`speckit/overlay.ts`). */
function overlayFaults({ overlay }: SpecKitResult): string[] {
  return overlay
    .filter(({ outcome }) => outcome === "anchorMissing" || outcome === "verifyFailed")
    .map(({ file }) =>
      isOfExtension(file)
        ? editedScript(file)
        : `${file}, as spec-kit ${SPECKIT_REF} wrote it, has no place for what the toolkit adds to it. ${NUMBERS}`,
    );
}
const hasPresetIn = (outcomes: readonly OverlayStatus[]) => outcomes.includes("preset");

/** Whether something of the user's keeps a file of spec-kit's out. A refresh leaves it out again. */
const isLeftOut = (
  dir: string,
  { agentTargets, specKit: { paths } }: Pick<WorkflowEntry, "agentTargets" | "specKit">,
  file: string,
): boolean =>
  blockedBy(dir, file)?.isTheirs === true ||
  keptBy(dir, unitOf(file, paths), agentTargets, paths) !== null;

/**
 * Looks whether the toolkit's changes to spec-kit are in the project: in `.specify/`, and in the skills
 * of the agents that have it. One of those that is there and not in the record is the user's, whatever
 * it says. One that is not there is missing, unless something of the user's keeps it out. Read-only.
 */
export function verifySpecKit(
  dir: string,
  workflow: Pick<WorkflowEntry, "agentTargets" | "specKit">,
): { readonly looked: string[]; readonly faults: string[]; readonly hasPreset: boolean } {
  const { agentTargets, specKit } = workflow;
  const { primary, paths } = specKit;
  const isShared = (file: string) => file.startsWith(`${SPECIFY_FOLDER}/`);
  const isThere = (file: string) => entryAt(join(dir, file)) !== undefined;
  const missing = (file: string) => `${file} is missing. To put it back, ${TO_REFRESH}.`;

  const rules = WORKFLOW_OVERLAY_RULES.filter(({ file }) => isShared(file) || paths.includes(file));
  const { results } = verifyOverlay(dir, rules);
  const faults = results
    .filter(({ status }) => status === "anchorMissing" || status === "verifyFailed")
    .map(({ file, status }) => {
      if (!isThere(file)) return missing(file);
      // With the text around it changed, a refresh cannot help: it does not write these again.
      return status === "anchorMissing" && isOfExtension(file)
        ? editedScript(file)
        : `${file} does not have what the toolkit adds to it. To put that in, ${TO_REFRESH}. What else was changed in that file here is then lost.`;
    });
  // By where each would be, and not by the record, which has none that an install stopped before.
  const places = primary === null ? [] : specKitPlaces(primary, agentTargets);
  for (const { file } of WORKFLOW_OVERLAY_RULES) {
    if (isShared(file) || !places.some((place) => isInPlace(place, file))) continue;
    if (!isThere(file) && !isLeftOut(dir, workflow, file)) faults.push(missing(file));
  }
  if (numberingCoverageError(results) !== null) {
    const scripts = NUMBERING_RULES.map(({ file }) => file).join(" nor ");
    faults.push(`Neither ${scripts} is there. To put it back, ${TO_REFRESH}.`);
  }
  return {
    looked: results.filter(({ status }) => status !== "skipped").map(({ file }) => file),
    faults,
    hasPreset: hasPresetIn(results.map(({ status }) => status)),
  };
}

/** A file to write, and what it goes in the place of. */
interface Placing {
  readonly path: string;
  readonly target: MergeTarget;
  readonly text: string;
  readonly runs: boolean;
}

/** What a run of specify, or the making of copies alone, left in the temporary folder `stage`. */
interface Made {
  readonly stage: string;
  /** The project's `.specify/`, as it was copied there. */
  readonly before: Tree;
  /** What each skill in the record said then. One that could not be read is not in here. */
  readonly skills: ReadonlyMap<string, string>;
  /** Spec-kit's files in the agents' folders, the copies included. */
  readonly paths: readonly string[];
  /** Those in the record that this run did not make again, and that it leaves as they are. */
  readonly stay: readonly string[];
  /** What to say of each file of `before` that has to stay as it is, as long as it is that file still. */
  readonly refused: ReadonlyMap<string, string>;
}

interface Judged {
  readonly placings: readonly Placing[];
  /** Spec-kit's files in the agents' folders, once `placings` are written. */
  readonly paths: string[];
  /** What is the user's, and why it stays as it is. */
  readonly kept: ReadonlyMap<string, string>;
  /** What to say of the files that were refused. */
  readonly faults: readonly string[];
  /** A folder that this run may not write to, and why, or null. */
  readonly closed: string | null;
}

/**
 * Works out what of spec-kit's goes into the project (FR-012, L68). In the agents' folders, what is not
 * there is written, what the record has is refreshed, and anything else is the user's. Under
 * `.specify/`, each file is written that this run changed. The project is only read.
 */
function judge(
  dir: string,
  { agentTargets: agents, specKit }: WorkflowEntry,
  primary: WorkflowAgent,
  made: Made,
): Judged {
  const placings: Placing[] = [];
  const paths: string[] = [...made.stay];
  const kept = new Map<string, string>();
  const faults: string[] = [];
  let closed: string | null = null;

  /**
   * Whether `file` goes to `path`, or is there already. Otherwise `kept` or `closed` has what is in the
   * way. `had` is what stood there before spec-kit was downloaded, which can take minutes.
   */
  const take = (path: string, file: File, had: string | undefined): boolean => {
    const blocked = blockedBy(dir, path, true);
    if (blocked !== null) {
      const { folder, why, isTheirs } = blocked;
      if (isTheirs) kept.set(folder, `it ${why}, ${LEFT_OUT}`);
      else closed ??= `${folder || "the project's own folder"} ${why}`;
      return false;
    }
    if (!isText(file.bytes)) throw new Error(`${path}, as spec-kit has it, is not a text file.`);
    const text = file.bytes.toString("utf8");
    const target = readMergeTarget(dir, path);
    // Also in a file that is read only.
    const now = target.kind === "absent" ? undefined : target.text;
    if (now === text && (!file.runs || runsAt(join(dir, path)))) return true;
    if (target.kind === "unusable") {
      kept.set(path, target.reason);
      return false;
    }
    if (now !== undefined && now !== had) {
      const reason = "it changed while this command ran, so it was left as it is";
      kept.set(path, `${reason}. Look at it, then ${TO_REFRESH}`);
      return false;
    }
    placings.push({ path, target, text, runs: file.runs });
    return true;
  };

  const { before } = made;
  for (const [path, file] of specifyTree(made.stage, "stage").files) {
    const had = before.files.get(path);
    if (isSame(had, file)) continue;
    const refused = made.refused.get(path);
    // One that the user put right in the meantime, or deleted, is taken as any other file is.
    if (refused !== undefined && had !== undefined && isStill(join(dir, path), had)) {
      faults.push(refused);
      continue;
    }
    const link = before.links.find((at) => path.startsWith(`${at}/`));
    if (link === undefined) take(path, file, had?.bytes.toString("utf8"));
    else kept.set(link, `it is a link, ${LEFT_OUT}`);
  }

  // Nothing of this run is there yet, so any other skill in Claude Code's folder is the user's, and
  // OpenCode, which reads that folder too, has the name from them (L69).
  const own = specKit.paths;
  const isPrimarys = (path: string) => path.startsWith(SPEC_KIT_FOLDERS[primary]);
  // Those of the agent it is installed for come first, because a copy can be the same file as one.
  const inOrder = [...made.paths.filter(isPrimarys), ...made.paths.filter((at) => !isPrimarys(at))];
  for (const path of inOrder) {
    // By a link, the two folders can be one. The copy would then go over spec-kit's own file (L65).
    const twin = paths.find((own) => own !== path && copyOf(own) === path);
    const shared =
      twin !== undefined
        ? sharedFolders(dir, [twin, path], new Set([twin]))
        : new Map<string, string>();
    if (shared.size > 0) {
      for (const [folder, why] of shared) {
        const now = "Only Claude Code's are there now";
        kept.set(folder, `it ${why}. ${now}. Make it a folder of its own, then ${TO_REFRESH}`);
        // Where the link is Claude Code's, the file is in this folder, and is spec-kit's when the link is
        // gone. Where it is this one, nothing of spec-kit's is left here then.
        if (!path.startsWith(folder)) paths.push(path);
      }
      continue;
    }
    // A link where the record has a skill's folder leads to something that is not in the record.
    const skill = unitOf(path);
    const isLink = entryAt(resolve(dir, skill))?.isSymbolicLink() === true;
    const unit = isLink ? skill : unitOf(path, own);
    const isRecorded = own.includes(path) && !isLink;
    const theirs = isRecorded ? null : keptBy(dir, unit, agents, own);
    if (theirs !== null) {
      kept.set(unit, theirs);
      continue;
    }
    const file = { bytes: readFileSync(join(made.stage, path)), runs: false };
    const isIn = take(path, file, made.skills.get(path));
    // One that has to stay as it is for now, such as a read-only one, is spec-kit's file still.
    const isStill = isRecorded && kept.has(path) && entryAt(join(dir, path))?.isFile() === true;
    if (isIn || isStill) paths.push(path);
  }
  return { placings, paths: paths.sort(), kept, faults, closed };
}

/**
 * The step for what `made` comes to in the project, up to the writing. `cameIn` says why nothing may be
 * written any more, or null, and is asked once more before the first file.
 */
function stepOf(
  dir: string,
  { workflow }: Pick<WorkflowMarker, "workflow">,
  primary: WorkflowAgent,
  made: Made,
  told: Pick<Extract<SpecKitStep, { kind: "ready" }>, "agents" | "faults" | "hasPreset">,
  cameIn: () => string | null = () => null,
): SpecKitStep {
  const { placings, paths, kept, faults, closed } = judge(dir, workflow, primary, made);
  if (closed !== null) {
    const advice = ["Make it one that you can write to."];
    return { kind: "failed", reason: closed, advice };
  }
  const files = placings.map(({ path }) => path);
  // A copy that no agent reads any more is not made either, but spec-kit still has the skill.
  const has = new Set([...made.paths, ...made.stay, ...made.paths.map(copyOf)]);
  const noLongerMade = workflow.specKit.paths.filter(
    (path) => !has.has(path) && entryAt(join(dir, path))?.isFile() === true,
  );
  return {
    kind: "ready",
    specKit: { ...workflow.specKit, enabled: true, installedBy: "toolkit", primary, paths },
    files,
    agents: told.agents,
    faults: [...told.faults, ...faults],
    noLongerMade: noLongerMade.sort(),
    hasPreset: told.hasPreset,
    kept: [...kept]
      .map(([path, reason]) => ({ path, reason }))
      .sort((one, other) => (one.path < other.path ? -1 : 1)),
    place: () => {
      const late = cameIn();
      if (late !== null) return { error: `${late}.`, left: files, isTheirs: true };
      for (const [at, { path, target, text, runs }] of placings.entries()) {
        try {
          writeMergeTarget(dir, path, target, text, runs);
        } catch (err) {
          return { error: unwritten(path, err), left: files.slice(at), isTheirs: false };
        }
      }
      return null;
    },
  };
}

/**
 * Installs spec-kit for a project, or refreshes what the toolkit installed, up to the writing. The
 * record says which, for which agent, and which files are the toolkit's: it must have spec-kit on, and
 * not as the project's own.
 *
 * It downloads the pinned release and puts its `specify` command on this machine. It throws only for a
 * fault of this machine's, such as a full disk. The temporary folder is gone by then, too.
 */
export async function prepareSpecKit(
  dir: string,
  { workflow }: Pick<WorkflowMarker, "workflow">,
  tools?: SpecKitTools,
): Promise<SpecKitStep> {
  const { agentTargets, specKit } = workflow;
  const primary = specKitAgent(workflow);
  if (primary === null) throw new Error("The record leaves spec-kit off, or to the project.");
  const isRefresh = specKit.installedBy === "toolkit";
  /** Why an install stops where a `.specify/` came in since: nothing may go beside the user's. */
  const cameIn = () =>
    !isRefresh && isSpecKitThere(dir)
      ? `${SPECIFY_FOLDER}/ came into the project while this command ran, so the spec-kit there is yours`
      : null;

  const stage = await createStagingDir();
  try {
    const before = isRefresh
      ? specifyTree(dir, "project")
      : { files: new Map<string, File>(), links: [] };
    const skills = new Map<string, string>();
    for (const path of specKit.paths) {
      const target = readMergeTarget(dir, path);
      if (target.kind === "text") skills.set(path, target.text);
    }
    for (const [path, { bytes, runs }] of before.files) {
      const text = keepsSettings(path) ? readable(bytes) : bytes;
      if (text === null) continue;
      const full = join(stage.path, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text, { mode: runs ? 0o755 : 0o644 });
    }
    const result = await ensureSpecKit(
      {
        targetDir: stage.path,
        integration: primary,
        mode: isRefresh ? "refresh" : "init",
        workflowAgents: agentTargets,
      },
      tools,
    );
    const { paths: made = [] } = result;
    if (made.length === 0) return failure(result, primary, realpathSync(stage.path), isRefresh);
    const theirs = cameIn();
    if (theirs !== null) return { kind: "failed", reason: theirs, advice: [] };

    const refused = keepSettings(stage.path, before);
    const run: Made = { stage: stage.path, before, skills, paths: made, stay: [], refused };
    const told = {
      agents: specKitAgents(primary, agentTargets),
      faults: overlayFaults(result),
      hasPreset: hasPresetIn(result.overlay.map(({ outcome }) => outcome)),
    };
    return stepOf(dir, { workflow }, primary, run, told, cameIn);
  } finally {
    // One that is left behind is no fault of the run.
    await stage.cleanup().catch(() => {});
  }
}

/**
 * The copies in a record that no agent in it reads, because it has Claude Code alone. The user has taken
 * the last other one out, as the setup says how (`removal.ts`), so they are theirs to delete or keep, and so
 * is what comes in their place.
 */
export const unreadCopies = ({ agentTargets, specKit: { paths } }: WorkflowEntry): string[] =>
  needsCopies("claude", agentTargets) ? [] : specKitsOwn(paths, "codex");

/** Claude Code's skills of spec-kit's in the record whose copies for the other agents are not in it. */
function withoutCopies({ agentTargets, specKit: { primary, paths } }: WorkflowEntry): string[] {
  if (primary === null || !needsCopies(primary, agentTargets)) return [];
  return specKitsOwn(paths, primary).filter((path) => !paths.includes(copyOf(path)));
}

/**
 * Where a run of the setup in a project that has the workflow puts files of spec-kit's: in all of its
 * places for an install that is to come, and in one for copies that are lacking.
 */
export function placesToCome(workflow: WorkflowEntry): readonly string[] {
  const primary = specKitAgent(workflow);
  if (primary === null) return [];
  if (workflow.specKit.installedBy === null) return specKitPlaces(primary, workflow.agentTargets);
  return withoutCopies(workflow).length > 0 ? [SPEC_KIT_PLACES.codex] : [];
}

/**
 * What spec-kit has for the agent it is installed for, by its own list, and the record does not: `missed`,
 * which an install that stopped did not get to, and `theirs`, for which the user has a skill of their own.
 */
function unrecorded(dir: string, workflow: WorkflowEntry) {
  const { primary, paths } = workflow.specKit;
  const all =
    primary === null ? [] : specKitsListed(dir, primary).filter((path) => !paths.includes(path));
  const [theirs, missed] = [true, false].map((is) =>
    all.filter((path) => isLeftOut(dir, workflow, path) === is),
  ) as [string[], string[]];
  return { theirs, missed };
}

/** The other way to the copies, and what it costs. */
const OR_REFRESH =
  "Put that right first. Or run `outputease speckit refresh`: it makes the copies too, but it writes spec-kit's own skills again, and changes made to them here are lost.";

/**
 * Makes the copies that an agent lacks which was added after spec-kit was installed for Claude Code, up
 * to the writing (FR-045). They are made from the skills as they are in the project, so nothing is
 * downloaded, and what the user changed in those is in the copies too. Null where none is lacking, or
 * spec-kit itself is gone.
 */
export async function prepareCopies(
  dir: string,
  { workflow }: Pick<WorkflowMarker, "workflow">,
): Promise<SpecKitStep | null> {
  const { agentTargets, specKit } = workflow;
  const { primary, paths } = specKit;
  const all = withoutCopies(workflow);
  const lacking = all.flatMap((path) => {
    const target = readMergeTarget(dir, path);
    if (target.kind === "absent") return [];
    const { text = null } = target;
    return [{ path, text, why: target.kind === "unusable" ? target.reason : "" }];
  });
  if (primary === null || lacking.length === 0 || !isSpecKitThere(dir)) return null;
  const fail = (reason: string): SpecKitStep => ({ kind: "failed", reason, advice: [OR_REFRESH] });
  try {
    const stage = await createStagingDir();
    try {
      const copies: string[] = [];
      for (const { path, text, why } of lacking) {
        // Of one that is only read only, there is a text.
        if (text === null) return fail(`${path} could not be copied, because ${why}`);
        const full = join(stage.path, path);
        mkdirSync(dirname(full), { recursive: true });
        // git can have checked it out with CRLF, and the toolkit writes no line ending but LF.
        writeFileSync(full, text.replaceAll("\r\n", "\n"));
        try {
          copies.push(copyForOthers(stage.path, path));
        } catch {
          return fail(
            `${path} could not be copied, because it does not start with the part between two lines of \`---\` that every skill has`,
          );
        }
      }
      const before: Tree = { files: new Map(), links: [] };
      const [skills, refused] = [new Map<string, string>(), new Map<string, string>()];
      const made = { stage: stage.path, before, skills, paths: copies, stay: paths, refused };
      const agents = normaliseAgents(agentTargets).filter((agent) => agent !== primary);
      const { theirs, missed } = unrecorded(dir, workflow);
      const gone = all.length - lacking.length + missed.length;
      const [it, them] = gone === 1 ? ["it is", "it"] : ["they are", "them"];
      const names = new Intl.ListFormat("en").format(agents.map(agentLabel));
      const faults = [
        ...(gone === 0
          ? []
          : [
              `There is no copy of ${inWords(gone)} of its skills, because ${it} not in this project. To put ${them} back, ${TO_REFRESH}.`,
            ]),
        ...theirs
          .filter((path) => entryAt(join(dir, copyOf(path))) === undefined)
          .map(
            (path) =>
              `${unitOf(path)} is yours, so there is no copy of it. To have spec-kit's for ${names}, ${TO_REFRESH}.`,
          ),
      ];
      return stepOf(dir, { workflow }, primary, made, { agents, faults, hasPreset: false });
    } finally {
      await stage.cleanup().catch(() => {});
    }
  } catch (err) {
    return fail(`its skills could not be copied (${messageOf(err)})`);
  }
}

const texts = z.array(z.string()).readonly();
/** Those that have its skills then. */
const agentList = z.array(workflowAgentSchema).readonly();
/** An install where the toolkit had none, a refresh of its own, or copies for an agent that lacks them. */
const how = z.enum(["installed", "refreshed", "copied"]);
type How = z.infer<typeof how>;

/** How it stands with spec-kit, for the plan and the summary (contracts/cli-workflow.md §5). */
export const specKitStatusSchema = z.discriminatedUnion("kind", [
  /** It is the project's own, and is left alone (D15). */
  z.object({ kind: z.literal("existing") }),
  /** The setup has not come to it yet, or a dry run would. `places` is where its files go. */
  z.object({ kind: z.literal("planned"), how, agents: agentList, places: texts }),
  /** The toolkit did nothing about it. */
  z.object({
    kind: z.literal("left"),
    isThere: z.boolean(),
    /** On a dry run, whether a run would ask what to do. */
    asks: z.boolean(),
    /** How many of the files that the record names are not there. Absent where all are. */
    missing: z.number().optional(),
  }),
  z.object({
    kind: z.literal("done"),
    how,
    agents: agentList,
    /** What this run wrote of it. */
    files: texts,
    /** What is the user's and stays as it is, and why, in words that follow the path. */
    kept: z.array(z.object({ path: z.string(), reason: z.string() })).readonly(),
    /** What did not work, a sentence or more for each. */
    faults: texts,
    /** What it does not make any more, and that is still there. Absent where there is none. */
    noLongerMade: texts.optional(),
    /** Whether a preset's own text keeps a change of the toolkit's out. Absent where none does. */
    hasPreset: z.literal(true).optional(),
  }),
  /** Nothing in the project changed. `reason` follows "because", and `advice` can be empty. */
  z.object({ kind: z.literal("failed"), how, reason: z.string(), advice: texts }),
  /**
   * `files` are there, and others are not. The record has the install, so a refresh finishes it. Only
   * where these were `copied` alone does another run of the setup do that, and it writes over nothing.
   */
  z.object({ kind: z.literal("stopped"), how: z.literal("copied").optional(), files: texts }),
]);
export type SpecKitStatus = Readonly<z.infer<typeof specKitStatusSchema>>;

/**
 * Whether a part of spec-kit is not there, or as it was before, because of something of the user's in
 * `.specify/` or in the place of an agent's folder. A skill of theirs with the name of one of spec-kit's
 * does not count: to that agent it is the skill of that name.
 */
export const isPartLeft = ({ kept }: Extract<SpecKitStatus, { kind: "done" }>): boolean => {
  const { project: _specify, ...skills } = SPEC_KIT_PLACES;
  return kept.some(({ path }) => !Object.values(skills).some((place) => isInPlace(place, path)));
};

/** Whether something did not work, and the user has to do something about it. */
export const isSpecKitFault = (status: SpecKitStatus | null | undefined): boolean =>
  status?.kind === "failed" ||
  status?.kind === "stopped" ||
  (status?.kind === "done" && status.faults.length > 0);

/**
 * How many of spec-kit's files are not in the project, in the folders of its agents. A run that was
 * stopped while it placed them leaves that, and so does a user who deletes one, so nothing puts them back
 * unasked.
 */
export function missingFiles(dir: string, workflow: WorkflowEntry): number {
  const { agentTargets, specKit } = workflow;
  const places = specKit.primary === null ? [] : specKitPlaces(specKit.primary, agentTargets);
  return [...specKit.paths, ...unrecorded(dir, workflow).missed].filter(
    (path) =>
      places.some((place) => isInPlace(place, path)) && entryAt(join(dir, path)) === undefined,
  ).length;
}

/** `prepareSpecKit`, or what a test has in its place, so that nothing is downloaded. */
export type PrepareSpecKit = (dir: string, record: WorkflowMarker) => Promise<SpecKitStep>;

export interface SpecKitRun {
  /** Null when the run stopped before anything was in the project. `error` says why. */
  readonly status: SpecKitStatus | null;
  /** A fault that the run cannot go on after, as a sentence. A download that failed is none (L10). */
  readonly error: string | null;
  /** What the record says now, on disk too. */
  readonly record: WorkflowMarker;
}

/**
 * Runs spec-kit for the project, saves the record, and puts the files in the project, in that order:
 * stopped in between, the project has files that the record names, and none that nobody owns (L68).
 *
 * `wanted` is the record with spec-kit on, and `onDisk` the one that this run read or saved last.
 */
export async function runSpecKit(
  dir: string,
  wanted: WorkflowMarker,
  onDisk: WorkflowMarker,
  prepare: PrepareSpecKit = prepareSpecKit,
  how: How = wanted.workflow.specKit.installedBy === "toolkit" ? "refreshed" : "installed",
): Promise<SpecKitRun> {
  const stop = (error: string) => ({ status: null, error, record: onDisk });
  let step: SpecKitStep;
  try {
    step = await prepare(dir, wanted);
  } catch (err) {
    return stop(`spec-kit could not be set up (${messageOf(err)}).`);
  }
  if (step.kind === "failed") {
    const { reason, advice } = step;
    return { status: { kind: "failed", how, reason, advice }, error: null, record: onDisk };
  }

  const { specKit, files, agents, kept, faults, noLongerMade, hasPreset } = step;
  const record = { ...wanted, workflow: { ...wanted.workflow, specKit } };
  try {
    await saveWorkflowRecord(dir, record, onDisk);
  } catch (err) {
    return stop(unwritten(MARKER_FILENAME, err));
  }
  const fault = step.place();
  if (fault !== null) {
    const { error, left, isTheirs } = fault;
    const placed = files.filter((path) => !left.includes(path));
    const saveInstead = (next: WorkflowMarker) =>
      saveWorkflowRecord(dir, next, record).then(
        () => next,
        () => null,
      );
    if (isTheirs) {
      // By the record it had before, a `.specify/` that is there is the user's (L68). By this one, the
      // next refresh would write over it.
      const undone = await saveInstead({ ...onDisk, toolkitVersion: record.toolkitVersion });
      const reason = error.replace(/\.$/, "");
      if (undone !== null) {
        return { status: { kind: "failed", how, reason, advice: [] }, error: null, record: undone };
      }
    }
    // What is not there leaves the record again. A refresh writes over what the record has, and what the
    // user puts in its place until then is theirs.
    const had = wanted.workflow.specKit.paths;
    const isIn = (path: string) => had.includes(path) || !left.includes(path);
    const paths = specKit.paths.filter(isIn);
    const next = { ...record, workflow: { ...record.workflow, specKit: { ...specKit, paths } } };
    const saved = (await saveInstead(next)) ?? record;
    const isCopied = how === "copied" ? { how } : {};
    return { status: { kind: "stopped", ...isCopied, files: placed }, error, record: saved };
  }
  const more = {
    ...(noLongerMade.length > 0 ? { noLongerMade } : {}),
    ...(hasPreset ? { hasPreset } : {}),
  };
  return {
    status: { kind: "done", how, agents, files, kept, faults, ...more },
    error: null,
    record,
  };
}

/**
 * The agents of a project that spec-kit has no skills for, each with the command that adds them (L4).
 * It stays with the agent it was installed for, so one that is added later and comes before that one
 * gets none: only Claude Code's are copied for others.
 */
export function withoutSpecKit({
  agentTargets,
  specKit: { primary },
}: Pick<WorkflowEntry, "agentTargets" | "specKit">): {
  readonly agent: WorkflowAgent;
  /** Where that agent's would be. */
  readonly path: string;
  readonly reason: string;
  readonly add: string;
}[] {
  if (primary === null) return [];
  const agents = normaliseAgents(agentTargets);
  return agents.slice(0, agents.indexOf(primary)).map((agent) => ({
    agent,
    path: SPEC_KIT_FOLDERS[agent],
    reason: `spec-kit was installed for ${agentLabel(primary)} and stays with it, so ${agentLabel(agent)} has none of its skills`,
    add: `specify integration install ${agent}`,
  }));
}
