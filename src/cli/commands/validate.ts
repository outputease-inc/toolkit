import * as path from "node:path";
import { Argument, Command } from "@commander-js/extra-typings";
import {
  printReport as printAgentStacks,
  validateAgentStacks,
} from "../../audit/validate-agent-stacks";
import {
  printReport as printAgentTargets,
  validateAgentTargets,
} from "../../audit/validate-agent-targets";
import { printReport as printDevStacks, validateDevStacks } from "../../audit/validate-dev-stacks";
import { CLI_COMMANDS } from "./registry";

export const VALIDATE_DATASETS = ["dev-stacks", "agent-stacks", "agent-targets"] as const;
export type ValidateDataset = (typeof VALIDATE_DATASETS)[number];

const DATA_DIR = path.resolve(import.meta.dirname, "..", "..", "..", "data");

/** Validate a bundled dataset, or the file at `filePath`. Logs `ERROR: <message>` on a throw. */
export function runValidate(dataset: ValidateDataset, filePath?: string): { exitCode: 0 | 1 } {
  const file = filePath ?? path.join(DATA_DIR, `${dataset}.json`);
  try {
    if (dataset === "dev-stacks") {
      const result = validateDevStacks(file);
      printDevStacks(result);
      return { exitCode: result.hasErrors ? 1 : 0 };
    }
    if (dataset === "agent-stacks") {
      const result = validateAgentStacks(file);
      printAgentStacks(result);
      return { exitCode: result.hasErrors ? 1 : 0 };
    }
    const result = validateAgentTargets(file);
    printAgentTargets(result);
    return { exitCode: result.hasErrors ? 1 : 0 };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`ERROR: ${message}`);
    return { exitCode: 1 };
  }
}

export function makeValidateCommand() {
  const row = CLI_COMMANDS.find((c) => c.name === "validate");
  if (!row) throw new Error('CLI_COMMANDS has no row for "validate"');
  return new Command("validate")
    .description(row.summary)
    .addArgument(new Argument("<dataset>", "Dataset to check").choices(VALIDATE_DATASETS))
    .argument("[path]", "Dataset file (default: the one bundled with the toolkit)")
    .action((dataset, filePath) => {
      process.exit(runValidate(dataset, filePath).exitCode);
    });
}
