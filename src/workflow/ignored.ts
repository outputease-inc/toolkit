/**
 * Which of the paths a setup writes git leaves out of the project's commits, so that a clone would
 * lack them (research L52; contracts/cli-workflow.md §5).
 *
 * It only asks. No ignore rule is changed, and a git that will not say is no fault of the setup.
 */
import { existsSync, lstatSync, realpathSync, type Stats } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { escapesTarget } from "../scaffold/writer";
import { gitPosition, runGit } from "./git";
import { asLines, folderWord } from "./printable";

/** One line of an ignore file, and the paths it keeps out of a commit. */
export interface IgnoreRule {
  /** Relative to the project, with forward slashes. A file outside it as git names it. */
  readonly file: string;
  readonly line: number;
  readonly pattern: string;
  /** As they were asked about, in that order. No path is under two rules. */
  readonly paths: readonly string[];
  /** Whether the file is outside the project, where it may reach other repositories too. */
  readonly outside: boolean;
}

/** A repository inside the project's own, whose files are committed there and not here. */
export interface InnerRepository {
  /** Relative to the project, with a slash at its end. */
  readonly folder: string;
  /** Only a submodule that has an address reaches a clone. Any other is a plain repository. */
  readonly kind: "submodule" | "repository";
  readonly paths: readonly string[];
}

/** What the project's commits leave out of the paths that were asked about. */
export type LeftOut =
  /** The folder is no repository of its own yet, so there is nobody to ask. */
  | { readonly kind: "no-repository" }
  /** git would not say. */
  | { readonly kind: "unknown" }
  /** No path is in two places. */
  | {
      readonly kind: "known";
      readonly rules: readonly IgnoreRule[];
      readonly inner: readonly InnerRepository[];
    };

/**
 * Submodules that are not checked out, with a path in each. No file may go there: `git status` shows
 * none of them, and git then refuses to check the submodule out (research L60).
 */
export interface MissingSubmodules {
  readonly kind: "missing-submodules";
  readonly submodules: readonly {
    /** Relative to the project, with a slash at its end. */
    readonly folder: string;
    /** The repository it is a submodule of: the project, or one inside it. */
    readonly repository: string;
    /** Its folder as that repository names it. */
    readonly path: string;
    /** Whether git knows where to get it, and so can check it out. */
    readonly hasAddress: boolean;
  }[];
}

/**
 * What stands at a path, a link as a link, or undefined. A path that cannot be looked up, such as a
 * name in a record that is too long for any file, has nothing either.
 */
export function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

/**
 * What to ask git about, to know of `path`. git refuses a path beyond a link, and the whole list
 * with it. There a clone needs two things: the link, and the file in the folder it leads to.
 */
function askedFor(top: string, path: string): string[] {
  const names = path.split("/");
  for (let at = 1; at < names.length; at++) {
    const folder = names.slice(0, at).join("/");
    const full = join(top, folder);
    const entry = entryAt(full);
    if (entry === undefined) break;
    if (!entry.isSymbolicLink() || !existsSync(full)) continue;
    const real = relative(realpathSync(top), realpathSync(full)).split(sep);
    // A link to the top folder itself leads to no name at all.
    const there = [...real, ...names.slice(at)].filter((name) => name !== "");
    return [folder, ...askedFor(top, there.join("/"))];
  }
  return [path];
}

/** The ignore file as a user can find it, from the name git gives it. */
function sourceOf(top: string, source: string): Pick<IgnoreRule, "file" | "outside"> {
  const full = resolve(top, source);
  if (!escapesTarget(full, resolve(top))) {
    return { file: relative(top, full).split(sep).join("/"), outside: false };
  }
  // A linked worktree's `info/exclude` is outside it, in the clone it belongs to.
  return { file: source, outside: !/[\\/]info[\\/]exclude$/.test(source) };
}

/** The folders above `path`, from the outside in. */
function foldersAbove(path: string): string[] {
  const names = path.split("/").slice(0, -1);
  return names.map((_name, at) => names.slice(0, at + 1).join("/"));
}

/**
 * The folders that git records as repositories of their own, or null when it will not say. No name is
 * given to git here, and none is read from what it says of one: it takes some for an instruction,
 * writes others in another way, and cuts a long one.
 */
