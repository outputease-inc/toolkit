import { isCancel, note, select } from "@clack/prompts";
import { asLines, printable } from "../workflow/printable";
import { renderDiff } from "./diff-view";
import type { PlannedAction } from "./types";

export type ConflictResolution = "overwrite" | "skip" | "apply-all" | "skip-all" | "abort";

export type PromptOptions = {
  /**
   * When true (non-TTY, --yes or --dry-run), every dirty update resolves to "skip"
   * without prompting.
   */
  nonInteractive: boolean;
  projectRoot: string;
  /** The installed toolkit version whose templates were rendered, named in the choices. */
  templatesVersion?: string;
  /** For the diff that the user can ask to see: as in `computeDiff`. */
  ignoreLineEndings?: boolean;
};

export type PromptDeps = {
  select?: typeof select;
  isCancel?: typeof isCancel;
  note?: typeof note;
};

export type ResolvedAction = PlannedAction;

/** What the staged side is: the installed toolkit's template, by version when known. */
function templateName(version: string | undefined): string {
  return version ? `toolkit ${version} template` : "toolkit template";
}

/** The answers about a file, in the order in which they are offered. `template` is what would replace it. */
function conflictChoices(template: string, isDeleted: boolean) {
  return [
    {
      value: "overwrite",
      label: isDeleted
        ? `overwrite: bring it back, from the ${template}`
        : `overwrite: replace yours with the ${template} (no copy is kept)`,
    },
    {
      value: "skip",
      label: `skip: ${isDeleted ? "leave it deleted" : "keep yours"} (named in the summary)`,
    },
    { value: "view-diff", label: "view diff" },
    { value: "apply-all", label: "apply all remaining" },
    { value: "skip-all", label: "skip all remaining" },
  ];
}

/** What update offers for a file that both the user and the toolkit changed, but for the version. */
export const CONFLICT_CHOICES = conflictChoices(templateName(undefined), false);

export async function resolveConflicts(
  actions: PlannedAction[],
  opts: PromptOptions,
  deps: PromptDeps = {},
): Promise<{ resolved: ResolvedAction[]; aborted: boolean }> {
  const selectImpl = deps.select ?? select;
  const isCancelImpl = deps.isCancel ?? isCancel;
  const noteImpl = deps.note ?? note;
  if (opts.nonInteractive) {
    return { resolved: actions.map(toNonInteractiveResolution), aborted: false };
  }

  const resolved: ResolvedAction[] = [];
  let bulkResolution: "apply-all" | "skip-all" | null = null;

  for (const action of actions) {
    if (action.kind !== "update" || !action.hadLocalEdits) {
      resolved.push(action);
      continue;
    }

    if (bulkResolution === "apply-all") {
      resolved.push({ ...action, resolution: "overwrite" });
      continue;
    }
    if (bulkResolution === "skip-all") {
      resolved.push({ ...action, resolution: "skip" });
      continue;
    }

    const choice = await promptOne(action, opts, {
      selectImpl,
      isCancelImpl,
      noteImpl,
    });
    if (choice === "abort") {
      return { resolved, aborted: true };
    }
    if (choice === "apply-all") {
      bulkResolution = "apply-all";
      resolved.push({ ...action, resolution: "overwrite" });
      continue;
    }
    if (choice === "skip-all") {
      bulkResolution = "skip-all";
      resolved.push({ ...action, resolution: "skip" });
      continue;
    }
    resolved.push({ ...action, resolution: choice });
  }

  return { resolved, aborted: false };
}

function toNonInteractiveResolution(action: PlannedAction): ResolvedAction {
  if (action.kind === "update" && action.hadLocalEdits) {
    return { ...action, resolution: "skip" };
  }
  return action;
}

type PromptOneImpls = {
  selectImpl: typeof select;
  isCancelImpl: typeof isCancel;
  noteImpl: typeof note;
};

/** Why the user is asked about the file, as far as the record can tell. */
function questionFor({
  targetPath,
  localDeleted,
  unrecorded,
  source,
}: Extract<PlannedAction, { kind: "update" }>): string {
  if (unrecorded) {
    const other =
      source === undefined
        ? "the toolkit has one of the same name"
        : `one of the same name is generated from ${source}`;
    return `File ${targetPath} is here already, and ${other}.`;
  }
  const was = `File ${targetPath} was ${localDeleted ? "deleted" : "modified"} locally.`;
  return source === undefined ? was : `${was} It is generated from ${source}.`;
}

async function promptOne(
  action: Extract<PlannedAction, { kind: "update" }>,
  { projectRoot, templatesVersion, ignoreLineEndings }: PromptOptions,
  impls: PromptOneImpls,
): Promise<ConflictResolution> {
  const { selectImpl, isCancelImpl, noteImpl } = impls;
  const { localDeleted, source } = action;
  // What is generated can come from the project's own instructions, which are no template.
  const template = source === undefined ? templateName(templatesVersion) : "newly generated file";
  const question = questionFor(action);
  while (true) {
    const result = await selectImpl({
      message: printable(question),
      options: conflictChoices(template, localDeleted === true),
    });
    if (isCancelImpl(result)) {
      return "abort";
    }
    if (result === "view-diff") {
      const patch = await renderDiff({
        targetPath: action.targetPath,
        localPath: `${projectRoot}/${action.targetPath}`,
        stagedPath: action.sourcePath,
        stagedLabel: template,
        ignoreLineEndings,
      });
      // The text of a file from a cloned repository could hide what the user is about to answer for.
      noteImpl(asLines(patch.replaceAll("\t", "    ").split("\n")), "diff");
      continue;
    }
    return result as ConflictResolution;
  }
}
