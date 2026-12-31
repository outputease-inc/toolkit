import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { costOf, MOST_CONFIG_BYTES, NotPlainFileError, readPlainFile } from "../plain-file";
import { escapesTarget } from "../scaffold/writer";
import { settingsIn } from "../workflow/merge/codex-config";
import { printable } from "../workflow/printable";
import { contentAfter } from "./hook-settings";
import type { PlannedAction } from "./types";

const CODEX_CONFIG = ".codex/config.toml";

/** Whether the user edited the file at `path`, and it stays as it is although there is a newer version of it. */
const staysBehind = (actions: readonly PlannedAction[], path: string): boolean =>
  actions.some(
    (action) =>
      action.targetPath === path && action.kind === "update" && action.resolution === "skip",
  );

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
  if (!staysBehind(actions, CODEX_CONFIG) && !ownFiles.includes(CODEX_CONFIG)) return null;
  const content = await contentAfter(projectRoot, CODEX_CONFIG, []);
  const text = content?.toString() ?? "";
  const cost = costOf(text, "toml");
  if (cost) {
    return `In Codex, an AI model can approve a push for you, unless the ${CODEX_CONFIG} that you keep says that you answer. It was not read: ${cost}. To be asked yourself, see that it has \`approvals_reviewer = "user"\`, above the first table.`;
  }
  if (settingsIn(text)?.approvals_reviewer === "user") return null;
  return `In Codex, an AI model can approve a push for you, because the ${CODEX_CONFIG} that you keep does not say that you answer. To be asked yourself, set \`approvals_reviewer = "user"\` in it, above the first table.`;
}

const RULES_SOURCE = ".agents/targets/codex/rules/push-consent.rules";
const RULES = ".codex/rules/push-consent.rules";
const MERGE = ["gh", "pr", "merge"];
const MERGE_RULE = 'prefix_rule(pattern = ["gh", "pr", "merge"], decision = "prompt")';

/**
 * What a command that brings in the toolkit's files says of each file with Codex's push rules that stays the
 * user's, and has no rule for a merge. The guard beside it is the newer one, which tells the agent that Codex
 * asks before a merge. `kept` has the files that stay as they are: those that the user edited, and those that
 * the toolkit never wrote. In an app project the file has a source, which can be the one that the user edited.
 * The command has written its files by then, so this does not throw, whatever is at such a path.
 */
export async function keptMergeMessages(
  projectRoot: string,
  kept: readonly string[],
): Promise<string[]> {
  const said: string[] = [];
  for (const path of [RULES_SOURCE, RULES].filter((file) => kept.includes(file))) {
    const rules = rulesAt(projectRoot, path);
    if (rules === null || (rules.issue === undefined && decidesMerge(rules.text))) continue;
    const { issue } = rules;
    const again = path === RULES_SOURCE ? " Then run `outputease update` again." : "";
    said.push(
      issue === undefined
        ? `In Codex, \`gh pr merge\` can run without asking you first, because the ${path} that you keep has no rule for it. To be asked, add this line to it: \`${MERGE_RULE}\`.${again}`
        : `In Codex, \`gh pr merge\` can run without asking you first, unless the ${path} that you keep has a rule for it. It was not read: ${issue}. To be asked, see that it has this line: \`${MERGE_RULE}\`.${again}`,
    );
  }
  return said;
}

type Rules = { readonly text: string; readonly issue?: undefined } | { readonly issue: string };

/**
 * The rules in the file at `path` as `decidesMerge` takes them, or why they were not read. Null where no file of
 * the project's is there. One that the user deleted asks about nothing, which is their choice. A folder or a
 * link in its place is named by the command itself.
 */
function rulesAt(projectRoot: string, path: string): Rules | null {
  const full = join(projectRoot, path);
  try {
    if (escapesTarget(full, realpathSync(projectRoot))) return null;
    if (statSync(full, { throwIfNoEntry: false })?.isDirectory() !== false) return null;
    const text = withKnownWords(readPlainFile(full, MOST_CONFIG_BYTES).toString());
    const issue = costOf(text, "json");
    return issue === null ? { text } : { issue };
  } catch (err) {
    if (err instanceof NotPlainFileError) return { issue: err.issue };
    const { code, message } = err as NodeJS.ErrnoException;
    // Below a file, where Windows says that nothing is there.
    return code === "ENOTDIR" ? null : { issue: printable(`it cannot be read (${message})`) };
  }
}

/**
 * A text in Starlark, on one line or over several, or a comment. One that is left open ends with its line or the
 * file. Else each quote in it is searched from to the end again.
 */
const TEXT_OR_COMMENT =
  /"""(?:[^\\]|\\[\s\S]?)*?(?:"""|$)|'''(?:[^\\]|\\[\s\S]?)*?(?:'''|$)|"(?:[^"\\\n]|\\(?:\r\n|[\s\S]))*"?|'(?:[^'\\\n]|\\(?:\r\n|[\s\S]))*'?|#[^\n]*/g;

const WORDS = [...MERGE, "prompt", "forbidden"];

/** `rules` without comments, and with "-" for each text but the few that `decidesMerge` looks for. */
const withKnownWords = (rules: string): string =>
  rules.replace(TEXT_OR_COMMENT, (found) => {
    if (found.startsWith("#")) return "";
    const isKnown = found.at(-1) === found[0] && WORDS.includes(found.slice(1, -1));
    return isKnown ? `"${found.slice(1, -1)}"` : '"-"';
  });

/**
 * Whether a rule in `rules` asks before every `gh pr merge` or refuses it, or is for just that command. A list or
 * a decision that goes on after what is read here (`["gh"] + MORE`) is not known, so it does not count.
 */
function decidesMerge(rules: string): boolean {
  // A rule for the network has a decision too, and is not about a command.
  return rules.split(/\b(?:prefix|network)_rule\b/).some((rule) => {
    const words = patternOf(rule);
    if (words.length === 0 || words.length > MERGE.length) return false;
    const isForMerge = words.every((word, i) => [word].flat().includes(MERGE[i]));
    const isStrict = /\bdecision\s*=\s*"(?:prompt|forbidden)"(?=\s*[,)])/.test(rule);
    return isForMerge && (isStrict || words.length === MERGE.length);
  });
}

/** The words that a rule is for, each with its alternatives where it has some. None where it cannot be read. */
function patternOf(rule: string): readonly unknown[] {
  const list = /\bpattern\s*=\s*(\[(?:[^[\]]|\[[^[\]]*\])*\])(?=\s*[,)])/.exec(rule)?.[1];
  try {
    return JSON.parse(list?.replace(/,\s*\]/g, "]") ?? "[]");
  } catch {
    return [];
  }
}
