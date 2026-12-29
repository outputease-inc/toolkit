import { join } from "node:path";
import * as p from "@clack/prompts";
import pkg from "../../../../package.json" with { type: "json" };
import {
  resolveAgentTargets,
  splitTargetIds,
  unknownTargetsMessage,
} from "../../../agents/target-list";
import { getOptionalPluginEntries, resolveAgentStack } from "../../../scaffold/agent-context";
import { listAgentTargetChoices } from "../../../scaffold/agent-seed";
import { keepsSpecKit } from "../../../scaffold/post-install";
import {
  displayPreflightReport,
  type PreflightReport,
  type PrereqResult,
  runPreflight,
} from "../../../scaffold/preflight";
import { folderInWords } from "../../../scaffold/summary";
import { detectWorkspace, type WorkspaceInfo } from "../../../scaffold/workspace";
import { linkedTargetError } from "../../../scaffold/writer";
import type { AgentTargetId } from "../../../schema/agent-targets";
import type { ScaffoldScope } from "../../../schema/scaffold";
import { lookOutside, outsideNotice } from "../../../speckit/outside";
import {
  BACKEND_QUESTION,
  RUNTIME_QUESTION,
  runtimeForRoutes,
} from "../../../tree/additive-routes";
import { getPreset, listPresets } from "../../../tree/presets";
import type { DecisionTreeLeaf } from "../../../tree/schema";
import { findLeafByPath, runInteractiveTree } from "../../../tree/traversal";
import { cancelOnCtrlD, workflowAction } from "../../../workflow/action";
import { printable } from "../../../workflow/printable";
import { printBanner } from "../../banner";
import {
  backendChoiceApplies,
  isMemberScope,
  postInstallDefaults,
  resolveTargetDir,
} from "../../shared/resolvers";
import {
  INVALID_NAME_MESSAGE,
  isSafeFolderName,
  isValidProjectName,
  UNSAFE_FOLDER_NAME_MESSAGE,
} from "../../shared/validation";
import { askAdditiveRouteQuestion, pluginChoices } from "./prompts";
import { type ProjectPlace, runInit, whyNotThere } from "./run";
import { buildInteractiveRunInitOptions } from "./run-init-options";
import {
  AGENTS_QUESTION,
  AGENTS_TICKED,
  done,
  NEW_PROJECT_SCOPES,
  PLUGINS_QUESTION,
  SCOPE_QUESTION,
  SPEC_KIT_QUESTION,
  TITLE,
  UV_QUESTION,
} from "./text";

/** init's flags, as commander gives them. */
interface InitOptions {
  preset?: string;
  name?: string;
  pm: string;
  dryRun: boolean;
  agents?: string[];
  claude?: boolean;
  uv?: boolean;
  speckit?: boolean;
  runtime?: string;
  backend?: string;
  scope?: string;
  force?: boolean;
  /** Only `--no-git` gives it a value of the user's: without that, commander sets it to true. */
  git?: boolean;
  banner?: boolean;
}

/** The last line of a dry run, whichever setup it was for. */
const DRY_RUN_DONE = "Dry run: nothing was written";

/** What a no to uv comes to, whichever question it answers. */
const LEFT_OUT_WITH_UV =
  "Spec-kit needs uv, so it is left out. To add both later, run `outputease speckit init` in the project.";

/** Commander's option-source lookup. Typed structurally to avoid extra-typings generics. */
interface OptionSources {
  getOptionValueSource(name: string): string | undefined;
}

/**
 * Run per-leaf preflight (host prerequisite detection) and decide whether the
 * scaffold should proceed. Soft-fail by design: warns + (interactively)
 * confirms, or warns + continues in non-interactive (`--preset name`) mode.
 * What `earlier` looked for is not told again.
 */
