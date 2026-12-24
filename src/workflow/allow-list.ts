/**
 * What the workflow-only setup ships from the payload (FR-009, FR-011; data-model §5).
 *
 * The payload (`templates/payload/`) is written for app scaffolds. A workflow project receives
 * only the files classified `workflow` here, so this module is an allow list: a payload file it
 * does not name ships to no workflow project, and `workflow-payload-classification.test.ts` fails
 * until the file has a class.
 *
 * It covers the payload only. Everything under `templates/workflow/` is a workflow file by
 * construction, and that includes the OpenCode guard plugin and Claude Code's file guard (the
 * payload's own copies bundle the generated-file guard) and Codex's `hooks.json`.
 */
import type { z } from "zod";
import type { CLAUDE_GUARD_HOOK_FILES } from "../agents/guard-files";
import { agentTargetIdSchema } from "../schema/agent-targets";
import { RITUAL_ROSTER } from "./ritual-roster";

/** The agents a workflow project can choose, in the order the record stores them (data-model §1). */
export const workflowAgentSchema = agentTargetIdSchema.extract(["claude", "codex", "opencode"]);

export type WorkflowAgent = z.infer<typeof workflowAgentSchema>;

/** What decides which files a project receives: its agents, and whether spec-kit is on. */
export interface WorkflowSelection {
  readonly agents: readonly WorkflowAgent[];
  readonly specKit: boolean;
}

/**
 * Every skill a workflow project can receive: the ritual roster, plus the two that ship as app
 * scaffolds have them. `workflowSkills` narrows it to one project.
 */
export const WORKFLOW_SKILLS = [...RITUAL_ROSTER, "recover", "security-review"] as const;

export type WorkflowSkill = (typeof WORKFLOW_SKILLS)[number];

/**
 * The language-neutral guards, by hook file name in the payload. In a project they take `.cjs`.
 * OpenCode's equivalent is one plugin file under `templates/workflow/`. The generated-file guard is
 * left out: a workflow project has no generated-file manifest to guard. So Codex's hook for it stays
 * behind, and Claude Code's protect-sensitive.js comes from `templates/workflow/` without that part.
 */
export const WORKFLOW_GUARDS = [
  "protect-sensitive.js",
  "protect-sensitive-bash.js",
] as const satisfies readonly (typeof CLAUDE_GUARD_HOOK_FILES)[number][];

/** Where a payload file lands in a workflow project, and the choices that put it there. */
export interface PayloadLanding {
  /** Project-relative path, with forward slashes. */
  readonly path: string;
  /** Written when the project chose any of these agents. */
  readonly agents: readonly WorkflowAgent[];
  /** Written only with spec-kit on. */
  readonly needsSpecKit: boolean;
}

/**
 * One payload file and its class. `file` is relative to `templates/payload/`, with forward slashes.
 *
 * - `workflow`: ships to workflow projects, and possibly to app scaffolds too.
 * - `app-only`: ships to app scaffolds only.
 * - `excluded`: neither path copies it.
 *
 * A landing is where the file's own text goes. What is derived from a skill's text (Codex's
 * `agents/openai.yaml`, OpenCode's command file) is the renderer's to work out.
 */
export type PayloadEntry =
  | {
      readonly file: string;
      readonly class: "workflow";
      readonly landings: readonly PayloadLanding[];
    }
  | {
      readonly file: string;
      readonly class: "app-only" | "excluded";
      readonly reason: string;
    };

/** Spec-kit-shaped skills ship only where spec-kit does, the same rule app scaffolds follow. */
const needsSpecKit = (skill: string): boolean => skill.startsWith("speckit-");

/** A skill's text lands in Claude Code's folder, in the `.agents/` folder the other two read, or both. */
function skillEntry(
  payloadAgent: "claude" | "codex",
  skill: WorkflowSkill,
  folders: readonly (".claude" | ".agents")[],
): PayloadEntry {
  return {
    file: `${payloadAgent}/skills/${skill}/SKILL.md`,
    class: "workflow",
    landings: folders.map((folder) => ({
      path: `${folder}/skills/${skill}/SKILL.md`,
      agents: folder === ".claude" ? ["claude"] : ["codex", "opencode"],
      needsSpecKit: needsSpecKit(skill),
    })),
  };
}

/** Files that land under the agent's own dotted folder, at the same path unless `rename` says. */
function agentFiles(
  agent: "claude" | "codex",
  files: readonly string[],
  rename = (file: string) => file,
): PayloadEntry[] {
  return files.map((file) => ({
    file: `${agent}/${file}`,
    class: "workflow",
    landings: [{ path: `.${agent}/${rename(file)}`, agents: [agent], needsSpecKit: false }],
  }));
}

/**
 * Node.js reads no package.json for a `.cjs` file. So a guard runs whatever the project's says, and
 * also when it cannot be read, and the user's own hooks are left to the project (L51).
 */
const asCommonJs = (file: string) => file.replace(/\.js$/, ".cjs");

