/**
 * The plan a user agrees to, and the summary of what was done (contracts/cli-workflow.md §5 and
 * §6; FR-008, FR-016, FR-027, SC-009, L52).
 *
 * Both are printed from the one `WorkflowPlan`, by the same code, so they cannot tell two stories.
 * Every count is counted here. What `outputease update` tells of a workflow project is here too,
 * because it has the same words (contracts/update-workflow.md §8), and so is what a run of the setup
 * tells in a project that has the workflow already: it is an update that also adds something.
 */
import { HOOK_REQUIREMENTS } from "../facts";
import { MARKER_FILENAME } from "../marker/schema";
import { noLongerMadeLines } from "../speckit/left-behind";
import { PRESET_HAS_OWN } from "../speckit/overlay";
import type { WorkflowUpdate } from "../update/types";
import type { WorkflowUpdateRun } from "../update/workflow";
import { agentLabel } from "./agents";
import { isGuard, type WorkflowAgent, workflowAgentSchema } from "./allow-list";
import {
  COMMIT_CHECK,
  COMMIT_CHECK_SETUP,
  type CommitCheck,
  type CommitCheckAhead,
  type CommitCheckNotRun,
} from "./commit-check";
import type { IgnoreRule, InnerRepository, LeftOut } from "./ignored";
import { CODEX_HOOKS } from "./merge/codex-hooks";
import { CLAUDE_SETTINGS } from "./merge/settings";
import type { ByHand } from "./merge/target";
import type { PlanEntry, WorkflowPlan } from "./plan";
import { asLines, inWords, printable } from "./printable";
import { specKitAgent } from "./record";
import type { NotRemoved } from "./removal";
import { RENAMED_ENTRIES } from "./render";
import {
  isInPlace,
  isPartLeft,
  keepsSettings,
  SPEC_KIT_OUTSIDE,
  SPEC_KIT_PLACES,
  type SpecKitStatus,
  specKitAgents,
  specKitPlaces,
  TO_REFRESH,
  withoutSpecKit,
} from "./speckit";
import { superpowersInstall } from "./superpowers";

/** `will`: before asking. `would`: on a dry run. `done`: afterwards. */
type Tense = "will" | "would" | "done";

/** A run that failed part way. */
export interface StoppedRun {
  /** Why, as one line for the user. */
  readonly error: string;
  /** Every path written before that, the record's included when it was saved. */
  readonly written: ReadonlySet<string>;
  /** The steps after the files that did not finish, each in a few words. */
  readonly unfinished: readonly string[];
}

/** What git makes of a plan: `CommitCheckAhead` before it is carried out, `CommitCheck` after. */
export interface GitFacts<Check extends CommitCheckAhead> {
  /** What a commit leaves out of the paths the run writes. */
  readonly leftOut: LeftOut;
  /** Null when the run stopped before it. */
  readonly commitCheck: Check | null;
}

/** What is known only once a run is over. */
export interface RunFacts extends GitFacts<CommitCheck> {
  /** Null where spec-kit is off, or the run stopped before any of it was in the project. */
  readonly specKit: SpecKitStatus | null;
}

/** The files the setup never writes, whatever is there (FR-006). */
const NEVER_WRITTEN = [
  "CLAUDE.md",
  "AGENTS.md",
  "GEMINI.md",
  "opencode.json",
  "opencode.jsonc",
  "package manifests",
];

/**
 * By the section an entry's id starts with (data-model §4). One the toolkit retires keeps its words,
 * as it keeps its place in `MergeSections`: an update still tells what it took out.
 */
interface SectionWords {
  /** What one of its entries is called. */
  readonly entry: string;
  /** What is so while a file lacks these of them. `sections` are those that it lacks some of. */
  readonly without: (values: readonly string[], sections: readonly string[]) => string;
}
const GUARDS = "hooks.PreToolUse";
const SECTION_WORDS: Readonly<Record<string, SectionWords>> = {
  "permissions.ask": {
    entry: "ask rule",
    without: ([first = ""]) =>
      first.replace(/^(\w+)\((.+)\)$/, (_rule, tool, pattern: string) => {
        // A ` *` at the end stands for nothing too, but not where the pattern has another `*`.
        const command = pattern.replace(/^([^*]+) \*$/, "$1");
        return `\`${command}\` can run without asking you first${tool === "PowerShell" ? " in PowerShell" : ""}`;
      }),
  },
  "permissions.deny": {
    entry: "deny rule",
    without: (rules, sections) => {
      // Each rule is for files of one name, and the others can still be there.
      const [first = ""] = rules;
      const what = rules.includes("Read(.env)")
        ? "`.env` files"
        : `\`${first.replace(/^\w+\((.+)\)$/, "$1")}\``;
      // The guards stop that as well, while they are there.
      return sections.includes(GUARDS)
        ? `your agent can read ${what}`
        : `only the guards keep your agent from ${what}`;
    },
  },
  [GUARDS]: {
    entry: "hook command",
    without: ([first = "", ...more]) =>
      more.length > 0
        ? "the guards do not run"
        : `the guard \`${first.replace(/^.*\/|"$/g, "")}\` does not run`,
  },
  "hooks.SessionStart": {
    entry: "hook command",
    without: () => "Codex does not load the workflow rules",
  },
  instructions: {
    entry: "instruction path",
    without: () => "OpenCode does not load the workflow rules",
  },
  // Not always for a push: where the user's own rules stop those, only the others are lacking.
  "permission.bash": {
    entry: "ask rule",
    without: ([first]) => `\`${first}\` can run without asking you first`,
  },
  approvals_reviewer: {
    entry: "setting",
    without: () => "an AI model can approve a push for you",
  },
  line: { entry: "line", without: () => "files meant for your copy alone can be committed" },
};

const sectionOf = (id: string) => id.slice(0, id.indexOf("="));
const valueIn = (id: string) => id.slice(id.indexOf("=") + 1);

function wordsFor(id: string): SectionWords {
  const words = SECTION_WORDS[sectionOf(id)];
  if (words === undefined) throw new Error(`The summary has no words for ${sectionOf(id)}.`);
  return words;
}

export const list = (items: readonly string[]) => new Intl.ListFormat("en").format(items);

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** `text`, wide enough for the notes beside the headings to line up. */
const heading = (text: string, note: string) => `${text.padEnd(35)} ${note}`;

/** Two columns, indented. A row with nothing in its second has no spaces at its end. */
function columns(rows: readonly (readonly [string, string])[], indent = "  "): string[] {
  const width = Math.max(...rows.map(([first]) => first.length));
  return rows.map(([first, second]) =>
    second === "" ? `${indent}${first}` : `${indent}${first.padEnd(width)}   ${second}`,
  );
}

/** `2 ask rules, 1 deny rule`, from the ids of a file's entries. */
function entryCounts(ids: readonly string[]): string {
  const names = ids.map((id) => wordsFor(id).entry);
  return [...new Set(names)]
    .map((name) => count(names.filter((other) => other === name).length, name))
    .join(", ");
}

/** The entry with this id, in words: `the deny rule` and the rule. */
const nameOf = (id: string) => `the ${wordsFor(id).entry} \`${valueIn(id)}\``;

/** What does not work while a file lacks the entries with these ids, once for each section. */
function effectOf(ids: readonly string[]): string {
  const sections = ids.map(sectionOf);
  const firsts = ids.filter((id, at) => sections.indexOf(sectionOf(id)) === at);
  return list(
    firsts.map((first) => {
      const same = ids.filter((id) => sectionOf(id) === sectionOf(first));
      return wordsFor(first).without(same.map(valueIn), sections);
    }),
  );
}

