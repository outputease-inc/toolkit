/**
 * What this package contains, as data. The landing page and any other consumer
 * that describes the toolkit reads from here instead of restating it, so a
 * description cannot drift from the thing it describes.
 *
 * Every function reads a source that ships in the npm tarball (`src/`, `data/`,
 * `templates/` are all in package.json#files), so this works from an installed
 * package, not only from the monorepo.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Eta } from "eta";
import pkg from "../../package.json" with { type: "json" };
import {
  CLAUDE_GUARD_HOOK_FILES,
  CODEX_GUARD_HOOK_FILES,
  HOOK_REQUIREMENTS,
} from "../agents/guard-files";
import { parseFrontmatterFields, splitFrontmatter } from "../agents/source";
import { listOfferedTargets } from "../agents/target-list";
import { CLI_COMMANDS, type CliCommandInfo } from "../cli/commands/registry";
import { loadAgentStacks } from "../data/agent-stacks-loader";
import type { ScaffoldRecord } from "../marker/schema";
import { getOptionalPluginEntries, resolveAgentStack } from "../scaffold/agent-context";
import { resolveStack } from "../scaffold/context";
import { buildScaffoldPlan } from "../scaffold/scaffold-plan";
import { CHIP_VERSION_SOURCE, floorMajor } from "../scaffold/versions";
import { payloadPath, SCAFFOLDING_ROOT } from "../templates-root";
import { runtimeForRoutes, runtimePrereqChecks } from "../tree/additive-routes";
import { NODE_PREREQ, WORKFLOW_NODE_PREREQ } from "../tree/prereqs";
import { getPreset, listPresets as listPresetDefs } from "../tree/presets";
import type { PrereqCheck } from "../tree/schema";
import { findLeafByPath } from "../tree/traversal";
import { renderWorkflowMergeEntries } from "../workflow/render";

export {
  type InitSession,
  resolveInitSession,
  type SessionStep,
} from "../cli/commands/init/session";
export { CONFLICT_CHOICES } from "../update/prompt";
export { listSetups, type SetupFact } from "./setups";
export { HOOK_REQUIREMENTS };

const CLAUDE_DIR = payloadPath(".claude");
const SKILLS_DIR = join(CLAUDE_DIR, "skills");
const HOOKS_DIR = join(CLAUDE_DIR, "hooks");
const SUBAGENTS_DIR = join(CLAUDE_DIR, "agents");
const CODEX_DIR = payloadPath(".codex");
const OPENCODE_PLUGIN_DIR = payloadPath(".opencode/plugin");

/**
 * The settings a scaffolded project actually receives.
 *
 * NOT `templates/payload/claude/settings.json`. That file is OutputEase's own mirrored
 * configuration; `deduplicateFiles` in `scaffold/renderer.ts` lets the Eta
 * render below win at the same output path, so this template is what `init`
 * writes. The hooks of the two are the same; the permissions are not, and they
 * differ by package manager here.
 */
const SCAFFOLD_SETTINGS_ETA = join(SCAFFOLDING_ROOT, "claude", ".claude", "settings.json.eta");

/** Package managers `outputease init --pm` accepts. `bun` is the CLI default. */
export type PackageManagerName = "bun" | "npm" | "yarn" | "pnpm";

export const DEFAULT_PACKAGE_MANAGER: PackageManagerName = "bun";

export type ShippedSkill = {
  /** Directory name, which is also the slash command: `/<slug>`. */
  slug: string;
  /** `description:` from the SKILL.md frontmatter. */
  description: string;
};

export type ShippedHook = {
  /** File name inside `.claude/hooks/`, e.g. `after-edit.js`. */
  file: string;
  /** Lifecycle events `settings.json` registers it on. */
  events: string[];
  /**
   * Tool matchers per event, in the same order as `events`. An event with no
   * matcher (Stop) contributes an empty string, so the two arrays stay
   * index-aligned.
   */
  matchers: string[];
  /**
   * Whether it can stop a tool call: it runs before one, and the settings refuse the call where the hook
   * cannot start. The typecheck reports with the same exit code as a guard, so that code does not say it.
   */
  blocking: boolean;
};

