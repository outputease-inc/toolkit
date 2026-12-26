import { loadDevStacks } from "../data/dev-stacks-loader";
import type { DevStackCondition, DevStackEntry } from "../schema/dev-stacks";
import type { PackageManagerConfig, PackageManagerName, ResolvedStack } from "../schema/scaffold";
import type { AdditiveRouteConfig, DecisionTreeLeaf } from "../tree/schema";
import { PACKAGE_MANAGER_VERSIONS } from "./versions";

/**
 * PackageManagerConfig constants for each supported package manager.
 * See: archive/specs/001-toolkit-cli-scaffolding/data-model.md
 */

export const PACKAGE_MANAGERS: Record<PackageManagerName, PackageManagerConfig> = {
  bun: {
    name: "bun",
    binary: "bun",
    run: "bun run",
    exec: "bunx",
    install: "bun install",
    lockfile: "bun.lock",
    packageManagerField: `bun@${PACKAGE_MANAGER_VERSIONS.bun}`,
  },
  npm: {
    name: "npm",
    binary: "npm",
    run: "npm run",
    exec: "npx",
    install: "npm install",
    lockfile: "package-lock.json",
    packageManagerField: `npm@${PACKAGE_MANAGER_VERSIONS.npm}`,
  },
  yarn: {
    name: "yarn",
    binary: "yarn",
    run: "yarn",
    exec: "yarn",
    install: "yarn install",
    lockfile: "yarn.lock",
    packageManagerField: `yarn@${PACKAGE_MANAGER_VERSIONS.yarn}`,
  },
  pnpm: {
    name: "pnpm",
    binary: "pnpm",
    run: "pnpm run",
    // pnpm 12 installs first where package.json has changed since the last install. In a commit hook
    // that would download, and leave a changed lockfile behind the commit.
    exec: "pnpm --config.verify-deps-before-run=false exec",
    install: "pnpm install",
    lockfile: "pnpm-lock.yaml",
    packageManagerField: `pnpm@${PACKAGE_MANAGER_VERSIONS.pnpm}`,
  },
};

/**
 * Every condition `activeDevStackConditions` below can switch on. An
 * always-included or auto-included entry conditioned on anything else can never
 * resolve: `UploadThing` sat at `auto-included` on `has_file_uploads`, which no
 * project shape produces. `validate-dev-stacks.ts` Rule 25 enforces this for
 * those two selection modes; a `selectable` entry is reached through exclusion
 * choices and `dependsOn`, which do not read `condition`.
 */
export const DEV_STACK_ACTIVATABLE_CONDITIONS: readonly DevStackCondition[] = [
  "always",
  "optional",
  "has_frontend",
  "has_ci",
  "has_database",
  "platform_default:ContentSite",
  "platform_default:DesktopApp",
  "platform_default:MobileApp",
  "platform_default:WebApp",
];

/** The `platform_default:*` condition each app platform switches on. Tooling has none. */
const PLATFORM_DEFAULT_CONDITION: Record<string, DevStackCondition> = {
  webApp: "platform_default:WebApp",
  contentSite: "platform_default:ContentSite",
  mobileApp: "platform_default:MobileApp",
  desktopApp: "platform_default:DesktopApp",
};

/** The dev-stacks conditions one project shape switches on. */
export function activeDevStackConditions(
  platformKey: string,
  additiveRoutes: readonly AdditiveRouteConfig[] | undefined,
  opts: { ci: boolean },
): Set<string> {
  // `optional` passes for every project: `selectionMode: "selectable"` is what
  // keeps those entries out of the automatic set.
  const active = new Set<string>(["always", "optional"]);
  if (platformKey !== "tooling") active.add("has_frontend");
  if (opts.ci) active.add("has_ci");
  if (additiveRoutes?.some((ar) => ar.route.startsWith("backend:"))) {
    active.add("has_database");
  }
  const platformDefault = PLATFORM_DEFAULT_CONDITION[platformKey];
  if (platformDefault) active.add(platformDefault);
  return active;
}

/**
 * Resolve a decision tree leaf into a complete stack by filtering the dev-stacks dataset.
 *
 * Algorithm:
 * 1. Load all DevStackEntry items
 * 2. Filter by active routes (base + primary + additive) and platform
 * 3. Include always-included and auto-included tools whose condition is active
 * 4. Apply merged exclusion choices (leaf defaults + additive overrides)
 * 5. Resolve dependsOn chains transitively
 * 6. Build final tool list
 *
 * `opts.ci` (default true) says whether the project gets CI, which switches on
 * the `has_ci` rows. When additiveRoutes is omitted, behavior is identical to
 * the original single-route algorithm.
 */