/** How a skipped file is told. Its name is said again under the text to add, which is long. */
interface SkipWords {
  readonly add: string;
  /** What comes before the words on what does not work. */
  readonly lacking: (path: string) => string;
  /** What follows those, for the ids of the lines. */
  readonly older?: (ids: readonly string[]) => string[];
}
const AT_SETUP: SkipWords = {
  add: "add",
  lacking: (path) => `Until you add these lines to ${path}`,
};
/** An update says it each time, also once the user has added them to a file nobody can read here. */
const AT_UPDATE: SkipWords = {
  add: "add what it does not have yet",
  lacking: (path) => `While ${path} lacks these lines`,
  // Both would run, and nobody can tell here whether an older one is in the file.
  older: (ids) =>
    Object.values(RENAMED_ENTRIES).some((id) => ids.includes(id))
      ? [
          'If one of these guards is in it as an older line, `node "$CLAUDE_PROJECT_DIR/...`, put the new one in its place.',
        ]
      : [],
};

/** A heading, its verb for `Will ...` and `Would ...`, and its note. */
interface Titled {
  readonly done: string;
  readonly verb: string;
  readonly note: string;
}
const CREATED: Titled = {
  done: "Created",
  verb: "create",
  note: "toolkit-owned; `outputease update` refreshes them",
};
const STARTED: Titled = {
  done: "Created because absent",
  verb: "create because absent",
  note: "yours from now on",
};
const MERGED: Titled = {
  done: "Merged",
  verb: "merge",
  note: `your entries kept; the toolkit's entries listed in ${MARKER_FILENAME}`,
};
const KEPT: Titled = { done: "Kept", verb: "keep", note: "already there, not overwritten" };
const UNRECORDED = "not recorded yet";
const THE_RECORD = "the record of this setup";

/** A heading and the entries under it. */
interface Group extends Titled {
  /** Its note after a run that could not save the record, where the usual one would not be so. */
  readonly unrecorded?: string;
  readonly holds: (entry: PlanEntry) => boolean;
  /** Its paths share one line, with nothing beside them. */
  readonly oneLine?: true;
}

/** Each entry is held by one, but for a file that is skipped (`skippedLines`). */
const GROUPS: readonly Group[] = [
  {
    ...CREATED,
    unrecorded: UNRECORDED,
    holds: ({ rule, outcome }) => outcome === "write" && (rule === "create" || rule === "record"),
  },
  {
    ...STARTED,
    holds: ({ rule, outcome }) => outcome === "write" && rule === "create-if-absent",
    oneLine: true,
  },
  {
    ...MERGED,
    unrecorded: "your entries kept; the toolkit's entries not recorded yet",
    holds: ({ rule, outcome }) => outcome === "write" && rule === "merge",
  },
  { ...KEPT, holds: ({ outcome }) => outcome === "keep" },
];

/** What is said beside an entry's path. Empty where the heading says it all. */
function tell(entry: PlanEntry): string {
  if (entry.rule === "record") return THE_RECORD;
  if (entry.outcome === "keep") return entry.reason;
  if (entry.rule !== "merge" || entry.outcome === "skip") return "";
  const gained = entryCounts(entry.added);
  return entry.target.kind === "absent" ? `a new file with ${gained}` : `+ ${gained}`;
}

/** A path, what is said beside it, and the lines under it. */
interface PathRow {
  readonly path: string;
  readonly told: string;
  readonly under?: readonly string[];
}

const pathLines = (rows: readonly PathRow[]): string[] =>
  columns(rows.map(({ path, told }) => [path, told] as const)).flatMap((line, at) => [
    line,
    ...(rows[at]?.under ?? []).map((text) => `    ${text}`),
  ]);

/** `Created`, `Will create` or `Would create`. */
function say(tense: Tense, done: string, verb: string): string {
  if (tense === "done") return done;
  return `${tense === "will" ? "Will" : "Would"} ${verb}`;
}

const titleOf = (tense: Tense, { done, verb }: Titled) => say(tense, done, verb);

/** A heading with its number, and what is under it, or nothing at all. */
const section = (title: string, note: string, rows: readonly PathRow[]): string[] =>
  rows.length === 0 ? [] : [heading(`${title} (${rows.length})`, note), ...pathLines(rows)];

const bare = (paths: readonly string[]) => paths.map((path) => ({ path, told: "" }));

/** What an entry leaves to the user: a file that is skipped, and the asks that OpenCode's lacks. */
function leftToUser(entry: PlanEntry): ByHand[] {
  if (entry.rule !== "merge") return [];
  return [...(entry.outcome === "skip" ? [entry] : []), ...(entry.byHand ?? [])];
}

/**
 * What is left to the user, under a heading of its own: each file, why, and what to add to it. `others`
 * are what is left to them besides files.
 */
function skippedLines(
  tense: Tense,
  files: readonly ByHand[],
  words: SkipWords,
  others: readonly PathRow[] = [],
): string[] {
  const rows = files.map(({ path, reason, add, missing }): PathRow => {
    if (add === "") return { path, told: reason };
    const under = add.split("\n");
    // Nothing is wrong without them, for as long as the user's own setting stays. It is in them too, and
    // put in as they are they would bring it back.
    const later = "if you change that, change it in these lines too and add:";
    if (missing.length === 0) return { path, told: `${reason}; ${later}`, under };
    const effect = `${words.lacking(path)}, ${effectOf(missing)}.`;
    const older = words.older?.(missing) ?? [];
    // With an older Claude Code the user would put in a guard that does not run, for one that does.
    const isGuarded = path === CLAUDE_SETTINGS && missing.some((id) => sectionOf(id) === GUARDS);
    const needs = isGuarded ? [GUARDS_NEED] : [];
    return {
      path,
      told: `${reason}; ${words.add}:`,
      under: [...under, effect, ...older, ...needs],
    };
  });
  const isLacking = others.length > 0 || files.some(({ missing }) => missing.length > 0);
  return section(
    say(tense, "Skipped", "skip"),
    isLacking ? "add these yourself" : "left as they are",
    [...rows, ...others],
  );
}

/** Spec-kit as a plan has it: the project's own, or to be installed for these agents. */
function specKitAhead({ agents, specKit }: WorkflowPlan): SpecKitStatus | null {
  const { enabled, primary } = specKit;
  if (!enabled) return null;
  return primary === null
    ? { kind: "existing" }
    : {
        kind: "planned",
        how: "installed",
        agents: specKitAgents(primary, agents),
        places: specKitPlaces(primary, agents),
      };
}

/** The folder, the agents and spec-kit: what is planned, or after a run what is so. */
function firstLine(
  { dir, agents, specKit: { enabled, primary } }: Pick<WorkflowPlan, "dir" | "agents" | "specKit">,
  isThere: boolean,
): string {
  const specKit = primary === null ? "on" : `on (primary: ${agentLabel(primary)})`;
  return [
    `Workflow only: ${dir}`,
    `agents: ${agents.map(agentLabel).join(", ")}`,
    `spec-kit: ${!enabled ? "off" : isThere ? specKit : "on, but not installed yet"}`,
  ].join("   ");
}

const TO_INSTALL = "run `outputease speckit init`";
const RUN_AGAIN = "by running this command again";

/** How many of these files are in each of spec-kit's places. */
const inPlaces = (files: readonly string[]): string[] =>
  columns(
    Object.values(SPEC_KIT_PLACES).flatMap((place) => {
      const size = files.filter((path) => isInPlace(place, path)).length;
      return size === 0 ? [] : [[place, count(size, "file")] as const];
    }),
  );