function recordedRepositories(top: string): Set<string> | null {
  const { status, stdout } = runGit(top, ["ls-files", "-s", "-z"]);
  if (status !== 0) return null;
  const entries = stdout.matchAll(/(?:^|\0)160000 \w+ \d\t([^\0]+)/g);
  return new Set(Array.from(entries, ([, name = ""]) => name));
}

/**
 * Whether `.gitmodules` in `top` names the submodule at `folder`. One that it does not name is what
 * `git add` makes of a folder with a repository in it: git can neither check it out nor give it to a
 * clone. Where the file cannot be read, the submodule counts as named.
 */
function hasAddress(top: string, folder: string): boolean {
  if (!existsSync(join(top, ".gitmodules"))) {
    // A sparse checkout can leave it out. git then reads the one it has recorded.
    const recorded = ["ls-files", "--", ".gitmodules"];
    return runGit(top, recorded).stdout !== "";
  }
  const paths = ["config", "-z", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"];
  const { status, stdout } = runGit(top, paths);
  // 1: it names none.
  return status === 0
    ? stdout.split("\0").some((entry) => entry.endsWith(`\n${folder}`))
    : status !== 1;
}

/**
 * Whether git has an ignore file for one of `paths` that it cannot read here: a partial clone gets a file
 * only when it is needed, and nothing is fetched for this question. An older git stops there. A newer one
 * goes on as if there were no such file (seen on 2.56.1), and what it answers then can be wrong.
 */
function hasUnreadIgnoreFile(top: string, paths: readonly string[]): boolean {
  const files = new Set(paths.flatMap(foldersAbove).map((folder) => `${folder}/.gitignore`));
  // One that is in the work tree is read from there.
  const away = [".gitignore", ...files].filter((file) => entryAt(join(top, file)) === undefined);
  // With no name at all git would list every file.
  if (away.length === 0) return false;
  const tracked = ["ls-files", "-z", "--"];
  const { status, stdout } = runGit(top, [...tracked, ...away.map((file) => `:(literal)${file}`)]);
  if (status !== 0) return true;
  const recorded = stdout.split("\0").filter((file) => file !== "");
  return recorded.some((file) => runGit(top, ["cat-file", "-e", `:0:${file}`]).status !== 0);
}

/** The outermost folder above `path` that is a repository of its own, or null. */
function repositoryAround(top: string, path: string): string | null {
  const isRepository = (folder: string) =>
    existsSync(join(top, folder, ".git")) && gitPosition(join(top, folder)).kind === "top";
  return foldersAbove(path).find(isRepository) ?? null;
}

/**
 * What the commits of the project at `dir` leave out of `paths`, which are relative to it and need
 * not be there. A tracked file is not left out, and neither is one that a `!` line lets back in.
 */
export function leftOutOfGit(dir: string, paths: readonly string[]): LeftOut | MissingSubmodules {
  if (!existsSync(dir)) return { kind: "no-repository" };
  const position = gitPosition(dir);
  if (position.kind === "fault") return { kind: "unknown" };
  // Inside another repository git would answer by that one's rules.
  if (position.kind !== "top") return { kind: "no-repository" };
  const { top } = position;

  const askedBy = new Map<string, string[]>();
  for (const path of paths) {
    for (const asked of askedFor(top, path)) {
      askedBy.set(asked, [...(askedBy.get(asked) ?? []), path]);
    }
  }
  const told = new Set<string>();
  const inner: InnerRepository[] = [];
  const missing: MissingSubmodules["submodules"][number][] = [];
  const answer = (found: LeftOut): LeftOut | MissingSubmodules =>
    missing.length === 0 ? found : { kind: "missing-submodules", submodules: missing };
  /** Asks no more about what is in `folder`. */
  const setAside = (folder: string, addressed: boolean): void => {
    const asked = [...askedBy].filter(([path]) => path.startsWith(`${folder}/`));
    const within = [...new Set(asked.flatMap(([, by]) => by))].filter((path) => !told.has(path));
    for (const [path] of asked) askedBy.delete(path);
    if (!existsSync(join(top, folder, ".git"))) {
      missing.push({
        folder: `${folder}/`,
        repository: dir,
        path: folder,
        hasAddress: addressed,
      });
      return;
    }
    for (const path of within) told.add(path);
    const kind = addressed ? "submodule" : "repository";
    if (within.length > 0) inner.push({ folder: `${folder}/`, kind, paths: within });
    // It can have a submodule of its own.
    const below = leftOutOfGit(
      join(top, folder),
      asked.map(([path]) => path.slice(folder.length + 1)),
    );
    if (below.kind === "missing-submodules") {
      for (const of of below.submodules) missing.push({ ...of, folder: `${folder}/${of.folder}` });
    }
  };

  const recorded = recordedRepositories(top);
  if (recorded === null) return { kind: "unknown" };
  // Before the question about the rules, which git refuses as a whole for one path in any of them.
  for (const folder of new Set([...askedBy.keys()].flatMap(foldersAbove))) {
    if (recorded.has(folder)) setAside(folder, hasAddress(top, folder));
  }
  const run = runGit(
    top,
    ["check-ignore", "-z", "-v", "--stdin"],
    // `./`, because git takes a name that starts with a colon for an instruction.
    [...askedBy.keys()].map((path) => `./${path}\0`).join(""),
  );
  // 1: none of them is ignored.
  if (run.status !== 0 && run.status !== 1) return answer({ kind: "unknown" });
  if (hasUnreadIgnoreFile(top, [...askedBy.keys()])) return answer({ kind: "unknown" });
  // git answers for the paths in any other repository, although no commit here takes them.
  for (const path of [...askedBy.keys()]) {
    const folder = askedBy.has(path) ? repositoryAround(top, path) : null;
    if (folder !== null) setAside(folder, false);
  }

  const rules = new Map<string, IgnoreRule & { paths: string[] }>();
  const fields = run.stdout.split("\0");
  for (let at = 0; at + 3 < fields.length; at += 4) {
    const [source = "", line = "", pattern = "", asked = ""] = fields.slice(at, at + 4);
    // `-v` also names the rule that lets a path back in.
    if (pattern.startsWith("!")) continue;
    const key = `${source}\0${line}`;
    for (const path of askedBy.get(asked.slice("./".length)) ?? []) {
      if (told.has(path)) continue;
      told.add(path);
      const rule = rules.get(key) ?? {
        ...sourceOf(top, source),
        line: Number(line),
        pattern,
        paths: [],
      };
      rule.paths.push(path);
      rules.set(key, rule);
    }
  }
  return answer({ kind: "known", rules: [...rules.values()], inner });
}

/**
 * How a command about the repository at `dir` starts, wherever the user runs it. The folder is a word
 * of the command, because beside it a name could go on as the message does, with a command of its own.
 */
const gitIn = (dir: string) => `git -C ${folderWord(dir.split(sep).join("/"))}`;

/**
 * Takes the record of a repository at `path` out of the one around it. git would read some names as a
 * pattern, and take out what else it fits.
 */
function removeRecord({ repository, path }: MissingSubmodules["submodules"][number]): string {
  const literally = /^:|[*?[\\]/.test(path) ? " --literal-pathspecs" : "";
  // -f, because it refuses one that was added since the last commit and whose .git is gone.
  return `${gitIn(repository)}${literally} rm --cached -f -- ${folderWord(path)}`;
}

/**
 * The refusal of a run in `dir`, a setup or an update, before its first write: what stands in the way,
 * and the git commands that clear it, as the user can run them.
 */
export function missingSubmodulesMessage(dir: string, { submodules }: MissingSubmodules): string {
  const named = submodules.filter(({ hasAddress }) => hasAddress);
  const unnamed = submodules.filter(({ hasAddress }) => !hasAddress);
  const steps = [
    // First, because git checks no submodule out while it has one like this.
    ...unnamed.map(removeRecord),
    ...new Set(named.map(({ repository }) => `${gitIn(repository)} submodule update --init`)),
  ];
  const notes = [
    ...(unnamed.length > 0
      ? [
          "That takes only git's record of the other repository out of this one, and deletes no file.",
        ]
      : []),
    ...(named.length > 0
      ? [
          "git checks a submodule out only into an empty folder, so first move out any files that are in it.",
        ]
      : []),
  ];
  return asLines([
    `The workflow's files cannot go in ${dir}, because of these folders:`,
    ...submodules.map(({ folder, hasAddress }) =>
      hasAddress
        ? `  ${folder} is a git submodule that is not checked out`
        : `  ${folder} is another repository, which git records here with no address to get it from`,
    ),
    `Nothing was changed. Run \`${steps.join("`, then `")}\`, then run this command again. ${notes.join(" ")}`,
  ]);
}
