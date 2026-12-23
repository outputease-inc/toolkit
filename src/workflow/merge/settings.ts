/** Claude Code's `.claude/settings.json`: the guards and the push and secret-file rules (D13). */
import type { WorkflowMergeFile } from "../render";
import { type MergeSections, mergeJsonEntries } from "./json-entries";
import { parseJson, valueAt } from "./json-text";
import type { MergeResult, MergeTarget } from "./target";

const SECTIONS: MergeSections = {
  "permissions.ask": "strings",
  "permissions.deny": "strings",
  "hooks.PreToolUse": "hooks",
};

/** The toolkit's hooks go in all the same, for the day that the user takes the setting out. */
const HOOKS_OFF =
  'its "disableAllHooks" is true, so Claude Code runs no hook here, and the toolkit\'s guards are off. To turn them on, take that setting out';

/**
 * Merges the toolkit's entries into `target`. `file` is what `renderWorkflowMergeEntries` gives for
 * `.claude/settings.json`, and `recorded` the ids in the record's `workflow.merged` for it.
 *
 * An ask that the user has made a deny is not lacking: Claude Code goes by a deny first. A setting of the
 * user's that turns every hook off is told in `byHand`, or the guards would pass for being on.
 */
export function mergeSettings(
  target: MergeTarget,
  file: WorkflowMergeFile,
  recorded: readonly string[],
  retired?: readonly string[],
): MergeResult {
  const result = mergeJsonEntries(target, file, recorded, SECTIONS, retired);
  if (result.kind !== "merged" || target.kind !== "text") return result;
  const data = parseJson(result.text ?? target.text)?.data;
  const denied = valueAt(data, ["permissions", "deny"]);
  const asks = Array.isArray(denied) ? denied.map((rule) => `permissions.ask=${rule}`) : [];
  const isOff =
    valueAt(data, ["disableAllHooks"]) === true && file.entries.some((entry) => "hook" in entry);
  const note = { path: file.path, reason: HOOKS_OFF, add: "", missing: [] };
  return {
    ...result,
    lacking: result.lacking.filter((id) => !asks.includes(id)),
    ...(isOff ? { byHand: [note] } : {}),
  };
}