/**
 * Hook events in the order they fire across a session, so a consumer can render
 * the wiring as the timeline it is rather than in whatever order JSON.parse
 * happened to yield. Events outside this list sort last, alphabetically.
 */
export const HOOK_EVENT_ORDER: readonly string[] = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
];

/** The oldest versions that work, each from the check that refuses or warns below it. */
export type ToolkitRequirements = {
  /** The first Bun that the `outputease` command runs on. */
  bun: string;
  /** The first major of Node.js for a project that `outputease workflow` set up. */
  workflowNode: number;
  /** The same for a project that `outputease init` made. */
  appNode: number;
} & Record<keyof typeof HOOK_REQUIREMENTS, string>;

// Loading the launcher starts nothing. It is CommonJS, because it has to run without Bun.
const launcher = createRequire(import.meta.url)("../../bin/_launcher.cjs") as {
  MIN_BUN_VERSION: string;
};

/** The major of the Node.js that a check asks for. */
function nodeMajor({ name, detect }: PrereqCheck): number {
  if (detect.kind !== "node" || detect.minVersion === undefined) {
    throw new Error(`The check for ${name} asks for no version of Node.js`);
  }
  return Number.parseInt(detect.minVersion, 10);
}

export const toolkitRequirements: ToolkitRequirements = {
  bun: launcher.MIN_BUN_VERSION,
  workflowNode: nodeMajor(WORKFLOW_NODE_PREREQ),
  appNode: nodeMajor(NODE_PREREQ),
  ...HOOK_REQUIREMENTS,
};

export type ShippedSubagent = {
  /** `name:` from the agent's frontmatter, which is also its `subagent_type`. */
  name: string;
  /** `description:` from the agent's frontmatter. */
  description: string;
  /** `tools:` line, verbatim. Empty when the agent inherits every tool. */
  tools: string;
};

/**
 * How many permission rules the scaffolded `settings.json` starts with. Counts
 * only: the rules themselves are a starting posture a project owner is free to
 * edit, so quoting them would read as a guarantee the file cannot make.
 */
export type PermissionPosture = {
  allow: number;
  deny: number;
  ask: number;
};

/**
 * What `outputease workflow` adds to Claude Code's settings: how many hooks, and how many rules that ask
 * or refuse. An entry of its own, because an app scaffold gets others. It pre-approves nothing.
 */
export type WorkflowSettingsFact = { hooks: number } & Pick<PermissionPosture, "ask" | "deny">;

/** The resolved plugin + MCP picture for one project shape. */
export type InitStackFacts = {
  platformKey: string;
  backend: string;
  /** Wired without asking, because condition and platform both matched. */
  autoInstalled: AgentStackFact[];
  /** The init multiselect pool, in the picker's own tier order. */
  optional: AgentStackFact[];
  /** Entries that contribute a server to the generated `.mcp.json`. */
  mcpServers: string[];
};

/** One row of the plugin + MCP catalogue `outputease init` resolves against. */
export type AgentStackFact = {
  tool: string;
  purpose: string;
  /** `plugin` or `mcp-server`. */
  category: string;
  /** `always-included`, `auto-included`, or `selectable`. */
  selectionMode: string;
  /** What has to be true for it to apply, e.g. `always`, `has_frontend`, `backend:supabase`. */
  condition: string;
  url: string | null;
  /** True when the entry also contributes an MCP server to the generated `.mcp.json`. */
  hasMcp: boolean;
};

export type PresetFact = {
  name: string;
  description: string;
  defaultName: string;
  leafId: string;
};

/** What `outputease init --preset <name>` installs for a standalone project. */
export type PresetInstallFacts = {
  name: string;
  /** The package manager init picks when `--pm` is not given: pnpm on a Node runtime, else bun. */
  packageManager: PackageManagerName;
  /** The scaffolded package.json `dependencies`, with their version ranges. */
  dependencies: Record<string, string>;
  /** The scaffolded package.json `devDependencies`, with their version ranges. */
  devDependencies: Record<string, string>;
  /** Dev-stacks names of what is installed, sorted. Same list as `resolvePresetStack`. */
  tools: string[];
  /** The floor's major per installed stack tool, e.g. `{ "Next.js": 16 }`. */
  versions: Record<string, number>;
  /**
   * Names of the project's host prerequisites: the leaf's own (e.g. `Rust (cargo)`), with
   * the runtime ones swapped for the preset's runtime (a Node preset needs Node.js and pnpm,
   * not Bun). Not filtered by host OS, so the list is the same on every machine.
   */
  prerequisites: string[];
};

