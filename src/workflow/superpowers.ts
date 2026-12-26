/**
 * How each agent installs the superpowers plugin (contracts/cli-workflow.md §5; FR-016).
 *
 * The one table of these lines. The setup writes no plugin install script, so it prints them, and
 * the plugin stays optional: the rules text says what to do without it.
 */
import { loadAgentStacks } from "../data/agent-stacks-loader";
import type { WorkflowAgent } from "./allow-list";

/** The command `outputease init` puts in an app scaffold's install script. */
function claudeCommand(): string {
  const plugin = loadAgentStacks().find(({ tool }) => tool === "superpowers");
  if (plugin === undefined) throw new Error("The agent stacks dataset has no superpowers entry.");
  return plugin.installCommand;
}

const INSTALL: Record<WorkflowAgent, () => string> = {
  claude: claudeCommand,
  codex: () => "type /plugins, then use Install Plugin on Superpowers",
  opencode: () =>
    "ask it to follow https://raw.githubusercontent.com/obra/superpowers/refs/heads/main/.opencode/INSTALL.md",
};

/** What the user runs, types or asks for to give `agent` the plugin, on one line. */
export function superpowersInstall(agent: WorkflowAgent): string {
  return INSTALL[agent]();
}
