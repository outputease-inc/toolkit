/**
 * The one list of top-level `outputease` commands. `program.ts` registers from
 * it and `@outputease/toolkit/facts` reports it, so the CLI and anything that
 * describes the CLI cannot drift apart. Data only: importing this module must
 * not pull in commander.
 */
export type CliCommandInfo = {
  /** Command name as typed: `outputease <name>`. */
  name: string;
  /** One-line description, verbatim as commander registers it. */
  summary: string;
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
    summary: "Update the globally-installed outputease CLI to the latest published version",
  },
  {
    name: "speckit",
    summary: "Install, refresh, or verify spec-kit (github/spec-kit) in this project",
  },
  {
    name: "validate",
    summary:
      "Check a toolkit dataset (dev-stacks, agent-stacks, or agent-targets) against its schema and cross-field rules",
  },
  {
    name: "agents",
    summary: "Generate, check, apply, and migrate agent configuration from the neutral source",
  },
];
