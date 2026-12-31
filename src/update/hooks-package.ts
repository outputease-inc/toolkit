import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { HOOK_REQUIREMENTS } from "../facts";
import { asLines } from "../workflow/printable";
import type { Baseline } from "./baseline";
import { isWritten } from "./commit";
import { STARTED_BY, startedHooks } from "./hook-settings";
import type { PlannedAction } from "./types";

/**
 * The `package.json` beside an agent's hooks says that they are CommonJS. The one of a new project says
 * `"type": "module"`, and by that Node.js cannot start those that load a module, which is most of them. So
 * this is the one file that an update puts back although the user deleted it: Claude Code refuses every read
 * and edit for a guard that cannot start. In Codex the file guard starts and then fails, and refuses the
 * same, and the one for generated files lets each call pass.
 */

const inSource = (path: string) => path.replace(/^\./, ".agents/targets/");
/** The folders with hooks and what starts them, in an agent's own folder and in the source of it. */
const HOOK_FOLDERS: Readonly<Record<string, string>> = {
  ...STARTED_BY,
  ...Object.fromEntries(
    Object.entries(STARTED_BY).map(([folder, settings]) => [inSource(folder), inSource(settings)]),
  ),
};

const folderOf = (path: string) => `${posix.dirname(path)}/`;
const isHooksPackage = (path: string) =>
  posix.basename(path) === "package.json" && Object.hasOwn(HOOK_FOLDERS, folderOf(path));

/** `planned` with no question about such a file: whether it comes back is not up to an answer. */
export function withoutPackageQuestions(planned: readonly PlannedAction[]): PlannedAction[] {
  return planned.map((action) =>
    action.kind === "update" && action.localDeleted && isHooksPackage(action.targetPath)
      ? { kind: "skip", targetPath: action.targetPath, reason: "local-edit" }
      : action,
  );
}

/** The hooks beside the file at `path`, among the files that `actions` are for. */
const hooksBeside = (path: string, actions: readonly PlannedAction[]) =>
  actions.filter(
    ({ targetPath }) => targetPath.endsWith(".js") && folderOf(targetPath) === folderOf(path),
  );

/**
 * `actions`, with one that writes each such file that was deleted and that a hook needs: a hook that is there
 * once they are done, and that the project starts then. The toolkit's text of it is staged in `stagedRoot`.
 */
export async function putBackPackages(
  projectRoot: string,
  stagedRoot: string,
  actions: readonly PlannedAction[],
): Promise<PlannedAction[]> {
  const isOnDisk = ({ targetPath }: PlannedAction) => existsSync(join(projectRoot, targetPath));
  const next: PlannedAction[] = [];
  for (const action of actions) {
    const { targetPath } = action;
    const isDeleted =
      action.kind === "skip" &&
      action.reason === "local-edit" &&
      isHooksPackage(targetPath) &&
      !isOnDisk(action);
    const hooks = isDeleted
      ? hooksBeside(targetPath, actions).filter((hook) => isWritten(hook) || isOnDisk(hook))
      : [];
    const paths = hooks.map((hook) => hook.targetPath);
    const started = await startedHooks(projectRoot, paths, actions, HOOK_FOLDERS);
    next.push(
      started.length > 0
        ? { kind: "add", targetPath, sourcePath: join(stagedRoot, targetPath) }
        : action,
    );
  }
  return next;
}

/**
 * Those of these files that `actions` add and that were there before, in path order. `recorded` has what the
 * toolkit wrote in the project, and for one that is generated it has the source.
 */
export function packagesPutBack(actions: readonly PlannedAction[], recorded: Baseline): string[] {
  return actions
    .filter((action) => action.kind === "add" && isHooksPackage(action.targetPath))
    .map(({ targetPath }) => targetPath)
    .filter((path) => [path, inSource(path)].some((known) => Object.hasOwn(recorded, known)))
    .sort();
}

/** What an agent does without the file, by the word in its folder's name. */
const WITHOUT_IT: Readonly<Record<string, string>> = {
  claude: `Claude Code then refuses every read and edit. Before version ${HOOK_REQUIREMENTS.claudeCodeBlocks}, or with older settings, it lets them all pass with no check.`,
  codex:
    "In Codex the file guard then refuses every read and edit, and the one for generated files checks nothing.",
};

/** What an update says of the files at `paths`, which it puts back. */
export function putBackMessage(paths: readonly string[], dryRun: boolean): string {
  const agents = Object.entries(WITHOUT_IT).filter(([agent]) =>
    paths.some((path) => path.includes(`${agent}/hooks/`)),
  );
  return asLines([
    `${dryRun ? "Would put" : "Put"} back ${paths.length} file(s) that the hooks beside them need:`,
    ...paths.map((path) => `  ${path}`),
    'Without one, most of those hooks cannot start in a project whose package.json says "type": "module".',
    ...agents.map(([, what]) => what),
  ]);
}
