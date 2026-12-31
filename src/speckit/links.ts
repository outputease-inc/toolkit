import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { entryAt, isInProject } from "../scaffold/writer";
import { hasNeutralSource } from "../update/neutral-source";
import { EVENT_FILES } from "./events";
import { OVERLAY_RULES } from "./overlay";

/**
 * Where specify puts each agent's commands, at the version in `pin.ts`, whose test holds the two together. It
 * refuses an agent that is not among them, but for `generic`, which needs an option, and `none`, which has no
 * commands. After it is the folder that an older version had, where a project can still have commands.
 *
 * The list of its integrations is not enough: for Bob and Copilot it has the older layout, and writes skills.
 */
const COMMAND_FOLDERS: Readonly<Record<string, readonly string[]>> = {
  agy: [".agents/skills"],
  alquimia: [".alquimia/skills"],
  amp: [".agents/commands"],
  auggie: [".augment/commands"],
  bob: [".bob/skills", ".bob/commands"],
  claude: [".claude/skills"],
  cline: [".clinerules/workflows"],
  codebuddy: [".codebuddy/commands"],
  codex: [".agents/skills"],
  "command-code": [".commandcode/skills"],
  copilot: [".github/skills", ".github/agents", ".github/prompts"],
  "cursor-agent": [".cursor/skills"],
  devin: [".devin/skills"],
  "docker-agent": [".agents/skills"],
  droid: [".factory/skills"],
  dsh: [".dsh/skills"],
  firebender: [".firebender/commands"],
  forge: [".forge/commands"],
  gemini: [".gemini/commands"],
  goose: [".goose/recipes"],
  grok: [".grok/skills"],
  hermes: [".hermes/skills"],
  junie: [".junie/commands"],
  kilocode: [".kilo/commands", ".kilocode/workflows"],
  kimi: [".kimi-code/skills", ".kimi/skills"],
  "kiro-cli": [".kiro/prompts"],
  lingma: [".lingma/skills"],
  mcode: [".minimax/skills"],
  muse: [".agents/skills"],
  omp: [".omp/commands"],
  opencode: [".opencode/commands"],
  pi: [".pi/prompts"],
  qodercli: [".qoder/skills", ".qoder/commands"],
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

/**
 * What else it writes for an agent. The settings of VS Code are merged into what is there, and only where Copilot
 * has the older commands.
 */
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

/**
 * Whether spec-kit's commands for Copilot are in this project as it wrote them up to 0.12.3, as agents and prompts
 * with a dot in their names. A run of specify leaves a project so, and writes skills in any other.
 */
export const hasCopilotCommands = (projectDir: string): boolean =>
  !existsSync(join(projectDir, ".github/skills/speckit-specify/SKILL.md")) &&
  existsSync(join(projectDir, ".github/agents/speckit.specify.agent.md"));

const CONSTITUTION = ".specify/memory/constitution.md";
const CONSTITUTION_TEMPLATE = "constitution-template.md";
const TEMPLATES = ".specify/templates";
const EXTENSIONS = ".specify/extensions";
const PRESETS = ".specify/presets";

/** The names in a folder, none where it cannot be read. */
function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

/**
 * The links in `projectDir` that keep `specify init --integration <integration>`, and the toolkit's patches
 * after it, from being run, in path order. A cloned repository can bring one, such as
 * `.claude -> ~/.claude`, and specify is another program. It refuses many of them itself, some only halfway
 * through and some without failing, and through the others it would write to a place out of the project, or
 * into its `.git`. A link to another place in the project is followed here, since the next one can lead out.
 *
 * An agent's commands may not go into `.agents/` either, where the project's agent files are generated from
 * it: the source would then have files that are not in its form, and nothing could be generated any more.
 *
 * Since 0.16.1 and 1.5.1 a run also writes the commands of the project's extensions and presets again. The
 * project's files give those their names, with folders in them, and their text can come from several places in
 * `.specify/`. So where there are any, more is looked at: `x/review` is a file behind `.opencode/commands/x`.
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
  const isLink = (path: string): boolean => entryAt(at(path))?.isSymbolicLink() === true;
  const isFolder = (path: string): boolean => {
    try {
      return statSync(at(path)).isDirectory();
    } catch {
      return false;
    }
  };
  /** Looks at each folder below `folder`, at any depth, and at the files too where `alsoFiles`. */
  const lookBelow = (folder: string, alsoFiles = false, seen = new Set<string>()): void => {
    const real = realpathSync(at(folder));
    if (seen.has(real)) return;
    seen.add(real);
    for (const name of namesIn(at(folder))) {
      const path = `${folder}/${name}`;
      if (isFolder(path)) {
        if (isSafe(path, false)) lookBelow(path, alsoFiles, seen);
      } else if (alsoFiles) isSafe(path, false);
    }
  };
  /** Takes every link in `folder`, at any depth, wherever it leads. */
  const takeAll = (folder: string): void => {
    for (const name of namesIn(at(folder))) {
      const path = `${folder}/${name}`;
      if (isLink(path)) found.add(path);
      else if (isFolder(path)) takeAll(path);
    }
  };

  const records = [integration, "speckit"].map((of) => `.specify/integrations/${of}.manifest.json`);
  // The toolkit patches Claude Code's skill, where it is there, whichever agent specify runs for.
  const patched = OVERLAY_RULES.map(({ file }) => file);
  for (const file of [
    ...patched.filter((file) => file.startsWith(".specify/") || existsSync(at(file))),
    `${EXTENSIONS}/.registry`,
    ".specify/init-options.json",
    ".specify/integration.json",
    ...records,
    ".specify/workflows/speckit/workflow.yml",
    ".specify/workflows/workflow-registry.json",
    ...(OTHER_FILES[integration] ?? []),
  ]) {
    lookAt(file);
  }
  // A run looks for the agent's event hooks although they are off, to take them out, and stops halfway at any
  // link on the way to a file that is there, also at one to another place in the project.
  const events = Object.hasOwn(EVENT_FILES, integration) ? (EVENT_FILES[integration] ?? []) : [];
  for (const file of events.filter((path) => existsSync(at(path)))) {
    const parts = file.split("/");
    const link = parts.map((_, n) => parts.slice(0, n + 1).join("/")).find(isLink);
    if (link) found.add(link);
  }
  // It writes none of its records through a link, and stops there after it wrote other files.
  for (const file of records.filter(isLink)) found.add(file);
  // A preset has what it made of a command in its own folder, and the text for it. No real one has a link.
  if (lookAt(PRESETS)) takeAll(PRESETS);
  const [hasExtension, hasPreset] = [EXTENSIONS, PRESETS].map((folder) =>
    existsSync(at(`${folder}/.registry`)),
  );
  // It keeps a constitution that is there. Without one it copies the template, and where that is a link,
  // which it leaves as it is, the copy has the text of whatever file the link leads to. So has a command that a
  // preset adds to.
  const overrides = `${TEMPLATES}/overrides`;
  // One that its registry does not have counts too.
  const extensions = namesIn(at(EXTENSIONS)).map((name) => `${EXTENSIONS}/${name}`);
  const read: string[] = [];
  if (!existsSync(at(CONSTITUTION)) && lookAt(CONSTITUTION)) {
    const theirs = extensions.flatMap((folder) => [folder, `${folder}/templates`]);
    const folders = [TEMPLATES, overrides, ...theirs];
    read.push(...folders.map((folder) => `${folder}/${CONSTITUTION_TEMPLATE}`));
  }
  if (hasPreset) {
    const theirs = extensions.map((folder) => `${folder}/commands`);
    for (const folder of [`${TEMPLATES}/commands`, overrides, ...theirs]) {
      // The preset chooses the name of the file, and so which one of those behind such a link.
      if (!lookAt(folder)) continue;
      read.push(...namesIn(at(folder)).map((name) => `${folder}/${name}`));
    }
  }
  for (const file of read.filter((path) => isLink(path) && !isFolder(path))) found.add(file);
  for (const folder of commandFolders(integration)) {
    // Spec-kit has some agents' commands in `.agents/` itself.
    const isElsewhere = !folder.startsWith(".agents/");
    if (!lookAt(folder, isElsewhere) || !isFolder(folder)) continue;
    const isAnyName = hasExtension || hasPreset;
    for (const name of namesIn(at(folder))) {
      // `speckit-plan/`, `speckit.plan.md`. On some systems another case is the same name.
      if (!/^speckit\b/i.test(name)) continue;
      const path = `${folder}/${name}`;
      if (!lookAt(path, isElsewhere) || !isFolder(path)) continue;
      lookAt(`${path}/SKILL.md`, isElsewhere);
      // Every skill that specify writes has such a name, but can have a folder in it.
      if (isAnyName) lookBelow(path);
    }
    // It takes away a command that is a link before it writes one, but not a prompt for Copilot.
    if (isAnyName && !folder.endsWith("/skills")) lookBelow(folder, folder === ".github/prompts");
  }
  return [...found].sort();
}
