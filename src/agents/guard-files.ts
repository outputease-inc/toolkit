/**
 * The files that hold the guards for secret and generated files, for each agent (decision 6 = 1).
 * They exist as three copies: the Claude hooks, the Codex hooks and the OpenCode plugin.
 * `scripts/sync-templates.ts` mirrors the Codex and OpenCode ones into the payload file by file, and
 * the scaffold seed copies them into `.agents/targets/codex` and `.agents/targets/opencode`. No
 * imports: the sync scripts read this file too.
 */

/** The guard hooks in `.claude/hooks/`. The first one knows the generated files too. */
export const CLAUDE_GUARD_HOOK_FILES = [
  "protect-sensitive.js",
  "protect-sensitive-bash.js",
] as const;

/**
 * The guard hooks in `.codex/hooks/`. The generated files have a hook of their own there: Codex
 * trusts a hook by its entry and its place in `hooks.json`, so merging two could switch guards off
 * in a project until its user trusts them again.
 */
export const CODEX_GUARD_HOOK_FILES = [
  "protect-generated.js",
  "protect-sensitive-bash.js",
  "protect-sensitive.js",
] as const;

/**
 * The least versions of Claude Code for the hooks in the scaffolded `settings.json`. From `claudeCode`
 * on it runs them; an older one does not know `args` and starts `node` with no script. From
 * `claudeCodeBlocks` on, a guard that cannot start blocks the call (`onFailure`); before that the call
 * goes on. Source: Claude Code's changelog.
 */
export const HOOK_REQUIREMENTS = { claudeCode: "2.1.139", claudeCodeBlocks: "2.1.295" } as const;

/** The OpenCode guard plugin, relative to `.opencode/`. */
export const OPENCODE_GUARD_PLUGIN = "plugin/guards.js";
