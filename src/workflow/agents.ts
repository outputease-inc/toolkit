/**
 * Choosing a workflow project's agents: the `--agents` flag, and the question asked without it
 * (contracts/cli-workflow.md §1 and §2 step 5; D2).
 *
 * The question has a module of its own because a test reads `init`'s action as text, and expects
 * its two multiselects and no third.
 */
import { type MultiSelectOptions, multiselect } from "@clack/prompts";
import { loadAgentTargets } from "../data/agent-targets-loader";
import { type WorkflowAgent, workflowAgentSchema } from "./allow-list";
import { normaliseAgents } from "./record";
import type { Refusal } from "./situation";

const AGENTS = workflowAgentSchema.options;
const isAgent = (id: string): id is WorkflowAgent => workflowAgentSchema.safeParse(id).success;

/** The agent's name as its maker writes it, from the agent dataset. */
export function agentLabel(agent: WorkflowAgent): string {
  const target = loadAgentTargets().find(({ id }) => id === agent);
  if (target === undefined) throw new Error(`The agent dataset has no entry for ${agent}.`);
  return target.displayName;
}

/**
 * Reads `--agents`: one value, with commas between the agents, or spaces. In PowerShell, the wrapper
 * that npm installs passes `claude,codex` on as `claude codex`.
 */
export function parseAgents(value: string): { kind: "agents"; agents: WorkflowAgent[] } | Refusal {
  const ids = value.split(/[\s,]+/).filter((id) => id !== "");
  const unknown = [...new Set(ids.filter((id) => !isAgent(id)))];
  if (ids.length > 0 && unknown.length === 0) {
    return { kind: "agents", agents: normaliseAgents(ids.filter(isAgent)) };
  }
  const fault =
    unknown.length > 0
      ? `--agents does not accept ${unknown.map((id) => JSON.stringify(id)).join(", ")}.`
      : "--agents needs at least one agent.";
  return {
    kind: "refuse",
    exitCode: 2,
    message: `${fault} Choose from ${AGENTS.join(", ")}, with a comma between two, for example: --agents ${AGENTS.join(",")}`,
  };
}

/** Asks for the agents, starting from `preselected`. Null when the user cancels. */
export async function pickAgents(
  preselected: readonly WorkflowAgent[],
  ask: (
    question: MultiSelectOptions<WorkflowAgent>,
  ) => Promise<WorkflowAgent[] | symbol> = multiselect,
): Promise<WorkflowAgent[] | null> {
  const picked = await ask({
    message: "Which agents will work in this project?",
    options: AGENTS.map((agent) => ({ value: agent, label: agentLabel(agent) })),
    initialValues: [...preselected],
    required: true,
  });
  return typeof picked === "symbol" ? null : normaliseAgents(picked);
}
