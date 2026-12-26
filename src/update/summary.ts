import { keptFilesMessage, ownFilesMessage } from "../agents/generate";
import { paint, role } from "../colors/brand-ansi";
import { asLines } from "../workflow/printable";
import { GUARDS_NEED, ownInWorkflow, retiredLines, workflowUpdateLines } from "../workflow/summary";
import type { PlannedAction, UpdateRunSummary } from "./types";

export function renderSummary(
  summary: UpdateRunSummary,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const divergeLabel = summary.versionDiverged ? " (diverged from installed)" : "";
  const resultText = summary.result;
  const styledResult =
    summary.result === "success"
      ? role(resultText, "success", env)
      : summary.result === "error"
        ? role(resultText, "error", env)
        : role(resultText, "info", env);
  const outcome = describeOutcome(summary);
  const counts = countActions(summary);
  const countLines = outcome.showCounts
    ? [
        `  ${paint("+", "paleCyan", env)}  ${counts.added} added`,
        `  ~  ${counts.updatedClean} refreshed (no local edits)`,
        `  ${paint("!", "salmon", env)}  ${counts.overwritten} overwritten (local edits replaced)`,
        `  ⊘  ${counts.skipped} kept (local edits preserved)`,
        `  •  ${counts.unchanged} unchanged`,
      ]
    : [];
  const lists = outcome.showCounts
    ? [
        ...keptLists(summary),
        ...onceLists(summary),
        ...(summary.hookEntry !== undefined ? [summary.hookEntry] : []),
        ...(summary.ownCopy !== undefined ? [summary.ownCopy] : []),
      ]
    : [];
  const workflow = summary.workflow
    ? workflowUpdateLines(summary.workflow, summary.dryRun ? "would" : "done")
    : [];
  const lines = [
    paint("outputease update: summary", "lilac", env),
    "───────────────────────────",
    `Toolkit installed: ${summary.installedToolkitVersion}`,
    `Templates from:    ${summary.templatesVersion} (installed package)`,
    ...(summary.latestVersion ? [`Latest on npm:     ${summary.latestVersion}`] : []),
    `Marker version:    ${summary.markerVersion}${divergeLabel}`,
    "",
    outcome.header,
    ...countLines,
    ...lists.flatMap((list) => ["", list]),
    ...(workflow.length > 0 ? ["", ...workflow] : []),
    "",
    `Result: ${styledResult}`,
  ];
  return lines.join("\n");
}

/**
 * The line above the counts, and whether the counts describe anything: they are a plan on a
 * dry run and a record on an applied one, but an aborted run or an error before the write
 * step wrote nothing, so counts there would only suggest otherwise.
 */
function describeOutcome(summary: UpdateRunSummary): { header: string; showCounts: boolean } {
  if (summary.result === "aborted") {
    const c = summary.conflicts;
    return {
      header: c
        ? `No files written. You reviewed ${c.reviewed} of ${c.total} conflicts before stopping.`
        : "No files written.",
      showCounts: false,
    };
  }
  if (summary.notRestored !== undefined) {
    return {
      header: "Not everything could be put back. What is left is named above.",
      showCounts: false,
    };
  }
  if (summary.result === "error" && summary.written === undefined) {
    return { header: "No files written.", showCounts: false };
  }
  if (summary.dryRun) {
    return { header: "Planned (dry run, nothing written):", showCounts: true };
  }
  if (summary.written !== undefined) {
    const n = summary.written.length;
    return { header: `Applied: ${n} ${n === 1 ? "file" : "files"} written`, showCounts: true };
  }
  return { header: "No files written.", showCounts: false };
}

type SkipReason = Extract<PlannedAction, { kind: "skip" }>["reason"];

/** Skip reasons that leave the user's own version in place: counted, and reported, as kept. */
export const KEPT_REASONS: ReadonlySet<SkipReason> = new Set([
  "user-skipped",
  "unsafe-path",
  "local-edit",
]);

type Behind = Extract<PlannedAction, { kind: "update" }>;

/** Whether the file stays the user's although there is a newer version of it, or another one for its place. */
const isBehind = (a: PlannedAction): a is Behind =>
  a.kind === "update" && a.hadLocalEdits && a.resolution === "skip";

/**
 * The files that an update left as they are, although the toolkit has another version of them. One behind a
 * link counts too: update does not look at what it says.
 */
export const heldBackOf = (actions: readonly PlannedAction[]): string[] =>
  actions
    .filter((a) => isBehind(a) || (a.kind === "skip" && a.reason === "unsafe-path"))
    .map((action) => action.targetPath);

