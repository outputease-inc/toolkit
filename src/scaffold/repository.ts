/**
 * The git repository of a new project, which `outputease init` makes: on branch main, where the
 * scaffolded CI runs, with a first commit where everything in the folder is init's own.
 *
 * Nothing here fails init. Whatever git says ends as an outcome, for the summary to put in words.
 */
import { existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { RepositoryOutcome } from "../schema/scaffold";
import { canBeSpecKits } from "../speckit/links";
import { hearStops } from "../stop-signals";
import {
  commitAll,
  complaint,
  type GitPosition,
  gitEnv,
  gitPosition,
  hasIdentity,
  initRepository,
  runGit,
} from "../workflow/git";
import { entryAt } from "./writer";

/** The first commit's message. The project's own commit check accepts it. */
export const FIRST_COMMIT = "chore: start the project with outputease init";

export interface StartRepositoryOptions {
  /** The project's folder, with everything in it that init writes. */
  dir: string;
  /** Whether nothing was in the folder before this run. */
  wasEmpty: boolean;
  /** The files that init wrote, as paths below `dir`. */
  written: readonly string[];
  /** The agent that specify was run for, where it was. Which files it wrote is not known here. */
  specKit: string | undefined;
  /** Called before the repository is made, and only then: from there on `.git` is this run's. */
  onRepository: () => void;
}

/** Makes the repository and the first commit, or says why not. It never throws. */
export async function startRepository(options: StartRepositoryOptions): Promise<RepositoryOutcome> {
  try {
    return await start(options);
  } catch (err) {
    return fault(err instanceof Error ? err.message : String(err));
  }
}

/** git is waited for, so a stop during a step is heard only after it, and before the next one. */
async function start(options: StartRepositoryOptions): Promise<RepositoryOutcome> {
  const { dir, wasEmpty } = options;
  // Without the user's config, which can stop a git that works. `gitPosition` has the words for that.
  const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const version = runGit(dir, ["--version"], "", { env });
  if (version.status !== 0) {
    const isMissing = (version.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
    // A Mac without Apple's developer tools has a git that only says how to get them.
    return { kind: "skipped", why: "no-git", ...(isMissing ? {} : { said: complaint(version) }) };
  }
  const position = gitPosition(dir);
  await hearStops();
  if (position.kind === "top") return { kind: "skipped", why: "already" };
  if (position.kind === "inside") return { kind: "skipped", why: "inside", top: position.top };
  if (position.kind === "no-work-tree") {
    return fault("the folder is in a bare git repository, or inside a .git folder");
  }
  if (position.kind === "fault") return fault(position.said);
  if (hasStrangeGit(dir, position)) {
    return fault(".git is there already, and git does not recognise it as a repository");
  }

  options.onRepository();
  const said = initRepository(dir, { branch: "main" });
  if (said !== null) {
    // git can make it and then refuse the folder, for example on a drive that names no owners.
    try {
      rmSync(join(dir, ".git"), { recursive: true, force: true });
    } catch {
      // git's words say more than this fault would.
    }
    await hearStops();
    return fault(said);
  }
  await hearStops();

  if (!wasEmpty) return { kind: "repository", why: "your-files" };
  // Spec-kit's download can take minutes, in which the user can put a file there.
  const files = runGit(dir, ["ls-files", "-z", "--others", "--exclude-standard"]);
  await hearStops();
  if (files.status !== 0) return refused(complaint(files));
  if (files.stdout.split("\0").some((path) => path !== "" && !isOwn(path, options))) {
    return { kind: "repository", why: "your-files" };
  }
  const isNamed = hasIdentity(dir);
  await hearStops();
  if (!isNamed) return { kind: "repository", why: "no-identity" };

  const refusal = commitAll(dir, FIRST_COMMIT);
  // A hook that runs after the commit can hold git up until it is stopped. The commit is there then.
  const isCommitted =
    refusal === null || runGit(dir, ["rev-parse", "-q", "--verify", "HEAD"]).status === 0;
  await hearStops();
  return isCommitted ? { kind: "committed" } : refused(refusal);
}

const fault = (said: string): RepositoryOutcome => ({ kind: "skipped", why: "fault", said });
const refused = (said: string): RepositoryOutcome => ({ kind: "repository", why: "refused", said });

/**
 * git looks past a .git that it does not recognise, such as a damaged repository, and `git init`
 * would write into it.
 */
export function hasStrangeGit(dir: string, position: GitPosition): boolean {
  return position.kind === "outside" && entryAt(join(dir, ".git")) !== undefined;
}

/** Whether init wrote this file, or the specify that it ran. */
function isOwn(path: string, { written, specKit }: StartRepositoryOptions): boolean {
  if (specKit !== undefined && canBeSpecKits(path, specKit)) return true;
  return written.some((own) => own.replaceAll("\\", "/") === path);
}

/**
 * What the real run would do in this folder, which need not exist yet, as far as a dry run can tell.
 * Undefined where it would make no repository.
 */
export function planRepository(dir: string, wasEmpty: boolean): RepositoryOutcome | undefined {
  let nearest = resolve(dir);
  while (!existsSync(nearest) && dirname(nearest) !== nearest) nearest = dirname(nearest);
  const position = gitPosition(nearest);
  if (position.kind !== "outside" || hasStrangeGit(dir, position)) return undefined;
  return { kind: "planned", commit: wasEmpty };
}