/**
 * What a refresh wrote, by name: at the same release, that is what was changed here. Spec-kit's own
 * list has the time in it, so it is new each time, and nothing of the user's is in it.
 */
const refreshedLines = (files: readonly string[]): string[] => [
  ...files.map((path) => `  ${path}`),
  ...(files.every((path) => path.endsWith(".manifest.json"))
    ? []
    : [
        "  If one of these was changed here before, that change is gone. `git diff` shows it, where it was committed.",
      ]),
  ...(files.some(keepsSettings)
    ? [
        "  But how specs are numbered stays as you set it, and so do the agents that you added to spec-kit.",
      ]
    : []),
];

/** Whether a first setup has spec-kit in the project, or will. */
const isInstalled = (status: SpecKitStatus | null) => status !== null && status.kind !== "failed";

/** How it stands with spec-kit, or how it will, and what the user can do. */
function specKitLines(status: SpecKitStatus | null, tense: Tense): string[] {
  if (status === null) return [];
  const say = (note: string, under: readonly string[] = []) => [
    heading("Spec-kit", note),
    ...under,
  ];
  const forAgents = (agents: readonly WorkflowAgent[]) => `for ${list(agents.map(agentLabel))}`;
  switch (status.kind) {
    case "existing":
      return say("the project's own, left alone");
    case "planned": {
      const { how, agents, places } = status;
      const writes = `  It writes ${list(places)}. A file of yours that has one of these names is kept.`;
      return how === "copied"
        ? say(`${tense} copy its skills ${forAgents(agents)}`, [writes])
        : say(`${tense} install ${forAgents(agents)}`, [writes, `  ${SPEC_KIT_OUTSIDE}`]);
    }
    case "left": {
      const { isThere, asks, missing = 0 } = status;
      if (asks)
        return say(`a run asks whether to ${isThere ? "bring it up to date" : "install it"}`);
      if (!isThere) return say(`not installed; to install it, ${TO_INSTALL}`);
      const [are, them] = missing === 1 ? ["is", "it"] : ["are", "them"];
      const way =
        missing === 0
          ? `; to bring it up to date, ${TO_REFRESH}`
          : `, but ${inWords(missing)} of its files ${are} not here; to put ${them} back, ${TO_REFRESH}`;
      return say(`${tense === "done" ? "" : `${tense} be `}left as it is${way}`);
    }
    case "done": {
      const { how, agents, files, faults, noLongerMade = [], hasPreset } = status;
      if (how === "copied") {
        const were = tense === "done" ? "was" : `${tense} be`;
        const note =
          files.length > 0
            ? `its skills were copied ${forAgents(agents)}`
            : `none of its skills ${were} copied ${forAgents(agents)}, because of what is under ${titleOf(tense, KEPT)}`;
        return say(note, [...inPlaces(files), ...faults.map((fault) => `  ${fault}`)]);
      }
      const [what, written] =
        how === "installed"
          ? [how, inPlaces(files)]
          : ["brought up to date", refreshedLines(files)];
      const rest = isPartLeft(status) ? ", but for what is under Kept" : "";
      return say(`${what} ${forAgents(agents)}${rest}`, [
        ...written,
        ...faults.map((fault) => `  ${fault}`),
        ...(hasPreset ? [`  ${PRESET_HAS_OWN}`] : []),
        ...(noLongerMade.length > 0
          ? noLongerMadeLines(noLongerMade).map((line) => `  ${line}`)
          : []),
      ]);
    }
    case "failed": {
      const { how, reason, advice } = status;
      const again = {
        installed: "with `outputease speckit init`",
        refreshed: "with `outputease speckit refresh`",
        copied: RUN_AGAIN,
      }[how];
      const so =
        how === "installed"
          ? "Nothing of spec-kit was put in this project."
          : "The spec-kit in this project is as it was.";
      return say(
        `failed: ${reason}, retry ${again}`,
        [...advice, so].map((line) => `  ${line}`),
      );
    }
    case "stopped": {
      // A refresh would make the copies too, and write over what the user changed in the skills.
      const [lacks, finish] =
        status.how === "copied"
          ? ["some of its skills are not copied yet", "run this command again"]
          : ["some of its files are not there or not up to date", TO_REFRESH];
      return say(`stopped part way, so ${lacks}`, [
        ...inPlaces(status.files),
        `  Once what stopped it is put right, ${finish} to finish it.`,
      ]);
    }
  }
}

/** What an install or a refresh of spec-kit left as it is, because it is the user's. */
const keptOfSpecKit = (status: SpecKitStatus | null | undefined): PathRow[] =>
  status?.kind === "done" ? status.kept.map(({ path, reason }) => ({ path, told: reason })) : [];
const USE_SPEC_KITS = `    To use spec-kit's instead, rename or delete yours, then ${TO_REFRESH}.`;

/** Paths that share a line, by name, or by number where that would be the lists above again. */
const covered = (paths: readonly string[]) =>
  paths.length > 3 ? count(paths.length, "file") : paths.join(", ");

/** The files that git ignores, by the rule that does, and what to do to share them: `then` last. */
function ruleLines(ignored: readonly IgnoreRule[], note: string, ...then: string[]): string[] {
  if (ignored.length === 0) return [];
  const paths = ignored.flatMap((rule) => rule.paths);
  const covers = columns(
    ignored.map((rule) => [rule.pattern, covered(rule.paths)]),
    "",
  );
  // The setup itself ignores that file, and a rule changed for the folder must not undo it.
  const stays = paths.some((path) => path.startsWith(".claude/"))
    ? " .claude/settings.local.json should stay ignored."
    : "";
  const own = ignored.filter(({ outside }) => outside);
  const backIn = own.map(({ pattern }) => `\`!${pattern}\``);
  return [
    heading(`Ignored by git (${paths.length})`, note),
    ...columns(ignored.map(({ file, line }, i) => [`${file}:${line}`, covers[i] ?? ""])),
    `  To share the workflow, change ${ignored.length === 1 ? "that rule" : "those rules"}.${stays}`,
    ...(own[0] === undefined
      ? []
      : [
          `  ${own[0].file} is outside this project, and can apply to other repositories too. To leave it as it is, add ${list(backIn)} to this project's .gitignore instead.`,
        ]),
    ...then,
  ];
}

/** What an inner repository is, and how its files get into a clone, by its kind. */
const INNER_ADVICE: Readonly<Record<InnerRepository["kind"], string>> = {
  submodule:
    "This is a git submodule. Commit and push the files there first, then commit the submodule's new version here.",
  repository:
    "This is a git repository of its own. Commit the files there. A clone of this project will not have them.",
};

/** Which files belong to a repository inside the project's, by that repository. */
function innerLines(inner: readonly InnerRepository[], tense: Tense): string[] {
  if (inner.length === 0) return [];
  const size = inner.flatMap(({ paths }) => paths).length;
  return [
    heading(
      `In another repository (${size})`,
      `a commit here ${tense === "would" ? "would" : "will"} not take these`,
    ),
    ...inner.flatMap(({ folder, kind, paths }) => [
      `  ${folder}   ${covered(paths)}`,
      `    ${INNER_ADVICE[kind]}`,
    ]),
  ];
}

/**
 * What a clone is like that git gives Claude Code's settings and not a guard that they start. An update in
 * that clone takes the hook out, but nobody there knows to run one.
 */
const LOCKED_CLONE = `  In a clone that has ${CLAUDE_SETTINGS} and not the guards that it starts, Claude Code refuses every read, edit and shell command.`;

