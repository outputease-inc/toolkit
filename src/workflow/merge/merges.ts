/**
 * Which files the toolkit merges into, and with which merge (data-model §3 and §4; D13).
 *
 * The one table of them. A first setup and `outputease update` both work out their merges here, so a
 * file added to it is merged by both.
 */
import { join } from "node:path";
import { claudeHookFile } from "../../agents/claude-settings";
import { workflowAgentSchema } from "../allow-list";
import { runGit } from "../git";
import { entryAt } from "../ignored";
import {
  RETIRED_ENTRIES,
  renderWorkflowMergeEntries,
  type WorkflowMergeFile,
  type WorkflowRenderRecord,
} from "../render";
import { mergeCodexConfig } from "./codex-config";
import { mergeCodexHooks } from "./codex-hooks";
import { mergeGitignore } from "./gitignore";
import { mergeOpencode } from "./opencode-json";
import { CLAUDE_SETTINGS, mergeSettings } from "./settings";
import { type MergeResult, type MergeTarget, readMergeTarget, unreadable } from "./target";

type AgentPath = WorkflowMergeFile["path"];

/** The merge for each file of an agent's. `.gitignore` is for them all, and has a function of its own. */
const AGENT_MERGES: Readonly<Record<AgentPath, typeof mergeOpencode>> = {
  [CLAUDE_SETTINGS]: mergeSettings,
  ".codex/hooks.json": mergeCodexHooks,
  ".codex/config.toml": mergeCodexConfig,
  ".opencode/opencode.json": mergeOpencode,
};

/**
 * The project's files with one of these names, in any folder: those that git has or would take. There is
 * none of an installed package among them, nor of a repository inside this one, which stands for itself.
 * Where git cannot say, for example before `git init`, there is none.
 */
function filesNamed(dir: string, names: readonly string[]): string[] {
  const { status, stdout } = runGit(dir, [
    ...["ls-files", "-z", "--cached", "--others"],
    ...["--exclude-standard", "--", ...names.map((name) => `:(glob)**/${name}`)],
  ]);
  return status === 0 ? stdout.split("\0").filter((path) => path !== "") : [];
}

/** One file's merge, worked out and not written. */
export interface PlannedMerge {
  /** Relative to the project, with forward slashes. */
  readonly path: string;
  /** What is there, for `writeMergeTarget`. */
  readonly target: MergeTarget;
  readonly result: MergeResult;
}

type Merge = (target: MergeTarget, recorded: readonly string[]) => MergeResult;

/**
 * What `merge` makes of `target`. Of a file that can be read and not written, only what it lacks is
 * the user's to add, and one that lacks nothing is as done as any other. What else keeps the entries out of
 * it is told as well, because the file has that to put right too. `made` is what `merge` made of its text, where
 * that is known.
 */
function mergeInto(
  target: MergeTarget,
  recorded: readonly string[],
  merge: Merge,
  made?: MergeResult,
): MergeResult {
  const result = merge(target, recorded);
  if (result.kind !== "skipped" || target.kind !== "unusable" || target.text === undefined) {
    return result;
  }
  const would = made ?? merge({ kind: "text", text: target.text }, recorded);
  if (would.kind === "skipped") {
    return { ...would, reason: `${result.reason}, and ${would.reason}` };
  }
  if (would.text === null) return would;
  const there = result.missing.filter((id) => !would.added.includes(id));
  // As if they were recorded, a merge does not ask for them. They are the user's all the same.
  return { ...merge(target, [...recorded, ...there]), owned: result.owned };
}

/**
 * The ids of the hooks of `file` that would start a file which is not there. Claude Code refuses a call
 * whose guard cannot start, so one of these would stop every read and every edit. Codex lets the call pass,
 * and knows a hook that the user trusts by its place in the file, so one less would switch others off.
 */
function hooksWithoutFile(
  { path, entries }: WorkflowMergeFile,
  isThere: (path: string) => boolean,
): string[] {
  if (path !== CLAUDE_SETTINGS) return [];
  return entries.flatMap((entry) => {
    const script = "hook" in entry ? claudeHookFile(entry.hook) : undefined;
    return script === undefined || isThere(`.claude/hooks/${script}`) ? [] : [entry.id];
  });
}

/**
 * Every merge for `record` in the project at `dir`. It writes nothing. `isThere` says of one of the
 * toolkit's own files whether the project has it once the run is done. `recorded` is the record's
 * `workflow.merged`, empty on a first setup. A file it does not name counts as recorded with no
 * entries, so it gains them all (L64).
 *
 * A recorded file of an agent that `record` does not have any more is there too, and loses the toolkit's
 * hooks that are recorded. One that has no merge here is not: nobody knows what its ids stand for.
 */
export function planMerges(
  dir: string,
  record: WorkflowRenderRecord,
  isThere: (path: string) => boolean,
  recorded: Readonly<Record<string, readonly string[]>> = {},
  retired = RETIRED_ENTRIES,
): PlannedMerge[] {
  const planned = (path: string, merge: Merge): PlannedMerge => {
    const target = readMergeTarget(dir, path);
    const ids = recorded[path] ?? [];
    const result = mergeInto(target, ids, merge);
    if (target.kind !== "text" || result.kind !== "merged") return { path, target, result };
    const issue = unreadable(path, result.text ?? "");
    if (issue === null) return { path, target, result };
    const reason = `with the toolkit's entries ${issue}, and the next run could not read it`;
    const full = { kind: "unusable", reason, text: target.text, isFull: true } as const;
    return { path, target: full, result: mergeInto(full, ids, merge, result) };
  };
  // Another file of the project's. Below a file or a folder that cannot be opened there is none.
  const read = (path: string): MergeTarget =>
    entryAt(join(dir, path)) === undefined ? { kind: "absent" } : readMergeTarget(dir, path);
  const named = (names: readonly string[]) => filesNamed(dir, names);
  const shipped = renderWorkflowMergeEntries(record).map(({ path }) => path);
  const { workflow } = record;
  const files = renderWorkflowMergeEntries({
    workflow: { ...workflow, agentTargets: workflowAgentSchema.options },
  }).flatMap((file): { file: WorkflowMergeFile; out: readonly string[] }[] => {
    if (shipped.includes(file.path)) {
      return [{ file: { ...file, cannotStart: hooksWithoutFile(file, isThere) }, out: retired }];
    }
    // With nothing recorded the file is the user's alone, also where a run once named it (L57).
    if ((recorded[file.path] ?? []).length === 0) return [];
    // They start guard files that nobody has without the toolkit, and that the user is told to delete. A
    // rule can be the user's own, whatever the record says: a pull request can write anything in there.
    const hooks = file.entries.filter((entry) => "hook" in entry);
    const out = [...retired, ...hooks.map(({ id }) => id)];
    return [{ file: { ...file, entries: [] }, out }];
  });
  return [
    ...files.map(({ file, out }) =>
      planned(file.path, (target, ids) =>
        AGENT_MERGES[file.path](target, file, ids, out, read, named),
      ),
    ),
    planned(".gitignore", (target, ids) => mergeGitignore(target, ids, retired)),
  ];
}
