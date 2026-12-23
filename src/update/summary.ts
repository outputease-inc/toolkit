import { paint, role } from "../colors/brand-ansi";
import { workflowUpdateLines } from "../workflow/summary";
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