/** Whether a first setup makes such a clone. An update knows what the settings say (`unsharedGuards`). */
function locksClones(leftOut: LeftOut): boolean {
  if (leftOut.kind !== "known") return false;
  const paths = [...leftOut.rules, ...leftOut.inner].flatMap((left) => left.paths);
  const lacksGuard = paths.some((path) => path.startsWith(".claude/hooks/") && isGuard(path));
  return lacksGuard && !paths.includes(CLAUDE_SETTINGS);
}

/** What git leaves out of the project's commits. Before there is a repository, nobody can say. */
export function leftOutLines(
  leftOut: LeftOut,
  tense: Tense,
  isLocked = locksClones(leftOut),
): string[] {
  switch (leftOut.kind) {
    case "no-repository":
      return [];
    case "unknown":
      return [
        heading("Ignored by git", "git could not tell"),
        "  Once the setup is done, run `git status --ignored`. A clone will not have the new files that it lists as ignored.",
      ];
    case "known":
      return [
        ...ruleLines(
          leftOut.rules,
          `a clone ${tense === "would" ? "would" : "will"} not have these`,
        ),
        ...innerLines(leftOut.inner, tense),
        ...(isLocked ? [LOCKED_CLONE] : []),
      ];
  }
}

/** Whether the project had something at `path` already, which is not the toolkit's then. */
const keeps = ({ entries }: WorkflowPlan, path: string) =>
  entries.some((entry) => entry.path === path && entry.outcome === "keep");

/** The user agrees to this with the plan, and their next commit has to pass. */
const messageForm = (done: boolean) =>
  `From ${done ? "now" : "then"} on git refuses a commit in this clone unless its message has the form \`type: what changed\`, for example \`chore: add the workflow\`.`;

/** How the toolkit's file comes back once the user's is gone, by where the record has its path. */
const outOf = (list: string) =>
  `take ${list} in ${MARKER_FILENAME}, then run \`outputease update\`.`;
const OUT_OF_KEPT = outOf("its path out of the `kept` list");
const NOT_HERE = "not here, so this guard does not run";
/** For a guard that is gone and that a hook of the user's still starts, or one that no run can take out. */
const STILL_STARTED = `not here, but ${CLAUDE_SETTINGS} still starts it, so Claude Code refuses every call that it checks`;
const PERHAPS_STARTED = `not here. If ${CLAUDE_SETTINGS} still starts it, Claude Code refuses every call that it checks`;
const TO_STOP_THAT = `Take its hook out of ${CLAUDE_SETTINGS}, or bring its file back.`;

type OwnCheck = NonNullable<WorkflowUpdate["ownCheck"]>;
const OWN_CHECK: Readonly<Record<OwnCheck, { readonly is: string; readonly back: string }>> = {
  kept: { is: "a file of yours that is kept", back: OUT_OF_KEPT },
  edited: {
    is: "which has been changed in this project",
    back: outOf("its entry out of `files`"),
  },
};

/** Said where the hook runs a file that is not the toolkit's. */
const ownCheckLines = (own: OwnCheck, recorded: boolean) => [
  `The commit check is ${COMMIT_CHECK}, ${OWN_CHECK[own].is}. The toolkit's rules apply only if that file checks them.`,
  recorded
    ? `To use the toolkit's check, rename or delete that file, ${OWN_CHECK[own].back}`
    : "To use the toolkit's check, rename or delete that file before you run this setup.",
];

/**
 * What of the toolkit's does not work here, and how it comes back: entries that a file of the user's lacks,
 * guards that were deleted, and guards that the record keeps out. For all that a run can tell, the user
 * wants it so. The record has nothing of it yet before a setup, or after one that stopped early.
 */
function notInUseLines(
  {
    lacking,
    missingGuards,
    keptGuards,
    stillStarted,
  }: Pick<WorkflowUpdate, "lacking" | "missingGuards" | "keptGuards" | "stillStarted">,
  isRecorded = true,
): string[] {
  /** A guard that is gone, with the way back in `under`. */
  const goneRow = (path: string, under: readonly string[]): PathRow => {
    const started = stillStarted.find((guard) => guard.path === path);
    if (started === undefined) return { path, told: NOT_HERE, under };
    const told = started.isSure ? STILL_STARTED : PERHAPS_STARTED;
    return { path, told, under: [TO_STOP_THAT, ...under] };
  };
  const rows: PathRow[] = [
    ...lacking.map(({ path, missing, all }) => {
      const [them, these] = missing.length === 1 ? ["it", "this"] : ["them", "these"];
      // Not the whole entry where the file has some of it: those would count as the user's from then on.
      const out = all ? "its entry out of `merged`" : `${these} out of its list under \`merged\``;
      return {
        path,
        told: `lacks ${entryCounts(missing)}: ${effectOf(missing)}`,
        under: [
          ...(all ? [] : missing.map((id) => `  ${JSON.stringify(id)}`)),
          `To have ${them} again, ${outOf(out)}`,
        ],
      };
    }),
    ...missingGuards.map((path) =>
      goneRow(path, [`To have it again, ${outOf("its entry out of `files`")}`]),
    ),
    ...keptGuards.map(({ path, entries, isThere }) => {
      const out = `${list(entries.map((entry) => `\`${entry}\``))} out of the \`kept\` list`;
      const back = isRecorded
        ? `${isThere ? "rename or delete yours, " : ""}${outOf(out)}`
        : "rename or delete yours before you run this setup.";
      const under = entries.length === 0 ? [] : [`To have the toolkit's, ${back}`];
      const told =
        "a file of yours is kept in its place, so this guard of the toolkit's does not run";
      return isThere ? { path, told, under } : goneRow(path, under);
    }),
  ];
  // An update can ask about a guard that was deleted, and then an answer puts it back.
  return section("Not in use here", "the toolkit's, and no run puts it back by itself", rows);
}

/** What the words on the commit check depend on, besides how it went. */
interface CheckContext {
  readonly tense: Tense;
  /** What the check that the hook runs is, where it is not the toolkit's. */
  readonly ownCheck: OwnCheck | undefined;
  /** Whether the record has that file already. */
  readonly recorded: boolean;
  /** How to try again after it failed, in words that follow "retry". */
  readonly retry: string;
}

/** Whether commits are checked in this clone, and if not, what the user can do. */
function commitCheckLines(
  check: CommitCheckAhead | CommitCheckNotRun | null,
  { tense, ownCheck, recorded, retry }: CheckContext,
): string[] {
  if (check === null) return [];
  const done = tense === "done";
  // A commitlint of the project's own is what checks the messages there, not that file (L63), and
  // of a check that was not run nobody can tell.
  const own =
    check.kind === "not-run" || (check.kind === "skip" && check.ownCommitlint !== null)
      ? undefined
      : ownCheck;
  const say = (note: string, advice: readonly string[] = []) => [
    heading("Commit check", note),
    ...[...(own ? ownCheckLines(own, recorded) : []), ...advice].map((line) => `  ${line}`),
  ];
  const whose = own ? ", with a check of your own" : "";
  const form = own ? [] : [messageForm(done)];
  switch (check.kind) {
    case "install":
      return say(`${done ? "installed" : `${tense} install`}${whose}`, form);
    case "current":
      return say(`already installed${whose}`, check.advice);
    case "after-git-init":
      return say(
        `${tense} install after git init, unless other commit hooks or a commitlint setup are found`,
        form,
      );
    case "skip":
      return say(`${done ? "skipped" : `${tense} skip`}: ${check.reason}`, check.advice);
    case "fail":
      return done
        ? say(`failed: ${check.reason}, retry ${retry}`, check.advice)
        : say(`${tense} fail: ${check.reason}`, check.advice);
    case "not-run": {
      // Without its setup script alone, a check that is set up already still runs (L66).
      const [was, would] = check.reason.startsWith(COMMIT_CHECK_SETUP)
        ? ["its setup was not run", `its setup ${tense} not be run`]
        : ["not run", `${tense} not run`];
      return say(`${done ? was : would}: ${check.reason}`, check.advice);
    }
  }
}

