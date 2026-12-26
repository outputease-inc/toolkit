/**
 * `agents generate`, `check`, `apply` and `migrate` in a project that `outputease workflow` set up
 * (spec 016, FR-044; contracts/cli-workflow.md §8; research R26, L66, L75).
 *
 * Its agent files are plain files, with no source in `.agents/`. All but the last would only send the
 * user on to migrate, and migrating would write a CLAUDE.md, an AGENTS.md and more over a project
 * whose own files the workflow never touches.
 */
import { join } from "node:path";
import { readMarkerSync } from "../marker/read";
import { MARKER_FILENAME } from "../marker/schema";
import { asLines } from "../workflow/printable";

/**
 * Whether the record in `root` is a workflow project's, a later toolkit's included. One that cannot
 * be read is not: then the commands do what they do without a record.
 */
export function isWorkflowProject(root: string): boolean {
  try {
    const read = readMarkerSync(root);
    return read.ok && read.marker.workflow !== undefined;
  } catch {
    return false;
  }
}

const WHY = {
  generate: "There is no source in .agents/ to generate its agent files from.",
  check: "There is no source in .agents/ to check its agent files against.",
  apply: "There is no source in .agents/ to take MCP servers from.",
  migrate:
    "It would write files such as CLAUDE.md and AGENTS.md at the top of the project, which the workflow leaves to you.",
} as const;

/** Why the command does not run in `root`, for the user, or null when it may. */
export function workflowProjectRefusal(root: string, command: keyof typeof WHY): string | null {
  if (!isWorkflowProject(root)) return null;
  return asLines([
    `${join(root, MARKER_FILENAME)} says that this is a workflow project, so \`outputease agents ${command}\` does not run here. Nothing was changed.`,
    WHY[command],
    "The agent files here are plain files. To bring them up to date, run `outputease update`.",
  ]);
}
