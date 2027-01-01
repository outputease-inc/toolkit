/**
 * Codex's `.codex/config.toml`: who answers when Codex asks (data-model §4).
 *
 * `push-consent.rules` makes Codex ask before a push. Since 0.180.0 it gives such a question to an AI
 * model of its own by default, so without this setting the person may never see it.
 *
 * The file is the user's. What TOML has above its first table belongs to no table, so the setting goes
 * on top, and every byte of theirs stays.
 *
 * Another value is the user's to take out, also where the toolkit's own line was changed to it: a second line
 * would make the file one that Codex does not read.
 */
import { parse as parseToml } from "smol-toml";
import { costOf } from "../../plain-file";
import type { WorkflowMergeFile } from "../render";
import type { MergeResult, MergeTarget } from "./target";

const BOM = "\ufeff";

/**
 * What stays above the setting: a line that names the file's schema (`#:schema <url>`), and the comments
 * before it. An editor looks for that line above the first key only.
 */
const SCHEMA_LINE = /^(?:(?:#[^\n]*|[ \t\r]*)\n)*#:[^\n]*(?:\n|$)/;

/** Whether there is a whole number of more than 64 bits in `value`, at any depth. */
const isTooLarge = (value: unknown): boolean =>
  typeof value === "bigint"
    ? BigInt.asIntN(64, value) !== value
    : typeof value === "object" && value !== null && Object.values(value).some(isTooLarge);

/**
 * The file's settings, or null when it is not TOML, or takes too much to parse (`costOf`). A mark at its start
 * is no part of it. A whole number that JavaScript's own numbers cannot hold is valid there, and the parser
 * throws unless it may use a BigInt. That has no limit, and Codex reads no file with a number of more than 64 bits.
 */
export function settingsIn(text: string): Record<string, unknown> | null {
  if (costOf(text, "toml")) return null;
  try {
    const toml = text.startsWith(BOM) ? text.slice(BOM.length) : text;
    const settings = parseToml(toml, { integersAsBigInt: "asNeeded" });
    return isTooLarge(settings) ? null : settings;
  } catch {
    return null;
  }
}

/**
 * Merges the toolkit's setting into `target`. `file` is what `renderWorkflowMergeEntries` gives for
 * `.codex/config.toml`, and `recorded` the ids in the record's `workflow.merged` for it. As with the
 * other files, one that the user took out or changed stays so.
 */
export function mergeCodexConfig(
  target: MergeTarget,
  { entries }: WorkflowMergeFile,
  recorded: readonly string[],
): MergeResult {
  const setting = entries.find((entry) => "lines" in entry);
  const isRecorded = setting !== undefined && recorded.includes(setting.id);
  const owned = isRecorded ? [setting.id] : [];
  const stays = {
    kind: "merged",
    text: null,
    owned,
    added: [],
    removed: [],
    refreshed: [],
  } as const;
  if (setting === undefined) return { ...stays, lacking: [] };

  const { id, section, value, lines } = setting;
  const skip = (reason: string, isToAdd = !isRecorded): MergeResult => ({
    kind: "skipped",
    reason,
    add: isToAdd ? lines.trimEnd() : "",
    missing: isToAdd ? [id] : [],
    owned,
  });
  if (target.kind === "unusable") return skip(target.reason);

  const before = target.kind === "absent" ? "" : target.text;
  const mark = before.startsWith(BOM) ? BOM : "";
  const theirs = before.slice(mark.length);
  const settings = settingsIn(theirs);
  if (settings === null) return skip("it is not valid TOML");
  if (settings[section] === value) return { ...stays, lacking: [] };
  if (Object.hasOwn(settings, section)) {
    return skip(
      `it gives \`${section}\` another value. To be asked yourself, delete that line`,
      true,
    );
  }
  if (isRecorded) return { ...stays, lacking: [id] };

  const above = SCHEMA_LINE.exec(theirs)?.[0] ?? "";
  const below = theirs.slice(above.length);
  const block = [
    above === "" || above.endsWith("\n") ? "" : "\n",
    lines,
    below === "" || /^\r?\n/.test(below) ? "" : "\n",
  ].join("");
  const eol = theirs.includes("\r\n") ? "\r\n" : "\n";
  const text = mark + above + block.replaceAll("\n", eol) + below;
  return { ...stays, text, owned: [id], added: [id], lacking: [] };
}