/** That the run starts with `git init`, where it does. */
function gitLines(gitInit: boolean, tense: Tense): string[] {
  const created = tense === "done" ? "created" : `${tense} be created`;
  return gitInit ? [heading("Git repository", `${created} here, with \`git init\``)] : [];
}

/** Everything the run touches, each under its heading, and what git makes of it. */
function body(
  plan: WorkflowPlan,
  tense: Tense,
  git: GitFacts<CommitCheckAhead>,
  specKit: SpecKitStatus | null,
  recorded = true,
): string[] {
  const created = tense === "done" ? "created" : `${tense} be created`;
  const keptGuards = plan.entries
    .filter(({ path, outcome }) => outcome === "keep" && isGuard(path))
    .map(({ path }) => ({ path, entries: [path], isThere: true }));
  const groups = GROUPS.flatMap(({ done, verb, note, unrecorded, holds, oneLine }) => {
    const specKits = done === KEPT.done ? keptOfSpecKit(specKit) : [];
    const rows: PathRow[] = [
      ...plan.entries.filter(holds).map((entry) => ({ path: entry.path, told: tell(entry) })),
      ...specKits,
    ];
    if (rows.length === 0) return [];
    const lines = oneLine ? [`  ${rows.map(({ path }) => path).join("  ")}`] : pathLines(rows);
    const beside = recorded ? note : (unrecorded ?? note);
    return [
      heading(`${say(tense, done, verb)} (${rows.length})`, beside),
      ...lines,
      ...(specKits.length > 0 ? [USE_SPEC_KITS] : []),
    ];
  });
  return [
    ...(plan.newFolder ? [heading("Folder", created)] : []),
    ...gitLines(plan.gitInit, tense),
    ...groups,
    ...skippedLines(tense, plan.entries.flatMap(leftToUser), AT_SETUP),
    ...notInUseLines(
      { lacking: [], missingGuards: [], keptGuards, stillStarted: [] },
      tense === "done" && recorded,
    ),
    ...leftOutLines(git.leftOut, tense),
    heading(say(tense, "Not written", "not write"), "by design; these are yours"),
    `  ${NEVER_WRITTEN.join(", ")}`,
    ...specKitLines(specKit, tense),
    ...commitCheckLines(git.commitCheck, {
      tense,
      ownCheck: keeps(plan, COMMIT_CHECK) ? "kept" : undefined,
      recorded: tense === "done",
      // A script the project came with is not one to send the user to (L58).
      retry: keeps(plan, COMMIT_CHECK_SETUP) ? RUN_AGAIN : `with \`node ${COMMIT_CHECK_SETUP}\``,
    }),
  ];
}

/** How a pull request's messages are checked: by the project's own commitlint where it has one. */
function ciLines(ownCommitlint: boolean, checkShared: boolean): string[] {
  if (!ownCommitlint && !checkShared) return [];
  const [command, needs] = ownCommitlint
    ? ["npx --no -- commitlint", " and the project's packages installed"]
    : [`node ${COMMIT_CHECK}`, ""];
  return [
    `  CI (optional): ${command} --from <base-sha> --to <head-sha>`,
    `    It checks each commit of a pull request, from its base commit to its head commit. The job needs the full git history${needs}`,
  ];
}

/** What to run in a clone that has /first-run (`firstRun`), or can set up the check, or both. */
function freshClones(firstRun: boolean, setsUpCheck: boolean, codex: boolean): string[] {
  if (firstRun) {
    const run = `  Fresh clones: run /first-run once${codex ? " ($first-run in Codex)" : ""}`;
    return setsUpCheck
      ? [`${run}. Your agent then sets up the commit check, which git does not copy`]
      : [run];
  }
  return setsUpCheck
    ? [
        `  Fresh clones: run \`node ${COMMIT_CHECK_SETUP}\` once, to set up the commit check, which git does not copy`,
      ]
    : [];
}

/**
 * Codex starts no hook that the user has not trusted, and no trusted one that has changed
 * (contracts/rules-text.md §5). Nothing in the project shows that the guards are off.
 */
const TRUST_CODEX =
  "Codex asks you to trust this project and each of its hooks. Until you do, Codex runs no guard and does not load the rules";
const TRUST_CHANGED =
  "Codex does not run a new or changed hook until you trust it. Start Codex here and accept it when it asks.";

const SUPERPOWERS =
  "  superpowers (optional): a plugin that adds skills for planning, debugging, and testing";
const superpowersLines = (agents: readonly WorkflowAgent[]): string[] => [
  SUPERPOWERS,
  ...columns(
    agents.map((agent) => [agentLabel(agent), superpowersInstall(agent)] as const),
    "    ",
  ),
];

/** To commit `what`. Only where git has said so, every clone then has `it`. */
const commitLine = (what: string, leftOut: LeftOut, it: string) => {
  const takesAll = leftOut.kind === "known" && leftOut.rules.length + leftOut.inner.length === 0;
  return `  Commit ${what}${takesAll ? `, so that every clone has ${it}` : ""}, then start a new agent session`;
};

/** What a setup leaves in the project, as far as a clone of it is concerned. */
interface ForClones extends Pick<WorkflowPlan, "agents" | "hasNotes"> {
  readonly entries: readonly Pick<PlanEntry, "path" | "outcome">[];
}

/** What is so in every clone: how its commits are checked, what to run there, and where its notes go. */
function clonesLines(
  { agents, hasNotes, entries }: ForClones,
  leftOut: LeftOut,
  check: CommitCheckAhead | CommitCheckNotRun | null,
): string[] {
  const known = leftOut.kind === "known" ? [...leftOut.rules, ...leftOut.inner] : null;
  const lacking = new Set(known?.flatMap(({ paths }) => paths));
  /** Whether each clone gets the toolkit's own files there. A kept one is the user's. */
  const shared = (where: (path: string) => boolean) =>
    entries
      .filter(({ path }) => where(path))
      .every(({ outcome, path }) => outcome === "write" && !lacking.has(path));
  // Before there is a repository nobody can tell whose check it will be, so nothing is said of it.
  const checkShared = check?.kind !== "after-git-init" && shared((path) => path === COMMIT_CHECK);
  const skipped = check?.kind === "skip" ? check : null;
  // After a skip nothing is promised. Most of what is found is in the project's files, so in a clone
  // too. A hook in this clone's own git folder is not, and there the check does start in a clone.
  const setsUpCheck =
    skipped === null && checkShared && shared((path) => path === COMMIT_CHECK_SETUP);
  const all = workflowAgentSchema.options.map(agentLabel).join(", ");
  return [
    ...ciLines(typeof skipped?.ownCommitlint === "string", checkShared),
    ...freshClones(
      shared((path) => path.includes("/skills/first-run/")),
      setsUpCheck,
      agents.includes("codex"),
    ),
    ...(hasNotes
      ? []
      : [`  Your own notes can go in an AGENTS.md, which all three agents read (${all})`]),
  ];
}

