import { randomBytes } from "node:crypto";
import * as p from "@clack/prompts";
import pkg from "../../../../package.json" with { type: "json" };
import type { ScaffoldRecord } from "../../../marker/schema";
import { buildMarker, writeMarker } from "../../../marker/write";
import {
  generatePluginInstallScript,
  PLUGIN_INSTALL_SCRIPT_PATH,
  resolveAgentStack,
} from "../../../scaffold/agent-context";
import { buildAgentFiles, primarySpecKitIntegration } from "../../../scaffold/agent-seed";
import { cleanupScratch } from "../../../scaffold/cleanup";
import { buildEnvExample } from "../../../scaffold/env-example";
import { ENV_LOCAL_FILENAME, ENV_LOCAL_TEMPLATE } from "../../../scaffold/env-local-template";
import { runPostInstall } from "../../../scaffold/post-install";
import {
  collectStaticFiles,
  deduplicateFiles,
  type RenderedFile,
  renderTemplates,
} from "../../../scaffold/renderer";
import { buildScaffoldPlan } from "../../../scaffold/scaffold-plan";
import { displayDryRunSummary, displaySummary } from "../../../scaffold/summary";
import { commitHookSetup } from "../../../scaffold/template-tokens";
import {
  isProtectedPath,
  RollbackManager,
  registerSigintHandler,
  validateTargetDir,
  writeFiles,
} from "../../../scaffold/writer";
import type { AgentTargetId } from "../../../schema/agent-targets";
import {
  packageManagerNameSchema,
  type ScaffoldResult,
  type ScaffoldScope,
} from "../../../schema/scaffold";
import { DECISION_TREE_LEAVES } from "../../../tree/definition";
import { getPreset, listPresets } from "../../../tree/presets";
import type { AdditiveRouteConfig, DecisionTreeLeaf } from "../../../tree/schema";
import { findLeafByPath } from "../../../tree/traversal";
import { baselineFor } from "../../../update/baseline";
import { updateScopeFor } from "../../../update/manifest";
import { rerunGuard } from "../../shared/rerun-guard";
import { backendChoiceApplies, resolveMarkerProjectType } from "../../shared/resolvers";
import { INVALID_NAME_MESSAGE, isValidProjectName } from "../../shared/validation";
import {
  frameworkBinaryFiles,
  getStaticTemplateGroups,
  getTemplateDirs,
  packageManagerRootFiles,
  renderMonorepoTemplates,
  renderWorkspaceAppTemplates,
  renderWorkspacePackageTemplates,
} from "./templates";

/**
 * Options for the programmatic runInit function (used by tests and preset mode).
 */
export interface RunInitOptions {
  name: string;
  targetDir: string;
  preset?: string;
  pm: string;
  pmExplicit?: boolean;
  dryRun: boolean;
  /**
   * Legacy single-agent flag (Claude Code infrastructure). Superseded by
   * `agentTargets`; when `agentTargets` is provided it takes precedence, and
   * `claude` is derived from whether the set includes `"claude"`.
   */
  claude: boolean;
  /**
   * Selected agent targets (spec 008, R10). When set, supersedes `claude`: the
   * scaffold emits the neutral `.agents/` seed plus generated configs for exactly
   * these targets. `["claude"]` reproduces the pre-feature Claude-only scaffold.
   */
  agentTargets?: AgentTargetId[];
  uv: boolean;
  specKit: boolean;
  scope?: ScaffoldScope;
  runtime?: string;
  backend?: string;
  force?: boolean;
  /**
   * Selectable plugin tool names picked at init. Picked plugins are emitted
   * uncommented in scripts/install-claude-plugins.sh; the rest stay in the
   * commented optional block. Omitted (preset / non-interactive) = none.
   */
  selectedPlugins?: string[];
  /**
   * The decision-tree leaf resolved by the interactive picker. Superseded by
   * `preset` when both are set; when both are absent, the webApp fallback
   * (`DECISION_TREE_LEAVES.tailwind`) applies. Threading this is what makes an
   * interactive non-webApp pick scaffold the right platform.
   */
  leaf?: DecisionTreeLeaf;
}

/**
 * Programmatic init entry point (testable, no interactive prompts).
 */