export type AgentTargetFact = {
  id: string;
  displayName: string;
};

/** The secret and generated-file guard copy one agent target's scaffold carries. */
export type TargetGuardFact = {
  target: "claude" | "codex" | "opencode";
  /**
   * File names, sorted: hooks in `.claude/hooks/` or `.codex/hooks/` that the target's hook
   * config wires at PreToolUse, or the plugin files in `.opencode/plugin/`.
   */
  files: string[];
};

export const toolkitVersion: string = pkg.version;

export function listCliCommands(): CliCommandInfo[] {
  return [...CLI_COMMANDS];
}

export function listPresets(): PresetFact[] {
  return listPresetDefs().map((p) => ({
    name: p.name,
    description: p.description,
    defaultName: p.defaultName,
    leafId: p.leafId,
  }));
}

/**
 * Reads the frontmatter of a skill or a subagent, and gives a field by its key: the text on one
 * line, however the file writes it, or "" where the field is not there.
 */
function readFrontmatter(file: string): (key: string) => string {
  const { rawFrontmatter } = splitFrontmatter(readFileSync(file, "utf8"));
  const fields = parseFrontmatterFields(rawFrontmatter);
  return (key) =>
    String(fields[key] ?? "")
      .replace(/\s+/g, " ")
      .trim();
}

export function listShippedSkills(): ShippedSkill[] {
  return readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      slug: entry.name,
      description: readFrontmatter(join(SKILLS_DIR, entry.name, "SKILL.md"))("description"),
    }))
    .sort((a, b) => a.slug.localeCompare(b.slug));
}

type HookEntry = { command?: string; args?: string[]; onFailure?: string };
type ScaffoldSettings = {
  permissions?: { allow?: unknown[]; deny?: unknown[]; ask?: unknown[] };
  hooks?: Record<string, { matcher?: string; hooks?: HookEntry[] }[]>;
};

/**
 * Render the scaffold's `settings.json` for one package manager and parse it.
 * Eta's whitespace handling can fuse lines; the result is still valid JSON.
 */
function readScaffoldSettings(pm: PackageManagerName): ScaffoldSettings {
  const eta = new Eta({ autoEscape: false, varName: "it" });
  const rendered = eta.renderString(readFileSync(SCAFFOLD_SETTINGS_ETA, "utf8"), {
    pm: { name: pm },
  });
  return JSON.parse(rendered);
}

/**
 * Every hook file the scaffold copies into `.claude/hooks/`, annotated with the
 * lifecycle events the generated `settings.json` wires it to for `pm`.
 *
 * Directory-first, not settings-first: a hook file that ships and that no
 * settings start is still in the list, with an empty `events`.
 */
export function listShippedHooks(pm: PackageManagerName = DEFAULT_PACKAGE_MANAGER): ShippedHook[] {
  const settings = readScaffoldSettings(pm);
  const wiring = new Map<string, Omit<ShippedHook, "file">>();
  const unwired = { events: [], matchers: [], blocking: false };

  for (const [event, groups] of Object.entries(settings.hooks ?? {})) {
    for (const group of groups) {
      for (const hook of group.hooks ?? []) {
        const started = [hook.command, ...(hook.args ?? [])].join(" ");
        const file = started.match(/hooks\/([\w.-]+\.js)/)?.[1];
        if (!file) continue;
        const { events, matchers, blocking } = wiring.get(file) ?? unwired;
        wiring.set(file, {
          events: [...events, event],
          matchers: [...matchers, group.matcher ?? ""],
          blocking: blocking || (event === "PreToolUse" && hook.onFailure === "block"),
        });
      }
    }
  }

  return readdirSync(HOOKS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => ({ file: entry.name, ...(wiring.get(entry.name) ?? unwired) }))
    .sort((a, b) => a.file.localeCompare(b.file));
}

