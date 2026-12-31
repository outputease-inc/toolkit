import { isAbsolute, relative, sep } from "node:path";
import pc from "picocolors";
import {
  FIRST_RUN_HELPS,
  FIRST_TIME,
  MADE_FIRST_COMMIT,
  MADE_REPOSITORY,
  NEXT_STEPS,
  PLUGIN_SCRIPT_NOTE,
  TRUST_CODEX,
} from "../cli/commands/init/text";
import type { AgentTargetId } from "../schema/agent-targets";
import type {
  NoCommitCheck,
  PackageManagerConfig,
  RepositoryOutcome,
  ScaffoldResult,
} from "../schema/scaffold";
import { hasCopilotCommands } from "../speckit/links";
import { PRESET_HAS_OWN } from "../speckit/overlay";
import { SPECKIT_REF, specKitInstallSpec } from "../speckit/pin";
import { gitsWords } from "../workflow/git";
import { folderWord, printable } from "../workflow/printable";
import { PLUGIN_INSTALL_SCRIPT_PATH } from "./agent-context";
import type { SkillStart } from "./agent-seed";
import { detectScriptType } from "./post-install";
import { FIRST_COMMIT } from "./repository";
import { commitCheckCommand } from "./template-tokens";

/** The agents, by spec-kit's names, that get its commands as skills and start one with a slash. */
const STARTS_SKILLS: readonly string[] = ["claude", "copilot", "cursor-agent", "devin"];

/**
 * The command that starts a feature, as the installed integration spells it: a skill is
 * `/speckit-specify`, in Codex `$speckit-specify`, and every other integration keeps
 * spec-kit's dotted command name. So does Copilot in a project that `hasCopilotCommands`.
 */
export function specKitStartCommand(integration: string, hasCopilotCommands = false): string {
  if (integration === "codex") return "$speckit-specify";
  if (integration === "copilot" && hasCopilotCommands) return "/speckit.specify";
  return STARTS_SKILLS.includes(integration) ? "/speckit-specify" : "/speckit.specify";
}

/**
 * The program that has spec-kit's commands, where the agent's name stands for one more. By its docs, read on
 * 2026-12-24, Antigravity makes its commands from skills, and they name no folder like `.gemini/commands/`.
 */
export function specKitProgram(integration: string): string | undefined {
  return integration === "gemini" ? "Gemini CLI" : undefined;
}

/**
 * The project's folder as a command finds it from the current one: `my-app`, or `apps/web` for a
 * member of a workspace. One that is not below the current folder has its whole path.
 */
function folderFromHere(targetDir: string): string {
  const path = relative(process.cwd(), targetDir);
  const isBelow = path !== "" && path.split(sep)[0] !== ".." && !isAbsolute(path);
  return isBelow ? path.replaceAll(sep, "/") : targetDir;
}

/** The same folder in a sentence: `./my-app`. */
export function folderInWords(targetDir: string): string {
  const folder = folderFromHere(targetDir);
  return printable(isAbsolute(folder) ? folder : `./${folder}`);
}

export interface SummaryOptions {
  /** What installs the commit hook, where the package manager's install may not (`commitHookSetup`). */
  hookCommand?: string;
  agentTargets?: readonly AgentTargetId[];
  /** Whether the plugin script installs one as it is (`choosePlugins`). It can hold only offers. */
  installsPlugins?: boolean;
  /** What generates the agent files (`generateAgentsCommand`), in a project that has `.agents/`. */
  generateCommand?: string;
  /** How the user starts the first-run skill in those agents. */
  firstRun?: SkillStart;
  /** The install runs before the `cd`: the project is a member of the npm workspace that the user is in. */
  installsAtRoot?: boolean;
}

/** A command for the user to run, and what to know of it. */
export interface NextStep {
  command: string;
  notes: readonly string[];
}

/**
 * What is left to do in a new project, in this order. `folder` is the project's, as a command finds it
 * from the current one.
 */
