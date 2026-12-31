import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import * as p from "@clack/prompts";
import pkg from "../../../../package.json" with { type: "json" };
import { claudeVersionWarning } from "../../../agents/claude-version";
import { codexGuardsWarning } from "../../../agents/codex-guards";
import {
  SECRET_SCAN,
  SHIPPED_SCANS,
  scanVersionIn,
  secretScanFile,
  secretScanWarning,
} from "../../../agents/secret-scan";
import { readMarker } from "../../../marker/read";
import { MARKER_FILENAME, type ScaffoldRecord } from "../../../marker/schema";
import { buildMarker, writeMarker } from "../../../marker/write";
import {
  generatePluginInstallScript,
  PLUGIN_INSTALL_SCRIPT_PATH,
  resolveAgentStack,
} from "../../../scaffold/agent-context";
import { buildAgentFiles, primarySpecKitIntegration } from "../../../scaffold/agent-seed";
import { cleanupScratch } from "../../../scaffold/cleanup";
import { whyNoCommitCheck } from "../../../scaffold/commit-hook";
import { sampleReadsUserFile } from "../../../scaffold/component-sample";
import { buildEnvExample } from "../../../scaffold/env-example";
import { ENV_LOCAL_TEMPLATE, envLocalPath } from "../../../scaffold/env-local-template";
import { findLicenseFile } from "../../../scaffold/license-file";
import { runPostInstall } from "../../../scaffold/post-install";
import {
  collectStaticFiles,
  deduplicateFiles,
  type RenderedFile,
  renderTemplates,
} from "../../../scaffold/renderer";
import { planRepository, startRepository } from "../../../scaffold/repository";
import { buildScaffoldPlan, summaryOptions } from "../../../scaffold/scaffold-plan";
import { displayDryRunSummary, displaySummary } from "../../../scaffold/summary";
import { findVitestConfig } from "../../../scaffold/vitest-config";
import { detectWorkspace, isNpmMember, notAMember } from "../../../scaffold/workspace";
import {
  entryAt,
  isProtectedPath,
  linkedTargetError,
  RollbackManager,
  registerStopHandler,
  validateTargetDir,
  writeFiles,
} from "../../../scaffold/writer";
import type { AgentTargetId } from "../../../schema/agent-targets";
import {
  packageManagerNameSchema,
  type ScaffoldResult,
  type ScaffoldScope,
} from "../../../schema/scaffold";
import { hasCopilotCommands } from "../../../speckit/links";
import { hearStops } from "../../../stop-signals";
import { DECISION_TREE_LEAVES } from "../../../tree/definition";
import { getPreset, listPresets } from "../../../tree/presets";
import type { AdditiveRouteConfig, DecisionTreeLeaf } from "../../../tree/schema";
import { findLeafByPath } from "../../../tree/traversal";
import { baselineFor } from "../../../update/baseline";
import { updateScopeFor } from "../../../update/manifest";
import { rerunGuard } from "../../shared/rerun-guard";
import {
  backendChoiceApplies,
  isMemberScope,
  resolveMarkerProjectType,
} from "../../shared/resolvers";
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

/** Where a project is to be made. */
export interface ProjectPlace {
  name: string;
  targetDir: string;
  /**
   * The folder that the user is in, out of which no link may lead the project. Left out, it is the one that
   * `targetDir` has its name in, so a caller who puts a member into `apps/` has to give it.
   */
  root?: string;
  scope?: ScaffoldScope;
  force?: boolean;
  dryRun: boolean;
}

/**
 * Options for the programmatic runInit function (used by tests and preset mode).
 */
export interface RunInitOptions extends ProjectPlace {
  preset?: string;
  pm: string;
  pmExplicit?: boolean;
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
  runtime?: string;
  backend?: string;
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
  /**
   * Make a new project's root a git repository, with a first commit. Off unless it is set: whoever
   * calls this function may not expect git to run. The command sets it, unless `--no-git` is given.
   */
  git?: boolean;
}

/** The folder that `ProjectPlace.root` tells of. */
function rootOf({ root, targetDir, name }: ProjectPlace): string {
  return root ?? resolve(targetDir, ...name.split("/").map(() => ".."));
}

/**
 * Why no project can be made there, or null. It writes nothing, so the command asks this before it says
 * anything of a download. `runInit` asks it for any caller. A dry run is told only of a name or a link, as
 * what stands in the folder does not keep it from showing its plan.
 */
