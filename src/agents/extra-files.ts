import * as fs from "node:fs";
import * as path from "node:path";
import { loadAgentTargets } from "../data/agent-targets-loader";
import { entryAt } from "../scaffold/writer";
import type { AgentTargetId } from "../schema/agent-targets";
import { outputRoots } from "../update/neutral-source";
import { gitsWords } from "../workflow/git";
import { asLines, printable } from "../workflow/printable";
import type { DriftLine } from "./check";
import { PASSTHROUGH_TARGETS } from "./source";

/**
 * What to do with a file that has no source in `.agents/`. Only the agents in `PASSTHROUGH_TARGETS` have a
 * folder there whose files they get as they are. For any other, a file that was moved there would be gone
 * from the agent, and `check` would have nothing left to report.
 */

const BLOCK_PLACE = "in .agents/instructions/blocks/";
const ORDER = "its name in .agents/instructions/order.json";

const isPassthrough = (agent: string): boolean =>
  PASSTHROUGH_TARGETS.some((target) => target === agent);

/** The agent that has the project folder `folder`, such as `.cursor`. */
function agentOf(folder: string): AgentTargetId | undefined {
  return loadAgentTargets().find((target) => outputRoots(target).includes(`${folder}/`))?.id;
}

/** Where each of these files belongs, in one line for each kind of file. */
export function extraFilesAdvice(files: readonly Pick<DriftLine, "path" | "ofSkill">[]): string[] {
  const own = new Set<string>();
  const commands = new Set<string>();
  const instructions = new Set<string>();
  let hasSkill = false;
  for (const { path: file, ofSkill } of files) {
    const [folder = "", kind] = file.split("/");
    const agent = agentOf(folder);
    if (ofSkill) hasSkill = true;
    else if (!agent) continue;
    else if (isPassthrough(agent)) {
      own.add(`A file in ${folder}/ goes to the same path below .agents/targets/${agent}/.`);
    } else if (kind === "commands") {
      commands.add(
        `A command in ${folder}/ becomes a skill in .agents/skills/, with \`args: substituted\` where it takes arguments.`,
      );
    } else {
      instructions.add(
        `An instruction in ${folder}/ goes into a block of its own ${BLOCK_PLACE}, with \`scope: ${agent}\` and ${ORDER}. It is then always loaded. Any other file there has no place in .agents/. To keep it, leave it out of git with a line in .gitignore.`,
      );
    }
  }
  const skill = hasSkill
    ? ["A skill, which is a folder with a SKILL.md, goes into .agents/skills/, for every agent."]
    : [];
  return [...own, ...instructions, ...commands, ...skill];
}

/** The first three of `files`, and how many more there are. */
function firstThree(files: readonly string[]): string {
  const more = files.length > 3 ? `, and ${files.length - 3} more` : "";
  return `${files.slice(0, 3).join(", ")}${more}`;
}

/** What a command says of the links in `GenerateResult.notCopied`. */
export function unfollowedMessage(links: readonly string[]): string {
  const each = links.length === 1 ? "It" : "Each";
  return printable(
    `Not copied to .claude/skills/: ${firstThree(links)}. ${each} is a link that leads out of .agents/, to a folder or to nothing, which is never followed. Put the file or folder itself there.`,
  );
}

/** What a command says of the files in `GenerateResult.notCopied` that git ignores. */
export function ignoredMessage(files: readonly string[]): string {
  const them = files.length === 1 ? "it" : "them";
  return printable(
    `Not copied to .claude/skills/, because git ignores ${them}: ${firstThree(files)}. If Claude Code needs ${them}, copy ${them} yourself.`,
  );
}

/** What a command says of the files in `GenerateResult.notCopied` that git has, but would ignore as a copy. */
export function ignoredCopiesMessage(files: readonly string[]): string {
  const [copy, it] = files.length === 1 ? ["copy", "it"] : ["copies", "them"];
  return printable(
    `Not copied to .claude/skills/, because git ignores the ${copy} there, so no clone would have ${it}: ${firstThree(files)}. If Claude Code needs ${it}, copy ${it} yourself, run \`git add -f\` on the ${copy}, and then \`outputease agents generate\`, which keeps ${it} up to date from then on.`,
  );
}

/** What a command says of `GenerateResult.gitFault`. */
export function gitFaultMessage(said: string): string {
  return asLines([
    "git could not say which files it ignores, so every file of a skill goes to .claude/skills/, also one that it ignores. It said:",
    ...gitsWords(said),
  ]);
}

/** The names of the folders in `.agents/targets/` that nothing is generated from. */
export function unreadFolders(agentsDir: string): string[] {
  const targets = path.join(agentsDir, "targets");
  // Behind a link the names can be somebody else's.
  if (!entryAt(targets)?.isDirectory()) return [];
  return fs
    .readdirSync(targets, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !isPassthrough(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** What a command says of `unreadFolders`. */
export function unreadFoldersMessage(folders: readonly string[]): string {
  const named = folders.map((folder) => `.agents/targets/${folder}/`).join(", ");
  return printable(
    `Nothing reads ${named}, so no agent has what is in there. Only claude/, codex/ and opencode/ are read in .agents/targets/. An instruction for another agent goes into a block ${BLOCK_PLACE}, with \`scope: <agent>\` and ${ORDER}, and a skill into .agents/skills/.`,
  );
}