/** Those of `actions` whose file is generated, with what it comes from. */
const generatedOf = (actions: readonly PlannedAction[]) =>
  actions.flatMap((a) =>
    a.kind !== "add" && a.source !== undefined ? [{ path: a.targetPath, source: a.source }] : [],
  );

/** Files that the next update asks about too, as long as they are kept. */
function askedAbout(why: string, files: readonly Behind[]): string[] {
  if (files.length === 0) return [];
  return [
    asLines([
      `Kept, and ${why}. In a terminal, update asks about each:`,
      ...files.map((a) => `  ${a.targetPath}${a.localDeleted ? " (deleted here)" : ""}`),
    ]),
  ];
}

/**
 * The kept files that the user may want to do something about: those there is a newer version of, those
 * that are perhaps the user's own and stand where the toolkit has a file, and those that are generated,
 * where an edit belongs in the source. A project can have many files that are none of these, only changed,
 * so those are counted and not named.
 */
function keptLists({ actions, dryRun }: Pick<UpdateRunSummary, "actions" | "dryRun">): string[] {
  const behind = actions.filter(isBehind);
  const own = behind.filter((a) => a.unrecorded);
  // From this run on the manifest has it as the user's own, so no update asks about it again.
  const inTheWay = generatedOf(own);
  const edited = generatedOf(
    actions.filter(
      (a) => (isBehind(a) && !a.unrecorded) || (a.kind === "skip" && KEPT_REASONS.has(a.reason)),
    ),
  );
  return [
    ...askedAbout(
      "there is a newer version of them",
      behind.filter((a) => !a.unrecorded),
    ),
    ...askedAbout(
      "the toolkit has one of the same name",
      own.filter((a) => a.source === undefined),
    ),
    ...(inTheWay.length > 0 ? [ownFilesMessage(inTheWay, dryRun)] : []),
    ...(edited.length > 0 ? [keptFilesMessage(edited)] : []),
  ];
}

/** What `onceLists` tells. In the summary of a workflow project it is in `workflow`. */
interface OnceTold {
  readonly dryRun?: boolean;
  readonly retired?: readonly string[];
  readonly retiredEdits?: readonly string[];
  /** Of a workflow project. For another one, `actions` has them. */
  readonly heldBack?: readonly string[];
  readonly hooksChanged?: boolean;
  readonly movedCheck?: string;
  /** Not of a workflow project, where nothing is generated that a guard could be for. */
  readonly actions?: readonly PlannedAction[];
}

/**
 * What only this run can tell: the project's record has nothing of it for the next one. In a project
 * that `isWorkflow`, nothing is generated from what is in `.agents/`.
 */
export function onceLists(summary: OnceTold, isWorkflow = false): string[] {
  return [
    ...retiredList(summary, isWorkflow),
    ...(losesGeneratedGuard(summary) ? [unguarded(summary.dryRun)] : []),
    ...(summary.hooksChanged ? [GUARDS_NEED] : []),
    ...(summary.movedCheck !== undefined ? [summary.movedCheck] : []),
  ];
}

/** The summary of a run that has told `onceLists` already. */
export function withoutOnce(summary: UpdateRunSummary): UpdateRunSummary {
  const told = { retired: [], retiredEdits: [], hooksChanged: false };
  const { workflow, movedCheck: _, ...rest } = summary;
  return { ...rest, ...told, ...(workflow ? { workflow: { ...workflow, ...told } } : {}) };
}

/** A hook of Claude Code's, in `.agents/` or where Claude Code starts it. */
const CLAUDE_HOOK = /^(?:\.claude|\.agents\/targets\/claude)\/hooks\//;

/** The files that the toolkit has no more. */
function retiredList(
  { dryRun, retired = [], retiredEdits = [], actions = [], heldBack }: OnceTold,
  isWorkflow: boolean,
): string[] {
  if (retired.length === 0) return [];
  const hasSource = !isWorkflow && retired.some((path) => path.startsWith(".agents/"));
  // The toolkit has dropped no hook of a workflow project's.
  const hooks = isWorkflow ? [] : retiredEdits.filter((path) => CLAUDE_HOOK.test(path));
  const how =
    "    Delete a file in .agents/ together with its copies, and a skill together with its folder. Then run `outputease update` again. If only the copies go, it writes them again.";
  return [
    asLines([
      ...retiredLines(
        { retired, retiredEdits, heldBack: heldBack ?? heldBackOf(actions) },
        isWorkflow
          ? ownInWorkflow(heldBack)
          : [
              hasSource ? ".agents/instructions/" : "CLAUDE.md",
              "HANDOFF.md",
              "CONTRIBUTING.md",
              // Up to 0.6 the toolkit wrote that folder, and named these skills in it.
              "an older project's docs/",
            ],
      ),
      ...(hooks.length > 0 ? [toStartAgain(hasSource, dryRun)] : []),
      ...(hooks.some((path) => path.endsWith("/batch-test.js")) ? [ONE_OF_TWO] : []),
      ...(hasSource ? [how] : []),
    ]),
  ];
}