export async function runInit(options: RunInitOptions): Promise<ScaffoldResult> {
  const startTime = Date.now();
  const rollback = new RollbackManager();
  const removeSigintHandler = registerSigintHandler(rollback);

  try {
    // Validate project name (prevents injection via non-interactive --name flag).
    if (!isValidProjectName(options.name)) {
      return makeError(
        options,
        startTime,
        `Invalid project name "${options.name}". ${INVALID_NAME_MESSAGE}`,
      );
    }

    // Validate target directory
    if (!options.dryRun) {
      validateTargetDir(options.targetDir, options.scope ?? "standalone", options.force ?? false);
    }

    // FR-012 rerun guard. Three cases:
    //   1. valid `.outputease` marker → refuse (this is `update` territory).
    //   2. partial state (no marker, but `.outputease.tmp-*` or scratch dirs present) →
    //      clean first, proceed.
    //   3. clean dir → proceed.
    if (!options.dryRun) {
      const guard = await rerunGuard(options.targetDir);
      if (guard.kind === "already-scaffolded") {
        return makeError(
          options,
          startTime,
          "Project already scaffolded. Use 'outputease update' to refresh tooling.",
        );
      }
    }

    // Resolve the leaf and preset additive routes
    let leaf = options.preset ? resolvePresetToLeafLocal(options.preset) : options.leaf;
    let presetAdditiveRoutes: AdditiveRouteConfig[] = [];

    if (options.preset) {
      const preset = getPreset(options.preset);
      if (!leaf) {
        const available = listPresets()
          .map((pr) => pr.name)
          .join(", ");
        return makeError(
          options,
          startTime,
          `Unknown preset "${options.preset}". Available: ${available}`,
        );
      }
      presetAdditiveRoutes = preset?.additiveRoutes ?? [];
    }

    // If no preset, find the default leaf (nextjs-tailwind for now)
    if (!leaf) {
      leaf = DECISION_TREE_LEAVES.tailwind;
    }

    if (!leaf) {
      return makeError(options, startTime, "Could not resolve a stack configuration");
    }

    // A backend only exists where the platform asks the backend question. The plan
    // ignores the flag elsewhere (no routes, no SDKs, no MCP server); say so once
    // rather than failing a command that used to succeed.
    if (options.backend && options.backend !== "none" && !backendChoiceApplies(leaf.platformKey)) {
      warn(`--backend is ignored for ${options.preset ?? leaf.id}: it has no backend choice`);
    }

    // Default pm to pnpm when Node.js runtime is selected and pm wasn't explicit
    let pmName = options.pm;
    if (!options.pmExplicit && options.runtime === "node") {
      pmName = "pnpm";
    }
    if (
      !options.pmExplicit &&
      !options.runtime &&
      presetAdditiveRoutes.some((ar) => ar.route === "runtime:node")
    ) {
      pmName = "pnpm";
    }

    const pmParse = packageManagerNameSchema.safeParse(pmName);
    if (!pmParse.success) {
      return makeError(
        options,
        startTime,
        `Unknown package manager: "${pmName}". Use: bun, npm, yarn, pnpm`,
      );
    }

    // Resolve the selected agent targets (spec 008, R10). `agentTargets` supersedes
    // the legacy `claude` boolean; when absent, fall back to it. Claude scaffold files
    // (CLAUDE.md, .claude/**, .mcp.json) are produced by the neutral-source generator
    // below, never the static Claude template path, so the template render always
    // runs with the Claude path disabled. Deduplicated here, as the plan does, so the
    // recorded set is the one the plan resolves (a repeated "claude" is still Claude-only).
    const requestedTargets: AgentTargetId[] = [
      ...new Set(options.agentTargets ?? (options.claude ? ["claude" as const] : [])),
    ];

    // The inputs this scaffold resolves from, recorded in the marker so `outputease
    // update` rebuilds the same plan. The plan holds the whole resolution (routes,
    // effective backend, stack, deps, template data); init renders from it.
    const scope = options.scope ?? "standalone";
    const record: ScaffoldRecord = {
      projectName: options.name,
      leafId: leaf.id,
      preset: options.preset,
      runtime: options.runtime,
      backend: options.backend,
      pm: pmParse.data,
      scope,
      agentTargets: requestedTargets,
      specKit: options.specKit,
    };
    const plan = buildScaffoldPlan(record, pkg.version);
    const { stack, pm, templateData, effectiveBackend, agentTargets } = plan;
    const claudeSelected = agentTargets.includes("claude");

    // Render templates based on scope
    let renderedFiles: RenderedFile[];

    if (options.scope === "monorepo") {
      renderedFiles = renderMonorepoTemplates(stack.frameworkConfig.framework, templateData);
    } else if (options.scope === "workspace-app") {
      renderedFiles = renderWorkspaceAppTemplates(stack.frameworkConfig.framework, templateData);
    } else if (options.scope === "workspace-package") {
      renderedFiles = renderWorkspacePackageTemplates(
        stack.frameworkConfig.framework,
        templateData,
      );
    } else {
      const templateDirs = getTemplateDirs(stack.frameworkConfig.framework);
      const etaFiles = renderTemplates(templateDirs, templateData);
      const staticGroups = getStaticTemplateGroups(scope);
      const staticFiles = collectStaticFiles(staticGroups);
      renderedFiles = [
        ...deduplicateFiles(etaFiles, staticFiles),
        ...frameworkBinaryFiles(stack.frameworkConfig.framework, ""),
        ...packageManagerRootFiles(pm.name, "standalone"),
      ];
    }

    // Emit agent configuration from one neutral source (spec 008, FR-003/R10). A
    // Claude-only selection reproduces the pre-feature scaffold (no `.agents/`); any
    // non-Claude target additionally seeds `.agents/` for the generate/check loop.
    // There, the manifest's outputs are regenerated from `.agents/` (see below).
    let generatedOutputs: ReadonlySet<string> = new Set();
    if (agentTargets.length > 0) {
      const agentResult = buildAgentFiles({
        templateData,
        platformKey: plan.leaf.platformKey,
        backend: effectiveBackend,
        targets: agentTargets,
      });
      if (agentResult.exitCode !== 0) {
        return makeError(
          options,
          startTime,
          `Agent config generation failed: ${agentResult.errors.join("; ")}`,
        );
      }
      renderedFiles.push(...agentResult.files);
      if (!agentResult.claudeOnly) generatedOutputs = new Set(agentResult.generatedPaths);

      // The plugin-install script stays a Claude-specific scaffold artifact
      // (plugin install is outside the neutral MCP/instructions scope). It installs
      // per project: project scope for Claude-only, local scope once `.agents/` is
      // seeded, because there `.claude/settings.json` is generated.
      if (claudeSelected) {
        const agentStack = resolveAgentStack(plan.leaf.platformKey, effectiveBackend);
        renderedFiles.push({
          relativePath: PLUGIN_INSTALL_SCRIPT_PATH,
          content: generatePluginInstallScript(
            agentStack,
            options.selectedPlugins ?? [],
            agentResult.claudeOnly ? "project" : "local",
          ),
        });
      }
    }

    // Inject `.env.local` template (FR-003). Standalone + monorepo scaffold a
    // brand-new project root, so emit there. Workspace scopes attach to an
    // existing monorepo that already owns its env files.
    if (scope === "standalone" || scope === "monorepo") {
      if (!renderedFiles.some((f) => f.relativePath === ENV_LOCAL_FILENAME)) {
        renderedFiles.push({
          relativePath: ENV_LOCAL_FILENAME,
          content: ENV_LOCAL_TEMPLATE,
        });
      }
      // Only installed tools: a recommended row the project has no package for
      // (Sentry, say) would ask for a secret nothing in the project reads.
      if (!renderedFiles.some((f) => f.relativePath === ".env.example")) {
        renderedFiles.push({
          relativePath: ".env.example",
          content: buildEnvExample({
            ...stack,
            tools: stack.tools.filter((t) => plan.installedTools.has(t.tool)),
          }),
        });
      }
    }

    const writeOptions = {
      targetDir: options.targetDir,
      dryRun: options.dryRun,
      force: options.force ?? false,
    };

    // A multi-agent scaffold's generated outputs must be what `.agents/` generates. One the
    // writer would keep (a protected CLAUDE.md, AGENTS.md or GEMINI.md always, any other
    // without --force, a symlink always) would disagree with `.agents/` from the first
    // `agents check`, and the next `agents generate` or `outputease update` would overwrite
    // it unasked. So ask the writer what it would keep, and refuse before writing anything.
    // A dry run refuses too: it reports what the real run would do.
    if (generatedOutputs.size > 0) {
      const planned = writeFiles(
        renderedFiles,
        { ...writeOptions, dryRun: true },
        new RollbackManager(),
      );
      const kept = planned.filesSkipped.filter((path) => generatedOutputs.has(path));
      if (kept.length > 0) return makeError(options, startTime, keptOutputsError(kept));
    }

    // Write files
    const { filesCreated, filesModified, filesSkipped, filesMerged, dirsCreated } = writeFiles(
      renderedFiles,
      writeOptions,
      rollback,
    );

    // The `.outputease` marker is written AFTER post-install (below), not here:
    // post-install can block for minutes (Git/spec-kit), and a marker written
    // before it would survive an interrupt-triggered rollback, leaving a lone
    // marker that permanently locks the dir against re-init. Only standalone /
    // monorepo get a marker — workspace scopes inherit the parent's.
    const writesMarker = scope === "standalone" || scope === "monorepo";
    if (writesMarker) {
      filesCreated.push(".outputease");
    }

    // Run post-scaffold installations (uv + spec-kit)
    const postInstall =
      options.uv || options.specKit
        ? await runPostInstall({
            targetDir: options.targetDir,
            projectName: options.name,
            uv: options.uv,
            specKit: options.specKit,
            dryRun: options.dryRun,
            // spec-kit installs commands for one integration (T061 / [C5]); pick the
            // primary selected agent (claude when present, else first supported).
            specKitIntegration: primarySpecKitIntegration(agentTargets) ?? "claude",
            // Without --force an existing .specify/ is kept, like every other existing file.
            force: options.force ?? false,
          })
        : undefined;

    // Now that the long-running post-install has completed, write the marker.
    // Track it in rollback for the (tiny) remaining window before success.
    // Its `files` baseline hashes only what this run wrote: a file it kept, or a
    // `.gitignore` it merged into, is the user's and gets no entry.
    if (writesMarker && !options.dryRun) {
      const updateScope = updateScopeFor(agentTargets);
      const files = updateScope
        ? baselineFor(renderedFiles, new Set([...filesCreated, ...filesModified]), updateScope)
        : {};
      const marker = buildMarker({
        toolkitVersion: pkg.version,
        projectType: resolveMarkerProjectType(plan.leaf.platformKey, plan.leaf.id),
        scaffoldSeed: randomBytes(6).toString("hex"),
        scaffold: record,
        files,
      });
      const markerPath = await writeMarker(options.targetDir, marker);
      rollback.trackFileCreated(markerPath);
    }

    const result: ScaffoldResult = {
      success: true,
      projectName: options.name,
      targetDir: options.targetDir,
      filesCreated,
      filesModified,
      filesSkipped,
      filesMerged,
      dirsCreated,
      stack,
      durationMs: Date.now() - startTime,
      postInstall,
    };

    if (options.dryRun) {
      displayDryRunSummary(result);
    } else {
      displaySummary(result, pm, {
        hookCommand: commitHookSetup(pm.name, scope, stack.frameworkConfig.framework).manual,
      });
    }

    // FR-011: end-of-run cleanup. Removes any `.outputease.tmp-*` files / scratch
    // dirs left in the target directory by the scaffold pipeline.
    if (!options.dryRun) {
      await cleanupScratch(options.targetDir);
    }

    removeSigintHandler();
    return result;
  } catch (err) {
    rollback.rollback();
    removeSigintHandler();
    return makeError(options, startTime, err instanceof Error ? err.message : String(err));
  }
}

