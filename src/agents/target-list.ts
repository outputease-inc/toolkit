import { loadAgentTargets } from "../data/agent-targets-loader";
import type { AgentTarget, AgentTargetId } from "../schema/agent-targets";

/** Every agent target id that the mapping table defines (the valid `--agents` and `--targets` values). */
export function listAgentTargetIds(): AgentTargetId[] {
  return loadAgentTargets().map((t) => t.id);
}

/**
 * The agents to name wherever the user chooses among them. `--agents` and `--targets` take the others too,
 * for the scripts and the projects that have one.
 */
export function listOfferedTargets(): AgentTarget[] {
  return loadAgentTargets().filter(({ offered }) => offered !== false);
}

const offeredIds = (): AgentTargetId[] => listOfferedTargets().map(({ id }) => id);

/** Flatten the value of a flag that takes ids (accepts both `a b` and `a,b` forms). */
export function splitTargetIds(given: readonly string[]): string[] {
  return given
    .flatMap((a) => a.split(","))
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Validate a selection of agent target ids against the mapping table (R10).
 * Deduplicates, preserves order, and reports any ids the dataset doesn't define
 * so `init` can fail fast on a typo rather than silently emit nothing for it.
 */
export function resolveAgentTargets(ids: string[]): {
  valid: AgentTargetId[];
  unknown: string[];
} {
  const known = new Set(listAgentTargetIds());
  const valid: AgentTargetId[] = [];
  const unknown: string[] = [];
  for (const id of ids) {
    if (known.has(id as AgentTargetId)) {
      if (!valid.includes(id as AgentTargetId)) valid.push(id as AgentTargetId);
    } else if (!unknown.includes(id)) {
      unknown.push(id);
    }
  }
  return { valid, unknown };
}

/** What a command says of ids that it does not know, with those that it offers. */
export function unknownTargetsMessage(
  unknown: readonly string[],
  offers: readonly AgentTargetId[] = offeredIds(),
): string {
  return `Unknown agent target(s): ${unknown.join(", ")}. Valid: ${offers.join(", ")}`;
}

/**
 * The agents of a `--targets` flag. Throws, with the message to show, where one is unknown or none is
 * named: a run for no agent at all would end as a success, and `generate` would record that the project has
 * none.
 */
export function targetsFromFlag(
  given: readonly string[],
  offers: readonly AgentTargetId[] = offeredIds(),
): AgentTargetId[] {
  const { valid, unknown } = resolveAgentTargets(splitTargetIds(given));
  if (unknown.length > 0) throw new Error(unknownTargetsMessage(unknown, offers));
  if (valid.length === 0) {
    throw new Error(`Name at least one agent with --targets. Valid: ${offers.join(", ")}`);
  }
  return valid;
}