/** What it takes to go on using a hook of Claude Code's that only the user has now. */
function toStartAgain(hasSource: boolean, dryRun = false): string {
  const add = `add it to the hooks ${
    hasSource
      ? "in .agents/targets/claude/settings.json, then run `outputease update` again"
      : "there"
  }.`;
  return dryRun
    ? `    After the update, .claude/settings.json will not start a hook marked (edited here). To go on using one then, ${add}`
    : `    .claude/settings.json does not start a hook marked (edited here) any more. To go on using one, ${add}`;
}

/** Claude Code starts both at the same moment, and which one gets the list is chance. */
const ONE_OF_TWO =
  "    batch-test.js and batch-typecheck.js use one list of edited files, and each takes it from the other. So start only one of the two.";

const unguarded = (dryRun = false) =>
  dryRun
    ? "The newer protect-sensitive.js also refuses edits of generated files, in place of protect-generated.js. After the update, no hook in Claude Code will stop such an edit until you take the newer version."
    : "protect-sensitive.js now also refuses edits of generated files, which protect-generated.js did before. Until you take the newer version, no hook in Claude Code stops such an edit.";

/**
 * Whether Claude Code starts no hook any more that refuses an edit of a generated file: the one that did
 * is no longer the toolkit's, and the user keeps an older one of the hook that does now, or none.
 */
function losesGeneratedGuard({ retired = [], actions = [] }: OnceTold): boolean {
  const folders = [".agents/targets/claude/hooks/", ".claude/hooks/"];
  return (
    // Without `.agents/` nothing is generated.
    retired.includes(`${folders[0]}protect-generated.js`) &&
    actions.some(
      (action) =>
        isBehind(action) &&
        folders.some((folder) => action.targetPath === `${folder}protect-sensitive.js`),
    )
  );
}

/**
 * The `--verbose` verb for a file on an applied run, from what the commit wrote: a planned
 * write the commit skipped (a path that became a symlink since the diff) was kept, so it is
 * never reported as written.
 */
export function appliedVerb(a: PlannedAction, written: ReadonlySet<string>): string {
  if (written.has(a.targetPath)) {
    if (a.kind === "add") return "added";
    if (a.kind === "update") return a.hadLocalEdits ? "overwrote" : "refreshed";
  }
  return a.kind === "skip" && !KEPT_REASONS.has(a.reason) ? "unchanged" : "kept";
}

/**
 * The `--verbose` verb for a file on a dry run, in plan wording. `pending`: a real run would
 * ask about a conflict (a terminal without `--yes`), which a dry run never does.
 */
export function plannedVerb(a: PlannedAction, pending: boolean): string {
  if (a.kind === "add") return "would add";
  if (a.kind === "update") {
    if (!a.hadLocalEdits) return "would refresh";
    if (a.resolution === "overwrite") return "would overwrite";
    return pending ? "would ask" : "would keep";
  }
  return KEPT_REASONS.has(a.reason) ? "would keep" : "unchanged";
}

export type ActionCounts = {
  added: number;
  updatedClean: number;
  overwritten: number;
  skipped: number;
  unchanged: number;
  outOfScope: number;
};

export function countActions(summary: Pick<UpdateRunSummary, "actions">): ActionCounts {
  const counts: ActionCounts = {
    added: 0,
    updatedClean: 0,
    overwritten: 0,
    skipped: 0,
    unchanged: 0,
    outOfScope: 0,
  };
  for (const a of summary.actions) {
    if (a.kind === "add") {
      counts.added += 1;
    } else if (a.kind === "update") {
      if (!a.hadLocalEdits) {
        counts.updatedClean += 1;
      } else if (a.resolution === "overwrite") {
        counts.overwritten += 1;
      } else {
        counts.skipped += 1;
      }
    } else if (a.kind === "skip") {
      if (a.reason === "unchanged") {
        counts.unchanged += 1;
      } else if (KEPT_REASONS.has(a.reason)) {
        counts.skipped += 1;
      } else {
        counts.outOfScope += 1;
      }
    }
  }
  return counts;
}