export function nextSteps(
  folder: string,
  pm: PackageManagerConfig,
  { hookCommand, installsPlugins, installsAtRoot = false }: SummaryOptions,
  repository: RepositoryOutcome | undefined,
): NextStep[] {
  const steps: NextStep[] = [
    { command: `cd ${folderWord(folder)}`, notes: [] },
    { command: pm.install, notes: [] },
  ];
  if (installsAtRoot) steps.reverse();
  const place = placeOfHook(repository);
  // In another repository the command leaves everything as it is.
  if (hookCommand && place !== "elsewhere") {
    const notes = ["Installs the commit hook. Run it once in each clone."];
    if (place === "unknown") {
      notes.push("It works only where the project is a git repository of its own.");
    }
    steps.push({ command: hookCommand, notes });
  }
  // Before dev, which holds the terminal.
  if (installsPlugins) {
    steps.push({ command: `bash ${PLUGIN_INSTALL_SCRIPT_PATH}`, notes: [PLUGIN_SCRIPT_NOTE] });
  }
  steps.push({ command: `${pm.run} dev`, notes: [] });
  return steps;
}

/** What the user has to know of the project's agents. */
export function agentAdvice({ agentTargets, generateCommand }: SummaryOptions): string[] {
  return [
    ...(agentTargets?.includes("codex") ? [TRUST_CODEX] : []),
    ...(generateCommand
      ? [`Change agent rules in .agents/, then run \`${generateCommand}\`.`]
      : []),
  ];
}

/** How first-run setup starts in the project's agents, and what it is for. */
export function firstRunAdvice({ agentTargets = [], firstRun }: SummaryOptions): string[] {
  if (!firstRun) return [];
  const { typed, asked, file } = firstRun;
  const follow = `your agent to follow \`${file}\`.`;
  if (typed === null) return [`${FIRST_TIME} Ask ${follow}`, FIRST_RUN_HELPS];
  const agent = agentTargets.every((id) => id === "claude") ? "Claude Code" : "your agent";
  const others = new Intl.ListFormat("en").format(asked);
  return [
    `${FIRST_TIME} In ${agent}, run ${typed}.`,
    ...(others === "" ? [] : [`In ${others}, ask ${follow}`]),
    FIRST_RUN_HELPS,
  ];
}

/** How a feature starts, once spec-kit is set up for this agent. */
export const specKitReady = (integration: string, hasCopilotCommands = false): string =>
  `spec-kit ready. Start a feature from ${specKitProgram(integration) ?? "your agent"} with: ${specKitStartCommand(integration, hasCopilotCommands)} <what to build>`;

/**
 * Display the post-scaffold summary to stdout.
 */
