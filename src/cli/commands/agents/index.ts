import { existsSync } from "node:fs";
import * as path from "node:path";
import * as clack from "@clack/prompts";
import { Command } from "@commander-js/extra-typings";
import pc from "picocolors";
import pkg from "../../../../package.json" with { type: "json" };
import { appliedTargets, apply } from "../../../agents/apply";
import { type CheckResult, check, formatDrift, isSpecKitSkill } from "../../../agents/check";
import {
  extraFilesAdvice,
  gitFaultMessage,
  ignoredCopiesMessage,
  unfollowedMessage,
  unreadFolders,
  unreadFoldersMessage,
} from "../../../agents/extra-files";
import {
  generate,
  linkedFilesMessage,
  ownFilesMessage,
  recordedTargets,
  replacedFilesMessage,
  writtenFiles,
} from "../../../agents/generate";
import {
  classifierFor,
  executeMigration,
  MIGRATION_RECORD_FILE,
  NEUTRAL_MIGRATION_PROFILE,
  OUTPUTEASE_MIGRATION_PROFILE,
  sourceInTheWay,
  splitInstructions,
} from "../../../agents/migrate";
import { missingSource } from "../../../agents/missing-source";
import { inlineTokensMessage, lostVariablesMessage } from "../../../agents/server-notes";
import { sourceNotes } from "../../../agents/source-notes";
import { targetsFromFlag } from "../../../agents/target-list";
import { workflowProjectRefusal } from "../../../agents/workflow-project";
import { MARKER_FILENAME } from "../../../marker/schema";
import { readPlainFile } from "../../../plain-file";
import { newerToolkitAdvice } from "../../../update/own-copy";
import { asLines, printable } from "../../../workflow/printable";

/**
 * `outputease agents` command group (spec 008, contracts/cli-agents.md).
 * Subcommands: generate (T019). check/apply/migrate are added in their phases.
 * All subcommands are non-interactive-safe unless noted; exit codes per contract.
 */

/**
 * What the command prints for `result`. `older` is `newerToolkitAdvice`: it comes first, and alone, since
 * any other advice is for the toolkit that wrote the files.
 */
export function renderCheckResult(
  result: CheckResult,
  older: string | null = null,
): { stdout: string[]; stderr: string[] } {
  if (result.exitCode === 0) {
    return {
      stdout: [pc.green("✓ no drift: the generated tree matches the neutral source")],
      stderr: [],
    };
  }
  const first = older === null ? [] : [pc.yellow(older)];
  if (result.exitCode === 2 || result.errors.length > 0) {
    return {
      stdout: [],
      stderr: [...first, ...result.errors.map(shown)],
    };
  }
  const linked = result.drift.filter((line) => line.isLinked).map((line) => line.path);
  const advice: string[] = [];
  const command = "`outputease agents generate`, or this project's agents:generate script.";
  if (result.drift.some((line) => line.edited)) {
    advice.push(
      `Make each hand edit in .agents/ instead, where the arrow points, then run ${command} Generate replaces hand edits, so move them first.`,
    );
  } else if (result.drift.some((l) => !l.isLinked && !l.notOurs && l.kind !== "extra")) {
    advice.push(`Run ${command}`);
  }
  const extra = result.drift.filter((line) => line.kind === "extra");
  const hasSpecKits = extra.some(isSpecKitSkill);
  if (hasSpecKits) {
    advice.push(
      "An extra speckit skill in .claude/skills/ is from spec-kit itself, such as from one of its extensions. To give it a source in .agents/, run `outputease speckit refresh`.",
    );
  }
  const others = extra.filter((line) => !isSpecKitSkill(line));
  if (others.length > 0) {
    const which = hasSpecKits ? "Any other" : "An";
    advice.push(
      `${which} extra file has no source in .agents/. Delete it, or move it there:`,
      ...extraFilesAdvice(others).map((line) => `  ${line}`),
    );
  }
  if (result.drift.some((line) => line.notOurs)) {
    advice.push(
      "The toolkit has no record of writing a file that is the project's own, and leaves it alone. Move it away to have it generated.",
    );
  }
  if (linked.length > 0) advice.push(linkedFilesMessage(linked, "agents generate"));
  return {
    stdout: [],
    stderr: [
      ...first,
      pc.red(`✗ drift detected (${result.drift.length}):`),
      ...result.drift.map((line) => `  ${formatDrift(line)}`),
      ...(older === null ? advice : []).map((line) => pc.dim(`  ${line}`)),
    ],
  };
}

/** An error for the terminal. What it says can have text of the repository's in it. */
const shown = (error: string): string => pc.red(asLines(error.split("\n")));

/** What `act` returns. Where it throws, the process says why and stops with exit 1. */
function orExit<T>(act: () => T): T {
  try {
    return act();
  } catch (err) {
    console.error(shown(err instanceof Error ? err.message : String(err)));
    process.exit(1);
  }
}

