import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isValidProjectName } from "../cli/shared/validation";
import type { Marker, ProjectType, ScaffoldRecord } from "../marker/schema";
import { MOST_BYTES, NotPlainFileError, readPlainFile } from "../plain-file";
import type { PackageManagerName } from "../schema/scaffold";
import { readNeutralSourceTargets } from "./neutral-source";

/** The decision-tree leaf each project type scaffolded by default before scaffold records. */
export const LEGACY_LEAF_BY_PROJECT_TYPE: Record<ProjectType, string> = {
  "web-app": "nextjs-tailwind",
  "content-site": "astro-tailwind",
  "mobile-app": "capacitor-react",
  "desktop-app": "tauri-react",
  cli: "bun-cli",
  library: "typescript-library",
};

/** The project's files do not say enough to infer a scaffold record. */
export class LegacyScaffoldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LegacyScaffoldError";
  }
}

/**
 * Files only the toolkit's Claude scaffold writes: subagents and guard hooks every release
 * from 0.0.2 to 0.4.x shipped (at least one of these in each). A bare `.claude/` proves nothing:
 * 0.4.x presets defaulted to no agents while spec-kit still wrote `.claude/skills/speckit-*`,
 * Claude Code writes `settings.local.json`, and a project-scope plugin install `settings.json`.
 */
export const LEGACY_CLAUDE_EVIDENCE: readonly string[] = [
  ".claude/agents/accessibility-reviewer.md",
  ".claude/agents/dependency-auditor.md",
  ".claude/agents/i18n-reviewer.md",
  ".claude/agents/test-writer.md",
  ".claude/hooks/protect-sensitive.js",
  ".claude/hooks/protect-sensitive-bash.js",
];

/** Lockfiles in the order they decide the package manager. */
export const LOCKFILES: readonly [string, PackageManagerName][] = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

/** What starts commitlint in the commit check of each toolkit from 0.2.0 to 0.6.3. */
const LEGACY_EXEC: readonly [string, PackageManagerName][] = [
  ["bunx", "bun"],
  ["npx", "npm"],
  ["pnpm dlx", "pnpm"],
  ["yarn dlx", "yarn"],
];

/**
 * The package manager of the projects that got this `simple-git-hooks` entry in package.json. Undefined for
 * one that no toolkit wrote, so for any that was changed.
 */
export const managerOfHookEntry = (entry: unknown): PackageManagerName | undefined =>
  LEGACY_EXEC.find(([exec]) =>
    isDeepStrictEqual(entry, { "commit-msg": `${exec} commitlint --edit $1` }),
  )?.[1];

/**
 * The package manager by the files of a project without a scaffold record: its lock file, or else the entry
 * above. It reads package.json as `deriveLegacyScaffold` does, and throws as that does.
 */
export const managerByFiles = (projectRoot: string): PackageManagerName | undefined =>
  LOCKFILES.find(([file]) => existsSync(join(projectRoot, file)))?.[1] ??
  managerOfHookEntry(readJson(join(projectRoot, "package.json"))?.["simple-git-hooks"]);

/**
 * Infer the scaffold inputs of a project whose marker predates scaffold records (0.4.x
 * and older) from what is on disk, so its first update can rebuild the same files.
 * A missing or malformed `package.json` or `.mcp.json` reads as absent. One that is no plain file, or too
 * large, throws and is named.
 */
export function deriveLegacyScaffold(projectRoot: string, marker: Marker): ScaffoldRecord {
  const has = (rel: string) => existsSync(join(projectRoot, rel));
  const pkg = readJson(join(projectRoot, "package.json"));
  const mcp = readJson(join(projectRoot, ".mcp.json"));

  // A toolkit neutral source names the targets; without one, Claude is read from .claude/.
  let sourceTargets: string[] | null;
  try {
    sourceTargets = readNeutralSourceTargets(projectRoot);
  } catch (err) {
    throw new LegacyScaffoldError(err instanceof Error ? err.message : String(err));
  }
  const agentTargets = sourceTargets ?? (LEGACY_CLAUDE_EVIDENCE.some(has) ? ["claude"] : []);

  // 0.4.9's Supabase variant installed no Supabase SDK, so its MCP server is the evidence too.
  const dependencies = asRecord(pkg?.dependencies);
  const mcpServers = asRecord(mcp?.mcpServers);
  const supabase =
    (dependencies !== undefined && Object.hasOwn(dependencies, "@supabase/supabase-js")) ||
    (mcpServers !== undefined && Object.hasOwn(mcpServers, "supabase"));

  const name = pkg?.name;
  const projectName =
    typeof name === "string" && isValidProjectName(name) ? name : basename(projectRoot);
  const scope = has("turbo.json") ? "monorepo" : "standalone";
  // 0.4.x wrote "library" for every tooling leaf, so a legacy library may be a CLI tool.
  const leafId =
    marker.projectType === "library" &&
    hasCliEvidence(join(projectRoot, ...(scope === "monorepo" ? ["apps", "web"] : [])))
      ? LEGACY_LEAF_BY_PROJECT_TYPE.cli
      : LEGACY_LEAF_BY_PROJECT_TYPE[marker.projectType];

  return {
    projectName,
    leafId,
    ...(supabase ? { backend: "supabase" } : {}),
    pm: managerByFiles(projectRoot) ?? "bun",
    scope,
    agentTargets,
    specKit: has(".specify"),
  };
}

/**
 * Whether the app at `appDir` (the project root, or `apps/web` in a 0.4.x monorepo) is a CLI
 * tool. 0.4.x's cli-tool scaffold put `commander` in dependencies and opened `src/index.ts`
 * with a `#!/usr/bin/env bun` shebang; its library scaffold did neither. No 0.4.x template
 * wrote a `bin` field, so one is the user's own sign of a CLI.
 */
function hasCliEvidence(appDir: string): boolean {
  const pkg = readJson(join(appDir, "package.json"));
  const dependencies = asRecord(pkg?.dependencies);
  if (pkg?.bin !== undefined) return true;
  if (dependencies !== undefined && Object.hasOwn(dependencies, "commander")) return true;
  try {
    const index = readPlainFile(join(appDir, "src", "index.ts")).toString("utf8");
    return /^#!\/usr\/bin\/env bun\b/.test(index);
  } catch {
    return false;
  }
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(readPlainFile(path, MOST_BYTES, "json").toString("utf8")));
  } catch (err) {
    if (err instanceof NotPlainFileError) throw err;
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