/** What is left to the user, once the setup is done. */
function next(plan: WorkflowPlan, git: GitFacts<CommitCheckAhead>): string[] {
  const { agents, entries } = plan;
  return [
    ...(entries.some(({ outcome }) => outcome === "write")
      ? [commitLine("the new files", git.leftOut, "the workflow")]
      : []),
    // As for a change: where the file has the toolkit's hooks.
    ...(entries.some(({ path, outcome }) => path === CODEX_HOOKS && outcome !== "skip")
      ? [`  ${TRUST_CODEX}`]
      : []),
    ...superpowersLines(agents),
    ...clonesLines(plan, git.leftOut, git.commitCheck),
  ];
}

/** What the run is about to do, for the user to agree to, or on a dry run what it would do. */
export function renderPlan(
  plan: WorkflowPlan,
  tense: "will" | "would",
  git: GitFacts<CommitCheckAhead>,
): string {
  const specKit = specKitAhead(plan);
  return asLines([
    firstLine(plan, isInstalled(specKit)),
    "",
    ...body(plan, tense, git, specKit),
    "",
    "Next, once this is done",
    ...next(plan, git),
  ]);
}

/**
 * What to do after a run that stopped. Without a record, the next run would find the toolkit's
 * files and entries, take them for the user's, and never refresh them: they go first. A file that
 * was the user's from the start can stay.
 */
function afterStopping({ entries }: WorkflowPlan, { written }: StoppedRun): string {
  const wrote = (rule: PlanEntry["rule"]) =>
    entries.some((entry) => entry.rule === rule && written.has(entry.path));
  const orphans = [...(wrote("create") ? ["Created"] : []), ...(wrote("merge") ? ["Merged"] : [])];
  if (written.has(MARKER_FILENAME) || orphans.length === 0) {
    return "run this command again to finish";
  }
  return `undo what is listed under ${orphans.join(" and ")}, or the next run takes it for yours. Then run this command again`;
}

/** What the run did. `stopped` when it failed after the user had agreed to the plan. */
export function renderSummary(plan: WorkflowPlan, facts: RunFacts, stopped?: StoppedRun): string {
  const { specKit } = facts;
  if (stopped === undefined) {
    return asLines([
      firstLine(plan, isInstalled(specKit)),
      "",
      ...body(plan, "done", facts, specKit),
      "",
      "Next",
      ...next(plan, facts),
    ]);
  }
  const { error, written, unfinished } = stopped;
  const reached = ({ outcome, path }: PlanEntry) => outcome !== "write" || written.has(path);
  const missing = plan.entries.filter((entry) => !reached(entry)).map(({ path }) => path);
  const left = [...missing, ...unfinished];
  const done = { ...plan, entries: plan.entries.filter(reached) };
  return asLines([
    firstLine(plan, isInstalled(specKit)),
    "",
    `Stopped: ${error}`,
    ...(written.size === 0 ? ["None of the workflow's files were written."] : []),
    "",
    ...body(done, "done", facts, specKit, written.has(MARKER_FILENAME)),
    heading(`Not reached (${left.length})`, afterStopping(plan, stopped)),
    ...left.map((what) => `  ${what}`),
  ]);
}

/** What an update tells, where the folder may be no repository yet. */
type UpdateAhead = Omit<WorkflowUpdate, "commitCheck"> & {
  readonly commitCheck?: CommitCheckAhead | CommitCheckNotRun;
};

/** `+ 2 ask rules; taken out: 1 deny rule`: what an update did to a merged file, or would do. */
function mergeChanges({ added, removed, refreshed }: WorkflowUpdate["merged"][number]): string {
  return [
    ...(added.length > 0 ? [`+ ${entryCounts(added)}`] : []),
    ...(removed.length > 0 ? [`taken out: ${entryCounts(removed)}`] : []),
    ...(refreshed.length > 0 ? [`brought up to date: ${entryCounts(refreshed)}`] : []),
  ].join("; ");
}

/** For new hooks, which others get with the project too. `claudeVersionWarning` looks at this machine alone. */
export const GUARDS_NEED = `The guards need Node.js, and Claude Code ${HOOK_REQUIREMENTS.claudeCodeBlocks} or later to refuse a call when they cannot start. Before ${HOOK_REQUIREMENTS.claudeCode} they do not run at all.`;

/**
 * The skills whose work another one does now: what to type for it, and which skills have to be of this
 * version before the old one can go. A project keeps the old one, which still works.
 */
const RENAMED_SKILLS: Readonly<Record<string, { now: string; needs: readonly string[] }>> = {
  continue: { now: "quickstart", needs: ["quickstart"] },
  recover: { now: "quickstart after a crash", needs: ["quickstart"] },
  // An older /commit has a wip mode without the secret scan. An older /session-end reads /checkpoint's file.
  checkpoint: { now: "commit wip", needs: ["commit", "session-end"] },
};

/** Whether a skill is among them, also as the command file that OpenCode or Gemini CLI starts it from. */
const hasSkill = (paths: readonly string[], skill: string): boolean => {
  const ends = [`/skills/${skill}/SKILL.md`, `/commands/${skill}.md`, `/commands/${skill}.toml`];
  return paths.some((path) => ends.some((end) => path.endsWith(end)));
};

/** What an update knows of the files that the toolkit had and has no more. */
interface RetiredFiles {
  readonly retired: readonly string[];
  /** Those of them that the user changed, where a deletion would lose that. */
  readonly retiredEdits?: readonly string[];
  /** The files that the toolkit has another version of, and that this update left as they are. */
  readonly heldBack?: readonly string[];
}

/** The rules of a workflow project, which name its skills: the text, and Claude Code's copy of it. */
const WORKFLOW_RULES = /(?:^|\/)(?:workflow-rules|rules\/outputease-workflow)\.md$/;

/**
 * Where an old name can still be in a workflow project. An update brings the new one with the rules, but
 * not where it left them as they are.
 */
export const ownInWorkflow = (heldBack: readonly string[] = []): string[] => [
  ...heldBack.filter((path) => WORKFLOW_RULES.test(path)),
  "HANDOFF.md",
  "in a CLAUDE.md or AGENTS.md of yours",
];

/** The list of those files, in any project. An old name can also be in `own`, which no update changes. */
export function retiredLines(
  { retired, retiredEdits: edits = [], heldBack = [] }: RetiredFiles,
  own: readonly string[],
): string[] {
  const renamed = Object.entries(RENAMED_SKILLS).filter(([old]) => hasSkill(retired, old));
  return [
    ...section(
      "No longer in the toolkit",
      "yours from now on; delete what you do not need",
      bare(retired.map((path) => (edits.includes(path) ? `${path} (edited here)` : path))),
    ),
    ...renamed.map(([old, { now, needs }]) => {
      const older = needs.filter((skill) => hasSkill(heldBack, skill));
      if (older.length === 0) return `    /${old} is now /${now}.`;
      const [are, ones] = older.length === 1 ? ["it is", "one"] : ["they are", "ones"];
      return `    /${old} is now /${now} in the toolkit, but not here yet: this update left your ${list(older.map((skill) => `/${skill}`))} as ${are}. Take the newer ${ones} before you delete /${old}.`;
    }),
    ...(renamed.length > 0
      ? [`    Look for the old name in ${list(own)} too: an update does not change your own files.`]
      : []),
  ];
}

/**
 * Whether a run takes hooks out of Claude Code's settings because git keeps their files out of this clone. Git
 * has the settings and the record, so a commit of those is for the copies that have the files too.
 */
function takesOutForThisClone({
  merged,
  ignored,
}: Pick<WorkflowUpdate, "merged" | "ignored">): boolean {
  const away = ignored.flatMap(({ paths }) => paths);
  return merged.some(
    ({ path, removed }) =>
      path === CLAUDE_SETTINGS &&
      removed.some((id) => away.some((file) => id.endsWith(`/${file}`))),
  );
}
const NOT_TO_COMMIT = `Commit neither this file nor ${MARKER_FILENAME} from here: that would turn these guards off in the copies that have their files.`;

