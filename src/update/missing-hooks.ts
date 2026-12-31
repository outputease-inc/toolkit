import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { type ClaudeSettings, claudeHookFile, withoutHooks } from "../agents/claude-settings";
import type { RenderedFile } from "../scaffold/renderer";
import { asLines } from "../workflow/printable";
import type { PlannedAction } from "./types";

/**
 * What an update does about a hook of Claude Code's whose file is not in the project and that it does not
 * add: the user deleted it, or its folder is a link, which no update writes through. That stays so, but
 * the settings must not start such a hook. A guard that cannot start blocks the call, so the project
 * would refuse every read and every edit.
 *
 * Codex's `hooks.json` keeps all of its hooks. A call goes on there when one cannot start, and Codex knows
 * a hook that the user trusts by its place in the file, so one less would switch others off.
 */

/** The settings that the toolkit renders: the project's own, or the source that they are generated from. */
export const CLAUDE_SETTINGS_PATHS: readonly string[] = [
  ".claude/settings.json",
  ".agents/targets/claude/settings.json",
];

const isSettings = ({ relativePath }: RenderedFile) => CLAUDE_SETTINGS_PATHS.includes(relativePath);

const hookPath = (settings: string, file: string) => `${posix.dirname(settings)}/hooks/${file}`;

/**
 * The hooks that the rendered settings start and that are not there once `planned` is done, by their
 * paths. The user can still bring one back that was deleted, where the plan has a question about it.
 */
export function missingHooks(
  projectRoot: string,
  rendered: readonly RenderedFile[],
  planned: readonly PlannedAction[],
): string[] {
  const added = new Set(planned.filter((a) => a.kind === "add").map((a) => a.targetPath));
  const started = rendered.filter(isSettings).flatMap(({ relativePath, content }) =>
    Object.values(parseSettings(content)?.hooks ?? {})
      .flat()
      .flatMap((group) => group.hooks ?? [])
      .flatMap((hook) => claudeHookFile(hook) ?? [])
      .map((file) => hookPath(relativePath, file)),
  );
  return [...new Set(started)].filter(
    (path) => !added.has(path) && !existsSync(join(projectRoot, path)),
  );
}

/** `rendered`, with settings that do not start the hooks at `paths`. */
export function leaveOutHooks(
  rendered: readonly RenderedFile[],
  paths: readonly string[],
): RenderedFile[] {
  return rendered.map((file) => {
    const settings = isSettings(file) && paths.length > 0 ? parseSettings(file.content) : null;
    if (settings === null) return file;
    const left = withoutHooks(settings, (name) =>
      paths.includes(hookPath(file.relativePath, name)),
    );
    return { ...file, content: `${JSON.stringify(left, null, 2)}\n` };
  });
}

/** What an update says of the hooks at `paths`, which it left out of `settings`. */
export function leftOutHooksMessage(
  settings: string,
  paths: readonly string[],
  dryRun: boolean,
): string {
  return asLines([
    `${dryRun ? "Would leave" : "Left"} ${paths.length} hook(s) out of ${settings}, because their files are not here. To use one, put its file there, then run \`outputease update\`:`,
    ...paths.map((path) => `  ${path}`),
  ]);
}

function parseSettings(text: string): ClaudeSettings | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
