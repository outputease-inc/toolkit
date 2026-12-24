/**
 * Spec-kit's skills for the agents of a workflow project that spec-kit itself wrote none for (spec
 * 016, data-model §7; FR-037, D14).
 *
 * `specify init` writes for one agent. Where that is Claude Code, one copy in `.agents/skills/` serves
 * Codex and OpenCode, which both read that folder. Where it is Codex, OpenCode reads Codex's own.
 *
 * All of it happens in a temporary folder (L68). What goes from there into the project is for
 * `speckit.ts` to say.
 */
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { integrationManifest } from "../agents/migrate";
import { insertCodexAdapter } from "../speckit/codex-bridge";
import { WORKFLOW_SKILLS, type WorkflowAgent } from "./allow-list";

/** Where spec-kit puts its skills for an agent, or its commands. */
export const SPEC_KIT_FOLDERS = {
  claude: ".claude/skills/",
  codex: ".agents/skills/",
  opencode: ".opencode/commands/",
} as const satisfies Record<WorkflowAgent, string>;

/** How the name of each of those starts. */
const SPEC_KIT_NAMES = {
  claude: "speckit-",
  codex: "speckit-",
  opencode: "speckit.",
} as const satisfies Record<WorkflowAgent, string>;

/** Whether these agents need copies of what spec-kit writes for `primary`. */
export const needsCopies = (primary: WorkflowAgent, agents: readonly WorkflowAgent[]): boolean =>
  primary === "claude" && agents.some((agent) => agent !== "claude");

const manifestSchema = z.object({ files: z.record(z.string(), z.unknown()) });

/** The paths in spec-kit's manifest for an agent, or none where there is no manifest to read. */
function listed(root: string, agent: WorkflowAgent): string[] {
  try {
    const text = integrationManifest(root, agent) ?? "";
    return Object.keys(manifestSchema.parse(JSON.parse(text)).files);
  } catch {
    return [];
  }
}

function isFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Those of `paths`, which a manifest or a record names, that can be spec-kit's for the agent it was
 * installed for: in that agent's own folder, with a name of spec-kit's, and none of a skill that the
 * toolkit has, such as speckit-archive.
 */
export function specKitsOwn(paths: readonly string[], primary: WorkflowAgent): string[] {
  const folder = SPEC_KIT_FOLDERS[primary];
  return paths.filter((path) => {
    if (!path.startsWith(folder + SPEC_KIT_NAMES[primary])) return false;
    const names = path.slice(folder.length).split(/[\\/]/);
    const isPlain = names.every((name) => name !== "" && name !== "." && name !== "..");
    const skill = names[0]?.replace(/\.md$/, "");
    return isPlain && !WORKFLOW_SKILLS.some((name) => name === skill);
  });
}

/** What spec-kit's own list in `root` says that it has for the agent it was installed for. */
export const specKitsListed = (root: string, primary: WorkflowAgent): string[] =>
  specKitsOwn(listed(root, primary), primary);

/** Where the copy of one of Claude Code's goes. */
export const copyOf = (path: string): string =>
  path.replace(SPEC_KIT_FOLDERS.claude, SPEC_KIT_FOLDERS.codex);

/** Makes the copy of one of Claude Code's in `root`, in the form that Codex needs, and returns its path. */
export function copyForOthers(root: string, path: string): string {
  const copy = copyOf(path);
  const [from, to] = [join(root, path), join(root, copy)];
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  // The skill itself, and not a file below it.
  if (/^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(path)) {
    writeFileSync(to, insertCodexAdapter(readFileSync(from, "utf8")));
  }
  return copy;
}

/**
 * Makes the copies that these agents need, and returns every path of spec-kit's in the agents'
 * folders, the copies included, in path order.
 */
export function bridgeSpecKit(
  root: string,
  primary: WorkflowAgent,
  agents: readonly WorkflowAgent[],
): string[] {
  const own = specKitsListed(root, primary).filter((path) => isFile(join(root, path)));
  const copies = needsCopies(primary, agents) ? own : [];
  return [...own, ...copies.map((path) => copyForOthers(root, path))].sort();
}