export function resolveStack(
  leaf: DecisionTreeLeaf,
  additiveRoutes?: AdditiveRouteConfig[],
  opts: { ci?: boolean } = {},
): ResolvedStack {
  const allTools = loadDevStacks();

  // Build a lookup of ALL tools by name (for exclusion choices + dependsOn
  // that may reference tools outside the route-filtered set)
  const globalToolMap = new Map<string, DevStackEntry>();
  for (const tool of allTools) {
    globalToolMap.set(tool.tool, tool);
  }

  // Build set of active routes: base + primary leaf route + any additive routes
  const activeRoutes = new Set(["base", leaf.route]);
  if (additiveRoutes) {
    for (const ar of additiveRoutes) {
      activeRoutes.add(ar.route);
    }
  }

  // Filter by active routes and platform
  const platformKey = leaf.platformKey;
  const matchingTools = allTools.filter((tool) => {
    const routeMatch = activeRoutes.has(tool.route);
    const platformMatch = tool.platforms[platformKey] === true;
    return routeMatch && platformMatch;
  });

  // Include always-included and auto-included from route-filtered set, when
  // their condition is one this project shape switches on
  const activeConditions = activeDevStackConditions(platformKey, additiveRoutes, {
    ci: opts.ci ?? true,
  });
  const included = new Set<string>();
  const toolMap = new Map<string, DevStackEntry>();

  for (const tool of matchingTools) {
    toolMap.set(tool.tool, tool);
    if (
      (tool.selectionMode === "always-included" || tool.selectionMode === "auto-included") &&
      activeConditions.has(tool.condition)
    ) {
      included.add(tool.tool);
    }
  }

  // Merge exclusion choices: leaf defaults + additive route overrides (overrides win)
  const mergedExclusions: Record<string, string> = { ...leaf.exclusionChoices };
  if (additiveRoutes) {
    for (const ar of additiveRoutes) {
      for (const [group, choice] of Object.entries(ar.exclusionOverrides)) {
        mergedExclusions[group] = choice;
      }
    }
  }

  // Apply merged exclusion group choices.
  // Exclusion choices may reference tools outside the route-filtered set
  // (e.g., "Bun" at route "runtime:bun" when leaf route is "framework:nextjs").
  for (const [group, chosenTool] of Object.entries(mergedExclusions)) {
    // Add the chosen tool from the global dataset
    const globalTool = globalToolMap.get(chosenTool);
    if (globalTool) {
      toolMap.set(chosenTool, globalTool);
      included.add(chosenTool);
    }

    // Remove other members of the same exclusion group
    for (const [name, tool] of toolMap) {
      if (tool.exclusionGroup === group && name !== chosenTool) {
        included.delete(name);
      }
    }
  }

  // Resolve dependsOn chains transitively (also pulling from global dataset)
  let changed = true;
  while (changed) {
    changed = false;
    for (const toolName of [...included]) {
      const tool = toolMap.get(toolName) ?? globalToolMap.get(toolName);
      if (!tool) continue;
      for (const dep of tool.dependsOn) {
        if (!included.has(dep)) {
          const depTool = globalToolMap.get(dep);
          if (depTool) {
            toolMap.set(dep, depTool);
            included.add(dep);
            changed = true;
          }
        }
      }
    }
  }

  // Build final tool list from everything in the toolMap that's included
  const resolvedTools: DevStackEntry[] = [];
  for (const toolName of included) {
    const tool = toolMap.get(toolName);
    if (tool) resolvedTools.push(tool);
  }

  // Build dependency maps (placeholder — the dataset doesn't have version/package info,
  // so we leave these empty for now; templates will define deps directly)
  const dependencies: Record<string, string> = {};
  const devDependencies: Record<string, string> = {};

  return {
    leafId: leaf.id,
    route: leaf.route,
    additiveRoutes: additiveRoutes?.map((ar) => ar.route),
    platformKey: leaf.platformKey,
    tools: resolvedTools,
    dependencies,
    devDependencies,
    frameworkConfig: leaf.frameworkConfig,
  };
}
