import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CLAUDE_GUARD_HOOK_FILES, HOOK_REQUIREMENTS } from "../agents/guard-files";
import { costOf } from "../plain-file";
import { contentsAt, isWritten } from "./commit";
import { CLAUDE_SETTINGS_PATHS } from "./missing-hooks";
import type { PlannedAction } from "./types";

/** What an update has to know of the files that start an agent's hooks. */

const CLAUDE_SETTINGS = ".claude/settings.json";

/**
 * Takes a command apart so that a file's name stands alone, however the command is written: with a variable
 * before the path, in quotes, or for Windows.
 */
const NOT_IN_A_NAME = /[^\w.-]+/;

/** The file that starts the hooks in a folder. OpenCode has none: it starts all of its plugin folder. */
export const STARTED_BY: Readonly<Record<string, string>> = {
  ".claude/hooks/": CLAUDE_SETTINGS,
  ".codex/hooks/": ".codex/hooks.json",
};

/**
 * Those of `paths` that are hooks which the project still starts once `actions` are done, as it does when
 * the user keeps an older settings file. Where that file is a link, which an update does not read
 * through, nobody can tell, so its hooks count as started too. `startedBy` has what starts the hooks in
 * a folder.
 */
export async function startedHooks(
  projectRoot: string,
  paths: readonly string[],
  actions: readonly PlannedAction[],
  startedBy = STARTED_BY,
): Promise<string[]> {
  const started: string[] = [];
  for (const [folder, settings] of Object.entries(startedBy)) {
    const hooks = paths.filter((path) => path.startsWith(folder));
    if (hooks.length === 0) continue;
    const text = await textAfter(projectRoot, settings, actions);
    const words = new Set(text?.split(NOT_IN_A_NAME));
    started.push(...hooks.filter((path) => text === null || words.has(posix.basename(path))));
  }
  return started;
}

/**
 * Whether `actions` give Claude Code other hooks than it has in the project now, and one of the new ones
 * blocks a call when it cannot start (`onFailure`). An older Claude Code does not know how, and does not say so.
 */
export async function changesHooks(
  projectRoot: string,
  actions: readonly PlannedAction[],
): Promise<boolean> {
  const writes = actions.filter(isWritten);
  if (!writes.some(({ targetPath }) => targetPath === CLAUDE_SETTINGS)) return false;
  const before = hooksIn(await textAfter(projectRoot, CLAUDE_SETTINGS, []));
  const after = hooksIn(await textAfter(projectRoot, CLAUDE_SETTINGS, writes));
  return !isDeepStrictEqual(before, after) && !!JSON.stringify(after)?.includes('"onFailure":');
}

/** Settings that stay as the user has them. `source` is where they are generated from, if they are. */
export interface KeptSettings {
  path: string;
  source?: string;
}

/**
 * The Claude Code settings that the user keeps although there is a newer version of them, where they start
 * a guard that lets a call pass when it cannot start. Null where they start none, or are the newer ones.
 */
export async function keptOpenGuards(
  projectRoot: string,
  actions: readonly PlannedAction[],
): Promise<KeptSettings | null> {
  for (const action of actions) {
    if (action.kind !== "update" || action.resolution !== "skip") continue;
    const { targetPath: path, source } = action;
    if (!CLAUDE_SETTINGS_PATHS.includes(path)) continue;
    if (startsOpenGuard(await textAfter(projectRoot, path, []))) return { path, source };
  }
  return null;
}

/** Whether these settings start a guard and do not say that the call is blocked when it cannot start. */
function startsOpenGuard(settings: string | null): boolean {
  let isOpen = false;
  try {
    // It visits each value, so the user's own hooks can have any form.
    JSON.parse(settings ?? "", (_key, value) => {
      if (typeof value?.command === "string" && value.onFailure !== "block") {
        // Not all of the object: what is deep in others would be looked through again for each of them.
        const words = [value.command, value.args]
          .flat()
          .flatMap((text) => (typeof text === "string" ? text.split(NOT_IN_A_NAME) : []));
        isOpen ||= CLAUDE_GUARD_HOOK_FILES.some((file) => words.includes(file));
      }
      return value;
    });
  } catch {
    return false;
  }
  return isOpen;
}

/** What an update says of the settings that `keptOpenGuards` found. */
export function openGuardsMessage({ path, source }: KeptSettings): string {
  const generate = "and run `outputease agents generate`";
  // The source of generated settings has the newer hooks, or a message of its own.
  const how =
    source !== undefined
      ? `move your own changes to ${source} after this update, ${generate}`
      : `make a copy of the file, run \`outputease update\` in a terminal, and answer \`overwrite\` for it. Then put your own changes back from the copy${path === CLAUDE_SETTINGS ? "" : `, ${generate}`}`;
  return `The guards in ${path} still run, but a call goes through when one cannot start, for example without Node.js. In the newer version it is refused, from Claude Code ${HOOK_REQUIREMENTS.claudeCodeBlocks} on. To have that, ${how}.`;
}

/** What the file at `path` is once `actions` are done, undefined where there is none, and null for a link. */
export async function contentAfter(
  projectRoot: string,
  path: string,
  actions: readonly PlannedAction[],
): Promise<Buffer | undefined | null> {
  const action = actions.find(({ targetPath }) => targetPath === path);
  if (action && isWritten(action)) return await readFile(action.sourcePath);
  const contents = await contentsAt(projectRoot, [path]);
  return contents.has(path) ? contents.get(path) : null;
}

/** The text of `contentAfter`, "" where there is no file, and null too for one that takes too much to parse. */
async function textAfter(...of: Parameters<typeof contentAfter>): Promise<string | null> {
  const content = await contentAfter(...of);
  const text = content === null ? null : (content?.toString() ?? "");
  return text === null || costOf(text, "json") ? null : text;
}

function hooksIn(settings: string | null): unknown {
  try {
    return JSON.parse(settings ?? "").hooks;
  } catch {
    return undefined;
  }
}
