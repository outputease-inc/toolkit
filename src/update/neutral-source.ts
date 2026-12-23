import { existsSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_GENERATE_PHASES, readManifestTargets } from "../agents/generate";
import { loadAgentTargets } from "../data/agent-targets-loader";
import type { AgentTarget, AgentTargetId } from "../schema/agent-targets";

/** A neutral source that has instructions but no manifest to say which agents it targets. */
export const NO_MANIFEST_MESSAGE =
  "This project has .agents/ but no .agents/generated.manifest.json, so update cannot tell which agents it targets. Run `outputease agents generate`, then update again.";

/** A manifest that exists and names no agent targets. */
export const NO_MANIFEST_TARGETS_MESSAGE =
  "This project's .agents/generated.manifest.json names no agent targets, so update cannot tell which agents it targets. Run `outputease agents generate --targets <ids>` (for example `--targets claude codex`), then update again.";

/**
 * The agent targets of the project's toolkit neutral source, or null when it has none.
 * `.agents/` is the toolkit's neutral source only when it holds the generated manifest or
 * `instructions/order.json`: other tools also read skills from a bare `.agents/skills/`.
 * A neutral source whose targets cannot be read throws, with the message to show: a missing
 * manifest, a manifest that names no targets, and one that does not parse each say so.
 */
export function readNeutralSourceTargets(projectRoot: string): AgentTargetId[] | null {
  const agentsDir = join(projectRoot, ".agents");
  if (existsSync(join(agentsDir, "generated.manifest.json"))) {
    let targets: AgentTargetId[] | null;
    try {
      targets = readManifestTargets(agentsDir);
    } catch (err) {
      throw new Error(
        `Cannot tell which agents this project targets: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!targets) throw new Error(NO_MANIFEST_TARGETS_MESSAGE);
    return targets;
  }
  if (existsSync(join(agentsDir, "instructions", "order.json"))) {
    throw new Error(NO_MANIFEST_MESSAGE);
  }
  return null;
}

/**
 * The top-level paths a target's generated config lives under, read from its dataset entry:
 * its addendum file, AGENTS.md bridge, MCP config and skill copies or wrappers, each cut to
 * its first segment (`.gemini/settings.json` is `.gemini/`).
 */
function outputRoots(target: AgentTarget): string[] {
  const paths = [
    target.instructions.addendum?.placement.split(":")[0],
    target.instructions.bridge?.file,
    target.mcp.emit?.path,
    target.skills.copyPath,
    target.skills.wrapper?.dir,
  ];
  const roots = paths
    .filter((p): p is string => typeof p === "string" && p !== "")
    .map((p) => (p.includes("/") ? `${p.split("/")[0]}/` : p));
  return [...new Set(roots)];
}

/** What `agents migrate` generates, by its first folder: `.codex`, `AGENTS.md`. */
export function defaultOutputRoots(): string[] {
  const targets = loadAgentTargets().filter((t) => DEFAULT_GENERATE_PHASES.includes(t.phase));
  const roots = targets.flatMap(outputRoots).map((root) => root.replace(/\/$/, ""));
  // AGENTS.md, and the two folders that take a target's own files, are in no target's entry.
  return [...new Set(["AGENTS.md", ".codex", ".opencode", ...roots])];
}

/**
 * What `agents migrate` generates beyond a project's recorded targets. It takes no
 * `--targets`, so it generates for the default set (`DEFAULT_GENERATE_PHASES`), and a later
 * `agents generate --targets` does not delete what it wrote for the others. `outputs` leaves
 * out any path a recorded target also writes.
 */
export function migrateExtras(
  recorded: readonly string[],
  targets: readonly AgentTarget[] = loadAgentTargets(),
): { targets: string[]; outputs: string[] } {
  const extra = targets.filter(
    (t) => DEFAULT_GENERATE_PHASES.includes(t.phase) && !recorded.includes(t.id),
  );
  const kept = new Set(targets.filter((t) => recorded.includes(t.id)).flatMap(outputRoots));
  const outputs = [...new Set(extra.flatMap(outputRoots))].filter((root) => !kept.has(root));
  return { targets: extra.map((t) => t.id), outputs };
}

/** "a", "a and b", "a, b and c". */
function listed(items: readonly string[]): string {
  return items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The refusal for a project whose record targets more than Claude but which has no neutral
 * source. Restoring `.agents/` from git comes first. Rebuilding it with `agents migrate`
 * generates for the default targets, so the steps then regenerate for the recorded targets,
 * name what to delete for the rest, and drop the marker's baseline so the next update adds
 * back what went with `.agents/`. `agentsDirExists`: a hand-made `.agents/` is there, which
 * `agents migrate` refuses to run over.
 */
export function noNeutralSourceMessage(
  recorded: readonly string[],
  agentsDirExists: boolean,
  targets: readonly AgentTarget[] = loadAgentTargets(),
): string {
  const unsourced =
    "has no .agents/ neutral source (no .agents/generated.manifest.json or .agents/instructions/order.json), so update cannot refresh its agent files.";
  const restore = "Restore .agents/ from git (`git checkout HEAD -- .agents`)";
  // `.outputease` comes with a cloned repository, so its targets are untrusted: a command to
  // paste is built only from ids the toolkit knows, and anything else is shown JSON-quoted.
  const known = new Set<string>(targets.map((t) => t.id));
  const unknown = recorded.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    return `This project's marker lists unrecognised agent targets (${unknown.map((id) => JSON.stringify(id)).join(", ")}) and the project ${unsourced} ${restore}, or correct agentTargets in .outputease, then update again.`;
  }
  const extras = migrateExtras(recorded, targets);
  const rebuild = [
    ...(agentsDirExists ? ["move the existing .agents/ aside"] : []),
    "run `outputease agents migrate`",
  ].join(", ");
  const cleanup =
    extras.targets.length > 0
      ? ` agents migrate also generates config for ${listed(extras.targets)}, which this project does not record, and agents generate does not delete it: delete whichever of ${listed(extras.outputs)} it wrote.`
      : "";
  // `--targets <ids...>` is a variadic option: the ids are space-separated (a comma-joined
  // list reaches generate as one id that matches no target).
  // The baseline still records the toolkit's files under the lost .agents/ (the agents'
  // passthrough under .agents/targets/), which agents migrate does not rebuild, so update would
  // keep them as deleted. Without a baseline, update adds every missing toolkit file back.
  const dropBaseline =
    'Last, delete the "files" key from .outputease, so that update adds back the toolkit files that went with .agents/, then update again.';
  return `This project targets ${recorded.join(", ")} but ${unsourced} ${restore}, then update again. If .agents/ was never committed, ${rebuild}, then \`outputease agents generate --targets ${recorded.join(" ")}\`.${cleanup} ${dropBaseline}`;
}