/**
 * One warning line, the way the preflight report prints it: a clack warning on a
 * terminal, a plain line off one, so CI logs and PowerShell transcripts capture it.
 */
function warn(message: string): void {
  if (process.stdout.isTTY === true) {
    p.log.warn(message);
  } else {
    console.log(message);
  }
}

/** Why a multi-agent scaffold refuses the generated outputs it would keep, and what to do. */
function keptOutputsError(kept: string[]): string {
  const forceable = kept.filter((path) => !isProtectedPath(path));
  const [exist, them] = kept.length === 1 ? ["exists", "it"] : ["exist", "them"];
  return [
    `${kept.join(", ")} already ${exist} here, and this multi-agent scaffold generates ${them} from .agents/, so the next \`agents generate\` or \`outputease update\` would overwrite ${them}.`,
    "Nothing was written.",
    "To keep your instructions, scaffold with `--agents claude`, then fold CLAUDE.md into .agents/ with `outputease agents migrate`. Or move the files aside and re-run.",
    ...(forceable.length > 0 ? [`Pass --force to overwrite ${forceable.join(", ")}.`] : []),
  ].join(" ");
}

function resolvePresetToLeafLocal(presetName: string) {
  const preset = getPreset(presetName);
  if (!preset) return undefined;
  return findLeafByPath(preset.leafId) ?? DECISION_TREE_LEAVES[preset.leafId];
}

function makeError(options: RunInitOptions, startTime: number, error: string): ScaffoldResult {
  return {
    success: false,
    projectName: options.name,
    targetDir: options.targetDir,
    filesCreated: [],
    filesModified: [],
    filesSkipped: [],
    filesMerged: [],
    dirsCreated: [],
    stack: {
      leafId: "",
      route: "base",
      platformKey: "webApp",
      tools: [],
      dependencies: {},
      devDependencies: {},
      frameworkConfig: {
        framework: "",
        entryPoint: "",
        devCommand: "",
        buildCommand: "",
        directories: [],
      },
    },
    durationMs: Date.now() - startTime,
    error,
  };
}
