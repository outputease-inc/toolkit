/**
 * The words that `outputease init` asks and prints on a normal run. The code that prints them reads them
 * here, and so does `session.ts`, which gives a whole run as data. Constants only: importing this module
 * must not pull in clack or a color.
 */
import type { AgentTargetId } from "../../../schema/agent-targets";
import type { ScaffoldScope } from "../../../schema/scaffold";

export const TITLE = "OutputEase Toolkit";

export const AGENTS_QUESTION = "Which agents should this project target?";
/** Ticked before the user does anything. */
export const AGENTS_TICKED: readonly AgentTargetId[] = ["claude"];
export const PLUGINS_QUESTION = "Optional Claude plugins? (space to select, enter to skip)";
export const SPEC_KIT_QUESTION = "Set up spec-kit for spec-driven development?";
export const UV_QUESTION = "Install uv (Python package manager for spec-kit)?";

export const SCOPE_QUESTION = "Project scope?";
/** What it offers outside a workspace. Inside one, the choices name the workspace's own folders. */
export const NEW_PROJECT_SCOPES: { value: ScaffoldScope; label: string; hint: string }[] = [
  { value: "standalone", label: "Standalone app", hint: "Single project directory" },
  {
    value: "monorepo",
    label: "Full Turborepo monorepo",
    hint: "Root + shared packages + starter app",
  },
];

export const SPEC_KIT_STARTS = "Setting up spec-kit...";
export const SPEC_KIT_DONE = "spec-kit initialized";

export const MADE_REPOSITORY = "Made a git repository on branch main";
export const MADE_FIRST_COMMIT = `${MADE_REPOSITORY}, with a first commit`;

export const NEXT_STEPS = "Next steps:";
export const PLUGIN_SCRIPT_NOTE =
  "Installs this project's Claude Code plugins, for this project only.";

/**
 * Codex starts no hook that the user has not trusted, and nothing in the project shows that the
 * guards are off.
 */
export const TRUST_CODEX =
  "Codex asks you to trust this project and each of its hooks. Until you do, its guards do not run.";

export const FIRST_TIME = "First time here?";
export const FIRST_RUN_HELPS =
  "First-run setup helps you with env vars and MCP servers, and checks that the project starts.";

/** The last line. `folder` is the project's, as it is found from the current one. */
export const done = (name: string, folder: string): string => `Done! Created ${name} in ${folder}`;
