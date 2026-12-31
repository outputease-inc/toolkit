import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { splitFrontmatter } from "../agents/source";
import { MOST_BYTES, readPlainFile } from "../plain-file";
import { isInProject } from "../scaffold/writer";
import { sha256 } from "../update/baseline";
import { hasNeutralSource } from "../update/neutral-source";
import { CODEX_ADAPTER_LINE } from "./codex-bridge";
import { commandFolders } from "./links";
import { applyOverlay, OVERLAY_RULES } from "./overlay";
import { SPECKIT_VERSION } from "./pin";
import {
  digestIn,
  extensionCommands,
  readRecords,
  SHARED_RECORD,
  type SpecKitRecord,
  skillsInPlace,
} from "./records";

const CLAUDE_SKILLS = ".claude/skills";
/** Where the toolkit copies those to, as the source that it generates each agent's from. */
const CLAUDE_SOURCE = ".agents/targets/claude/skills";
const CODEX_SOURCE = ".agents/targets/codex/skills";
/**
 * The digests of the files that the toolkit changes too, as every release of it since the pin on 0.12.3 left
 * them: that version's text with the toolkit's own change. No other text in one of them is the toolkit's.
 *
 * The tasks template has one for each way to call a command: `/speckit-tasks`, `/speckit.tasks` and, since
 * 1.5.1, `$speckit-tasks`. Since then `speckit-specify` has one for each shell. A run for another agent or shell
 * than the last one leaves none of them as the record has it, and that is no change of the user's.
 */
const BY_THE_TOOLKIT: ReadonlySet<string> = new Set([
  // 0.12.3
  "9d7f72d46765e37b44c79ba3e8c259b27e1fd2b7b45c703285824a69edb8b45b", // create-new-feature.sh
  "db4753c247394f167282b1e9df34e3ac25eb50d0a09faaff85f400ff47446bfa", // create-new-feature.ps1
  "3d9a4ae4b7866cc3a71186b9dd34d882fd472d53785fe4b2c63594e9f5a02361", // tasks-template.md
  "67cb651b0cfa7317d55001dfc6db8f7c116b205365824147d2a15c2681ddedbd",
  "7f3f4169f41882dd652682cb630557bf20125c64c4299dfe79f825cafefa9647", // spec-template.md
  "084ca22e7da2a62e5ccd00ca2bf7e5cb4430520d2d7e3f08ec0caff37753d673", // speckit-specify, Claude Code's
  // 1.5.1, where both templates are as they were
  "84ca00968727b8424228fc1c86c3add59a65b1284ab9453f27f717f551413cd7", // create-new-feature.sh
  "bd9a9527a2a1c40b91c201badb722117ef60bcc4c36e7715f03442f86708b9a1", // create-new-feature.ps1
  "5d7df02ac5729b73ddc22a69a6a121e4875712bb1f84db71523ea02c53414309", // tasks-template.md, for Codex
  "bef47700e9e1ee18fdc62358d50b77bc5a73cfb97ea6a737379f682700f1e674", // speckit-specify, Claude Code's
  "3102a337707292159b648d6b8621583c17e1d740213da987c6c8e557d8bc5627", // with PowerShell
]);
/** What specify writes for any agent, but for its settings and the constitution, which it keeps. */
const SHARED = [".specify/templates", ".specify/scripts/bash", ".specify/scripts/powershell"];
/** Its list for git says that changes in it are kept. The toolkit always uses `--force`, and then they are not. */
const IGNORE = ".specify/.gitignore";

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

/**
 * The text of the file, with the line ends that specify writes, which git can change. Null where there is none.
 * One in the project has no limit, since nobody is told of a change in a file that is not read. Any other has
 * one: a cloned repository can bring a link to a file of the computer's, however large.
 */
function textAt(projectDir: string, path: string): string | null {
  try {
    const real = realpathSync(join(projectDir, path));
    const isIts = isInProject(real, realpathSync(projectDir));
    const bytes = readPlainFile(real, isIts ? Number.POSITIVE_INFINITY : MOST_BYTES);
    return bytes.toString("utf8").replaceAll("\r\n", "\n");
  } catch {
    return null;
  }
}

/**
 * Finds spec-kit's record that a file is in, or would be. That of another agent says nothing of the file:
 * it can be of an older version, since a run for one agent leaves it as it is.
 */
function recordsOf(projectDir: string, integration: string) {
  const records = new Map(readRecords(projectDir).map((record) => [record.of, record]));
  return (path: string): SpecKitRecord | undefined => {
    const agent = path.startsWith(`${CLAUDE_SKILLS}/`) ? "claude" : integration;
    // Spec-kit was not set up yet for an agent without one. The version is that of its last run then.
    const own = path.startsWith(".specify/") ? undefined : records.get(agent);
    return own ?? records.get(SHARED_RECORD);
  };
}

