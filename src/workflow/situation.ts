/**
 * Whether `outputease workflow` may run in a folder, and what it does there
 * (contracts/cli-workflow.md §3 and §4; research R4; D6, D8).
 *
 * It looks and decides. It writes, prints and asks nothing: the caller acts on the answer. The
 * comments name the contract's rows, which are tested in their order. Every refusal comes before
 * any question, on a dry run too, because a plan for a folder the real run would refuse misleads.
 *
 * A message that sends the user to another folder names the command, because `init` comes here as well
 * and would make a folder below that one.
 */
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { gitPosition, gitsWords } from "./git";
import { asLines, printable } from "./printable";
import {
  malformedRecordMessage,
  newerRecordMessage,
  readWorkflowRecord,
  type WorkflowMarker,
} from "./record";

/** The run stops here, with nothing written: what to print, and the exit code. */
export interface Refusal {
  readonly kind: "refuse";
  /** 2: what the user gave is not valid. 3: this folder, or this machine, will not do. */
  readonly exitCode: 2 | 3;
  readonly message: string;
}

/** Whether the folder needs `git init` before anything is written, or a question about it first. */
export type GitInit = "none" | "run" | { readonly ask: string };

export type Situation =
  | Refusal
  /** `dir` is absolute, and may not exist yet. */
  | { kind: "setup"; dir: string; gitInit: GitInit }
  /** The folder is a workflow project already. */
  | { kind: "change"; dir: string; gitInit: GitInit; record: WorkflowMarker };

export interface SituationInput {
  /** The folder as the user gave it. */
  readonly dir: string;
  /** The running toolkit's version. */
  readonly toolkitVersion: string;
  /** Whether the run can ask a question. */
  readonly interactive: boolean;
  /** `--git-init`, which answers the question about `git init` in any run. */
  readonly gitInit: boolean;
  /** The user's home folder. Left out, it is this machine's. */
  readonly home?: string;
}

function refuse(exitCode: 2 | 3, ...lines: string[]): Refusal {
  return { kind: "refuse", exitCode, message: asLines(lines) };
}

/** Whether two paths lead to one folder, by whatever names. A path to nothing leads to none. */
function sameFolder(a: string, b: string): boolean {
  try {
    return realpathSync.native(a) === realpathSync.native(b);
  } catch {
    return false;
  }
}

/** Whether a path is a folder, following links, or nothing. Anything else is a refusal. */
function folderAt(path: string): "folder" | "absent" | Refusal {
  try {
    if (statSync(path).isDirectory()) return "folder";
    return refuse(2, `${path} is a file, and the workflow needs a folder. Give another one.`);
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    // Below a file. The file itself is met on the way up.
    if (code === "ENOTDIR") return "absent";
    if (code !== "ENOENT") {
      return refuse(3, `${path} cannot be opened (${message}). Fix that, or give another folder.`);
    }
  }
  // A link to nothing: no folder can be made at that name, nor below it.
  return lstatSync(path, { throwIfNoEntry: false }) === undefined
    ? "absent"
    : refuse(2, `${path} is a link to a folder that does not exist. Give another one.`);
}

/** The folder's entries, and the nearest folder that exists, where git can be asked about it. */
function lookAt(dir: string): { entries: string[]; nearest: string } | Refusal {
  let nearest = dir;
  let found = folderAt(nearest);
  while (found === "absent" && dirname(nearest) !== nearest) {
    nearest = dirname(nearest);
    found = folderAt(nearest);
  }
  if (found === "absent") return refuse(2, `${nearest} does not exist. Give another folder.`);
  if (found !== "folder") return found;
  if (nearest !== dir) return { entries: [], nearest };
  try {
    return { entries: readdirSync(dir), nearest };
  } catch (err) {
    const { message } = err as Error;
    return refuse(3, `${dir} cannot be read (${message}). Fix that, or give another folder.`);
  }
}

/** Rows 4 to 9, 11 and 12: what the folder's own files say. */
async function readProject(
  dir: string,
  toolkitVersion: string,
): Promise<Refusal | { kind: "setup" } | { kind: "change"; record: WorkflowMarker }> {
  const source = join(dir, ".agents");
  if (
    existsSync(join(source, "generated.manifest.json")) ||
    existsSync(join(source, "instructions", "order.json"))
  ) {
    return refuse(
      3,
      `The agent files in ${dir} are generated from its .agents/ folder, and this command would write the same files. To change them, edit .agents/ and run \`outputease agents generate\`. Docs: ${pkg.homepage}`,
    );
  }

  const state = await readWorkflowRecord(dir, toolkitVersion);
  if (state.kind === "absent") return { kind: "setup" };
  if (state.kind === "malformed") {
    return {
      kind: "refuse",
      exitCode: 2,
      message: malformedRecordMessage(dir, state.problems),
    };
  }
  if (state.kind === "not-workflow") {
    return refuse(
      3,
      `${dir} was set up with \`outputease init\`, which includes the workflow. To bring it up to date, run \`outputease update\` there.`,
    );
  }
  if (state.kind === "newer") {
    return refuse(3, newerRecordMessage(dir, state.toolkitVersion, toolkitVersion));
  }
  return { kind: "change", record: state.record };
}