async function runLeafPreflight(
  leaf: DecisionTreeLeaf,
  opts: { runtime?: string; pm?: string; nonInteractive: boolean; earlier?: PreflightReport },
): Promise<{ blocked: boolean; report: PreflightReport }> {
  const report = runPreflight(leaf, { runtime: opts.runtime, pm: opts.pm });
  const isNew = ({ check }: PrereqResult) => !opts.earlier?.all.some((r) => r.check === check);
  const blocking = displayPreflightReport({
    all: report.all.filter(isNew),
    blockingMissing: report.blockingMissing.filter(isNew),
    recommendedMissing: report.recommendedMissing.filter(isNew),
  });
  if (!blocking) return { blocked: false, report };
  if (opts.nonInteractive) {
    const message =
      "Continuing despite missing prerequisites. Install them before running the project.";
    if (process.stdout.isTTY === true) {
      p.log.warn(message);
    } else {
      // Non-TTY (CI, PowerShell Start-Transcript). Plain console.log so
      // captured logs include it; clack's cursor-based output otherwise drops.
      console.log(message);
    }
    return { blocked: false, report };
  }
  const proceed = await p.confirm({
    message: "Required prerequisites missing. Continue anyway?",
    initialValue: false,
  });
  return { blocked: p.isCancel(proceed) || !proceed, report };
}

/** Ends the run where the user does not want to go on without what is missing. */
function endWithoutPrerequisites(): never {
  p.cancel("Cancelled. Install prerequisites and re-run.");
  process.exit(0);
}

/**
 * The runtime preflight checks a scaffold for: the `--runtime` flag or the interactive
 * answer first, else the runtime the preset's routes pick. `--preset web-app-node` asks no
 * runtime question, so without the second step it was checked for Bun, which it never uses.
 */
export function preflightRuntime(
  runtimeChoice: string | undefined,
  presetName: string | undefined,
): string | undefined {
  if (runtimeChoice) return runtimeChoice;
  const preset = presetName ? getPreset(presetName) : undefined;
  return preset ? runtimeForRoutes(preset.additiveRoutes ?? []) : undefined;
}

/** The value of `--pm`, and whether the user typed it. */
interface GivenManager {
  pm: string;
  typed: boolean;
}

/** The package manager that the user, or else the workspace of a member, has named. */
const namedManager = (
  { pm, typed }: GivenManager,
  isMember: boolean,
  ws: WorkspaceInfo,
): string | undefined => (typed ? pm : isMember ? ws.packageManager?.name : undefined);

/**
 * The new project's package manager, and whether it is settled. Where nobody typed one, a member of a
 * workspace gets the workspace's own, whatever its runtime: its scripts have to run for everyone who works
 * there. init says which one that is, since it did not ask.
 */
function choosePackageManager(
  { pm, typed }: GivenManager,
  runtime: string | undefined,
  scope: ScaffoldScope | undefined,
  ws: WorkspaceInfo,
): { pm: string; pmExplicit: boolean } {
  const usual = !typed && runtime === "node" ? "pnpm" : pm;
  if (typed || !ws.detected || !isMemberScope(scope)) return { pm: usual, pmExplicit: typed };
  const own = ws.packageManager;
  const why = own
    ? `as its workspace does (${own.from})`
    : "because the workspace does not say which package manager it is on";
  p.log.info(`The new member uses ${own?.name ?? usual}, ${why}. For another one, add --pm.`);
  return { pm: own?.name ?? usual, pmExplicit: own !== undefined };
}

/**
 * Resolve the selected agent target set from CLI flags (spec 008, R10). `--agents`
 * supersedes `--claude`; `--claude`/`--no-claude` add/remove claude from the set.
 * Returns `{ targets: undefined }` when nothing was specified (caller applies the
 * mode-appropriate default), or `{ error }` on an unknown target id.
 */
function selectionFromFlags(options: { agents?: string[]; claude?: boolean }): {
  targets?: AgentTargetId[];
  error?: string;
} {
  const parsed = options.agents && splitTargetIds(options.agents);
  if (!parsed && options.claude === undefined) return { targets: undefined };

  let ids: string[];
  if (parsed) {
    ids = [...parsed];
    if (options.claude === true && !ids.includes("claude")) ids.unshift("claude");
    if (options.claude === false) ids = ids.filter((id) => id !== "claude");
  } else {
    ids = options.claude ? ["claude"] : [];
  }

  const { valid, unknown } = resolveAgentTargets(ids);
  if (unknown.length > 0) return { error: unknownTargetsMessage(unknown) };
  return { targets: valid };
}

/**
 * The backend the optional-plugin picker resolves the agent stack with: `--backend` only where
 * the platform asks the backend question. The scaffold plan ignores it everywhere else, so the
 * picker must not offer a plugin that the generated install script would then leave out.
 */