/** How the name of a command's file can end. */
const ENDS = [".md", ".agent.md", ".prompt.md", ".toml"];
/** The command that a file or a folder with this name has, in an agent's folder. */
const commandOf = (name: string): string => name.replace(/(?:\.agent|\.prompt)?\.(?:md|toml)$/, "");

/** The files that specify writes for this agent, or the toolkit from those, as far as they are there. */
function filesOfSpecKit(projectDir: string, integration: string): string[] {
  const isGenerated = hasNeutralSource(projectDir);
  const folders = [
    ...commandFolders(integration),
    ...(isGenerated ? [CLAUDE_SOURCE, CODEX_SOURCE] : []),
  ];
  const ofExtensions = extensionCommands(projectDir);
  const inPlace = isGenerated ? skillsInPlace(projectDir) : new Set<string>();
  const isThere = (folder: string, name: string) => existsSync(join(projectDir, folder, name));
  /**
   * Whether a skill of Claude Code's is generated. `editedGeneratedFiles` knows the edits in those. One of an
   * extension has no source until the first refresh after `specify extension add`.
   */
  const hasSource = (name: string): boolean =>
    isGenerated &&
    (isThere(CLAUDE_SOURCE, name) || (isThere(".agents/skills", name) && !inPlace.has(name)));
  // A command such as `team/check` is in a folder of its own. A cloned repository can have any name here.
  const inFolders = [...ofExtensions.keys()].filter(
    (name) => name.includes("/") && !/(?:^|\/)\.{0,2}(?:\/|$)|[\\:]/.test(name),
  );
  const commands = folders.flatMap((folder) => {
    const isOfSkills = folder.endsWith("/skills");
    const deeper = isOfSkills
      ? inFolders
      : inFolders.flatMap((name) => ENDS.map((end) => `${name}${end}`));
    return namesIn(join(projectDir, folder))
      .filter((name) => /^speckit[-.]/.test(name) || ofExtensions.has(commandOf(name)))
      .concat(deeper)
      .filter((name) => folder !== CLAUDE_SKILLS || !hasSource(name))
      .map((name) => `${folder}/${name}${isOfSkills ? "/SKILL.md" : ""}`);
  });
  const shared = SHARED.flatMap((folder) =>
    namesIn(join(projectDir, folder)).map((name) => `${folder}/${name}`),
  );
  return [...commands, ...shared, IGNORE];
}

const HINT = /^argument-hint:.*\n(?:[ \t].*\n)*/m;

/** The line that spec-kit adds since 0.14 where a command has a part on hooks. */
const HOOK_NOTE =
  /^[ \t]*- When constructing command invocations from hook command names, replace dots \(`\.`\) with hyphens \(`-`\)\. For example, `speckit\.git\.commit` → `[/$]speckit-git-commit`\.\n/gm;

/** Whether a command is of the extension with this id. */
type IsOf = (id: string) => boolean;

/** Whose the command at `path` is: by what spec-kit keeps of extensions, or else by its own name. */
function extensionOf(path: string, ofExtensions: ReadonlyMap<string, string>): IsOf {
  const parts = path.replace(/\/SKILL\.md$/, "").split("/");
  const names = parts.map((_, at) => commandOf(parts.slice(at).join("/")));
  const last = names.at(-1) ?? "";
  return (id) =>
    names.some((name) => ofExtensions.get(name) === id) ||
    [`speckit-${id}-`, `speckit.${id}.`].some((start) => last.startsWith(start));
}

/**
 * `text` with the paths to the files of the command's own extension as spec-kit had them up to 0.12.3. One to
 * another place is the user's.
 */
const withoutPlaces = (text: string, isOf: IsOf): string =>
  text.replace(
    /\.specify\/extensions\/([a-z0-9-]+)\/(?:(scripts|templates|memory)\/)?/g,
    (place, id: string, folder?: string) => {
      if (!isOf(id)) return place;
      return folder === undefined ? "" : `.specify/${folder}/`;
    },
  );

/** The front matter of a command and what comes after it, both empty where it has none. */
function partsOf(text: string): { front: string; body: string } {
  try {
    const { rawFrontmatter, body } = splitFrontmatter(text.replace(`${CODEX_ADAPTER_LINE}\n`, ""));
    return { front: rawFrontmatter, body };
  } catch {
    return { front: "", body: "" };
  }
}

