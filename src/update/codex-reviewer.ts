import { settingsIn } from "../workflow/merge/codex-config";
import { contentAfter } from "./hook-settings";
import type { PlannedAction } from "./types";

const CODEX_CONFIG = ".codex/config.toml";

/**
 * What an update says of an app project's `.codex/config.toml` that stays without the setting that makes the
 * person answer Codex: one that the user edited, of which there is a newer version, or one of `ownFiles`, which
 * the toolkit never wrote. Null where there is nothing to say. Where the user took the setting out of a file that
 * had it, that is their choice. A file behind a link is not read, and `linkedFilesMessage` names it.
 */
export async function keptReviewerMessage(
  projectRoot: string,
  actions: readonly PlannedAction[],
  ownFiles: readonly string[],
): Promise<string | null> {
  const isKept = actions.some(
    (action) =>
      action.targetPath === CODEX_CONFIG &&
      action.kind === "update" &&
      action.resolution === "skip",
  );
  if (!isKept && !ownFiles.includes(CODEX_CONFIG)) return null;
  const content = await contentAfter(projectRoot, CODEX_CONFIG, []);
  if (settingsIn(content?.toString() ?? "")?.approvals_reviewer === "user") return null;
  return `In Codex, an AI model can approve a push for you, because the ${CODEX_CONFIG} that you keep does not say that you answer. To be asked yourself, set \`approvals_reviewer = "user"\` in it, above the first table.`;
}
