import pkg from "../../package.json" with { type: "json" };
import { getScaffoldDeps } from "../cli/shared/deps-builder";
import { backendChoiceApplies, resolveAdditiveRoutes } from "../cli/shared/resolvers";
import type { ScaffoldRecord } from "../marker/schema";
import type { AgentTargetId } from "../schema/agent-targets";
import type { PackageManagerConfig, ResolvedStack, ScaffoldScope } from "../schema/scaffold";
import { DECISION_TREE_LEAVES } from "../tree/definition";
import { getPreset } from "../tree/presets";
import type { DecisionTreeLeaf } from "../tree/schema";
import { findLeafByPath } from "../tree/traversal";
import { buildAgentFiles, resolveAgentTargets } from "./agent-seed";
import { PACKAGE_MANAGERS, resolveStack } from "./context";
import type { RenderedFile, TemplateData } from "./renderer";
import { buildStackSummary } from "./summary";
import { deriveTemplateTokens, rustCrateNames } from "./template-tokens";
import { installedStackTools } from "./versions";

/**
 * Everything a scaffold resolves from its recorded inputs. `init` builds it once and
 * renders from it; `outputease update` rebuilds it from the marker's `scaffold` record,
 * so both render the same files for the same inputs.
 */
export interface ScaffoldPlan {
  leaf: DecisionTreeLeaf;
  /** The recommended stack for the leaf and routes. Not all of it is installed. */
  stack: ResolvedStack;
  /**
   * The dev-stacks names the scaffold installs: its package.json packages mapped
   * through the version floors, plus the package manager's runtime tools.
   */
  installedTools: ReadonlySet<string>;
  pm: PackageManagerConfig;
  scope: ScaffoldScope;
  effectiveBackend: string | undefined;
  agentTargets: AgentTargetId[];
  templateData: TemplateData;
}

export function buildScaffoldPlan(record: ScaffoldRecord, toolkitVersion: string): ScaffoldPlan {
  // A marker's leafId is free text, so the key fallback checks own keys only: an
  // inherited name such as "toString" must not resolve to a prototype member.
  const leaf =
    findLeafByPath(record.leafId) ??
    (Object.hasOwn(DECISION_TREE_LEAVES, record.leafId)
      ? DECISION_TREE_LEAVES[record.leafId]
      : undefined);
  if (!leaf) {
    throw new Error(
      `Unknown scaffold leaf "${record.leafId}". Run \`outputease upgrade\`; this project was scaffolded by a newer toolkit.`,
    );
  }

  const { valid: agentTargets, unknown } = resolveAgentTargets(record.agentTargets);
  if (unknown.length > 0) {
    throw new Error(`Unknown agent target(s): ${unknown.join(", ")}`);
  }

  // Preset routes first, flag routes after, so an explicit flag overrides the preset.
  const presetAdditiveRoutes = record.preset
    ? (getPreset(record.preset)?.additiveRoutes ?? [])
    : [];
  const flagAdditiveRoutes = resolveAdditiveRoutes(
    leaf.platformKey,
    record.runtime,
    record.backend,
  );
  const allAdditiveRoutes = [...presetAdditiveRoutes, ...flagAdditiveRoutes];

  /**
   * The backend the project actually resolves, which is not always the flag.
   * A preset pins its backend through its own additive routes, so `--preset
   * web-app-supabase` with no `--backend` yields `backend:supabase` here and
   * nothing in `record.backend`. The dev-stack resolution reads the merged
   * routes; the agent stack read the raw flag and therefore disagreed with it,
   * scaffolding a Supabase project whose `.mcp.json` had no Supabase server.
   *
   * Last match wins, matching how `resolveStack` merges exclusion overrides:
   * flag routes are appended after preset routes, so an explicit `--backend`
   * still overrides the preset's default.
   *
   * The raw flag is the fallback only where the platform asks the backend
   * question. Elsewhere (a CLI tool, a content site) it is ignored, so it adds no
   * SDK and no MCP server that the resolved stack never configured.
   */
  const effectiveBackend =
    [...allAdditiveRoutes]
      .reverse()
      .find((ar) => ar.route.startsWith("backend:"))
      ?.route.slice("backend:".length) ??
    (backendChoiceApplies(leaf.platformKey) ? record.backend : undefined);

  const pm = PACKAGE_MANAGERS[record.pm];
  if (!pm) {
    throw new Error(`Unknown package manager: "${record.pm}". Use: bun, npm, yarn, pnpm`);
  }

  // Resolve the stack from the leaf + additive routes. Only a standalone or
  // monorepo root gets CI, so only those switch on the `has_ci` rows.
  const scope = record.scope;
  const stack = resolveStack(leaf, allAdditiveRoutes.length > 0 ? allAdditiveRoutes : undefined, {
    ci: scope === "standalone" || scope === "monorepo",
  });

  // Merge the scaffold's packages (framework, backend SDKs, automation) into the stack's.
  const deps = getScaffoldDeps({
    framework: leaf.frameworkConfig.framework,
    pm: pm.name,
    backend: effectiveBackend,
    scope,
    toolkitVersion,
  });
  const allDeps = { ...stack.dependencies, ...deps.dependencies };
  const allDevDeps = { ...stack.devDependencies, ...deps.devDependencies };
  const installedTools: ReadonlySet<string> = new Set(
    installedStackTools([...Object.keys(allDeps), ...Object.keys(allDevDeps)], pm.name),
  );

  // Build template data, including derived tokens for CLI-resolvable placeholders.
  const derivedTokens = deriveTemplateTokens(pm, stack.frameworkConfig, scope, toolkitVersion);
  const rust = rustCrateNames(record.projectName);
  const templateData: TemplateData = {
    projectName: record.projectName,
    pm,
    frameworkConfig: stack.frameworkConfig,
    dependencies: allDeps,
    devDependencies: allDevDeps,
    stackSummary: buildStackSummary([...installedTools]),
    specKit: record.specKit,
    scope,
    // A root that persists `.agents/` and has the toolkit as a devDependency. Workspace
    // scopes get no toolkit devDependency, so they get no agents scripts or drift job.
    agentsSource:
      (scope === "standalone" || scope === "monorepo") && agentTargets.some((t) => t !== "claude"),
    rustCrate: rust.crate,
    rustLib: rust.lib,
    ...derivedTokens,
  };

  return { leaf, stack, installedTools, pm, scope, effectiveBackend, agentTargets, templateData };
}

/** How `renderScaffoldAgentFiles` renders beyond the record. */
export interface RenderAgentFilesOptions {
  /**
   * The project keeps a neutral `.agents/` source, so render it even when the targets are
   * Claude alone (`buildAgentFiles`'s `persistSource`). Default: only for non-Claude targets.
   */
  neutralSource?: boolean;
}

/**
 * The agent configuration files a scaffold with these inputs renders: what `init`
 * emits for its agent targets, rebuilt from the recorded `scaffold`. No targets, no files.
 */
export function renderScaffoldAgentFiles(
  record: ScaffoldRecord,
  toolkitVersion: string = pkg.version,
  opts: RenderAgentFilesOptions = {},
): RenderedFile[] {
  const plan = buildScaffoldPlan(record, toolkitVersion);
  if (plan.agentTargets.length === 0) return [];
  const result = buildAgentFiles({
    templateData: plan.templateData,
    platformKey: plan.leaf.platformKey,
    backend: plan.effectiveBackend,
    targets: plan.agentTargets,
    ...(opts.neutralSource ? { persistSource: true } : {}),
  });
  if (result.exitCode !== 0) {
    throw new Error(`Agent config generation failed: ${result.errors.join("; ")}`);
  }
  return result.files;
}
