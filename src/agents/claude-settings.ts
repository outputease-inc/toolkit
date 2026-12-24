/**
 * The hooks in a Claude Code settings file, as the toolkit writes them. No imports: the sync scripts read
 * this file too.
 */

export type ClaudeHook = { command?: string; args?: string[]; [key: string]: unknown };
type ClaudeHookGroup = { hooks?: ClaudeHook[]; [key: string]: unknown };
export type ClaudeSettings = {
  hooks?: Record<string, ClaudeHookGroup[]>;
  [key: string]: unknown;
};

/** The file in `.claude/hooks/` that a hook starts, in exec form or as a line for a shell. */
export function claudeHookFile({ command = "", args = [] }: ClaudeHook): string | undefined {
  return [command, ...args].join(" ").match(/\/\.claude\/hooks\/([^\s"']+)/)?.[1];
}

/** `settings` without the hooks whose file `isOut` names, and without each group and event they leave empty. */
export function withoutHooks(
  settings: ClaudeSettings,
  isOut: (file: string) => boolean,
): ClaudeSettings {
  const stays = (hook: ClaudeHook) => !isOut(claudeHookFile(hook) ?? "");
  const hooks = Object.entries(settings.hooks ?? {})
    .map(([event, groups]): [string, ClaudeHookGroup[]] => [
      event,
      groups
        .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter(stays) }))
        .filter((group) => group.hooks.length > 0),
    ])
    .filter(([, groups]) => groups.length > 0);
  return { ...settings, hooks: Object.fromEntries(hooks) };
}