export function listShippedSubagents(): ShippedSubagent[] {
  return readdirSync(SUBAGENTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => {
      const field = readFrontmatter(join(SUBAGENTS_DIR, entry.name));
      return {
        name: field("name") || entry.name.replace(/\.md$/, ""),
        description: field("description"),
        tools: field("tools"),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function listPermissionPosture(
  pm: PackageManagerName = DEFAULT_PACKAGE_MANAGER,
): PermissionPosture {
  const permissions = readScaffoldSettings(pm).permissions ?? {};
  return {
    allow: permissions.allow?.length ?? 0,
    deny: permissions.deny?.length ?? 0,
    ask: permissions.ask?.length ?? 0,
  };
}

/** Counted from the entries that the setup itself merges, so the two cannot disagree. */
export function listWorkflowSettings(): WorkflowSettingsFact {
  const entries = renderWorkflowMergeEntries({
    workflow: {
      agentTargets: ["claude"],
      specKit: { enabled: false, installedBy: null, primary: null },
      kept: [],
    },
  }).flatMap((file) => file.entries);
  const count = (section: (typeof entries)[number]["section"]) =>
    entries.filter((entry) => entry.section === section).length;
  return {
    hooks: count("hooks.PreToolUse"),
    ask: count("permissions.ask"),
    deny: count("permissions.deny"),
  };
}

/**
 * The whole plugin + MCP catalogue, dataset order preserved. `init` resolves a
 * subset of this per project: see `resolveAgentStack` for how `condition` is
 * evaluated and `getOptionalPluginEntries` for which rows reach the picker.
 */
export function listAgentStackEntries(): AgentStackFact[] {
  return loadAgentStacks().map((entry) => ({
    tool: entry.tool,
    purpose: entry.purpose,
    category: entry.category,
    selectionMode: entry.selectionMode,
    condition: entry.condition,
    url: entry.url,
    hasMcp: entry.hasMcp,
  }));
}

/**
 * What `outputease init` actually wires on one resolved path, split the way the
 * installer treats it: `autoInstalled` needs no answer from the user, `optional`
 * is the multiselect pool in the picker's own tier order.
 *
 * Resolved rather than read off the dataset on purpose. `selectionMode` alone
 * over-promises: `resolveAgentStack` also filters on `condition` and on the
 * platform map, so a dataset entry can be absent from a given path. Reporting
 * the resolved set states exactly what that path installs.
 */
export function resolveInitStack(platformKey: string, backend?: string): InitStackFacts {
  const resolved = resolveAgentStack(platformKey, backend);
  const optionalTools = new Set(getOptionalPluginEntries(resolved).map((e) => e.tool));
  const toFact = (entry: (typeof resolved)[number]): AgentStackFact => ({
    tool: entry.tool,
    purpose: entry.purpose,
    category: entry.category,
    selectionMode: entry.selectionMode,
    condition: entry.condition,
    url: entry.url,
    hasMcp: entry.hasMcp,
  });
  return {
    platformKey,
    backend: backend ?? "none",
    autoInstalled: resolved.filter((e) => e.selectionMode !== "selectable").map(toFact),
    optional: getOptionalPluginEntries(resolved).map(toFact),
    // An entry is only an MCP server in the generated .mcp.json when it carries
    // an mcpConfig; `hasMcp` alone is looser (notion sets it with no config).
    mcpServers: resolved
      .filter((e) => e.mcpConfig && !optionalTools.has(e.tool))
      .map((e) => e.tool),
  };
}

/** The agents that `init` offers. */
export function listAgentTargets(): AgentTargetFact[] {
  return listOfferedTargets().map((t) => ({ id: t.id, displayName: t.displayName }));
}

type CodexHooksConfig = { hooks?: Record<string, { hooks?: { command?: string }[] }[]> };

/**
 * Which guard copy each agent target's scaffold carries, read off the payload rather than
 * restated: a guard counts only when its file ships AND the target's config wires it.
 *
 * - claude: the guard hooks the scaffold's `settings.json` wires at PreToolUse;
 * - codex: the guard hooks the shipped `.codex/hooks.json` wires at PreToolUse and that exist
 *   in the shipped `.codex/hooks/`;
 * - opencode: the plugin files in the shipped `.opencode/plugin/` (OpenCode loads every one).
 */
export function listTargetGuards(): TargetGuardFact[] {
  const guards = new Set<string>(CLAUDE_GUARD_HOOK_FILES);
  const claude = listShippedHooks()
    .filter((h) => guards.has(h.file) && h.events.includes("PreToolUse"))
    .map((h) => h.file);

  const codexConfig = JSON.parse(
    readFileSync(join(CODEX_DIR, "hooks.json"), "utf8"),
  ) as CodexHooksConfig;
  const codexCommands = (codexConfig.hooks?.PreToolUse ?? []).flatMap((group) =>
    (group.hooks ?? []).map((hook) => hook.command ?? ""),
  );
  const codexFiles = new Set(readdirSync(join(CODEX_DIR, "hooks")));
  const codex = CODEX_GUARD_HOOK_FILES.filter(
    (f) => codexFiles.has(f) && codexCommands.some((c) => c.includes(`/.codex/hooks/${f}"`)),
  );

  const opencode = readdirSync(OPENCODE_PLUGIN_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => entry.name);

  return [
    { target: "claude", files: claude.sort() },
    { target: "codex", files: [...codex].sort() },
    { target: "opencode", files: opencode.sort() },
  ];
}

/**
 * The tools a preset actually installs, by dev-stacks name: its installed packages
 * mapped to dev-stacks names, plus the runtime and package manager. Not the
 * recommended stack, which also names tools the project has no package for. A page
 * claiming a preset ships a tool can be checked against it. Throws on an unknown
 * preset, matching the CLI.
 */
export function resolvePresetStack(name: string): string[] {
  return [...resolvePresetInstall(name).tools];
}

/**
 * What a preset installs, built by the same plan `outputease init --preset <name>`
 * renders from (standalone scope, no agent targets, the package manager init picks
 * when `--pm` is not given), so the facts and the scaffold cannot disagree.
 * Throws on an unknown preset, matching the CLI.
 */
export function resolvePresetInstall(name: string): PresetInstallFacts {
  const preset = getPreset(name);
  if (!preset) {
    throw new Error(
      `Unknown preset "${name}". Available: ${listPresetDefs()
        .map((p) => p.name)
        .join(", ")}`,
    );
  }
  const leaf = findLeafByPath(preset.leafId);
  if (!leaf) {
    throw new Error(`Preset "${name}" references unknown leaf "${preset.leafId}"`);
  }
  // Mirrors init: a preset on the Node runtime defaults to pnpm.
  const packageManager: PackageManagerName = (preset.additiveRoutes ?? []).some(
    (ar) => ar.route === "runtime:node",
  )
    ? "pnpm"
    : DEFAULT_PACKAGE_MANAGER;
  const record: ScaffoldRecord = {
    projectName: preset.defaultName,
    leafId: leaf.id,
    preset: preset.name,
    pm: packageManager,
    scope: "standalone",
    agentTargets: [],
    specKit: false,
  };
  const plan = buildScaffoldPlan(record, toolkitVersion);
  const dependencies = { ...plan.templateData.dependencies };
  const devDependencies = { ...plan.templateData.devDependencies };
  const tools = [...plan.installedTools];
  const installedPackages = new Set([
    ...Object.keys(dependencies),
    ...Object.keys(devDependencies),
  ]);
  const versions: Record<string, number> = {};
  for (const [tool, pkgName] of Object.entries(CHIP_VERSION_SOURCE)) {
    if (plan.installedTools.has(tool) && installedPackages.has(pkgName)) {
      versions[tool] = floorMajor(pkgName);
    }
  }
  return {
    name: preset.name,
    packageManager,
    dependencies,
    devDependencies,
    tools,
    versions,
    // The same runtime swap preflight runs, without its host-OS filter.
    prerequisites: runtimePrereqChecks(leaf, runtimeForRoutes(preset.additiveRoutes ?? [])).map(
      (c) => c.name,
    ),
  };
}

/** Directories the preset's framework config declares, e.g. ["app"]. */
export function listPresetDirectories(name: string): string[] {
  const preset = getPreset(name);
  if (!preset) return [];
  const leaf = findLeafByPath(preset.leafId);
  if (!leaf) return [];
  return resolveStack(leaf, preset.additiveRoutes).frameworkConfig.directories;
}