/** What a run of the setup tells under an update's headings besides. */
interface AddedLines {
  /** Whether it says further down that Codex's hooks have to be trusted. */
  readonly tellsTrust: boolean;
  /** What git leaves out, as lines, where a command asked it again after its run. Null for the update's own. */
  readonly leftOut: readonly string[] | null;
  /** What is left to the user besides files. */
  readonly byHand: readonly PathRow[];
}
const NOTHING_ADDED: AddedLines = { tellsTrust: false, leftOut: null, byHand: [] };

/**
 * What `outputease update` tells of a workflow project besides its counts, as headings with what is
 * under each. Nothing to tell is no line at all.
 */
export function workflowUpdateLines(
  update: UpdateAhead,
  tense: Tense,
  { tellsTrust, leftOut, byHand }: AddedLines = NOTHING_ADDED,
): string[] {
  const { merged, ignored, specKit, commitCheck, ownCheck, newlyKept } = update;
  const { missingGuards, keptGuards, stillStarted, unsharedGuards, hooksChanged } = update;
  const gone = [...missingGuards, ...keptGuards.flatMap((g) => (g.isThere ? [] : [g.path]))];
  /** Why an entry was taken out, where it is not that the toolkit has it no more. */
  const whyOut = (id: string) =>
    gone.some((path) => id.endsWith(`/${path}`)) ? ", because its file is not here" : "";
  const isIgnored = (path: string) => ignored.some(({ paths }) => paths.includes(path));
  const changed = merged.flatMap((file): PathRow[] => {
    const { path, added, removed, refreshed } = file;
    const told = file.skipped === undefined ? mergeChanges(file) : "";
    const hasNewHook = path === CODEX_HOOKS && added.length + refreshed.length > 0 && !tellsTrust;
    const under = [
      ...removed.map((id) => `Taken out: ${nameOf(id)}${whyOut(id)}`),
      ...(takesOutForThisClone({ merged: [file], ignored }) ? [NOT_TO_COMMIT] : []),
      ...(hasNewHook ? [TRUST_CHANGED] : []),
      ...(path === CLAUDE_SETTINGS && hooksChanged ? [GUARDS_NEED] : []),
    ];
    return told === "" ? [] : [{ path, told, under }];
  });
  const skipped = merged.flatMap(({ path, skipped: why }) =>
    why === undefined ? [] : [{ ...why, path }],
  );
  const kept = newlyKept.map(({ path, reason }) => ({ path, told: reason }));
  const specKits = keptOfSpecKit(specKit);
  const lines = [
    // Also true of a run that could not save the record, where the setup's note would not be.
    ...section(titleOf(tense, MERGED), "only the toolkit's entries; yours are kept", changed),
    ...(kept.length + specKits.length > 0
      ? [heading(`${titleOf(tense, KEPT)} (${kept.length + specKits.length})`, KEPT.note)]
      : []),
    ...pathLines(kept),
    // On a dry run they are in no list yet.
    ...(kept.length > 0 && tense === "done"
      ? [`    To use the toolkit's instead, rename or delete yours, ${OUT_OF_KEPT}`]
      : []),
    ...pathLines(specKits),
    ...(specKits.length > 0 ? [USE_SPEC_KITS] : []),
    ...skippedLines(tense, skipped, AT_UPDATE, byHand),
    // What git ignores is told as that alone, but for one that stops calls here.
    ...notInUseLines({
      ...update,
      missingGuards: missingGuards.filter(
        (path) => !isIgnored(path) || stillStarted.some((guard) => guard.path === path),
      ),
    }),
    ...(leftOut ??
      leftOutLines(
        { kind: "known", ...update.leftOut },
        tense,
        unsharedGuards.rules.length + unsharedGuards.inner.length > 0,
      )),
    ...ruleLines(
      ignored,
      `missing here, and ${tense === "done" ? "not" : `${tense} not be`} put back`,
      "  Then commit the files from a copy of the project that has them. A clone does not get a file that git ignores.",
    ),
    ...retiredLines(update, ownInWorkflow(update.heldBack)),
    ...specKitLines(specKit ?? null, tense),
    ...commitCheckLines(commitCheck ?? null, {
      tense,
      ownCheck,
      // It is in the record before an update, on a dry run too.
      recorded: true,
      // It runs the toolkit's own copy of the script. The project's can be somebody else's (L58).
      retry: RUN_AGAIN,
    }),
  ];
  return lines.map(printable);
}

/** What a run of the setup made of a project that has the workflow, or on a look ahead would. */
export interface Change {
  readonly dir: string;
  /** Whether the run starts with `git init`. */
  readonly gitInit: boolean;
  /** The agents that it adds. */
  readonly added: readonly WorkflowAgent[];
  readonly run: Extract<WorkflowUpdateRun, { kind: "done" }>;
  /** Whether nothing changed (`isIdle`). */
  readonly isIdle: boolean;
  /** For a look ahead: whether the run asks about each file that both sides changed. */
  readonly asks: boolean;
  /** What a commit leaves out of the paths that it writes. */
  readonly leftOut: LeftOut;
  /**
   * For the first run that is done in this clone: what a commit leaves out of all the toolkit's own files,
   * and whether the project has notes of its own. Null for any other, where a clone is what it was.
   */
  readonly clones: { readonly leftOut: LeftOut; readonly hasNotes: boolean } | null;
  /** Whether the user still wants spec-kit, where the project has it. */
  readonly wantsSpecKit: boolean;
  /** Null when nothing was asked for that no run does. */
  readonly notRemoved: NotRemoved | null;
}

/** Nobody wants back what they leave out. That has a list of its own, but for a run that stopped. */
const isWanted =
  ({ run, notRemoved }: Change) =>
  ({ path }: { readonly path: string }): boolean =>
    run.fault !== null || !notRemoved?.only.includes(path);

/** The toolkit's own files, and those that are the user's from now on. */
function fileLines(change: Change, tense: Tense): string[] {
  const { run, asks } = change;
  const { created, refreshed, started, bothChanged, unsafe, edited, gone, record } = run.changes;
  const mark = record ? [{ path: MARKER_FILENAME, told: THE_RECORD }] : [];
  const isAsked = tense !== "done" && asks;
  const local = [
    ...edited.map((path) => ({ path, told: "changed" })),
    ...gone.map((path) => ({ path, told: "not here" })),
  ]
    .filter(isWanted(change))
    .sort((one, other) => (one.path < other.path ? -1 : 1));
  return [
    ...section(titleOf(tense, CREATED), run.isRecorded ? CREATED.note : UNRECORDED, bare(created)),
    ...(started.length === 0
      ? []
      : [
          heading(`${titleOf(tense, STARTED)} (${started.length})`, STARTED.note),
          `  ${started.join("  ")}`,
        ]),
    ...section(say(tense, "Brought up to date", "bring up to date"), "the toolkit's own files", [
      ...bare(refreshed),
      ...mark,
    ]),
    ...section(
      isAsked
        ? say(tense, "", "ask about")
        : say(tense, "Not brought up to date", "not bring up to date"),
      `changed here and in the toolkit${isAsked ? "" : "; yours stay as they are"}`,
      bare(bothChanged),
    ),
    ...(bothChanged.length === 0 || isAsked
      ? []
      : [
          "    To compare each with the toolkit's and choose, run `outputease update` in a terminal.",
        ]),
    ...section(
      say(tense, "Left alone", "leave alone"),
      "at a link, or below one that leads out of this project",
      bare(unsafe),
    ),
    ...section("Changed or deleted here", "left as they are", local),
    ...(local.length === 0
      ? []
      : [
          `    To have the toolkit's again, ${edited.length > 0 ? "rename or delete yours, " : ""}${outOf("its entry out of `files`")}`,
        ]),
  ];
}

