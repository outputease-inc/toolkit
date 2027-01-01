import { mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readPlainFile } from "../plain-file";
import { entryAt } from "../scaffold/writer";
import { readRecords } from "./records";

/**
 * The plugin that specify makes for OpenCode, all of it hooks. OpenCode starts whatever is in this folder, and
 * specify leaves the file there when the hooks are turned off again.
 */
export const EVENTS_PLUGIN = ".opencode/plugin/speckit-events.ts";

/**
 * The files that specify puts its event hooks into, for each agent that has such hooks, at the version in
 * `pin.ts`, whose test holds the two together: `events_config_file` of its integrations. Any other agent
 * gets none.
 */
export const EVENT_FILES: Readonly<Record<string, readonly string[]>> = {
  claude: [".claude/settings.json"],
  codex: [".codex/config.toml"],
  copilot: [".github/hooks/speckit.json"],
  "cursor-agent": [".cursor/hooks.json"],
  devin: [".devin/hooks.v1.json"],
  gemini: [".gemini/settings.json"],
  opencode: ["opencode.json", EVENTS_PLUGIN],
  qwen: [".qwen/settings.json"],
  tabnine: [".tabnine/agent/settings.json"],
  vibe: [".vibe/hooks.toml"],
};

/** Where a project says which event hooks specify gives an agent. Specify reads it and never writes it. */
export const EVENTS_FILE = ".specify/integration-events.yml";
/** The script that all of those hooks start. An agent's record lists it while that agent has any. */
const DISPATCHER = ".specify/events.py";
/** What each of those hooks has in it, in every form that specify gives them. */
const HOOK = /__speckit_event__|speckit_marker|speckit-events|\.specify[\\/]+events\.py/;

/** The file that turns the event hooks off for `agents`. Only `events: {}` does that, no other empty value. */
export const eventsOff = (agents: readonly string[]): string =>
  `# This turns off spec-kit's event hooks, for each agent named here. Without it, a spec-kit extension
# that declares events writes hooks into that agent's own settings, and they start the extension's
# script by themselves. The commands of an extension work either way.
#
# To let an agent have such hooks, delete its two lines, then add the extension again:
# specify extension add <extension> --force
#
# The OutputEase toolkit made this file, and never changes one that is there.
integrations:
${agents.map((agent) => `  ${agent}:\n    events: {}\n`).join("")}`;

/**
 * Whether a project has a spec-kit, whoever put it there. A link to nothing counts too. A `.specify/` with nothing
 * but the file above does not: a run was stopped there before specify had written anything.
 */
export function isSpecKitThere(projectDir: string): boolean {
  const path = join(projectDir, dirname(EVENTS_FILE));
  if (entryAt(path) === undefined) return false;
  try {
    const names = readdirSync(path);
    return names.length !== 1 || names[0] !== basename(EVENTS_FILE);
  } catch {
    return true;
  }
}

/**
 * Turns spec-kit's event hooks off, for right before specify runs, which has them on by default and would
 * write them into the user's settings. A file of the project's own stays as it is, a link too. An agent that has
 * such hooks already is left out: somebody turned them on, and specify would take them out.
 *
 * Its records say which agent that is, and not the settings, because a workflow project's `.specify/` is
 * copied to a temporary folder, without those, and specify runs there.
 *
 * What it returns takes the file away again, for a run of specify that failed. A run that was stopped leaves it,
 * which `isSpecKitThere` knows.
 */
export function turnEventsOff(projectDir: string): () => void {
  const path = join(projectDir, EVENTS_FILE);
  const on = new Set(
    readRecords(projectDir)
      .filter(({ files }) => DISPATCHER in files)
      .map(({ of }) => of),
  );
  const agents = Object.keys(EVENT_FILES).filter((agent) => !on.has(agent));
  if (entryAt(path) !== undefined || agents.length === 0) return () => {};
  const text = eventsOff(agents);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { flag: "wx" });
  return () => {
    try {
      if (readFileSync(path, "utf8") === text) rmSync(path);
      rmdirSync(dirname(path));
    } catch {
      // There is more in the folder, which stays then.
    }
  };
}

/** The agents' files that have an event hook of spec-kit's in them now, whoever turned those on. */
export function eventHooks(projectDir: string): string[] {
  const isHooked = (path: string): boolean => {
    try {
      const text = readPlainFile(join(projectDir, path)).toString("utf8");
      return path === EVENTS_PLUGIN || HOOK.test(text);
    } catch {
      return false;
    }
  };
  return Object.values(EVENT_FILES).flat().filter(isHooked);
}