/** The first row that matches: a refusal, or what the run does next. */
export async function evaluateSituation(input: SituationInput): Promise<Situation> {
  // An empty name resolves to the current folder, and is what a script's unset variable gives.
  if (input.dir === "") return refuse(2, "The folder name is empty. Give a folder.");
  const dir = resolve(input.dir);
  // What stands there for a part of a name that is no text. With it, the path names another folder, which
  // the run would make (L74).
  if (dir.includes("\uFFFD")) {
    return refuse(
      3,
      `A folder's name in ${dir} is not valid text, and the setup would make another folder beside it. Rename that folder, then run this command again.`,
    );
  }
  const look = lookAt(dir);
  if ("kind" in look) return look;
  // Row 0. The agents read their folders here as the user's own settings, for every project.
  const home = input.home ?? homedir();
  if (sameFolder(dir, home)) {
    return refuse(
      3,
      `${dir} is your home folder, where agent settings and skills apply to every project on this machine. Run \`outputease workflow\` in a project's folder.`,
    );
  }

  const position = gitPosition(look.nearest);
  if (position.kind === "no-work-tree") {
    return refuse(
      3,
      `${dir} is in a part of a git repository that holds no project files: a bare repository, or a .git folder. Run \`outputease workflow\` in another folder.`,
    );
  }
  if (position.kind === "fault") {
    return refuse(
      3,
      `git could not work in ${dir}, so nothing was changed. It said:`,
      "",
      ...gitsWords(position.said),
      "",
      "Fix that, then run this command again.",
    );
  }

  /** Rows 2 and 10: `git init` is the user's to decide, by the flag or by answering. */
  const decideGitInit = (reason: string, otherwise: string): GitInit | Refusal => {
    if (input.gitInit) return "run";
    if (input.interactive) return { ask: printable(`${reason} Run git init in this folder?`) };
    return refuse(
      3,
      `${reason} To make it one, run this command again with --git-init. Or ${otherwise}.`,
    );
  };

  // Rows 1 and 2: a new or empty folder, which has no record and no .agents/.
  if (look.entries.length === 0) {
    const gitInit =
      position.kind === "outside"
        ? "run"
        : decideGitInit(
            `${dir} is inside another git repository, ${position.top}, and the workflow needs a repository of its own.`,
            "choose a folder outside that repository",
          );
    return isRefusal(gitInit) ? gitInit : { kind: "setup", dir, gitInit };
  }

  // Row 3. Where the top folder is the home folder, row 0 would refuse the run it asks for.
  if (position.kind === "inside" && sameFolder(position.top, home)) {
    return refuse(
      3,
      `${dir} is in the git repository of your home folder, ${position.top}. The workflow is not set up there, because it would apply to every project on this machine. The project needs a repository of its own: run \`git init\` in the project's top folder, then \`outputease workflow\` there.`,
    );
  }
  if (position.kind === "inside") {
    return refuse(
      3,
      `${dir} is a subfolder of a git repository, and the workflow is set up in the repository's top folder. Run \`outputease workflow\` there: ${position.top}`,
    );
  }
  // git looks past a .git it does not recognise, and git init would write into it.
  if (position.kind === "outside" && look.entries.includes(".git")) {
    return refuse(
      3,
      `${join(dir, ".git")} is there, but git does not recognise it as a repository. Repair it, or move it out of the folder, then run this command again.`,
    );
  }

  const project = await readProject(dir, input.toolkitVersion);
  if (project.kind === "refuse") return project;
  // Row 10 comes after the rows that refuse, so that no question comes before a refusal.
  const gitInit =
    position.kind === "top"
      ? "none"
      : decideGitInit(
          `${dir} is not in a git repository, and the workflow needs one.`,
          "run `git init` there first",
        );
  return isRefusal(gitInit) ? gitInit : { ...project, dir, gitInit };
}

function isRefusal(value: GitInit | Refusal): value is Refusal {
  return typeof value === "object" && "kind" in value;
}
