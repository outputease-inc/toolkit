/**
 * The lines a workflow project needs in its `.gitignore` (data-model §3 and §4; D13).
 *
 * The file is the user's. The lines it lacks go at its end under a header, with the same function
 * `outputease init` uses, and an id is `line=<the line, trimmed>`.
 */
import { missingIgnoreRules } from "../../scaffold/writer";
import { RETIRED_ENTRIES } from "../render";
import type { MergeResult, MergeTarget } from "./target";

const HEADER = "# Added by outputease workflow";

/**
 * The marker `/first-run` leaves in a clone, one person's own Claude Code settings, and the folder
 * where Claude Code makes its worktrees, which `git add .` would take for a repository in this one.
 */
const LINES = [
  "/.outputease-first-run",
  ".claude/settings.local.json",
  ".claude/worktrees/",
] as const;

const idOf = (line: string) => `line=${line}`;
const lineOf = (id: string) => id.slice("line=".length);

/** The text without the first of each of these lines, nor the header once nothing is under it. */
function withoutLines(text: string, gone: readonly string[]): string {
  const lines = text.split(/(?<=\n)/);
  for (const line of gone) {
    const at = lines.findIndex((own) => own.trim() === line);
    if (at >= 0) lines.splice(at, 1);
  }
  const blank = (at: number) => lines[at]?.trim() === "";
  const header = lines.findIndex(
    (line, at) => line.trim() === HEADER && (at === lines.length - 1 || blank(at + 1)),
  );
  if (header >= 0) {
    // With the blank line that `missingIgnoreRules` put before it.
    const from = blank(header - 1) ? header - 1 : header;
    lines.splice(from, header + 1 - from);
  }
  return lines.join("");
}

/**
 * Merges the lines into `target`. `recorded` is the record's list of ids for `.gitignore`, empty on
 * a first setup. The rules are the other merged files' (data-model §4): a line that is there and
 * not recorded is the user's, and a recorded one that they took out stays out. One that is recorded
 * and `retired` is taken out, and no other.
 */
export function mergeGitignore(
  target: MergeTarget,
  recorded: readonly string[],
  retired = RETIRED_ENTRIES,
): MergeResult {
  const unrecorded = LINES.filter((line) => !recorded.includes(idOf(line)));
  if (target.kind === "unusable") {
    return {
      kind: "skipped",
      reason: target.reason,
      add: unrecorded.join("\n"),
      missing: unrecorded.map(idOf),
      owned: [...recorded],
    };
  }

  const before = target.kind === "absent" ? "" : target.text;
  const present = before.split("\n").map((line) => line.trim());
  const shipped: readonly string[] = LINES.map(idOf);
  const removed = recorded.filter(
    (id) => retired.includes(id) && !shipped.includes(id) && present.includes(lineOf(id)),
  );
  const kept = removed.length === 0 ? before : withoutLines(before, removed.map(lineOf));

  const addition = missingIgnoreRules(kept, unrecorded.join("\n"), HEADER);
  const added = addition
    .split(/\r?\n/)
    .filter((line) => line !== "" && line !== HEADER)
    .map(idOf);
  const text = kept + addition;
  return {
    kind: "merged",
    text: text === before ? null : text,
    owned: [...recorded.filter((id) => shipped.includes(id)), ...added],
    added,
    removed,
    refreshed: [],
    lacking: recorded.filter((id) => shipped.includes(id) && !present.includes(lineOf(id))),
  };
}
