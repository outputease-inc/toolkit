import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { entryAt, isInProject } from "../scaffold/writer";
import { hasNeutralSource } from "../update/neutral-source";
import { OVERLAY_RULES } from "./overlay";

/**
 * Where specify puts each agent's commands, at the version in `pin.ts`, whose test holds the two together:
 * the `folder` and `commands_subdir` of its integrations. It refuses an agent that is not among them.
 */
const COMMAND_FOLDERS: Readonly<Record<string, readonly string[]>> = {
  agy: [".agents/skills"],
  amp: [".agents/commands"],
  auggie: [".augment/commands"],
  bob: [".bob/commands"],
  claude: [".claude/skills"],
  cline: [".clinerules/workflows"],
  codebuddy: [".codebuddy/commands"],
  codex: [".agents/skills"],
  copilot: [".github/agents", ".github/prompts", ".github/skills"],
  "cursor-agent": [".cursor/skills"],
  devin: [".devin/skills"],
  firebender: [".firebender/commands"],
  forge: [".forge/commands"],
  gemini: [".gemini/commands"],
  goose: [".goose/recipes"],
  hermes: [".hermes/skills"],
  junie: [".junie/commands"],
  kilocode: [".kilocode/workflows"],
  kimi: [".kimi-code/skills", ".kimi/skills"],
  "kiro-cli": [".kiro/prompts"],
  lingma: [".lingma/skills"],
  omp: [".omp/commands"],
  opencode: [".opencode/commands"],
  pi: [".pi/prompts"],
  qodercli: [".qoder/commands"],
  qwen: [".qwen/commands"],
  rovodev: [".rovodev/skills", ".rovodev/prompts"],
  shai: [".shai/commands"],
  tabnine: [".tabnine/agent/commands"],
  trae: [".trae/skills"],
  vibe: [".vibe/skills"],
  zcode: [".zcode/skills"],
  zed: [".agents/skills"],
};

/** The agents that specify has commands for, by its own names. */
export const SPECKIT_INTEGRATIONS: ReadonlySet<string> = new Set(Object.keys(COMMAND_FOLDERS));

/** Where it puts its commands for this agent, or nothing for one that it does not know. */
export const commandFolders = (integration: string): readonly string[] =>
  SPECKIT_INTEGRATIONS.has(integration) ? (COMMAND_FOLDERS[integration] ?? []) : [];

/** What else it writes for an agent. The settings of VS Code are merged into what is there. */
const OTHER_FILES: Readonly<Record<string, readonly string[]>> = {
  copilot: [".vscode/settings.json"],
  rovodev: [".rovodev/prompts.yml"],
};

/**
 * Whether specify can have written `path`, a file of a project that it was run in for this agent, or the
 * toolkit after it, which copies the commands for the other agents. Everything specify writes outside its
 * own folder has a name such as `speckit-plan/` or `speckit.plan.md`, but for `OTHER_FILES`.
 */
export function canBeSpecKits(path: string, integration: string): boolean {
  if (path.startsWith(".specify/") || OTHER_FILES[integration]?.includes(path)) return true;
  return /^\.[^/]+\/(?:.+\/)?speckit[-.]/.test(path);
}

/**
 * Whether `path` is a command of specify's in the folder of an agent that has it from specify alone. Only
 * Claude Code's have a source in `.agents/` too, from which they and Codex's copies are generated.
 */
export function hasNoSource(path: string): boolean {
  return Object.entries(COMMAND_FOLDERS).some(
    ([agent, folders]) =>
      agent !== "claude" &&
      folders.some((folder) =>
        path.startsWith(`${folder}/speckit${folder.endsWith("/skills") ? "-" : "."}`),
      ),
  );
}

const CONSTITUTION = ".specify/memory/constitution.md";
const CONSTITUTION_TEMPLATE = ".specify/templates/constitution-template.md";

/**
 * The links in `projectDir` that keep `specify init --integration <integration>`, and the toolkit's patches
 * after it, from being run, in path order. A cloned repository can bring one, such as
 * `.claude -> ~/.claude`, and specify is another program. It looks at some of the paths that it writes
 * itself, but not at these: it would write through the link to a place out of the project, or into its
 * `.git`. A link to another place in the project is followed here as it is there, since the next one can
 * lead out.
 *
 * An agent's commands may not go into `.agents/` either, where the project's agent files are generated from
 * it: the source would then have files that are not in its form, and nothing could be generated any more.
 *
 * What it does not write to is not among them, such as a skill of the user's own, or templates and a
 * constitution that a team shares.
 */
export function linksInTheWay(projectDir: string, integration: string): string[] {
  const realRoot = realpathSync(projectDir);
  const found = new Set<string>();
  const at = (path: string) => join(projectDir, path);

  const source = hasNeutralSource(projectDir) ? realpathSync(at(".agents")) : null;
  const isInSource = (real: string) => source !== null && isInProject(real, source);

  /** Whether writing at `path` stays in the project, as far as `path` itself goes. */
  const isSafe = (path: string, isCommands: boolean): boolean => {
    if (!entryAt(at(path))?.isSymbolicLink()) return true;
    try {
      const real = realpathSync(at(path));
      if (isInProject(real, realRoot) && !(isCommands && isInSource(real))) return true;
    } catch {
      // To nothing, or in a circle. Writing at it can still make a file where it leads.
    }
    found.add(path);
    return false;
  };
  /** Looks at `path` and each folder on the way to it, up to the first that is in the way. */
  const lookAt = (path: string, isCommands = false): boolean => {
    const parts = path.split("/");
    return parts.every((_, n) => isSafe(parts.slice(0, n + 1).join("/"), isCommands));
  };
  const isFolder = (path: string): boolean => {
    try {
      return statSync(at(path)).isDirectory();
    } catch {
      return false;
    }
  };

  // The toolkit patches Claude Code's skill, where it is there, whichever agent specify runs for.
  const patched = OVERLAY_RULES.map(({ file }) => file);
  for (const file of [
    ...patched.filter((file) => file.startsWith(".specify/") || existsSync(at(file))),
    ".specify/init-options.json",
    ".specify/integration.json",
    `.specify/integrations/${integration}.manifest.json`,
    ".specify/integrations/speckit.manifest.json",
    ".specify/workflows/speckit/workflow.yml",
    ".specify/workflows/workflow-registry.json",
    ...(OTHER_FILES[integration] ?? []),
  ]) {
    lookAt(file);
  }
  // It keeps a constitution that is there. Without one it copies the template, and where that is a link,
  // which it leaves as it is, the copy has the text of whatever file the link leads to.
  if (!existsSync(at(CONSTITUTION)) && lookAt(CONSTITUTION)) {
    if (entryAt(at(CONSTITUTION_TEMPLATE))?.isSymbolicLink()) found.add(CONSTITUTION_TEMPLATE);
  }
  for (const folder of commandFolders(integration)) {
    // Spec-kit has some agents' commands in `.agents/` itself.
    const isElsewhere = !folder.startsWith(".agents/");
    if (!lookAt(folder, isElsewhere) || !isFolder(folder)) continue;
    for (const name of readdirSync(at(folder))) {
      // `speckit-plan/`, `speckit.plan.md`. On some systems another case is the same name.
      if (!/^speckit\b/i.test(name)) continue;
      const path = `${folder}/${name}`;
      if (lookAt(path, isElsewhere) && isFolder(path)) lookAt(`${path}/SKILL.md`, isElsewhere);
    }
  }
  return [...found].sort();
}