export function displaySummary(
  result: ScaffoldResult,
  pm: PackageManagerConfig,
  opts: SummaryOptions = {},
): void {
  if (!result.success) {
    console.error(pc.red(`\nError: ${result.error}`));
    return;
  }

  // A partial result (the summary tests' fixtures) may carry none of these lists.
  const { filesSkipped = [], filesModified = [], filesMerged = [] } = result;
  // Files this run wrote whole: created, or rewritten under --force.
  const written = [...result.filesCreated, ...filesModified];
  const fileCount = result.filesCreated.length;
  const _dirCount = result.dirsCreated.length;
  const duration = (result.durationMs / 1000).toFixed(1);

  console.log("");
  console.log(pc.green(`  Created ${fileCount} files in ${folderInWords(result.targetDir)}`));
  console.log(pc.dim(`  Done in ${duration}s`));
  printPathList(`Kept ${existingFiles(filesSkipped.length)} (not overwritten):`, filesSkipped);
  printPathList(`Added missing ignore rules to ${existingFiles(filesMerged.length)}:`, filesMerged);
  printPathList(`Overwrote ${existingFiles(filesModified.length)} (--force):`, filesModified);
  printAtRoot("Written to", result);
  if (result.repository) {
    console.log("");
    for (const line of repositoryLines(result.repository)) console.log(line);
  }
  const { noCommitCheck } = result;
  // A hook of the user's that runs commitlint is a check too.
  if (noCommitCheck !== undefined && noCommitCheck.why !== "own-check") {
    console.log("");
    for (const line of noCheckLines(noCommitCheck, pm)) console.log(line);
  }
  console.log("");
  console.log(`  ${NEXT_STEPS}`);
  // A forced rewrite of the script still needs the step.
  const installsPlugins = opts.installsPlugins && written.includes(PLUGIN_INSTALL_SCRIPT_PATH);
  const steps = nextSteps(
    folderFromHere(result.targetDir),
    pm,
    {
      ...opts,
      installsPlugins,
      // It would set nothing up.
      hookCommand: noCommitCheck === undefined ? opts.hookCommand : undefined,
    },
    result.repository,
  );
  for (const { command, notes } of steps) {
    console.log(pc.cyan(`    ${command}`));
    for (const note of notes) console.log(pc.dim(`      ${note}`));
  }

  const agents = agentAdvice(opts);
  if (agents.length > 0) console.log("");
  for (const line of agents) console.log(`  ${line}`);

  // Only when this run wrote the skill.
  const firstRun = written.some((f) => f.includes("first-run")) ? firstRunAdvice(opts) : [];
  if (firstRun.length > 0) console.log("");
  for (const line of firstRun) console.log(`  ${line}`);

  // Show spec-kit status
  const specKit = result.postInstall?.specKit;
  const integration = result.postInstall?.specKitIntegration ?? "claude";
  if (result.postInstall?.specifyInitRan) {
    console.log("");
    console.log(pc.green(`  ${specKitReady(integration, hasCopilotCommands(result.targetDir))}`));
    if (specKit) {
      const patched = specKit.overlay.filter(
        (o) => o.outcome === "applied" || o.outcome === "already",
      ).length;
      const failed = specKit.overlay.filter(
        (o) => o.outcome === "anchorMissing" || o.outcome === "verifyFailed",
      ).length;
      if (failed === 0) {
        console.log(
          pc.green(
            `  archive-aware numbering applied (${patched} script(s) patched, spec-kit ${specKit.upstreamRef})`,
          ),
        );
      } else {
        console.log(
          pc.yellow(
            `  archive-aware numbering INCOMPLETE (${failed} of ${specKit.overlay.length} rule(s) failed). Run: outputease speckit verify`,
          ),
        );
      }
      if (specKit.overlay.some(({ outcome }) => outcome === "preset")) {
        console.log(pc.yellow(`  ${PRESET_HAS_OWN}`));
      }
      if (specKit.bridgedSkills.length > 0) {
        console.log(
          pc.dim(
            `  bridged ${specKit.bridgedSkills.length} spec-kit skill(s) to .agents/targets/codex/`,
          ),
        );
      }
    }
  } else if (result.postInstall?.errors && result.postInstall.errors.length > 0) {
    console.log("");
    console.log(pc.yellow("  spec-kit setup incomplete. Errors:"));
    for (const err of result.postInstall.errors) {
      // Indent multi-line errors so they're readable in transcripts.
      const indented = err
        .split("\n")
        .map((line) => `    ${pc.dim(line)}`)
        .join("\n");
      console.log(indented);
    }
    console.log("");
    console.log(pc.yellow("  Retry with:"));
    console.log(pc.dim("    outputease speckit init"));
    // Run by hand, specify would go through the link that it was not started for.
    if (!specKit?.linksInTheWay) {
      console.log(pc.yellow("  Or install manually:"));
      console.log(pc.dim(`    uv tool install specify-cli --force --from ${specKitInstallSpec()}`));
      console.log(
        pc.dim(
          `    specify init --integration ${integration} --script ${detectScriptType()} --here`,
        ),
      );
    }
  }

  console.log("");
}

/**
 * Display a dry-run preview: ASCII tree of files that would be generated.
 */
export function displayDryRunSummary(result: ScaffoldResult): void {
  console.log("");
  console.log(pc.yellow("  Dry run: no files written"));
  console.log("");
  console.log(`  ${pc.bold(printable(folderFromHere(result.targetDir)))}/`);
  console.log(formatAsciiTree(result.filesCreated));
  console.log("");

  const fileCount = result.filesCreated.length;
  const dirCount = countDirs(result.filesCreated);
  console.log(pc.dim(`  ${fileCount} files, ${dirCount} directories would be created`));
  const { filesSkipped = [], filesModified = [], filesMerged = [] } = result;
  printPathList(`Would keep ${existingFiles(filesSkipped.length)}:`, filesSkipped);
  printPathList(
    `Would add missing ignore rules to ${existingFiles(filesMerged.length)}:`,
    filesMerged,
  );
  printPathList(`Would overwrite ${existingFiles(filesModified.length)} (--force):`, filesModified);
  printAtRoot("Would write to", result);

  const notable = buildStackSummary(result.installedTools);
  if (notable.length > 0) {
    console.log("");
    console.log(`  Stack: ${pc.cyan(notable.join(", "))}`);
  }

  if (result.repository?.kind === "planned") {
    for (const line of repositoryLines(result.repository)) console.log(pc.dim(line));
  }

  const planned = result.postInstall?.planned;
  if (planned?.specKit) {
    console.log(pc.dim(`  Would set up spec-kit ${SPECKIT_REF}, with uv`));
  } else if (planned?.uv) {
    console.log(pc.dim("  Would install uv"));
  }

  console.log("");
}

