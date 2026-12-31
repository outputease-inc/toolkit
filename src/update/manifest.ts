import { z } from "zod";
import { SECRET_SCAN } from "../agents/secret-scan";

/**
 * The project paths `outputease update` compares and may write. Paths are project-relative
 * on both sides: the rendered files are staged at the paths they would have in the project.
 */
export const UpdateScopeSchema = z
  .object({
    directories: z.array(z.string()).readonly(),
    rootFiles: z.array(z.string()).readonly(),
  })
  .strict();

export type UpdateScope = z.infer<typeof UpdateScopeSchema>;

export const UPDATE_SCOPE: UpdateScope = {
  directories: [".claude"],
  rootFiles: [".mcp.json", SECRET_SCAN],
} as const;

/**
 * What the toolkit's templates refresh in a multi-agent project (spec 008): its own part of
 * the neutral source, the skills and the agents' files, with the script that the skills start,
 * and NEVER `.agents/instructions/` (project-owned) or `.agents/mcp/` (user-owned). The generated
 * files (`.claude/`, `.codex/`, `.mcp.json`, `AGENTS.md`, …) are compared too, but against the
 * manifest of `agents generate` and not the templates (`generated.ts`), so their paths are not
 * here.
 *
 * `.specify` left this scope (and UPDATE_SCOPE) with the ask-4 payload gate: spec-kit
 * is no longer vendored, so the toolkit renders nothing there. Refresh moved to
 * `outputease speckit refresh` plus the update-time prompt (design §5.7).
 */
export const MULTI_AGENT_UPDATE_SCOPE: UpdateScope = {
  directories: [".agents/skills", ".agents/targets"],
  rootFiles: [SECRET_SCAN],
} as const;

/**
 * Update scope for a workflow project (spec 016), whatever its agents: a second fence behind the
 * render, which decides what is planned. So it stops short of what is the user's in the same
 * folders. `.claude/settings.json` and its like are merged and never diffed, and the toolkit's
 * files in `.outputease-workflow/` are named one by one, because `config.json` there is theirs.
 */
export const WORKFLOW_UPDATE_SCOPE: UpdateScope = {
  directories: [
    ".agents/skills",
    ".claude/hooks",
    ".claude/rules",
    ".claude/skills",
    ".codex/hooks",
    ".codex/rules",
    ".opencode/commands",
    ".opencode/plugin",
  ],
  rootFiles: [
    ".outputease-workflow/commit-msg.cjs",
    // Not rendered any more: /session-end has its steps. An older project still has it, and the
    // update names a dropped file only while its path is in scope.
    ".outputease-workflow/procedure-task-verification.md",
    SECRET_SCAN,
    ".outputease-workflow/setup.cjs",
    ".outputease-workflow/workflow-rules.md",
  ],
} as const;

/**
 * The update scope for a project's recorded agent targets: none without agents, the
 * Claude tree for a Claude-only project, otherwise the multi-agent neutral source.
 */
export function updateScopeFor(agentTargets: readonly string[]): UpdateScope | null {
  if (agentTargets.length === 0) return null;
  if (agentTargets.length === 1 && agentTargets[0] === "claude") return UPDATE_SCOPE;
  return MULTI_AGENT_UPDATE_SCOPE;
}

export function isPathInScope(relativePath: string, scope: UpdateScope = UPDATE_SCOPE): boolean {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (normalized === "" || normalized.startsWith("..")) {
    return false;
  }
  if (scope.rootFiles.includes(normalized)) {
    return true;
  }
  return scope.directories.some((dir) => {
    const prefix = `${dir}/`;
    return normalized === dir || normalized.startsWith(prefix);
  });
}