export function pluginPickerBackend(
  platformKey: string,
  backendChoice: string | undefined,
): string | undefined {
  return backendChoiceApplies(platformKey) ? backendChoice : undefined;
}

/**
 * Resolve the agent targets for non-interactive preset mode. Presets scaffold
 * Claude agent context by default; `--no-claude` or `--agents` override it.
 */
export function resolvePresetAgentTargets(options: { agents?: string[]; claude?: boolean }): {
  targets: AgentTargetId[];
  error?: string;
} {
  const { targets, error } = selectionFromFlags(options);
  return error ? { targets: [], error } : { targets: targets ?? ["claude"] };
}

/**
 * Resolve the effective project name for init.
 *
 * A nameless preset falls back to the preset's defaultName ONLY off-TTY
 * (CI / piped stdin), so `outputease init --preset web-app` can't hang
 * there. On a real terminal the fallback must not apply: the interactive
 * flow prompts for the name (the preset still skips the platform tree)
 * instead of silently scaffolding "my-web-app". Windows E2E T5 drives
 * that prompt.
 */
export function resolveInitialProjectName(args: {
  nameArg?: string;
  nameOption?: string;
  presetDefaultName?: string;
  stdinIsTTY: boolean;
}): string | undefined {
  return args.nameArg ?? args.nameOption ?? (args.stdinIsTTY ? undefined : args.presetDefaultName);
}

