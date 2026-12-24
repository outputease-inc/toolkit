import * as path from "node:path";
import { Argument, Command } from "@commander-js/extra-typings";
import pc from "picocolors";
import {
  printReport as printAgentStacks,
  validateAgentStacks,
} from "../../audit/validate-agent-stacks";
import {
  printReport as printAgentTargets,
  validateAgentTargets,
} from "../../audit/validate-agent-targets";
import { printReport as printDevStacks, validateDevStacks } from "../../audit/validate-dev-stacks";
import { CLI_COMMANDS, VALIDATE_DATASETS, type ValidateDataset } from "./registry";

type Outcome = { exitCode: 0 | 1 };

const DATA_DIR = path.resolve(import.meta.dirname, "..", "..", "..", "data");

/** Validate a bundled dataset, or the file at `filePath`. Logs `ERROR: <message>` on a throw. */
export function runValidate(dataset: ValidateDataset, filePath?: string): Outcome {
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

/** Validate every bundled dataset under its name, the rest too after one has failed. */
export function runValidateAll(run: (dataset: ValidateDataset) => Outcome = runValidate): Outcome {
  let exitCode: Outcome["exitCode"] = 0;
  for (const [i, dataset] of VALIDATE_DATASETS.entries()) {
    if (i > 0) console.log();
    console.log(pc.bold(dataset));
    if (run(dataset).exitCode !== 0) exitCode = 1;
  }
  return { exitCode };
}

export function makeValidateCommand() {
  const row = CLI_COMMANDS.find((c) => c.name === "validate");
  if (!row) throw new Error('CLI_COMMANDS has no row for "validate"');
  return new Command("validate")
    .description(row.summary)
    .addArgument(
      new Argument("[dataset]", "Dataset to check (default: all three)").choices(VALIDATE_DATASETS),
    )
    .argument("[path]", "Dataset file (default: the one bundled with the toolkit)")
    .action((dataset, filePath) => {
      const { exitCode } =
        dataset === undefined ? runValidateAll() : runValidate(dataset, filePath);
      process.exit(exitCode);
    });
}
