import { join } from "node:path";
import { z } from "zod";
import type { ScaffoldRecord } from "../marker/schema";
import { HOOK_CONFIG, renderHookConfig } from "../scaffold/commit-hook";
import type { RenderedFile } from "../scaffold/renderer";
import { entryAt } from "../scaffold/writer";
import type { PackageManagerName } from "../schema/scaffold";
import { gitPosition } from "../workflow/git";
import { asLines, printable } from "../workflow/printable";
import type { Baseline } from "./baseline";
import { isWritten } from "./commit";
import { managerOfHookEntry } from "./legacy-scaffold";
import { readFrom } from "./own-copy";
import type { PlannedAction } from "./types";

/**
 * The commit check of a project from before 0.7, which is an entry in package.json. With that,
 * simple-git-hooks deletes each hook that the entry does not name, and 2.14.0 does so in the nearest
 * repository, also in one around the project, whose commits it then blocks. No update writes to package.json,
 * but simple-git-hooks reads `HOOK_CONFIG` before the entry. So the project gets that file, as a new one
 * does. An entry that is not as the toolkit wrote it stays in force, and the user is told.
 */

/** What simple-git-hooks (2.11 to 2.14) reads before the entry. */
const CONFIGS: readonly string[] = [
  HOOK_CONFIG,
  ".simple-git-hooks.js",
  ".simple-git-hooks.mjs",
  "simple-git-hooks.cjs",
  "simple-git-hooks.js",
  "simple-git-hooks.mjs",
  ".simple-git-hooks.json",
  "simple-git-hooks.json",
];

const anyValues = z.record(z.string(), z.unknown());
const manifestSchema = z.object({
  "simple-git-hooks": anyValues,
  dependencies: anyValues.optional(),
  devDependencies: anyValues.optional(),
});

/** An entry that simple-git-hooks reads, and the packages that are in package.json beside it. */
interface HookEntry {
  entry: Record<string, unknown>;
  packages: Record<string, unknown>;
}

/** The entry of the project, or undefined where it has none that anything reads. */
function entryInUse(projectDir: string, { scope }: ScaffoldRecord): HookEntry | undefined {
  // In a workspace the commit check is the root's, and this is the update of a member.
  if (scope !== "standalone" && scope !== "monorepo") return undefined;
  if (CONFIGS.some((name) => entryAt(join(projectDir, name)) !== undefined)) return undefined;
  const manifest = readFrom(projectDir, "package.json", manifestSchema);
  if (manifest === undefined) return undefined;
  const packages = { ...manifest.dependencies, ...manifest.devDependencies };
  if (!Object.hasOwn(packages, "simple-git-hooks")) return undefined;
  return { entry: manifest["simple-git-hooks"], packages };
}

/** Whether the entry is as a toolkit wrote it, and the command of a new project can take its place. */
function isToolkits({ entry, packages }: HookEntry, pm: PackageManagerName): boolean {
  if (managerOfHookEntry(entry) !== pm) return false;
  // The entry has `dlx` there, which fetches commitlint for each commit. The file has the installed one run.
  const wasFetched = pm === "pnpm" || pm === "yarn";
  return !wasFetched || Object.hasOwn(packages, "@commitlint/cli");
}

/**
 * The project's `HOOK_CONFIG` as this toolkit has it, where the file is update's: by `recorded`, from an
 * update before, or because this one can put it in the place of the entry.
 */
export function hookConfigFor(
  projectDir: string,
  record: ScaffoldRecord,
  recorded: Baseline = {},
): RenderedFile | undefined {
  if (!Object.hasOwn(recorded, HOOK_CONFIG)) {
    const inUse = entryInUse(projectDir, record);
    if (inUse === undefined || !isToolkits(inUse, record.pm)) return undefined;
  }
  return renderHookConfig(record.pm);
}

const writesConfig = (action: PlannedAction) =>
  action.targetPath === HOOK_CONFIG && isWritten(action);

/** What to tell the user where `actions` put the file in the place of the entry. Only that run can. */
export function movedCheckMessage(
  pm: PackageManagerName,
  actions: readonly PlannedAction[],
  dryRun: boolean,
): string | undefined {
  if (!actions.some((action) => action.kind === "add" && writesConfig(action))) return undefined;
  return [
    `${dryRun ? "After the update, the commit check is" : "The commit check is now"} in ${HOOK_CONFIG}, and the \`simple-git-hooks\` entry in package.json is no longer read.`,
    "With that entry, simple-git-hooks deletes every other git hook of the repository, even of one around the project. With the file, it leaves them alone.",
    // Yarn's install may run no script of the project's.
    pm === "yarn"
      ? "To get that, run `yarn simple-git-hooks` once in each clone."
      : "Each clone gets that with its next install.",
  ].join(" ");
}

/** What to tell the user of an entry that simple-git-hooks still reads once `actions` are done. */
export function hookEntryAdvice(
  projectDir: string,
  record: ScaffoldRecord,
  actions: readonly PlannedAction[] = [],
): string | undefined {
  if (actions.some(writesConfig)) return undefined;
  const inUse = entryInUse(projectDir, record);
  if (inUse === undefined) return undefined;
  const { preserveUnused } = inUse.entry;
  const position = gitPosition(projectDir);
  // First, because that option does not keep the entry's own hooks out of there.
  if (position.kind === "inside") {
    const around = `the repository around this project, ${position.top}`;
    // A list has the hooks to keep, and the others go.
    const keepsAll = Boolean(preserveUnused) && !Array.isArray(preserveUnused);
    const harm = keepsAll
      ? `put the git hooks of the entry into ${around}`
      : `delete the git hooks of ${around}, and put those of the entry there`;
    return printable(
      `With the \`simple-git-hooks\` entry in package.json, an install can ${harm}. To stop that, take the entry out, and the script that runs \`simple-git-hooks\`.`,
    );
  }
  if (preserveUnused) return undefined;
  return asLines([
    "With the `simple-git-hooks` entry in package.json, each install deletes the git hooks that the entry does not name. To keep yours, add this line to the entry:",
    '  "preserveUnused": true',
  ]);
}