/**
 * Whether the project is a git repository, which its commit hook needs, or is inside another one. It is
 * unknown where init made none, or was not to make one.
 */
function placeOfHook(
  repository: RepositoryOutcome | undefined,
): "repository" | "elsewhere" | "unknown" {
  if (repository?.kind === "committed" || repository?.kind === "repository") return "repository";
  if (repository?.kind !== "skipped") return "unknown";
  if (repository.why === "already") return "repository";
  return repository.why === "inside" ? "elsewhere" : "unknown";
}

/** The commands of a first commit that is left to the user. */
const FIRST_COMMIT_STEPS = ["git add -A", `git commit -m "${FIRST_COMMIT}"`];

/**
 * The words of git or of a hook, which can be any number of lines. The mark keeps them apart from
 * init's own advice.
 */
function quoted(said: string): string[] {
  return said.split(/\r?\n/).map((line) => pc.dim(printable(`    | ${line}`.trimEnd())));
}

/**
 * What came of the project's git repository. The words of git, of the user's hooks and of a folder's
 * name are shown as they are, and never read.
 */
function repositoryLines(repository: RepositoryOutcome): string[] {
  const made = `  ${MADE_REPOSITORY}`;
  const command = (line: string): string => pc.cyan(`    ${line}`);
  if (repository.kind === "committed") return [pc.green(`  ${MADE_FIRST_COMMIT}`)];
  if (repository.kind === "planned") {
    const planned = "  Would make a git repository on branch main";
    return repository.commit
      ? [`${planned}, with a first commit`]
      : [`${planned}. The folder has files of yours, so it would commit nothing.`];
  }
  switch (repository.why) {
    case "your-files":
      return [
        pc.green(made),
        "  The folder had files of yours, so the first commit is left to you.",
      ];
    case "no-identity":
      return [
        pc.yellow(`${made}, without a commit`),
        "  git does not know your name and email yet. Set them, then commit in the project's folder:",
        ...[
          'git config --global user.name "Your Name"',
          'git config --global user.email "you@example.com"',
          ...FIRST_COMMIT_STEPS,
        ].map(command),
      ];
    case "refused":
      return [
        pc.yellow(`${made}, but git did not make the first commit. It said:`),
        ...quoted(repository.said),
        "  To try again, in the project's folder:",
        ...FIRST_COMMIT_STEPS.map(command),
      ];
    case "inside":
      return [
        pc.yellow(
          printable(
            `  This folder is inside the git repository at ${repository.top}, so none was made.`,
          ),
        ),
        // The project's .simple-git-hooks.cjs sees to that, and the other repository keeps its hooks.
        "  The project's commit check needs a repository of its own, so it does not run there.",
      ];
    case "already":
      return ["  This folder is a git repository already, so nothing was committed."];
    case "no-git":
      return [
        ...(repository.said === undefined
          ? [pc.yellow("  git was not found, so there is no repository and no commit check yet.")]
          : [
              pc.yellow(
                "  git does not work here, so there is no repository and no commit check yet. It said:",
              ),
              ...quoted(repository.said),
            ]),
        "  Install git from https://git-scm.com/downloads. Then, in the project's folder and before you",
        "  install its packages, run:",
        command("git init -b main"),
      ];
    case "fault": {
      const words = gitsWords(repository.said);
      // It takes lines apart only where they are git's own advice. Any others get the mark.
      const isAdvice = words.length > 1 || !repository.said.includes("\n");
      return [
        pc.yellow("  No git repository was made. The reason:"),
        ...(isAdvice
          ? words.map((line) => printable(line && `  ${line}`))
          : quoted(repository.said)),
      ];
    }
  }
}

/**
 * That the project's commit check is not on, and why. Only a hook of this project's own is a place for the
 * check: another can be for all of the user's repositories.
 */