/**
 * Names what is in `.agents/` and does not get to an agent that it is for. That is no fault of the source, so
 * the exit code is as it was.
 */
function nameUnread(
  agentsDir: string,
  { unfollowed = [], ignoredCopies = [] }: Pick<CheckResult, "unfollowed" | "ignoredCopies"> = {},
): void {
  const unread = unreadFolders(agentsDir);
  if (unread.length > 0) console.error(pc.yellow(unreadFoldersMessage(unread)));
  if (unfollowed.length > 0) console.error(pc.yellow(unfollowedMessage(unfollowed)));
  if (ignoredCopies.length > 0) console.error(pc.yellow(ignoredCopiesMessage(ignoredCopies)));
}

function warnOfTokens(places: readonly string[] = []): void {
  if (places.length > 0) console.error(pc.yellow(inlineTokensMessage(places)));
}

/** Stops the process with exit 3 in a workflow project, where the command has no place. */
function refuseWorkflowProject(
  root: string,
  command: Parameters<typeof workflowProjectRefusal>[1],
): void {
  const refusal = workflowProjectRefusal(root, command);
  if (refusal === null) return;
  console.error(pc.red(refusal));
  process.exit(3);
}

/** Stops the process with `exitCode` where `root` has nothing for the command to work on. */
function refuseWithoutSource(
  root: string,
  command: Parameters<typeof missingSource>[1],
  exitCode: 1 | 2,
): void {
  const missing = missingSource(root, command);
  if (missing === null) return;
  console.error(shown(missing));
  process.exit(exitCode);
}

