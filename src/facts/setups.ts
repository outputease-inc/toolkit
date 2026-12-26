import { listOfferedTargets } from "../agents/target-list";
import type { ScaffoldRecord } from "../marker/schema";
import { buildScaffoldPlan, renderScaffoldAgentFiles } from "../scaffold/scaffold-plan";
import type { AgentTargetId } from "../schema/agent-targets";
import { WORKFLOW_GIT_PREREQ, WORKFLOW_NODE_PREREQ } from "../tree/prereqs";
import { getPreset } from "../tree/presets";
import { isGuard, workflowAgentSchema } from "../workflow/allow-list";
import {
  renderWorkflowFiles,
  renderWorkflowMergeEntries,
  type WorkflowRenderRecord,
} from "../workflow/render";
// The index exports this file's list, so the two load each other. Neither calls the other while it loads.
import {
  DEFAULT_PACKAGE_MANAGER,
  listPermissionPosture,
  listShippedHooks,
  listTargetGuards,
  listWorkflowSettings,
  type PermissionPosture,
  resolvePresetInstall,
  toolkitVersion,
} from "./index";

/**
 * One of the three ways to start, and what it writes into a project. With spec-kit on, as it is unless
 * the user says no, and without the skills that spec-kit brings itself. Every list is in order.
 */
export type SetupFact = {
  /** A web app for Claude Code alone, one for every agent on offer, and the workflow alone. */
  key: "app-claude" | "app-agents" | "workflow";
  /** Whom it can be for. Where there is more than one, the user picks among them. */
  agents: AgentTargetId[];
  /** The command that does it: `outputease <command>`. */
  command: "init" | "workflow";
  /** The files that agents load as their instructions. */
  instructionFiles: string[];
  /** The slash commands, which each of the agents gets in its own place. */
  skills: string[];
  /** The files in `.claude/hooks/` that Claude Code's settings start. */
  claudeHooks: string[];
  /** Those of `agents` that are kept from reading secret files. */
  guardedAgents: AgentTargetId[];
  /** Claude Code's, by name. */
  subagents: string[];
  /** How many rules Claude Code's settings start with. */
  permissions: PermissionPosture;
  mcpServers: string[];
  /** Whether the agents' files are generated from a source in `.agents/`. */
  neutralSource: boolean;
  /** Whether there is a project to run, or only what the agents need. */
  appCode: boolean;
  /** What has to be on the machine of everyone who clones the project. */
  prerequisites: string[];
};

const inOrder = <T extends string>(names: Iterable<T>): T[] =>
  [...names].sort((a, b) => a.localeCompare(b));

/** What `pattern` has in its brackets, for each path that it fits. */
const captured = (paths: readonly string[], pattern: RegExp): string[] =>
  inOrder(paths.flatMap((path) => pattern.exec(path)?.[1] ?? []));

/** What the paths alone tell, which is the same in all three. */
const fromPaths = (paths: readonly string[]) => ({
  skills: captured(paths, /^\.claude\/skills\/([^/]+)\/SKILL\.md$/),
  subagents: captured(paths, /^\.claude\/agents\/([^/]+)\.md$/),
  neutralSource: paths.includes(".agents/generated.manifest.json"),
});

/** The files that agents load without being told to, at the top or in Claude Code's folder for rules. */
const INSTRUCTIONS = /^((?:AGENTS|CLAUDE)\.md|\.claude\/rules\/.+)$/;

function appSetup(key: SetupFact["key"], agents: AgentTargetId[]): SetupFact {
  const preset = getPreset("web-app");
  if (!preset) throw new Error("The presets have no web app");
  const record: ScaffoldRecord = {
    projectName: preset.defaultName,
    leafId: preset.leafId,
    preset: preset.name,
    pm: DEFAULT_PACKAGE_MANAGER,
    scope: "standalone",
    agentTargets: agents,
    specKit: true,
  };
  const { mcp } = buildScaffoldPlan(record, toolkitVersion).templateData;
  const paths = renderScaffoldAgentFiles(record, toolkitVersion).map((file) => file.relativePath);
  const isStarted = ({ events }: { events: string[] }) => events.length > 0;
  return {
    key,
    agents: inOrder(agents),
    command: "init",
    instructionFiles: captured(paths, INSTRUCTIONS),
    ...fromPaths(paths),
    claudeHooks: inOrder(
      listShippedHooks(DEFAULT_PACKAGE_MANAGER)
        .filter(isStarted)
        .map(({ file }) => file),
    ),
    guardedAgents: inOrder(
      listTargetGuards()
        .filter(({ target, files }) => agents.includes(target) && files.length > 0)
        .map(({ target }) => target),
    ),
    permissions: listPermissionPosture(DEFAULT_PACKAGE_MANAGER),
    mcpServers: inOrder(mcp?.servers ?? []),
    appCode: true,
    prerequisites: inOrder(resolvePresetInstall(preset.name).prerequisites),
  };
}

function workflowSetup(): SetupFact {
  const agents = workflowAgentSchema.options;
  const record: WorkflowRenderRecord = {
    workflow: {
      agentTargets: agents,
      specKit: { enabled: true, installedBy: null, primary: null },
      kept: [],
    },
  };
  const paths = renderWorkflowFiles(record, toolkitVersion).map((file) => file.relativePath);
  const entries = renderWorkflowMergeEntries(record).flatMap((file) => file.entries);
  const { ask, deny } = listWorkflowSettings();
  return {
    key: "workflow",
    agents: inOrder(agents),
    command: "workflow",
    instructionFiles: inOrder([
      ...captured(paths, INSTRUCTIONS),
      // Another agent's settings name the file that it is to load.
      ...entries.filter(({ section }) => section === "instructions").map(({ value }) => value),
    ]),
    ...fromPaths(paths),
    claudeHooks: captured(paths, /^\.claude\/hooks\/([^/]+)$/).filter((file) =>
      entries.some(({ value }) => value.endsWith(`/.claude/hooks/${file}`)),
    ),
    guardedAgents: inOrder(
      agents.filter((agent) =>
        paths.some((path) => path.startsWith(`.${agent}/`) && isGuard(path)),
      ),
    ),
    // It pre-approves nothing, and it joins a project whose MCP servers are its own.
    permissions: { allow: 0, ask, deny },
    mcpServers: [],
    appCode: false,
    prerequisites: inOrder([WORKFLOW_GIT_PREREQ.name, WORKFLOW_NODE_PREREQ.name]),
  };
}

/**
 * What each of the three ways to start sets up, in the order of a table that compares them. Worked out
 * from what the commands themselves render, and `setups.test.ts` holds it to the projects they leave.
 */
export function listSetups(): SetupFact[] {
  return [
    appSetup("app-claude", ["claude"]),
    appSetup(
      "app-agents",
      listOfferedTargets().map(({ id }) => id),
    ),
    workflowSetup(),
  ];
}
