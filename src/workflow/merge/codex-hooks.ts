/**
 * Codex's `.codex/hooks.json`: the guards, and the hook that loads the rules text (D13, FR-018).
 *
 * Codex trusts a hook by its place in the file. `mergeJsonEntries` puts new groups after every group
 * of their event and replaces a hook where it stands, so the user's hooks stay trusted (L44).
 */
import type { WorkflowMergeFile } from "../render";
import { type MergeSections, mergeJsonEntries } from "./json-entries";
import type { MergeResult, MergeTarget } from "./target";

export const CODEX_HOOKS = ".codex/hooks.json";

/** An event the toolkit has no hook for any more stays here, or its hook would stay in the file. */
const SECTIONS: MergeSections = {
  "hooks.PreToolUse": "hooks",
  "hooks.SessionStart": "hooks",
};

/**
 * Merges the toolkit's entries into `target`. `file` is what `renderWorkflowMergeEntries` gives for
 * `.codex/hooks.json`, and `recorded` the ids in the record's `workflow.merged` for it.
 */
export function mergeCodexHooks(
  target: MergeTarget,
  file: WorkflowMergeFile,
  recorded: readonly string[],
  retired?: readonly string[],
): MergeResult {
  return mergeJsonEntries(target, file, recorded, SECTIONS, retired);
}

/** Whether one of the hooks of `file` is in `text`: with none recorded, a merge puts in what is not. */
export function hasCodexHook(text: string, file: WorkflowMergeFile): boolean {
  const asNew = mergeCodexHooks({ kind: "text", text }, file, []);
  return asNew.kind === "merged" && asNew.added.length < file.entries.length;
}
