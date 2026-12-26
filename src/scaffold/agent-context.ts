import type { McpServerDef } from "../agents/source-schemas";
import { loadAgentStacks } from "../data/agent-stacks-loader";
import type { AgentStackEntry, AgentStackMcpConfig } from "../schema/agent-stacks";

/**
 * Every condition `activateConditions` below can switch on, and therefore the
 * only conditions a dataset entry may carry: an entry conditioned on anything
 * else can never install, whatever its `selectionMode` says. `playwright` sat
 * at `auto-included` with a working `mcpConfig` and `condition:
 * "has_e2e_tests"`, which nothing here produces, so it never once reached a
 * generated `.mcp.json`. `validate-agent-stacks.ts` enforces this per entry.
 *
 * Dev-stacks carries its own version of this invariant:
 * `DEV_STACK_ACTIVATABLE_CONDITIONS` in `context.ts`, the conditions
 * `resolveStack` switches on, enforced by `validate-dev-stacks.ts` Rule 25 for
 * always-included and auto-included entries.
 */
export const ACTIVATABLE_CONDITIONS: readonly string[] = [
  "always",
  "optional",
  "has_frontend",
  "backend:supabase",
];

/** The conditions one project shape switches on. Union over all shapes === ACTIVATABLE_CONDITIONS. */
function activateConditions(platformKey: string, backend?: string): Set<string> {
  // `optional` is not an exclusion mechanism: it passes here for every project,
  // and `selectionMode: "selectable"` is what keeps those entries out of the
  // automatic install.
  const active = new Set<string>(["always", "optional"]);
  if (platformKey !== "tooling") {
    active.add("has_frontend");
  }
  if (backend === "supabase") {
    active.add("backend:supabase");
  }
  return active;
}

/**
 * Resolve the agent stack for a given project context.
 *
 * Filters `agent-stacks.json` by active conditions and platform flags,
 * paralleling how `resolveStack()` in `context.ts` filters dev-stacks.
 */
export function resolveAgentStack(platformKey: string, backend?: string): AgentStackEntry[] {
  const allAgents = loadAgentStacks();
  const activeConditions = activateConditions(platformKey, backend);

  // Filter agents by condition and platform
  return allAgents.filter((agent) => {
    const conditionMatch = activeConditions.has(agent.condition);
    const platformMatch = agent.platforms[platformKey as keyof typeof agent.platforms] === true;
    return conditionMatch && platformMatch;
  });
}

/** Which package runner a scaffolded project's stdio MCP servers launch through. */
export type McpRuntime = "bun" | "node";

const PACKAGE_RUNNER: Record<McpRuntime, string> = { bun: "bunx", node: "npx" };

/** The MCP runtime for a package manager: bun only for bun, node for npm, pnpm and yarn. */
export function mcpRuntimeForPm(pm: string): McpRuntime {
  return pm === "bun" ? "bun" : "node";
}

/** One dataset `mcpConfig` as a neutral server definition, carrying only its transport's fields. */
function toMcpServerDef(name: string, config: NonNullable<AgentStackMcpConfig>): McpServerDef {
  if (config.type === "stdio") {
    const server: McpServerDef = {
      name,
      transport: "stdio",
      command: config.command,
      args: config.args,
    };
    if (config.env) server.env = config.env;
    return server;
  }
  const server: McpServerDef = { name, transport: config.type, url: config.url };
  if (config.headers) server.headers = config.headers;
  return server;
}

/**
 * The neutral MCP server definitions for every entry that carries an
 * `mcpConfig` and installs without being picked (`selectionMode` is not
 * `selectable`), in dataset order. This is what the scaffold writes to
 * `.agents/mcp/servers.json` and every target's MCP config is emitted from.
 */
export function getMcpServerDefs(agents: AgentStackEntry[], runtime: McpRuntime): McpServerDef[] {
  const servers: McpServerDef[] = [];
  for (const agent of agents) {
    if (agent.mcpConfig && agent.selectionMode !== "selectable") {
      const server = toMcpServerDef(agent.tool, agent.mcpConfig);
      if (server.transport === "stdio" && (server.command === "bunx" || server.command === "npx")) {
        server.command = PACKAGE_RUNNER[runtime];
      }
      servers.push(server);
    }
  }
  return servers;
}

/**
 * Get selectable plugin entries (the optional pool), ordered by tier.
 */
