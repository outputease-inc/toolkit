import { existsSync } from "node:fs";
import { join } from "node:path";
import { readPlainFile } from "../plain-file";
import { hasStrangeGit } from "../scaffold/repository";
import { gitPosition, gitsWords, runGit } from "../workflow/git";
import { asLines, printable } from "../workflow/printable";

/**
 * Whether Codex finds the guards of a project. Nothing else tells the user: where it does not, `node` starts
 * with a path that is not there, which fails, and Codex lets the call pass.
 */

/** The file of a guard, as a command in `.codex/hooks.json` finds it from the repository's top folder. */
const GUARD_FROM_TOP = /git rev-parse --show-toplevel\)\/(\.codex\/hooks\/protect-[\w-]+\.c?js)/;

/** The first guard that the project's own hooks start, or null. */
function guardOf(projectDir: string): string | null {
  try {
    const hooks = readPlainFile(join(projectDir, ".codex", "hooks.json")).toString();
    return GUARD_FROM_TOP.exec(hooks)?.[1] ?? null;
  } catch {
    return null;
  }
}

const IN_A_REPOSITORY = "The guards for Codex run only in a git repository, and git";
const AT_THE_TOP =
  "The guards for Codex run only where a project is the top folder of its git repository";

/** What to say where git gives no answer. A repository that it will not open is there all the same. */
function withoutAnswer(projectDir: string, said: string): string {
  const { error } = runGit(projectDir, ["--version"]);
  if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    return `${IN_A_REPOSITORY} was not found here. So they do not run in this project yet. Install git from https://git-scm.com/downloads, then run \`git init\` in the project's folder if it is in no repository yet.`;
  }
  return asLines([
    `${AT_THE_TOP}, and git could not say whether this one is. Codex finds them through git too, so they do not run until that is repaired. The reason:`,
    "",
    ...gitsWords(said),
  ]);
}

/**
 * What to tell the user once a command has written the project's Codex hooks, or kept them. Null where the
 * guards are found: in the top folder of a repository, or below one that has them too, as a workspace has.
 */
export function codexGuardsWarning(projectDir: string): string | null {
  const guard = guardOf(projectDir);
  if (guard === null) return null;
  const position = gitPosition(projectDir);
  switch (position.kind) {
    case "top":
      return null;
    case "outside":
      return hasStrangeGit(projectDir, position)
        ? `${IN_A_REPOSITORY} does not recognise the .git in this project as one. So they do not run in it yet. Repair it, or move it out of the folder and run \`git init\` there.`
        : `${IN_A_REPOSITORY} finds none here. So they do not run in this project yet. Run \`git init\` in the project's folder to make one.`;
    case "no-work-tree":
      return `${AT_THE_TOP}. This one is in a bare repository, or inside a .git folder, so they do not run in it.`;
    case "fault":
      return withoutAnswer(projectDir, position.said);
    case "inside":
      if (existsSync(join(position.top, guard))) return null;
      return printable(
        `${AT_THE_TOP}. This one is inside the repository at ${position.top}, so they do not run in it.`,
      );
  }
}
