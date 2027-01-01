/**
 * What the user leaves out of a setup that has it, for the summary (data-model §8 "Change mode"; FR-045).
 *
 * No run takes an agent or spec-kit out of a project. It names the files that nothing else uses, and
 * what to change in the record first: an update goes by the record, and would go on with them.
 * Nothing here writes, and a file is named only where the toolkit put it there and it is there still, or
 * on a look ahead where this run puts it there.
 */
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { MARKER_FILENAME } from "../marker/schema";
import { escapesTarget } from "../scaffold/writer";
import { agentLabel } from "./agents";
import { type WorkflowAgent, workflowAgentSchema } from "./allow-list";
import { SPEC_KIT_FOLDERS, specKitsOwn } from "./bridge";
import { entryAt } from "./ignored";
import { specKitAgent, type WorkflowEntry, type WorkflowMarker } from "./record";
import { renderWorkflowFiles, renderWorkflowMergeEntries } from "./render";
import { SPECIFY_FOLDER } from "./speckit";

/** What is in the record, and that the user asked to do without. */
export interface Unwanted {
  readonly agents: readonly WorkflowAgent[];
  readonly specKit: boolean;
}

export interface NotRemoved {
  /** What the user left out, by name. */
  readonly names: readonly string[];
  /** The files to delete, in path order. */
  readonly files: readonly string[];
  /** What a project has for nothing but that, of the toolkit's own and by entries, there or not. */
  readonly only: readonly string[];
  /** Whether some of those are spec-kit's own. No record says whether the user has changed one. */
  readonly hasSpecKits: boolean;
  /** The files that have entries of the toolkit's for it, and can have the user's too. */
  readonly merged: readonly string[];
  /** Those of them that have hooks of the toolkit's, which an update takes out. */
  readonly hooked: readonly string[];
  /** Those that have other entries of the toolkit's, which stay. */
  readonly ruled: readonly string[];
  /** Whether the `.specify/` that the toolkit put there goes with it. */
  readonly hasFolder: boolean;
  /** What to change in the record, in words that follow its name. */
  readonly inRecord: string;
}

/** On a look ahead, what the run is still to put into the project. */
export interface Ahead {
  readonly files: readonly string[];
  /** Where spec-kit's go. Only its release knows their names. */
  readonly places: readonly string[];
}

/** Whether an agent reads spec-kit's file at `path`. OpenCode has two folders for them. */
const isRead = (path: string, agent: WorkflowAgent) =>
  path.startsWith(SPEC_KIT_FOLDERS[agent]) ||
  (agent === "opencode" && path.startsWith(SPEC_KIT_FOLDERS.codex));

const value = (specKit: WorkflowEntry["specKit"]) =>
  `replace the value of \`specKit\` with \`${JSON.stringify(specKit, null, 1).replaceAll(/\n */g, " ")}\``;
const NOBODYS = { primary: null, paths: [] };

/**
 * How the record comes to leave it out. Each form is one that an update accepts. `primary` is the agent
 * that spec-kit is installed for, or will be.
 */
function changeInRecord(primary: WorkflowAgent | null, unwanted: Unwanted): string {
  const { agents } = unwanted;
  const ids = new Intl.ListFormat("en").format(agents.map((agent) => `"${agent}"`));
  const changes = agents.length === 0 ? [] : [`take ${ids} out of \`agentTargets\``];
  if (unwanted.specKit) changes.push(value({ enabled: false, installedBy: null, ...NOBODYS }));
  else if (primary !== null && agents.includes(primary)) {
    // The record would name an agent for spec-kit that the project does not have.
    changes.push(
      `${value({ enabled: true, installedBy: "existing", ...NOBODYS })}. Spec-kit was installed for ${agentLabel(primary)}, and this makes it yours: it stays, and the toolkit no longer brings it up to date`,
    );
  }
  return changes.join(", and ");
}

/** What of a project's setup is there for nothing but what the user left out, or null. Read-only. */
export function notRemoved(
  dir: string,
  { files = {}, ...record }: WorkflowMarker,
  unwanted: Unwanted,
  ahead: Ahead = { files: [], places: [] },
): NotRemoved | null {
  const { agents } = unwanted;
  if (agents.length === 0 && !unwanted.specKit) return null;
  const { workflow } = record;
  const staying = workflow.agentTargets.filter((agent) => !agents.includes(agent));
  const setUpFor = (agentTargets: WorkflowAgent[], enabled: boolean) => {
    const specKit = { ...workflow.specKit, enabled };
    const of = { workflow: { agentTargets, specKit, kept: [] } };
    return {
      own: renderWorkflowFiles(of, record.toolkitVersion).map(({ relativePath }) => relativePath),
      merged: renderWorkflowMergeEntries(of).map(({ path }): string => path),
    };
  };
  const { enabled, installedBy, primary, paths } = workflow.specKit;
  const now = setUpFor(workflow.agentTargets, enabled);
  const rest = setUpFor(staying, enabled && !unwanted.specKit);

  const root = realpathSync(dir);
  // Not a link either. Where it is a folder, to delete that is to delete what the link leads to.
  const isThere = (path: string) =>
    [...ahead.files, ...ahead.places].includes(path) ||
    (entryAt(join(dir, path)) !== undefined && !escapesTarget(resolve(dir, path), root));
  const specKits = workflowAgentSchema.options
    // A record can name any path. Only one that can be spec-kit's is named as one to delete.
    .flatMap((agent) => specKitsOwn([...paths, ...ahead.places], agent))
    .filter((path) => unwanted.specKit || !staying.some((agent) => isRead(path, agent)))
    .filter(isThere);
  const only = [
    ...now.own.filter((path) => !rest.own.includes(path)),
    ...now.merged.filter((path) => !rest.merged.includes(path)),
  ];
  const own = only.filter((path) => Object.hasOwn(files, path));
  const merged = only.filter((path) => (workflow.merged[path] ?? []).length > 0).filter(isThere);
  const withEntry = (isHook: boolean) =>
    merged.filter((path) =>
      workflow.merged[path]?.some((id) => id.startsWith("hooks.") === isHook),
    );
  return {
    names: [...agents.map(agentLabel), ...(unwanted.specKit ? ["spec-kit"] : [])],
    files: [...own.filter(isThere), ...specKits].sort(),
    hasSpecKits: specKits.length > 0,
    only,
    merged,
    hooked: withEntry(true),
    ruled: withEntry(false),
    hasFolder: unwanted.specKit && installedBy === "toolkit" && isThere(SPECIFY_FOLDER),
    inRecord: `In ${MARKER_FILENAME}, ${changeInRecord(ahead.places.length > 0 ? specKitAgent(workflow) : primary, unwanted)}.`,
  };
}