export function getOptionalPluginEntries(agents: AgentStackEntry[]): AgentStackEntry[] {
  return agents
    .filter((a) => a.category === "plugin" && a.selectionMode === "selectable")
    .sort((a, b) => Number(a.tier) - Number(b.tier));
}

/** What the plugin install script does with each plugin of a project. */
export interface PluginChoice {
  /** The script installs these. */
  active: AgentStackEntry[];
  /** The script lists these behind a `#`. */
  offered: AgentStackEntry[];
}

/**
 * The plugins of a project, by whether its script installs them: those that every project of its
 * kind gets, then the optional ones that the user picked. The script and SETUP.md both read this.
 */
export function choosePlugins(
  agents: AgentStackEntry[],
  selectedPlugins: string[] = [],
): PluginChoice {
  const required = agents
    .filter(
      (a) =>
        a.category === "plugin" &&
        (a.selectionMode === "always-included" || a.selectionMode === "auto-included"),
    )
    .sort((a, b) => Number(a.tier) - Number(b.tier));
  const optional = getOptionalPluginEntries(agents);
  const selected = new Set(selectedPlugins);
  return {
    active: [...required, ...optional.filter((a) => selected.has(a.tool))],
    offered: optional.filter((a) => !selected.has(a.tool)),
  };
}

/** Where init writes the plugin install script, relative to the project root. */
export const PLUGIN_INSTALL_SCRIPT_PATH = "scripts/install-claude-plugins.sh";

/**
 * The Claude Code scope every line of the plugin install script names, so nothing
 * installs at the CLI's default `user` (machine-wide) scope. `project` writes the
 * committed `.claude/settings.json`; `local` writes the gitignored
 * `.claude/settings.local.json`, which a multi-agent scaffold needs because its
 * `.claude/settings.json` is generated from `.agents/` and `agents check` would
 * flag an edit to it.
 */
export type PluginInstallScope = "project" | "local";

/**
 * Render the install lines for one plugin: a marketplace-add line first when
 * the plugin lives outside claude-plugins-official (deduped via `seen`),
 * then the install command, each ending in ` --scope <scope>`. `prefix`
 * comments the lines out ("# ") for the optional block. The dataset's
 * `installCommand` stays scope-free; the scope is appended here.
 */
function pluginInstallLines(
  entry: AgentStackEntry,
  seen: Set<string>,
  prefix: string,
  scope: PluginInstallScope,
): string[] {
  const lines: string[] = [];
  if (entry.marketplace && !seen.has(entry.marketplace)) {
    seen.add(entry.marketplace);
    lines.push(`${prefix}claude plugin marketplace add ${entry.marketplace} --scope ${scope}`);
  }
  lines.push(`${prefix}${entry.installCommand} --scope ${scope}`);
  return lines;
}

/**
 * Generate the install-claude-plugins.sh script content from resolved agents.
 */
export function generatePluginInstallScript(
  agents: AgentStackEntry[],
  selectedPlugins: string[] = [],
  scope: PluginInstallScope = "project",
): string {
  const { active, offered } = choosePlugins(agents, selectedPlugins);
  const seenActive = new Set<string>();
  const activeLines = active.flatMap((a) => pluginInstallLines(a, seenActive, "", scope));
  const seenCommented = new Set<string>();
  const optionalLines = offered.flatMap((a) => pluginInstallLines(a, seenCommented, "# ", scope));

  const scopeNote =
    scope === "project"
      ? "# Project scope: enablement is written to .claude/settings.json; commit it for teammates."
      : "# Local scope: enablement is written to .claude/settings.local.json, for you in this clone.";

  const lines = [
    "#!/usr/bin/env bash",
    "# Auto-generated by outputease init: installs this project's Claude Code plugins.",
    scopeNote,
    `# Nothing installs machine-wide. Run it from anywhere: bash ${PLUGIN_INSTALL_SCRIPT_PATH}`,
    "#",
    "# On Windows without Git Bash or WSL this .sh will not run natively. Open a terminal",
    "# at the project root and paste the `claude ...` lines below instead.",
    "",
    "set -euo pipefail",
    'cd "$(dirname "$0")/.."',
    "",
    ...activeLines,
    ...(optionalLines.length > 0
      ? ["", "# Optional plugins (uncomment to install)", ...optionalLines]
      : []),
    "",
    offered.length > 0
      ? 'echo "Done. A plugin that is behind a # in this script was not installed."'
      : 'echo "All plugins installed."',
    "",
  ];
  return lines.join("\n");
}
