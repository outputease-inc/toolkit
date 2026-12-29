import { existsSync } from "node:fs";
import { join } from "node:path";
import { entryAt } from "../scaffold/writer";
import { hasNeutralSource } from "../update/neutral-source";
import { withAncestors } from "../upgrade/detect";
import { MANIFEST_PATH } from "./generate";

/** The nearest folder above `dir` with a generated `.agents/`, in the same repository where there is one. */
function sourceAbove(dir: string): string | undefined {
  const folders = withAncestors(dir);
  const repository = folders.findIndex((folder) => existsSync(join(folder, ".git")));
  const inside = repository === -1 ? folders : folders.slice(0, repository + 1);
  return inside.slice(1).find((folder) => existsSync(join(folder, MANIFEST_PATH)));
}

/**
 * Why `outputease agents <command>` has nothing to work on in `dir`, for the user, or null where it goes on:
 * `generate` and `check` have their own words for a project that has no source at all. The command is not run
 * in the folder that is named, since a package of a monorepo would then write to the files of its parent.
 */
export function missingSource(
  dir: string,
  command: "generate" | "check" | "apply" | "migrate",
): string | null {
  const above = entryAt(join(dir, ".agents")) ? undefined : sourceAbove(dir);
  if (command === "migrate") {
    // A package can have a CLAUDE.md of its own, and be migrated.
    if (entryAt(join(dir, "CLAUDE.md"))) return null;
    return above === undefined
      ? "There is no CLAUDE.md in this folder, and the migration starts from one. Run the command in the project's own folder."
      : `The project has its .agents/ already, in ${above}.`;
  }
  if (above !== undefined) {
    return `There is no .agents/ in this folder. The project's is in ${above}, so run the command there.`;
  }
  return command === "apply" && !hasNeutralSource(dir)
    ? "`outputease agents apply` needs a project whose agent files are generated from .agents/, because it takes the MCP servers from there."
    : null;
}