/** `detectWorkspace` for the current folder. Where its package.json cannot be read, init ends here. */
function workspaceHere(): WorkspaceInfo {
  try {
    return detectWorkspace(process.cwd());
  } catch (err) {
    p.cancel(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

/**
 * Ends the run where `runInit` would refuse the place. For before anything is said of a download: the user
 * would read of one, and could say yes to it, for a project that cannot be made.
 */
async function endWhereRefused(place: ProjectPlace): Promise<void> {
  const refused = await whyNotThere(place);
  if (refused === null) return;
  p.cancel(refused);
  process.exit(1);
}

/** Tells the user where `--no-uv` overrides a `--speckit`. */
function noteNoUvWins(options: InitOptions): void {
  if (options.uv === false && options.speckit === true) {
    p.log.warn("--no-uv overrides --speckit (uv is required for spec-kit)");
  }
}

/**
 * One note for each flag that a project with only the workflow has no use for. Only for one that the
 * user gave: `--pm` has a value without that.
 */
function noteUnusedFlags(options: InitOptions, command: OptionSources | undefined): void {
  const agents = "The agents are the ones in --agents, or else the ones you choose.";
  const flags: [option: keyof InitOptions, flag: string, instead?: string][] = [
    ["scope", "--scope"],
    ["pm", "--pm"],
    ["runtime", "--runtime"],
    ["backend", "--backend"],
    ["force", "--force", "Your own files are never overwritten."],
    ["git", "--no-git", "The workflow needs a repository."],
    ["claude", options.claude ? "--claude" : "--no-claude", agents],
  ];
  if (options.uv) flags.push(["uv", "--uv", "Spec-kit installs uv where it is missing."]);
  for (const [option, flag, instead] of flags) {
    if (command?.getOptionValueSource(option) !== "cli") continue;
    const note = `${flag} does nothing for "Just the workflow".`;
    p.log.warn(instead ? `${note} ${instead}` : note);
  }
}

/**
 * "Just the workflow": asks for the folder's name where the command line has none, and hands the rest
 * to `outputease workflow` (spec 016, contracts/cli-workflow.md §7). Returns the exit code.
 */
async function setUpWorkflow(
  given: string | undefined,
  options: InitOptions,
  command: OptionSources | undefined,
): Promise<number> {
  noteUnusedFlags(options, command);
  noteNoUvWins(options);
  cancelOnCtrlD();

  let name = given;
  if (name === undefined) {
    const answer = await p.text({
      message: "Folder name?",
      placeholder: "my-project",
      validate: (v = "") => (isSafeFolderName(v) ? undefined : UNSAFE_FOLDER_NAME_MESSAGE),
    });
    if (p.isCancel(answer)) {
      p.cancel("Cancelled");
      return 130;
    }
    name = answer;
  } else if (!isSafeFolderName(name)) {
    p.cancel(printable(`"${name}" cannot be the folder's name. ${UNSAFE_FOLDER_NAME_MESSAGE}`));
    return 2;
  }
  const linked = linkedTargetError(process.cwd(), name);
  if (linked !== null) {
    p.cancel(linked);
    return 3;
  }

  const { exitCode } = await workflowAction(
    join(process.cwd(), name),
    {
      agents: options.agents?.join(","),
      speckit: options.uv === false ? false : options.speckit,
      dryRun: options.dryRun,
      gitInit: false,
      yes: false,
    },
    // The user has just answered a question, so there is someone to ask, whatever stdin says.
    { stdinIsTTY: true },
  );
  // The setup has said what came of it. This closes the frame that init opened.
  const said = options.dryRun ? DRY_RUN_DONE : `Done. The workflow is set up in ./${name}`;
  p.outro(exitCode === 0 ? said : "Stopped");
  return exitCode;
}

/**
 * Commander action handler for `outputease-toolkit init [name]`.
 * Bridges CLI args to the programmatic runInit, or to the workflow's own setup.
 */
export async function initAction(
  nameArg: string | undefined,
  options: InitOptions,
  // Commander passes the command instance as the final action arg; we only need
  // its option-source lookup.
  command?: OptionSources,
): Promise<void> {
  printBanner({ version: pkg.version, noBanner: options.banner === false });
  p.intro(TITLE);

  const presetDefaultName = options.preset ? getPreset(options.preset)?.defaultName : undefined;
  const projectName = resolveInitialProjectName({
    nameArg,
    nameOption: options.name,
    presetDefaultName,
    stdinIsTTY: process.stdin.isTTY === true,
  });
  // Detect an explicitly-provided --pm via Commander's value source so both
  // `--pm x` and `--pm=x` are honored (argv.includes missed the equals form).
  const pmExplicit = command
    ? command.getOptionValueSource("pm") === "cli"
    : process.argv.some((a) => a === "--pm" || a.startsWith("--pm="));
  const manager: GivenManager = { pm: options.pm, typed: pmExplicit };
  const scopeExplicit = options.scope as ScaffoldScope | undefined;

  // Validate preset early so both paths (with and without name) report
  // the same useful error.
  if (options.preset && !getPreset(options.preset)) {
    p.cancel(
      `Unknown preset "${options.preset}". Available: ${listPresets()
        .map((x) => x.name)
        .join(", ")}`,
    );
    process.exit(1);
  }

  if (options.preset && projectName) {
    // Non-interactive preset mode
    const cwd = process.cwd();
    const ws = workspaceHere();
    const targetDir = resolveTargetDir(cwd, projectName, scopeExplicit, ws);
    const place: ProjectPlace = {
      ...{ name: projectName, targetDir, root: cwd, scope: scopeExplicit },
      ...{ force: options.force, dryRun: options.dryRun },
    };
    // Resolve cascading uv/speckit defaults for preset mode
    const isKept = keepsSpecKit(targetDir, options.force);
    let { uv: presetUv, specKit: presetSpecKit } = postInstallDefaults(
      scopeExplicit,
      { uv: options.uv, speckit: options.speckit },
      isKept,
    );
    noteNoUvWins(options);

    const runtime = preflightRuntime(options.runtime, options.preset);

    // Per-leaf preflight (soft-fail in non-interactive mode).
    const presetForPreflight = getPreset(options.preset);
    const presetLeaf = presetForPreflight ? findLeafByPath(presetForPreflight.leafId) : undefined;
    if (presetLeaf) {
      await runLeafPreflight(presetLeaf, {
        runtime,
        pm: namedManager(manager, isMemberScope(scopeExplicit), ws),
        nonInteractive: true,
      });
    }

    // Resolve agent targets from flags (non-interactive; default = claude for presets).
    const presetSel = resolvePresetAgentTargets(options);
    if (presetSel.error) {
      p.cancel(presetSel.error);
      process.exit(1);
    }
    const presetAgentTargets = presetSel.targets;

    if (presetSpecKit && !isKept && !options.dryRun) {
      await endWhereRefused(place);
      const look = lookOutside();
      p.log.info(outsideNotice(look));
      // The one question that a preset can ask, and only where somebody is there to answer it. A
      // script would wait for ever.
      if (!look.uv && options.uv === undefined && process.stdin.isTTY === true) {
        const uvResult = await p.confirm({
          message: "spec-kit needs uv, which is not on this machine. Install it now?",
          initialValue: true,
        });
        if (p.isCancel(uvResult)) {
          p.cancel("Cancelled");
          process.exit(130);
        }
        if (!uvResult) {
          presetUv = false;
          presetSpecKit = false;
          p.log.info(LEFT_OUT_WITH_UV);
        }
      }
    }

    const result = await runInit({
      ...place,
      preset: options.preset,
      ...choosePackageManager(manager, runtime, scopeExplicit, ws),
      claude: presetAgentTargets.includes("claude"),
      agentTargets: presetAgentTargets,
      uv: presetUv,
      specKit: presetSpecKit,
      runtime: options.runtime,
      backend: options.backend,
      git: options.git !== false,
    });

    if (!result.success) {
      p.cancel(result.error ?? "Scaffolding failed");
      process.exit(1);
    }
    return;
  }

  process.once("beforeExit", endedWithQuestion);
  try {
    await askThenInit({ projectName, options, command, manager, scopeExplicit });
  } finally {
    process.off("beforeExit", endedWithQuestion);
  }
}

/**
 * For an input that ends while a question is open, as a script's does that gives none. clack waits on for the
 * answer, so the process has nothing left to do and would end as if the project were there. All that init
 * asks comes before it writes. Answers can come through a pipe, so no terminal is no reason to refuse.
 */
function endedWithQuestion(): void {
  const presets = listPresets()
    .map(({ name }) => name)
    .join(", ");
  p.cancel(
    [
      "The input ended while a question was open, so nothing was made.",
      "To answer beforehand, give a name and a preset, as in `outputease init my-app --preset web-app`.",
      `The presets: ${presets}.`,
      "For the workflow alone, see `outputease workflow --help`.",
    ].join(" "),
  );
  process.exitCode = 1;
}

/** What the command line has settled, for the mode that asks for the rest. */
interface Settled {
  projectName: string | undefined;
  options: InitOptions;
  command: OptionSources | undefined;
  manager: GivenManager;
  scopeExplicit: ScaffoldScope | undefined;
}

/** `init` with questions. */
async function askThenInit({
  projectName,
  options,
  command,
  manager,
  scopeExplicit,
}: Settled): Promise<void> {
  // Interactive mode. Two entry shapes:
  //   - With `--preset`: skip the platform tree (preset already pins the leaf)
  //     and skip the additive route questions (preset's additiveRoutes are the
  //     answer). Continue to the name, agents, plugins, spec-kit, uv and scope prompts.
  //   - Without `--preset`: run the full interactive tree, then additive route
  //     questions, then the same trailing prompt set.
  let leaf: DecisionTreeLeaf | undefined;
  if (options.preset) {
    // Already validated above; this lookup cannot return undefined here.
    const preset = getPreset(options.preset);
    leaf = preset ? findLeafByPath(preset.leafId) : undefined;
    if (!leaf) {
      p.cancel(`Preset "${options.preset}" references unknown leaf "${preset?.leafId}"`);
      process.exit(1);
    }
  } else {
    const end = await runInteractiveTree();
    if (!end) {
      p.cancel("Cancelled");
      process.exit(130);
    }
    if (end.kind === "workflow") {
      process.exit(await setUpWorkflow(projectName, options, command));
    }
    leaf = end.leaf;
  }
  // Before the other questions, since it can end the run.
  const ws = workspaceHere();

  // Ask additive route questions only when no preset is set; presets carry
  // their own additiveRoutes via tree/presets.ts.
  let runtimeChoice: string | undefined = options.runtime;
  let backendChoice: string | undefined = options.backend;

  if (
    !options.preset &&
    !runtimeChoice &&
    RUNTIME_QUESTION.applicablePlatforms.has(leaf.platformKey)
  ) {
    const result = await askAdditiveRouteQuestion(RUNTIME_QUESTION);
    if (result === null) {
      p.cancel("Cancelled");
      process.exit(130);
    }
    runtimeChoice = result;
  }

  if (
    !options.preset &&
    !backendChoice &&
    BACKEND_QUESTION.applicablePlatforms.has(leaf.platformKey)
  ) {
    const result = await askAdditiveRouteQuestion(BACKEND_QUESTION);
    if (result === null) {
      p.cancel("Cancelled");
      process.exit(130);
    }
    backendChoice = result;
  }

  // Per-leaf preflight (soft-fail: warns, optionally confirms continue).
  // Runs before the rest of the prompts so the user finds missing host
  // prereqs (Rust for Tauri, Xcode for Capacitor iOS, Bun runtime, etc.)
  // before spending time on naming and scope.
  const runtime = preflightRuntime(runtimeChoice, options.preset);
  // In a workspace the project most likely becomes a member, which is the first choice further down.
  const isScopeOpen = !scopeExplicit && ws.supported === true;
  const likelyManager = namedManager(manager, isMemberScope(scopeExplicit) || isScopeOpen, ws);
  const preflight = await runLeafPreflight(leaf, {
    runtime,
    pm: likelyManager,
    nonInteractive: false,
  });
  if (preflight.blocked) endWithoutPrerequisites();

  // Ask for project name if not provided. Fail fast in non-interactive mode
  // (CI / no TTY) rather than blocking forever on a prompt that can't be answered.
  let name = projectName;
  if (!name) {
    if (!process.stdin.isTTY) {
      p.cancel("A project name is required in non-interactive mode (pass a name or --name).");
      process.exit(1);
    }
    const nameResult = await p.text({
      message: "Project name?",
      placeholder: "my-app",
      validate: (v) => {
        if (!v || v.length === 0) return "Name is required";
        if (!isValidProjectName(v)) return INVALID_NAME_MESSAGE;
        return undefined;
      },
    });
    if (p.isCancel(nameResult)) {
      p.cancel("Cancelled");
      process.exit(130);
    }
    name = nameResult;
  }

  // Resolve agent targets: CLI flags win; otherwise a multiselect (claude preselected).
  const flagSel = selectionFromFlags(options);
  if (flagSel.error) {
    p.cancel(flagSel.error);
    process.exit(1);
  }
  let agentTargets: AgentTargetId[];
  if (flagSel.targets !== undefined) {
    agentTargets = flagSel.targets;
  } else {
    const picked = await p.multiselect({
      message: AGENTS_QUESTION,
      options: listAgentTargetChoices(),
      initialValues: [...AGENTS_TICKED],
      required: false,
    });
    if (p.isCancel(picked)) {
      p.cancel("Cancelled");
      process.exit(130);
    }
    agentTargets = picked as AgentTargetId[];
  }

  // Optional Claude plugin picker (interactive only; claude-gated). Picked
  // plugins land uncommented in scripts/install-claude-plugins.sh; the rest
  // stay in its commented optional block.
  let selectedPlugins: string[] = [];
  if (agentTargets.includes("claude")) {
    const optionalPlugins = getOptionalPluginEntries(
      resolveAgentStack(leaf.platformKey, pluginPickerBackend(leaf.platformKey, backendChoice)),
    );
    if (optionalPlugins.length > 0) {
      const picked = await p.multiselect({
        message: PLUGINS_QUESTION,
        options: pluginChoices(optionalPlugins),
        initialValues: [] as string[],
        required: false,
      });
      if (p.isCancel(picked)) {
        p.cancel("Cancelled");
        process.exit(130);
      }
      selectedPlugins = picked as string[];
    }
  }

  let uv = options.uv;
  let specKit = options.speckit;

  // --no-uv answers the question about spec-kit as well, and wins over --speckit.
  noteNoUvWins(options);
  if (uv === false) specKit = false;

  // An explicit workspace scope is known before the prompts, so resolve both
  // answers now and skip the spec-kit and uv questions.
  if (isMemberScope(scopeExplicit)) {
    ({ uv, specKit } = postInstallDefaults(scopeExplicit, { uv, speckit: specKit }));
  }

  // A spec-kit that init keeps leaves nothing to install, and nothing to ask about uv. In a workspace
  // the scope is still open, and with it the folder, so nobody can say yet whether one is there.
  const cwd = process.cwd();
  const likelyDir = resolveTargetDir(cwd, name, scopeExplicit, ws);
  const isKept = !isScopeOpen && keepsSpecKit(likelyDir, options.force);
  const setsUp = specKit !== false && !isKept;
  if (setsUp && !isScopeOpen) {
    await endWhereRefused({
      ...{ name, targetDir: likelyDir, root: cwd, scope: scopeExplicit },
      ...{ force: options.force, dryRun: options.dryRun },
    });
  }

  // Before the question, because a yes to it is a yes to this too.
  const look = setsUp ? lookOutside() : undefined;
  if (look) p.log.info(outsideNotice(look));

  // Spec-kit first: uv is there for it alone, so a no here leaves nothing to ask about uv.
  if (specKit === undefined) {
    const specKitResult = await p.confirm({
      message: SPEC_KIT_QUESTION,
      initialValue: true,
    });
    if (p.isCancel(specKitResult)) {
      p.cancel("Cancelled");
      process.exit(130);
    }
    specKit = specKitResult;
  }

  if (specKit && uv === undefined && look) {
    if (look.uv) {
      uv = true;
    } else {
      const uvResult = await p.confirm({
        message: UV_QUESTION,
        initialValue: true,
      });
      if (p.isCancel(uvResult)) {
        p.cancel("Cancelled");
        process.exit(130);
      }
      uv = uvResult;
      specKit = uvResult;
      if (!uvResult) p.log.info(LEFT_OUT_WITH_UV);
    }
  }
  uv ??= false;

  // Resolve project scope
  let scope: ScaffoldScope;
  if (scopeExplicit) {
    scope = scopeExplicit;
  } else if (ws.detected && ws.supported) {
    // Workspace detected — offer workspace-aware options
    const scopeResult = await p.select({
      message: SCOPE_QUESTION,
      options: [
        { value: "workspace-app", label: "Add app to workspace", hint: `Into ${ws.appsDir}/` },
        {
          value: "workspace-package",
          label: "Add package to workspace",
          hint: `Into ${ws.packagesDir}/`,
        },
        { value: "standalone", label: "Standalone (ignore workspace)", hint: "New directory" },
      ],
    });
    if (p.isCancel(scopeResult)) {
      p.cancel("Cancelled");
      process.exit(130);
    }
    scope = scopeResult as ScaffoldScope;
  } else {
    // No workspace — offer standalone or monorepo
    const scopeResult = await p.select({ message: SCOPE_QUESTION, options: NEW_PROJECT_SCOPES });
    if (p.isCancel(scopeResult)) {
      p.cancel("Cancelled");
      process.exit(130);
    }
    scope = scopeResult as ScaffoldScope;
  }

  // A project of its own after all can be on pnpm, which was not looked for then.
  const named = namedManager(manager, isMemberScope(scope), ws);
  if (named !== likelyManager) {
    const { blocked } = await runLeafPreflight(leaf, {
      runtime,
      pm: named,
      nonInteractive: false,
      earlier: preflight.report,
    });
    if (blocked) endWithoutPrerequisites();
  }

  // A workspace scope chosen at the prompt (after the spec-kit and uv questions
  // were already answered): spec-kit lives at the workspace root, so drop both
  // unless a flag asked for them.
  if (
    !scopeExplicit &&
    isMemberScope(scope) &&
    options.uv === undefined &&
    options.speckit === undefined
  ) {
    uv = false;
    specKit = false;
    p.log.info("spec-kit lives at the workspace root; skipped for this workspace member.");
  }

  const targetDir = resolveTargetDir(cwd, name, scope, ws);
  const result = await runInit(
    buildInteractiveRunInitOptions({
      name,
      targetDir,
      root: cwd,
      preset: options.preset,
      ...choosePackageManager(manager, runtime, scope, ws),
      dryRun: options.dryRun,
      agentTargets,
      uv,
      specKit,
      scope,
      leaf,
      runtime: runtimeChoice,
      backend: backendChoice,
      force: options.force,
      git: options.git !== false,
      selectedPlugins,
    }),
  );

  if (!result.success) {
    p.cancel(result.error ?? "Scaffolding failed");
    process.exit(1);
  }

  p.outro(options.dryRun ? DRY_RUN_DONE : done(name, folderInWords(targetDir)));
}