/** Where the text of a command in TOML starts, in the two ways that specify writes one with more than one line. */
const PROMPT = /^prompt = ("""|''')\n/m;

/**
 * A command in TOML without the form that specify gives it, or null where its text is written in another way.
 * That text can end on a line of its own or not. After a quote it does, and a backslash there says that the
 * line is no part of it. `specify init` writes a backslash in it as two, and the rest of specify the text as it
 * is, in the other quotes.
 */
function withoutTomlForm(text: string): string | null {
  const whole = text.trimEnd();
  const start = PROMPT.exec(whole);
  const quotes = start?.[1];
  if (!start || quotes === undefined || !whole.endsWith(quotes)) return null;
  const head = whole.slice(0, start.index).replace(/^# Source: core(?: \(bundled\))?\n/m, "");
  const inside = whole.slice(start.index + start[0].length, -quotes.length);
  if (quotes === "'''") return `${head.trim()}\n${inside.trim()}`;
  const own = inside.endsWith('"\\\n') ? inside.slice(0, -2) : inside;
  return `${head.trim()}\n${own.replace(/\\([\\"])/g, "$1").trim()}`;
}

/** Whether a command is of the extension with this id, and whether an older spec-kit than this ran last. */
interface Given {
  readonly isOf: IsOf;
  readonly isOlder: boolean;
}

/**
 * What is in a command of an extension, without the form that specify gives it. `specify init` writes each of
 * them again since 0.16.1, from the extension's own file in `.specify/extensions/`, and in another form than
 * `specify extension add` did: another `metadata:`, lines that end elsewhere, and a title above the text. An
 * older spec-kit gave Claude Code two keys less, and named the commands for Codex as for the others. It has a
 * line on the names of hooks now. For Gemini CLI see `withoutTomlForm`.
 *
 * `specify preset remove` puts a command of spec-kit's own back in that other form too: without the quotes in
 * the front matter, with `scripts:`, and with that title or a line on where it is from.
 *
 * Up to 0.12.3 it also looked for the scripts of an extension in `.specify/scripts/`, where they are not, and
 * left its other folders as the extension names them. They are in `.specify/extensions/<extension>/`. It left the
 * list of `scripts:` in a command too, which nothing reads, since the text has the script itself. For Claude Code
 * it left out the extension's own `argument-hint:`, so that counts only where the text `before` the run has one.
 *
 * What is left out here is no longer seen as a change of the user's. So it is only what specify itself writes,
 * and what only an older one wrote counts where this one ran last.
 */
function withoutForm(text: string, before: string, { isOf, isOlder }: Given): string {
  const placed = (own: string) => (isOlder ? withoutPlaces(own, isOf) : own);
  const { front, body } = partsOf(text);
  if (front === "") {
    const own = withoutTomlForm(text);
    return own === null ? text : placed(own);
  }
  const keys = `${front}\n`
    .replace(/^(?:metadata|scripts):[ \t]*\n(?:(?:[ \t].*)?\n)*/gm, "")
    .replace(/^(?:user-invocable: true|disable-model-invocation: false)\n/gm, "")
    .replace(HINT.test(`${partsOf(before).front}\n`) ? "" : HINT, "")
    // In double quotes, YAML can have a long text in more than one line.
    .replace(/\\\n[ \t]+(?:\\(?=[ \t]))?/g, "")
    .replace(/\\?["']/g, "");
  const own = body
    .trim()
    .replace(/^(?:(?:# .+ Skill|<!-- Source: core(?: \(bundled\))? -->)\n+)+/, "");
  const noted = isOlder ? own.replace(HOOK_NOTE, "") : own;
  return `${keys.split(/\s+/).join(" ")}\n${placed(noted).replaceAll("$speckit-", "/speckit-")}`;
}

/** What a file is compared by. */
type Form = (text: string) => string;

/** That a preset has replaced a command of spec-kit's own, in the front matter of a skill. */
const OF_PRESET = /^metadata:[ \t]*\n(?:(?:[ \t].*)?\n)*?[ \t]+source:[ \t]*["']?preset:/m;
/** How the text of a command starts that `specify init` did not write last: a skill, and another in Markdown. */
const NOT_BY_INIT = /^\s*(?:# Speckit .+ Skill|<!-- Source: .+ -->)\n/;
const NOT_BY_INIT_IN_TOML = /^# Source: \S/m;

/** Whether a preset has replaced a command of spec-kit's own, or did until it was removed. */
function isReplaced(path: string, text: string): boolean {
  if (path.endsWith(".toml")) return NOT_BY_INIT_IN_TOML.test(text);
  const { front, body } = partsOf(text);
  return OF_PRESET.test(front) || NOT_BY_INIT.test(body);
}

/**
 * What a file with this text is compared by, whether spec-kit's record has it or not, and whether an older
 * spec-kit ran last. One that the record has is written as it was, unless a preset has replaced it. One that it
 * does not have can be a command of an extension.
 */
function formOf(
  path: string,
  text: string,
  { isRecorded, isOlder }: { isRecorded: boolean; isOlder: boolean },
  ofExtensions: ReadonlyMap<string, string>,
): Form {
  if (isRecorded && !isReplaced(path, text)) return (one) => one;
  const given = { isOf: extensionOf(path, ofExtensions), isOlder };
  return (one) => withoutForm(one, text, given);
}

/**
 * How to tell whether the user has changed the file, by its text before the run, or null where that cannot be
 * told. One with spec-kit's own digest is as spec-kit wrote it, and any other text is the user's. That cannot be
 * said of a file that the toolkit changes too: where a newer spec-kit has another text for it, the difference may
 * be only that, so it counts only where the version stays the same, or was 0.12.3. One without a digest is an
 * extension's, or the user's own under a name that spec-kit has now.
 */
function formToCompare(
  projectDir: string,
  path: string,
  text: string,
  recordOf: ReturnType<typeof recordsOf>,
  ofExtensions: ReadonlyMap<string, string>,
): Form | null {
  const original = path.replace(CLAUDE_SOURCE, CLAUDE_SKILLS).replace(CODEX_SOURCE, CLAUDE_SKILLS);
  const record = recordOf(original);
  if (record === undefined) return null;
  const digest = digestIn(projectDir, record, original);
  const isOlder = record.version !== SPECKIT_VERSION;
  const form = formOf(path, text, { isRecorded: digest !== undefined, isOlder }, ofExtensions);
  if (digest === undefined) return form;
  // Of the copies for Codex, whose text is specify's but for this line. No other file has it.
  const has = sha256(text.replace(`${CODEX_ADAPTER_LINE}\n`, ""));
  if (has === digest || BY_THE_TOOLKIT.has(has)) return null;
  // `pin.ts` has the version that runs now.
  const isKnown =
    record.version === SPECKIT_VERSION ||
    !OVERLAY_RULES.some(({ file }) => file === original) ||
    record.version === "0.12.3";
  return isKnown ? form : null;
}

/**
 * `text` with the toolkit's own change to that file. It does not have that where specify failed halfway, and
 * where a preset was added since the last run.
 */
function withOverlay(path: string, text: string): string {
  const rule = OVERLAY_RULES.find(({ file }) => file === path);
  if (!rule) return text;
  try {
    return applyOverlay(text, rule);
  } catch {
    return text;
  }
}

/**
 * Looks at spec-kit's own files, for right before specify runs. What it returns names those in which a change
 * of the user's is gone since. `editedGeneratedFiles` finds none that was made where the toolkit says, in
 * `.agents/`: the source and what is generated from it are the same then.
 */
export function watchSpecKitFiles(projectDir: string, integration: string): () => string[] {
  const recordOf = recordsOf(projectDir, integration);
  const ofExtensions = extensionCommands(projectDir);
  const changed = filesOfSpecKit(projectDir, integration).flatMap((path) => {
    const text = textAt(projectDir, path);
    const form =
      text === null ? null : formToCompare(projectDir, path, text, recordOf, ofExtensions);
    if (text === null || form === null) return [];
    // Their digests, since the texts of all of them together can be too much to keep.
    const digests = (one: string) => [one, withOverlay(path, one)].map((own) => sha256(form(own)));
    return [{ path, digests, was: digests(text) }];
  });
  return () =>
    changed
      .filter(({ path, digests, was }) => {
        const now = digests(textAt(projectDir, path) ?? "");
        return !now.some((digest) => was.includes(digest));
      })
      .map(({ path }) => path)
      .sort();
}

/**
 * Tells whether a change of the user's in a generated file is gone after a run of specify, by the file's path and
 * its text before and after. For right before the run, which writes spec-kit's records again.
 */
export function watchGeneratedFiles(
  projectDir: string,
  integration: string,
): (path: string, was: string, now: string) => boolean {
  const recorded = new Set(readRecords(projectDir).flatMap(({ files }) => Object.keys(files)));
  const recordOf = recordsOf(projectDir, integration);
  const ofExtensions = extensionCommands(projectDir);
  // Python writes the lines of some commands as Windows does there.
  const withLf = (text: string) => text.replaceAll("\r\n", "\n");
  return (path, was, now) => {
    const isOlder = recordOf(path)?.version !== SPECKIT_VERSION;
    const given = { isRecorded: recorded.has(path), isOlder };
    const form = formOf(path, withLf(was), given, ofExtensions);
    return form(withLf(now)) !== form(withLf(was));
  };
}
