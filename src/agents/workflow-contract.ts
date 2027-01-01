export const CODEX_REQUIRED_WORKFLOWS = [
  "quickstart",
  "commit",
  "session-end",
  "dev-check",
  "capture",
  "develop-idea",
  "speckit-specify",
  "speckit-clarify",
  "speckit-plan",
  "speckit-tasks",
  "speckit-implement",
  "speckit-converge",
  "speckit-analyze",
  "speckit-checklist",
  "speckit-constitution",
  "speckit-archive",
  "speckit-git-feature",
  "speckit-git-commit",
  "speckit-git-remote",
  "speckit-git-validate",
  "speckit-git-initialize",
  "security-review",
  "release-recover",
] as const;

/**
 * What a guide says that tells Codex how to run any of these. It need not name them all: a project's
 * guide leaves out the skills that only the toolkit's own repository has.
 */
export const CODEX_WORKFLOW_GUIDE_REQUIRED_FRAGMENTS = [
  ".agents/skills",
  ".specify/",
  "trailing text",
  "$ARGUMENTS",
] as const;

const CODEX_REQUIRED_WORKFLOW_SET = new Set<string>(CODEX_REQUIRED_WORKFLOWS);

export function isCodexRequiredWorkflow(name: string): boolean {
  return CODEX_REQUIRED_WORKFLOW_SET.has(name);
}