/** What the run was asked to take out, and how the user does it. */
function notRemovedLines({ notRemoved: asked, run }: Change, tense: Tense): string[] {
  if (asked === null) return [];
  const { names, files, hasSpecKits, merged, hooked, ruled, hasFolder, inRecord } = asked;
  const changed = [...run.changes.edited, ...run.changes.bothChanged];
  const rows: PathRow[] = [
    ...files.map((path) => ({
      path,
      told: changed.includes(path) ? "changed here; keep what is yours" : "",
    })),
    ...merged.map((path) => ({
      path,
      told: `the toolkit's entries in it are listed in ${MARKER_FILENAME}; the rest is yours`,
    })),
    ...(hasFolder
      ? [{ path: ".specify/", told: "your specs' settings and your constitution are in it too" }]
      : []),
  ];
  const whose = hooked.length === 0 ? "The toolkit's" : "Its other";
  const entries = [
    hooked.length === 0 ? "" : ` It takes the toolkit's hooks out of ${list(hooked)}.`,
    ruled.length === 0
      ? ""
      : ` ${whose} entries in ${list(ruled)} stay, and are yours from then on.`,
  ].join("");
  const keep = merged.length === 0 ? "" : ` Keep ${list(merged)} if you need anything in there.`;
  const title = say(tense, "Not removed", "not remove");
  const note = `you left out ${list(names)}, and this command deletes nothing`;
  const [it, its] = names.length === 1 ? ["it", "its"] : ["them", "their"];
  const steps = [`      1. ${inRecord}`, `      2. Run \`outputease update\`.${entries}`];
  if (rows.length === 0) {
    return [
      heading(title, note),
      `    None of ${its} files are here. To take ${it} out of the record too, in this order:`,
      ...steps,
    ];
  }
  const unmarked = hasSpecKits
    ? " If you changed one of spec-kit's files, keep what is yours first: it is not marked above."
    : "";
  return [
    heading(`${title} (${rows.length})`, note),
    ...pathLines(rows),
    `    To take ${it} out yourself, in this order:`,
    ...steps,
    `      3. Delete what is listed here.${unmarked}${keep}`,
  ];
}

/** What is new for the user in this project, once the run is done. `check` is the commit check's outcome. */
function nextAfterChange(
  { added, leftOut, clones, run }: Change,
  check: CommitCheckAhead | CommitCheckNotRun | null,
): string[] {
  const { created, refreshed, started, record } = run.changes;
  const { agentTargets, kept } = run.record.workflow;
  const agents = clones === null ? added : agentTargets;
  const isToolkits = (action: (typeof run.actions)[number]) =>
    action.kind === "skip"
      ? action.reason === "unchanged"
      : [...created, ...refreshed].includes(action.targetPath);
  const entries = [
    ...run.actions.map((action) => ({
      path: action.targetPath,
      outcome: isToolkits(action) ? ("write" as const) : ("keep" as const),
    })),
    ...kept.map((path) => ({ path, outcome: "keep" as const })),
  ];
  const isInProject =
    created.length + refreshed.length + started.length > 0 ||
    record ||
    run.workflow.merged.some((file) => mergeChanges(file) !== "");
  const commit = takesOutForThisClone(run.workflow)
    ? "  Start a new agent session"
    : commitLine("the changes", leftOut, "them");
  return [
    ...(isInProject ? [commit] : []),
    ...(agents.includes("codex") && run.hasCodexHook ? [`  ${TRUST_CODEX}`] : []),
    ...(agents.length > 0 ? superpowersLines(agents) : []),
    ...(clones === null
      ? []
      : clonesLines({ agents, entries, hasNotes: clones.hasNotes }, clones.leftOut, check)),
  ];
}

/**
 * What a run of the setup did in a project that has the workflow, or is about to do: the setup's first
 * line and its headings for new files, then what an update tells, then what is new for the user.
 */
export function renderChange(change: Change, tense: Tense): string {
  const { dir, gitInit, added, run, isIdle, leftOut } = change;
  const { changes, fault } = run;
  const workflow = {
    ...run.workflow,
    lacking: run.workflow.lacking.filter(isWanted(change)),
    keptGuards: run.workflow.keptGuards.filter(isWanted(change)),
    missingGuards: run.workflow.missingGuards.filter((path) => isWanted(change)({ path })),
  };
  const { agentTargets: agents, specKit: recorded } = run.record.workflow;
  const { specKit: status, unsharedGuards: unshared } = workflow;
  const isThere =
    status?.kind === "planned" ||
    (recorded.installedBy !== null && !(status?.kind === "left" && !status.isThere));
  const specKit = { enabled: recorded.enabled, primary: specKitAgent(run.record.workflow) };

  const withoutSkills = isThere && change.wantsSpecKit ? withoutSpecKit(run.record.workflow) : [];
  const byHand = withoutSkills
    .filter(({ agent }) => added.includes(agent))
    .map(({ path, reason, add }) => ({
      path,
      told: `${reason}; to add them, run:`,
      under: [
        add,
        "The speckit-specify that this adds does not count the specs in archive/specs/, so a new spec can get the number of an archived one.",
      ],
    }));
  // Spec-kit and the commit check have lines of their own.
  const { bothChanged, unsafe, edited, gone } = changes;
  const { merged, ignored, lacking, keptGuards } = workflow;
  // A file of the user's that the toolkit's entries could not go into, or that cannot be read.
  const isLeft = ({ path, skipped }: (typeof merged)[number]) =>
    Object.hasOwn(run.record.workflow.merged, path) &&
    skipped !== undefined &&
    (skipped.add === "" || skipped.missing.length > 0);
  // A launcher with the user's text in it, as for a file of the toolkit's that was edited.
  const { commitCheck: check } = workflow;
  const isUpToDate =
    [...bothChanged, ...unsafe, ...edited, ...gone, ...ignored, ...lacking, ...keptGuards]
      .length === 0 &&
    !merged.some(isLeft) &&
    !(check?.kind === "current" && check.advice !== undefined);
  const nothing = [
    `Nothing ${tense === "done" ? "was" : `${tense} be`} changed.`,
    ...(isUpToDate ? ["The workflow's own files are up to date."] : []),
  ].join(" ");
  // Before `git init`, nobody can tell.
  const commitCheck =
    gitInit && tense !== "done" ? ({ kind: "after-git-init" } as const) : workflow.commitCheck;
  const after = fault === null ? nextAfterChange(change, commitCheck ?? null) : [];
  return asLines([
    firstLine({ dir, agents, specKit }, isThere),
    "",
    ...(fault === null ? [] : [...fault.split("\n"), ""]),
    ...(isIdle ? [nothing] : []),
    ...gitLines(gitInit, tense),
    ...fileLines(change, tense),
    ...workflowUpdateLines({ ...workflow, commitCheck }, tense, {
      tellsTrust: after.some((line) => line.includes(TRUST_CODEX)),
      leftOut: leftOutLines(leftOut, tense, unshared.rules.length + unshared.inner.length > 0),
      byHand,
    }),
    ...(fault === null ? notRemovedLines(change, tense) : []),
    ...(after.length === 0
      ? []
      : ["", tense === "done" ? "Next" : "Next, once this is done", ...after]),
  ]);
}