function noCheckLines({ why, path }: NoCommitCheck, pm: PackageManagerConfig): string[] {
  const command = (line: string): string => pc.cyan(`    ${line}`);
  const reason =
    why === "other-folder"
      ? "git reads its hooks from your core.hooksPath"
      : "Your own commit-msg hook stays as it is";
  return [
    pc.yellow(`  ${reason}, so the project's commit check is not on:`),
    printable(`    ${path}`),
    ...(why === "other-folder" || isAbsolute(path)
      ? []
      : [
          "  To have both, add this line to it, as its first command after the #! line:",
          // Without set -e, a command that fails stops the hook only where it is the last one.
          command(`${commitCheckCommand(pm)} || exit 1`),
        ]),
  ];
}

/** What a new member did in the workspace's own folder. The paths are as the user finds them from here. */
function printAtRoot(wrote: string, { filesAtRoot = [], keptAtRoot = [] }: ScaffoldResult): void {
  const fromHere = (paths: string[]) => paths.map((path) => printable(folderFromHere(path)));
  printPathList(
    `${wrote} the workspace, for the skills of all its members. Commit it too:`,
    fromHere(filesAtRoot),
  );
  printPathList("Left as it is in the workspace, and not the toolkit's own:", fromHere(keptAtRoot));
}

/** "1 existing file" / "N existing files". */
function existingFiles(count: number): string {
  return `${count} existing ${count === 1 ? "file" : "files"}`;
}

/**
 * Print a heading and one indented path per line, after a blank line; nothing when
 * `paths` is empty. The indent sits inside the colour call so the plain text of each
 * line is exactly four spaces and the path.
 */
function printPathList(heading: string, paths: string[]): void {
  if (paths.length === 0) return;
  console.log("");
  console.log(pc.yellow(`  ${heading}`));
  for (const path of paths) {
    console.log(pc.dim(`    ${path}`));
  }
}

/**
 * Format file paths as an ASCII tree view.
 */
export function formatAsciiTree(filePaths: string[]): string {
  const sorted = [...filePaths].sort();
  const lines: string[] = [];

  interface TreeNode {
    children: Map<string, TreeNode>;
  }

  // Build tree structure
  const root: TreeNode = { children: new Map() };
  for (const filePath of sorted) {
    const parts = filePath.split(/[/\\]/);
    let current = root;
    for (const part of parts) {
      if (!current.children.has(part)) {
        current.children.set(part, { children: new Map() });
      }
      current = current.children.get(part)!;
    }
  }

  // Render tree
  function render(node: TreeNode, prefix: string): void {
    const entries = [...node.children.entries()];
    for (let i = 0; i < entries.length; i++) {
      const [name, child] = entries[i]!;
      const isLast = i === entries.length - 1;
      const connector = isLast ? "\u2514\u2500\u2500 " : "\u251C\u2500\u2500 ";
      const childPrefix = isLast ? "    " : "\u2502   ";
      const isDir = child.children.size > 0;
      lines.push(`${prefix}${connector}${isDir ? `${name}/` : name}`);
      if (isDir) {
        render(child, `${prefix}${childPrefix}`);
      }
    }
  }

  render(root, "  ");
  return lines.join("\n");
}

/**
 * Count unique directories from a list of file paths.
 */
function countDirs(filePaths: string[]): number {
  const dirs = new Set<string>();
  for (const filePath of filePaths) {
    const parts = filePath.split(/[/\\]/);
    for (let i = 1; i < parts.length; i++) {
      dirs.add(parts.slice(0, i).join("/"));
    }
  }
  return dirs.size;
}

/**
 * Build a stack summary (list of key tool names) for display in README etc.
 */
export function buildStackSummary(toolNames: string[]): string[] {
  // Filter to notable tools (skip infra/devtime-only tools for the summary)
  const notable = [
    "Next.js",
    "Astro",
    "React",
    "Tailwind CSS",
    "TypeScript",
    "Biome",
    "Bun",
    "Node.js",
    "pnpm",
    "Vitest",
    "Supabase",
    "Neon",
    "Better Auth",
    "Cloudflare R2",
    "Zod",
    "Tauri",
    "Capacitor",
  ];
  return toolNames.filter((name) => notable.includes(name));
}
