import { Command, Option } from "@commander-js/extra-typings";
import pkg from "../../package.json" with { type: "json" };
import { scaffoldScopeSchema } from "../schema/scaffold";
import {
  type AdditiveRouteQuestion,
  BACKEND_QUESTION,
  RUNTIME_QUESTION,
} from "../tree/additive-routes";
import { upgradeAction } from "../upgrade/action";
import { workflowAction } from "../workflow/action";
import { makeAgentsCommand } from "./commands/agents";
import { CLI_COMMANDS, SPECKIT_MODES } from "./commands/registry";
import { makeValidateCommand } from "./commands/validate";
import { initAction } from "./init";
import { speckitAction } from "./speckit";
import { updateAction } from "./update";

/** Summary for `name`, or throw — a missing row is a registry bug, not a default. */
function summaryOf(name: string): string {
  const row = CLI_COMMANDS.find((c) => c.name === name);
  if (!row) throw new Error(`CLI_COMMANDS has no row for "${name}"`);
  return row.summary;
}

/**
 * What a flag that answers `question` can be. `init` refuses any other value, which would be left out of the
 * project without a word. The record of an older project can hold one, and `update` still reads it.
 */
const valuesOf = ({ options }: AdditiveRouteQuestion): string[] =>
  options.map(({ value }) => value);

export function buildProgram(): Command {
  const program = new Command()
    .name("outputease")
    .description("OutputEase CLI toolkit for scaffolding development projects")
    .version(pkg.version);

  program
    .command("update")
    .description(summaryOf("update"))
    .option("--yes", "Non-interactive: skip every locally-modified file by default", false)
    .option("--dry-run", "Print planned actions without writing to the project", false)
    .option(
      "--verbose",
      "List each file the run wrote, kept, or left unchanged, with timing",
      false,
    )
    .action(async (opts) => {
      const result = await updateAction(process.cwd(), {
        yes: opts.yes ?? false,
        dryRun: opts.dryRun ?? false,
        verbose: opts.verbose ?? false,
      });
      process.exit(result.exitCode);
    });

  program
    .command("upgrade")
    .description(summaryOf("upgrade"))
    .option("--yes", "Non-interactive: run the upgrade without confirming", false)
    .option("--dry-run", "Print the detected upgrade command without running it", false)
    .action(async (opts) => {
      const result = await upgradeAction({
        yes: opts.yes ?? false,
        dryRun: opts.dryRun ?? false,
      });
      process.exit(result.exitCode);
    });

  program
    .command("speckit")
    .description(summaryOf("speckit"))
    .argument("<mode>", SPECKIT_MODES.join(" | "))
    .option("--yes", "Non-interactive: accept defaults without prompting", false)
    .option("--dry-run", "Print the planned spec-kit actions without running them", false)
    .option("--integration <id>", "spec-kit --integration target (default: derived from .agents/)")
    .action(async (mode, opts) => {
      const result = await speckitAction(mode, process.cwd(), {
        yes: opts.yes ?? false,
        dryRun: opts.dryRun ?? false,
        integration: opts.integration,
      });
      process.exit(result.exitCode);
    });

  program
    .command("init")
    .description(summaryOf("init"))
    .argument("[name]", "Project name")
    .option("--preset <name>", "Use a predefined stack preset")
    .option("-n, --name <name>", "Project name (alternative to argument)")
    .addOption(
      new Option("--pm <manager>", "Package manager: bun, npm, yarn, pnpm").default(
        "bun",
        "bun, or pnpm on Node.js, and in a workspace the one that it uses",
      ),
    )
    .option("--dry-run", "Preview file tree without writing to disk", false)
    .option(
      "--agents <ids...>",
      "Agent targets to scaffold, e.g. claude,codex,opencode (supersedes --claude)",
    )
    .option("--claude", "Alias for --agents claude (deprecated; adds claude to the set)")
    .option("--no-claude", "Remove claude from the agent set")
    .option("--uv", "Install uv (Python package manager) without prompting")
    .option(
      "--no-uv",
      "Skip uv installation (also skips spec-kit; off by default for workspace scopes)",
    )
    .option(
      "--speckit",
      "Include spec-kit without prompting (workspace scopes default to no spec-kit)",
    )
    .option("--no-speckit", "Leave spec-kit out, and the uv install it needs")
    .addOption(new Option("--runtime <runtime>", "Runtime").choices(valuesOf(RUNTIME_QUESTION)))
    .addOption(new Option("--backend <backend>", "Backend").choices(valuesOf(BACKEND_QUESTION)))
    .addOption(new Option("--scope <scope>", "Project scope").choices(scaffoldScopeSchema.options))
    .option(
      "--force",
      "Scaffold into a non-empty directory and overwrite existing files, except .env files and CLAUDE.md, AGENTS.md, and GEMINI.md",
    )
    .option("--no-git", "Make no git repository and no first commit")
    .option("--no-banner", "Skip the startup banner")
    .action(initAction);

  program
    .command("workflow")
    .description(summaryOf("workflow"))
    .argument("[dir]", "The folder to set up (default: the current one)")
    // One value, so that it cannot take `dir` for an agent.
    .option(
      "--agents <list>",
      "All the agents to set up for, with commas between them: claude,codex,opencode",
    )
    .option("--speckit", "Use spec-kit, without asking")
    .option("--no-speckit", "Leave spec-kit out, without asking")
    .option("--git-init", "Make the folder a git repository where it is not one yet", false)
    .option("--yes", "Non-interactive: set it up without asking", false)
    .option("--dry-run", "Print what would be done without writing anything", false)
    .action(async (dir, opts) => {
      const { exitCode } = await workflowAction(dir, opts);
      process.exit(exitCode);
    });

  program.addCommand(makeValidateCommand());
  program.addCommand(makeAgentsCommand());
  return program;
}
