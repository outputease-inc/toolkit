/**
 * The guard copies a Codex or OpenCode scaffold receives (decision 6 = 1). The secret and
 * generated-file guards exist as three copies: the Claude hooks, the Codex hooks and the
 * OpenCode plugin. `scripts/sync-templates.ts` mirrors the Codex and OpenCode ones into the
 * payload, and the scaffold seed copies them into `.agents/targets/codex` and
 * `.agents/targets/opencode`. No imports: the sync scripts read this file too.
 */

/** Guard hook file names, the same in `.claude/hooks/` and `.codex/hooks/`. */
export const GUARD_HOOK_FILES = [
  "protect-generated.js",
  "protect-sensitive-bash.js",
  "protect-sensitive.js",
] as const;

/** The OpenCode guard plugin, relative to `.opencode/`. */
export const OPENCODE_GUARD_PLUGIN = "plugin/guards.js";
