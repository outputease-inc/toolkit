/**
 * What the `outputease workflow` command does with its arguments (contracts/cli-workflow.md §1 and
 * §2; D4): whether this run may ask, the wording of the questions, and where the text goes. The
 * setup itself is `runWorkflow`.
 */
import { confirm, multiselect, updateSettings } from "@clack/prompts";
import { pickAgents } from "./agents";
import {
  runWorkflow,
  type WorkflowOptions,
  type WorkflowPrompts,
  type WorkflowRun,
  type WorkflowSteps,
} from "./run";

/** The command's flags. `agents` and `speckit` stay unset when the user gave neither form. */
export interface WorkflowActionOptions extends Omit<WorkflowOptions, "dir"> {
  readonly yes: boolean;
}

export interface WorkflowActionDeps {
  /** The tests' own. Left out, spec-kit is downloaded and the commit check set up. */
  readonly steps?: WorkflowSteps;
  /** Stands in for the look at standard input. `--yes` still wins. */
  readonly stdinIsTTY?: boolean;
  /** clack's two prompts, which the tests answer. */
  readonly multiselect?: Parameters<typeof pickAgents>[1];
  readonly confirm?: typeof confirm;
}

/**
 * Makes Ctrl+D a cancel, as Ctrl+C is. clack leaves it to readline, which closes the question without
 * an answer, and the process then ends with exit 0 as if the setup were done.
 */
export function cancelOnCtrlD(): void {
  updateSettings({ aliases: { "\x04": "cancel" } });
}

/** The setup's questions, asked with clack. */
function promptsWith({
  multiselect: pick = multiselect,
  confirm: ask = confirm,
}: WorkflowActionDeps): WorkflowPrompts {
  /** Null when the user cancels, which clack answers with a symbol. */
  const yesOrNo = async (message: string, initialValue = true) => {
    const answer = await ask({ message, initialValue });
    return typeof answer === "symbol" ? null : answer;
  };
  return {
    gitInit: async (question) => (await yesOrNo(question)) === true,
    agents: (proposed) => pickAgents(proposed, pick),
    specKit: (proposed) =>
      yesOrNo("Use spec-kit for spec-driven development in this project?", proposed),
    proceed: async (what) =>
      (await yesOrNo(
        what === "setup"
          ? "Set up the workflow as listed above?"
          : "Change the workflow as listed above?",
      )) === true,
  };
}

/** Runs the setup in `dir`, or in the current folder. The command exits with `exitCode`. */
export async function workflowAction(
  dir: string | undefined,
  options: WorkflowActionOptions,
  deps: WorkflowActionDeps = {},
): Promise<WorkflowRun> {
  const { yes, ...flags } = options;
  const mayAsk = !yes && (deps.stdinIsTTY ?? process.stdin.isTTY === true);
  if (mayAsk) cancelOnCtrlD();
  return runWorkflow(
    { ...flags, dir: dir ?? "." },
    {
      prompts: mayAsk ? promptsWith(deps) : null,
      steps: deps.steps ?? {},
      print: (text) => console.log(text),
      printError: (text) => console.error(text),
    },
  );
}