export function makeAgentsCommand(): Command {
  const agents = new Command("agents").description(
    "Generate, check, apply, and migrate agent configuration from the neutral source",
  );

  agents
    .command("generate")
    .description("Regenerate every managed artifact from the neutral source × mapping table")
    .option(
      "--targets <ids...>",
      "Only generate for these target ids (default: the project's own scaffolded set)",
    )
    .option("--dry-run", "Print the would-write list; write nothing", false)
    .option("--verbose", "List every emitted file", false)
    .action((opts) => {
      const repoRoot = process.cwd();
      refuseWorkflowProject(repoRoot, "generate");
      refuseWithoutSource(repoRoot, "generate", 2);
      const agentsDir = path.join(repoRoot, ".agents");
      // Default to this project's own set (manifest targets) so a subset-scaffolded
      // project regenerates exactly what it has; fall back to the phase default only
      // on a first generate (no manifest yet).
      const targets = orExit(() =>
        opts.targets ? targetsFromFlag(opts.targets) : recordedTargets(agentsDir, "generate"),
      );
      const result = generate({
        agentsDir,
        repoRoot,
        targets,
        dryRun: opts.dryRun ?? false,
      });

      if (result.exitCode === 0) {
        const verb = opts.dryRun ? "would generate" : "generated";
        const files = writtenFiles(result);
        console.log(pc.green(`✓ ${verb} ${files.length} file(s)`));
        if (opts.verbose || opts.dryRun) {
          for (const file of files) console.log(printable(`  ${file.path}`));
        }
        if (result.linked.length > 0) {
          console.error(pc.yellow(linkedFilesMessage(result.linked, "agents generate")));
        }
        nameUnread(agentsDir);
        for (const { text, isMinor } of sourceNotes(result)) {
          console.error(isMinor ? pc.dim(text) : pc.yellow(text));
        }
      } else {
        for (const err of result.errors) console.error(shown(err));
      }
      if (result.replaced.length > 0) {
        console.error(pc.yellow(replacedFilesMessage(result.replaced, opts.dryRun)));
      }
      if (result.notOurs.length > 0) {
        console.error(pc.yellow(ownFilesMessage(result.notOurs, opts.dryRun)));
      }
      process.exit(result.exitCode);
    });

  agents
    .command("check")
    .description("Drift tripwire: regenerate in memory and byte-compare against the working tree")
    .action(() => {
      const repoRoot = process.cwd();
      refuseWorkflowProject(repoRoot, "check");
      refuseWithoutSource(repoRoot, "check", 2);
      const agentsDir = path.join(repoRoot, ".agents");
      const result = check({ repoRoot, agentsDir });
      const output = renderCheckResult(result, newerToolkitAdvice(repoRoot, pkg.version));
      for (const line of output.stdout) console.log(line);
      for (const line of output.stderr) console.error(line);
      if (result.errors.length === 0) nameUnread(agentsDir, result);
      if (result.gitFault) console.error(pc.yellow(gitFaultMessage(result.gitFault)));
      warnOfTokens(result.tokens);
      process.exit(result.exitCode);
    });

  agents
    .command("apply")
    .description(
      "Merge user-global MCP config (Codex user scope): names each server, and keeps your own",
    )
    .option("--targets <ids...>", "Target ids to apply (e.g. codex)")
    .option("--dry-run", "Print planned changes; write nothing", false)
    .option("--replace", "Put the project's server in place of your own of the same name", false)
    .action((opts) => {
      const repoRoot = process.cwd();
      refuseWorkflowProject(repoRoot, "apply");
      refuseWithoutSource(repoRoot, "apply", 1);
      const result = orExit(() =>
        apply({
          agentsDir: path.join(repoRoot, ".agents"),
          targets: targetsFromFlag(opts.targets ?? [], appliedTargets()),
          dryRun: opts.dryRun,
          replace: opts.replace,
        }),
      );
      const colors = { error: pc.red, unchanged: pc.dim, kept: pc.yellow };
      const line = (status: string, text: string) => {
        const color = colors[status as keyof typeof colors] ?? pc.green;
        console.log(color(printable(text)));
      };
      for (const { status, target, path: file, detail, servers = [] } of result.changes) {
        line(status, `  ${status.padEnd(9)} ${target} ${file}${detail ? ` (${detail})` : ""}`);
        const width = Math.max(...servers.map(({ name }) => printable(name).length));
        for (const { name, status, runs } of servers) {
          line(status, `    ${status.padEnd(9)}  ${printable(name).padEnd(width)}  ${runs}`);
        }
      }
      if (result.changes.some(({ servers }) => servers?.some(({ status }) => status === "kept"))) {
        console.log(
          "Kept: you have a server of that name with other settings. The command above is the project's. To use it instead, run this again with --replace.",
        );
      }
      const lost = result.changes.flatMap((change) => change.lost ?? []);
      if (lost.length > 0) console.error(pc.yellow(lostVariablesMessage(lost)));
      warnOfTokens(result.tokens);
      if (opts.dryRun) console.log("Dry run: nothing was written.");
      process.exit(result.exitCode);
    });

  agents
    .command("migrate")
    .description("One-time: move CLAUDE.md + .claude/ + .mcp.json into the neutral .agents/ source")
    .option("--yes", "Non-interactive: accept the default section classification", false)
    .option(
      "--outputease-profile",
      "Classify sections and skills the way the OutputEase monorepo does (default: neutral)",
      false,
    )
    .action(async (opts) => {
      const repoRoot = process.cwd();
      refuseWorkflowProject(repoRoot, "migrate");
      const profile = opts.outputeaseProfile
        ? OUTPUTEASE_MIGRATION_PROFILE
        : NEUTRAL_MIGRATION_PROFILE;
      const inTheWay = sourceInTheWay(repoRoot);
      if (inTheWay !== null) {
        console.error(shown(inTheWay));
        process.exit(3);
      }
      refuseWithoutSource(repoRoot, "migrate", 1);

      // Confirm the core-vs-claude section split unless --yes.
      if (!opts.yes) {
        if (!process.stdin.isTTY) {
          console.error(pc.red("Non-interactive shell: re-run with --yes to accept defaults."));
          process.exit(1);
        }
        const file = path.join(repoRoot, "CLAUDE.md");
        const claudeMd = orExit(() => readPlainFile(file).toString("utf-8"));
        const sections = splitInstructions(claudeMd, classifierFor(profile))
          .filter((b) => b.title !== null)
          .map(
            (b) =>
              `${b.scope === "claude" ? pc.yellow("claude") : pc.dim("core ")}  ${printable(b.title ?? "")}`,
          );
        clack.intro("Migrate to neutral .agents/ source");
        clack.note(sections.join("\n"), "Section classification (claude sections are Claude-only)");
        const ok = await clack.confirm({ message: "Proceed with this classification?" });
        if (clack.isCancel(ok) || !ok) {
          clack.cancel("Migration aborted.");
          process.exit(3);
        }
      }

      const result = orExit(() => executeMigration({ repoRoot, profile }));
      if (result.exitCode === 0) {
        console.log(
          pc.green(
            "✓ migrated to .agents/. The byte-identity gate passed (zero unexplained diffs)",
          ),
        );
        console.log(pc.dim(`  migration record: ${MIGRATION_RECORD_FILE}`));
        // The agents of `DEFAULT_GENERATE_PHASES`.
        console.log("Codex, Gemini and OpenCode have their files now too.");
        // Elsewhere, `update` has nothing to go by.
        if (existsSync(path.join(repoRoot, MARKER_FILENAME))) {
          console.log(
            pc.yellow(
              "Codex and OpenCode have no guards for secret files yet. To add them, run `outputease update`.",
            ),
          );
        }
        warnOfTokens(result.tokens);
        if (result.lost.length > 0) console.error(pc.yellow(lostVariablesMessage(result.lost)));
      } else {
        for (const err of result.errors) console.error(shown(err));
        if (result.unexplained.length > 0) {
          const named = result.unexplained.map((rel) => `  ${rel}`);
          console.error(pc.red(asLines(["Unexplained diffs:", ...named])));
        }
      }
      process.exit(result.exitCode);
    });

  return agents;
}