function notShipped(
  payloadClass: "app-only" | "excluded",
  reason: string,
  files: readonly string[],
): PayloadEntry[] {
  return files.map((file) => ({ file, class: payloadClass, reason }));
}

const GUARD_FILES = WORKFLOW_GUARDS.map((file) => `hooks/${file}`);

/** Whether one of the toolkit's own files in a project is a guard. OpenCode has its own ones in a plugin. */
export const isGuard = (path: string): boolean =>
  path === ".opencode/plugin/guards.js" ||
  GUARD_FILES.some((file) => path.endsWith(`/${asCommonJs(file)}`));

/**
 * Every file under `templates/payload/`, each with one class. Each file is named: no entry covers
 * a folder or a pattern, so a new payload file always needs a decision here.
 */
export const PAYLOAD_CLASSIFICATION: readonly PayloadEntry[] = [
  // speckit-archive has a body of its own for Codex, and that one is the `.agents/` copy.
  ...WORKFLOW_SKILLS.map((skill) =>
    skillEntry("claude", skill, skill === "speckit-archive" ? [".claude"] : [".claude", ".agents"]),
  ),
  skillEntry("codex", "speckit-archive", [".agents"]),
  ...agentFiles("claude", ["hooks/protect-sensitive-bash.js"], asCommonJs),
  ...agentFiles("codex", GUARD_FILES, asCommonJs),
  ...agentFiles("codex", ["rules/push-consent.rules"]),

  ...notShipped("app-only", "a skill for JavaScript or UI projects", [
    "claude/skills/a11y-review/SKILL.md",
    "claude/skills/gen-test/SKILL.md",
    "claude/skills/new-component/SKILL.md",
  ]),
  ...notShipped("app-only", "an index that names skills and agents left out here", [
    "claude/docs/AGENTS-INDEX.md",
    "claude/skills/INDEX.md",
  ]),
  ...notShipped("app-only", "a template for writing skills, which no workflow skill needs", [
    "claude/skills/_TEMPLATE.md",
  ]),
  ...notShipped("app-only", "a doc no workflow skill points at", ["claude/docs/REVIEW-TOOLS.md"]),
  ...notShipped("app-only", "a subagent; workflow projects get none", [
    "claude/agents/accessibility-reviewer.md",
    "claude/agents/dependency-auditor.md",
    "claude/agents/i18n-reviewer.md",
    "claude/agents/test-writer.md",
    "codex/agents/accessibility-reviewer.toml",
    "codex/agents/dependency-auditor.toml",
    "codex/agents/i18n-reviewer.toml",
    "codex/agents/test-writer.toml",
  ]),
  ...notShipped("app-only", "a hook for JavaScript projects", [
    "claude/hooks/after-edit.js",
    "claude/hooks/batch-typecheck.js",
  ]),
  // An app scaffold owns its hooks folders. In a project of the user's, this file would turn a hook
  // of theirs that is an ES module into one that does not run (L51).
  ...notShipped("app-only", "would decide the kind of module for the user's own hooks too", [
    "claude/hooks/package.json",
    "codex/hooks/package.json",
  ]),
  ...notShipped("app-only", "guards generated files, which a workflow project has none of", [
    "codex/hooks/protect-generated.js",
  ]),
  ...notShipped(
    "app-only",
    "wires or bundles the generated-file guard; templates/workflow/ has its own",
    ["claude/hooks/protect-sensitive.js", "codex/hooks.json", "opencode/plugin/guards.js"],
  ),
  ...notShipped("app-only", "describes the generated agent setup of an app scaffold", [
    "codex/README.md",
  ]),
  ...notShipped("app-only", "workflow projects get no MCP servers", ["mcp.json"]),

  ...notShipped("excluded", "app scaffolds and workflow projects each render their own settings", [
    "claude/settings.json",
  ]),
];

/** The skills one project receives, in name order. The agents do not change the set. */
export function workflowSkills({ specKit }: Pick<WorkflowSelection, "specKit">): WorkflowSkill[] {
  return WORKFLOW_SKILLS.filter((skill) => specKit || !needsSpecKit(skill)).sort();
}

/** One payload file to write into a project. */
export interface WorkflowPayloadFile {
  /** Relative to `templates/payload/`, with forward slashes. */
  readonly payloadFile: string;
  /** Project-relative path, with forward slashes. */
  readonly projectPath: string;
}

/** The payload files one project receives, one per landing path, in project path order. */
export function workflowPayloadFiles({
  agents,
  specKit,
}: WorkflowSelection): WorkflowPayloadFile[] {
  return PAYLOAD_CLASSIFICATION.flatMap((entry) =>
    entry.class === "workflow"
      ? entry.landings
          .filter((to) => to.agents.some((agent) => agents.includes(agent)))
          .filter((to) => specKit || !to.needsSpecKit)
          .map((to) => ({ payloadFile: entry.file, projectPath: to.path }))
      : [],
  ).sort((a, b) => (a.projectPath < b.projectPath ? -1 : 1));
}
