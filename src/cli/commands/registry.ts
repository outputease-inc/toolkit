/**
 * The one list of top-level `outputease` commands. `program.ts` registers from
 * it and `@outputease/toolkit/facts` reports it, so the CLI and anything that
 * describes the CLI cannot drift apart. Data only: importing this module must
 * not pull in commander.
 */

/** What `outputease speckit` can do. */
export const SPECKIT_MODES = ["init", "refresh", "verify"] as const;

/** The datasets that `outputease validate` checks: all of them, or the one that is named. */
export const VALIDATE_DATASETS = ["dev-stacks", "agent-stacks", "agent-targets"] as const;
export type ValidateDataset = (typeof VALIDATE_DATASETS)[number];

export type CliCommandInfo = {
  /** Command name as typed: `outputease <name>`. */
  name: string;
  /** One-line description, verbatim as commander registers it. */
  summary: string;
  /** The words to choose from after the name: `outputease <name> <mode>`. Left out where it has none. */
  modes?: readonly string[];
};

export const CLI_COMMANDS: CliCommandInfo[] = [
  {
    name: "init",
    summary: "Scaffold a new project interactively or from a preset",
  },
  {
    name: "workflow",
    summary:
      "Set up only the agent workflow (rules, skills, safety hooks, and a commit check) in a project of any language, or change that setup",
  },
  {
    name: "update",
    summary:
      "Refresh the toolkit's agent files in an existing scaffolded project and offer to refresh spec-kit",
  },
  {
    name: "upgrade",
    summary:
      "Update a CLI that Bun installed globally to the latest version, or print the command for any other install, such as a project's own copy",
  },
  {
    name: "speckit",
    summary: "Install, refresh, or verify spec-kit (github/spec-kit) in this project",
    modes: SPECKIT_MODES,
  },
  {
    name: "validate",
    summary:
      "Check the toolkit's datasets, or your own copy of one, against their schema and cross-field rules",
    modes: VALIDATE_DATASETS,
  },
  {
    name: "agents",
    summary: "Generate, check, apply, and migrate agent configuration from the neutral source",
    modes: ["generate", "check", "apply", "migrate"],
  },
];