export async function whyNotThere(place: ProjectPlace): Promise<string | null> {
  const { name, targetDir, scope = "standalone" } = place;
  // Prevents injection via the non-interactive --name flag.
  if (!isValidProjectName(name)) return `Invalid project name "${name}". ${INVALID_NAME_MESSAGE}`;

  const root = rootOf(place);
  const path = relative(root, targetDir).split(sep).join("/");
  // Where there is no workspace, a member is made in the folder that the user is in.
  const isBelowMembers = isMemberScope(scope) && path !== name;
  try {
    // Before the folder itself is looked at.
    const linked = linkedTargetError(root, path, isBelowMembers);
    if (linked !== null || place.dryRun) return linked;
    // A valid `.outputease` marker makes it `update`'s territory (FR-012), with --force too. So it comes
    // before the check that tells of that flag.
    const { ok } = await readMarker(targetDir);
    if (ok) return "Project already scaffolded. Use 'outputease update' to refresh tooling.";
    validateTargetDir(targetDir, scope, place.force);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Programmatic init entry point (testable, no interactive prompts).
 */
export async function runInit(options: RunInitOptions): Promise<ScaffoldResult> {
  const startTime = Date.now();
  const rollback = new RollbackManager();
  const removeStopHandler = registerStopHandler(rollback);

  try {
    const refused = await whyNotThere(options);
    if (refused !== null) return makeError(options, startTime, refused);

    // FR-012: cleans up what a stopped run left there. A finished project was refused above.
    if (!options.dryRun) await rerunGuard(options.targetDir);

    // Before anything is written, and after the guard has cleaned up what a stopped run left.
    const wasEmpty = isMissingOrEmpty(options.targetDir);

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
    const appDir = scope === "monorepo" ? join("apps", "web") : "";
    const plan = buildScaffoldPlan(record, pkg.version, {
      selectedPlugins: options.selectedPlugins,
      licenseFile: findLicenseFile(options.targetDir),
      vitestConfig: findVitestConfig(join(options.targetDir, appDir)),
      hasCopilotCommands: hasCopilotCommands(options.targetDir),
      sampleReadsUserFile: sampleReadsUserFile(options.targetDir, appDir, options.force ?? false),
    });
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
        ...packageManagerRootFiles(pm.name, "standalone", templateData.toolkitVersion),
      ];
    }

    // Emit agent configuration from one neutral source (spec 008, FR-003/R10). A
    // Claude-only selection reproduces the pre-feature scaffold (no `.agents/`); any
    // non-Claude target additionally seeds `.agents/` for the generate/check loop.
    // There, the manifest's outputs are regenerated from `.agents/` (see below).
    let generatedOutputs: ReadonlySet<string> = new Set();
    // The skills start the secret scan from the repository's top folder. A member is never that, so its
    // workspace gets the script, once for all of its members. Where there is no workspace, it is a project
    // like any other.
    const scansAtRoot =
      isMemberScope(scope) && agentTargets.length > 0 && detectWorkspace(rootOf(options)).detected;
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
      renderedFiles.push(
        ...agentResult.files.filter((file) => !scansAtRoot || file.relativePath !== SECRET_SCAN),
      );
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

    // Inject `.env.local` template (FR-003) for a brand-new project, where its app reads it.
    // Workspace scopes attach to an existing monorepo that already owns its env files.
    if (scope === "standalone" || scope === "monorepo") {
      const envLocal = envLocalPath(scope);
      if (!renderedFiles.some((f) => f.relativePath === envLocal)) {
        renderedFiles.push({ relativePath: envLocal, content: ENV_LOCAL_TEMPLATE });
      }
      // Only installed tools: a recommended row the project has no package for
      // (Sentry, say) would ask for a secret nothing in the project reads.
      if (!renderedFiles.some((f) => f.relativePath === ".env.example")) {
        renderedFiles.push({
          relativePath: ".env.example",
          content: buildEnvExample(
            { ...stack, tools: stack.tools.filter((t) => plan.installedTools.has(t.tool)) },
            envLocal,
          ),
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
    // `agents check`, and the next `agents generate` would overwrite it unasked. So ask the
    // writer what it would keep, and refuse before writing anything. A dry run refuses too: it
    // reports what the real run would do.
    if (generatedOutputs.size > 0) {
      const planned = writeFiles(
        renderedFiles,
        { ...writeOptions, dryRun: true },
        new RollbackManager(),
      );
      const kept = planned.filesSkipped.filter((path) => generatedOutputs.has(path));
      if (kept.length > 0) return makeError(options, startTime, keptOutputsError(kept));
    }

    const atRoot = scansAtRoot
      ? putScanInWorkspace(rootOf(options), options.dryRun, rollback)
      : { filesAtRoot: [], keptAtRoot: [] };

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

    // spec-kit makes this one itself, in a folder that can be older than this run.
    const specifyDir = join(options.targetDir, ".specify");
    if (options.specKit && !options.dryRun && !existsSync(specifyDir)) {
      rollback.trackDirCreated(specifyDir);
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
    // The installers were waited for, so a stop during one is heard only now. It comes before the
    // marker and the summary, which would call the project done.
    if (postInstall) await hearStops();

    // Now that the long-running post-install has completed, write the marker.
    // Track it in rollback for the (tiny) remaining window before success: as changed where a
    // file that is no valid marker stands there, which the rerun guard lets through.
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
      const markerPath = join(options.targetDir, MARKER_FILENAME);
      // Not through a link, which can lead to a device.
      if (entryAt(markerPath)?.isFile()) {
        rollback.trackFileModified(markerPath, readFileSync(markerPath));
      } else {
        rollback.trackFileCreated(markerPath);
      }
      await writeMarker(options.targetDir, marker);
    }

    // FR-011: end-of-run cleanup. Removes any `.outputease.tmp-*` files / scratch
    // dirs left in the target directory by the scaffold pipeline.
    if (!options.dryRun) {
      await cleanupScratch(options.targetDir);
    }

    // Last, so that the first commit holds spec-kit's files and the marker. The user's install comes
    // after it, so there is no lockfile yet, and no commit check of the project's own to pass.
    let repository: ScaffoldResult["repository"];
    if (options.git && writesMarker) {
      repository = options.dryRun
        ? planRepository(options.targetDir, wasEmpty)
        : await startRepository({
            dir: options.targetDir,
            wasEmpty,
            written: [...filesCreated, ...filesModified],
            // Not what the user chose: without uv or a network, specify was never started.
            specKit: postInstall?.specKitInstalled ? postInstall.specKitIntegration : undefined,
            onRepository: () => rollback.trackDirCreated(join(options.targetDir, ".git")),
          });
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
      ...atRoot,
      stack,
      installedTools: [...plan.installedTools],
      durationMs: Date.now() - startTime,
      postInstall,
      repository,
      noCommitCheck:
        writesMarker && !options.dryRun ? whyNoCommitCheck(options.targetDir) : undefined,
    };

    if (options.dryRun) {
      displayDryRunSummary(result);
    } else {
      const { targetDir } = options;
      const isMember = isMemberScope(scope);
      // In a member's folder npm still runs the root's own setup, which needs what the root installs.
      const installsAtRoot =
        isMember && pm.name === "npm" && isNpmMember(rootOf(options), targetDir);
      displaySummary(result, pm, { ...summaryOptions(plan), installsAtRoot });
      for (const warning of [
        isMember ? notAMember(rootOf(options), targetDir) : null,
        claudeVersionWarning(targetDir),
        codexGuardsWarning(targetDir),
        secretScanWarning(scansAtRoot ? rootOf(options) : targetDir),
      ]) {
        if (warning !== null) warn(warning);
      }
    }

    return result;
  } catch (err) {
    rollback.rollback();
    return makeError(options, startTime, err instanceof Error ? err.message : String(err));
  } finally {
    removeStopHandler();
  }
}

/**
 * The secret scan in the workspace's own folder. One that an earlier toolkit put there gives way to this
 * one's. Any other stays, with --force too, which is about the member's own folder.
 */
function putScanInWorkspace(
  root: string,
  dryRun: boolean,
  rollback: RollbackManager,
): Pick<ScaffoldResult, "filesAtRoot" | "keptAtRoot"> {
  const version = scanVersionIn(root);
  if (version === SHIPPED_SCANS.length - 1) return { filesAtRoot: [], keptAtRoot: [] };
  const { filesCreated, filesModified, filesSkipped } = writeFiles(
    [secretScanFile()],
    { targetDir: root, dryRun, force: version !== -1 },
    rollback,
  );
  const full = (paths: string[]) => paths.map((path) => join(root, path));
  return { filesAtRoot: full([...filesCreated, ...filesModified]), keptAtRoot: full(filesSkipped) };
}

/** A folder that cannot be read is neither: something of the user's may be in it. */
function isMissingOrEmpty(dir: string): boolean {
  try {
    return readdirSync(dir).length === 0;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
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
    `${kept.join(", ")} already ${exist} here, and this multi-agent scaffold generates ${them} from .agents/, so the next \`outputease agents generate\` would overwrite ${them}.`,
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
    filesAtRoot: [],
    keptAtRoot: [],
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
    installedTools: [],
    durationMs: Date.now() - startTime,
    error,
  };
}
