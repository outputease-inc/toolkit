import { isUtf8 } from "node:buffer";
import * as fs from "node:fs";
import * as path from "node:path";
import { ZodError, type ZodType } from "zod";
import { isExecutable } from "../executable";
import {
  MOST_BYTES,
  MOST_CONFIG_BYTES,
  NotPlainFileError,
  type ParsedForm,
  readPlainFile,
} from "../plain-file";
import { entryAt, isInProject } from "../scaffold/writer";
import { hasUserOwnedKeys } from "../update/user-owned";
import { printable } from "../workflow/printable";
import type {
  DeclaredPlugin,
  InstructionBlockFrontmatter,
  McpServerDef,
  NeutralSkillFrontmatter,
} from "./source-schemas";
import {
  declaredPluginsFileSchema,
  instructionBlockFrontmatterSchema,
  instructionOrderSchema,
  mcpServersFileSchema,
  neutralSkillSchema,
} from "./source-schemas";
import type { FileContent } from "./types";

/**
 * Neutral-source loader (spec 008, contracts/neutral-source.md). Reads the
 * hand-edited `.agents/` tree, parses frontmatter with a minimal flat splitter
 * (no YAML dependency — R9), then Zod-validates. Raw frontmatter + body are
 * preserved verbatim so emitters can reproduce byte-identical passthrough output.
 */

export interface InstructionBlockFile {
  filename: string;
  frontmatter: InstructionBlockFrontmatter;
  rawFrontmatter: string;
  body: string;
}

/**
 * What is in a skill's folder beside its `SKILL.md`, by path below the folder. Codex's policy
 * (`CODEX_POLICY_FILE`) is not among them.
 */
export interface SkillFolder {
  /** Such as a script, or a picture that `SKILL.md` names. */
  files: PassthroughFile[];
  /**
   * The links that lead out of `.agents/`, to a folder or to nothing. None is followed, and none stops the
   * others: Codex reads the folder in place, where such a link works.
   */
  linked: string[];
  /** What git ignores. It is this user's own, and the same rule may not hold in another agent's folder. */
  ignored: string[];
  /**
   * What git has here, and would ignore as a copy: a file that was added by force, or whose rule leaves out
   * this folder alone. No clone would have the copy, and `check` would want it there.
   */
  ignoredCopies: string[];
}

export interface NeutralSkillFile extends SkillFolder {
  dirName: string;
  frontmatter: NeutralSkillFrontmatter;
  rawFrontmatter: string;
  body: string;
}

export interface PassthroughFile {
  /** POSIX path below `.agents/targets/<target>/`, or below the folder of the skill that it is part of. */
  relPath: string;
  content: FileContent;
  /** It can be started as it is, such as a hook with a `#!` line. */
  isExecutable?: true;
}

export interface SourceModel {
  blocks: InstructionBlockFile[];
  order: string[];
  skills: NeutralSkillFile[];
  mcpServers: McpServerDef[];
  claudePassthrough: PassthroughFile[];
  codexPassthrough: PassthroughFile[];
  opencodePassthrough: PassthroughFile[];
  /** Declared plugin dependencies (spec 010 US8). Empty where the project declares none. */
  declaredPlugins: DeclaredPlugin[];
}

// ---------------------------------------------------------------------------
// Frontmatter parsing (minimal flat splitter — R9, no YAML dep)
// ---------------------------------------------------------------------------

/** Split a `---`-fenced file into its raw frontmatter block and its body. */
export function splitFrontmatter(text: string): { rawFrontmatter: string; body: string } {
  if (text.startsWith("---\r\n")) {
    // The body would go into generated files that have LF.
    throw new Error("file has Windows line ends (CRLF). Save it with LF");
  }
  if (!text.startsWith("---\n")) {
    throw new Error("file does not begin with a frontmatter fence (---)");
  }
  const rest = text.slice(4);
  const close = rest.match(/\n---(\n|$)/);
  if (!close || close.index === undefined) {
    throw new Error("unterminated frontmatter (missing closing ---)");
  }
  return {
    rawFrontmatter: rest.slice(0, close.index),
    body: rest.slice(close.index + close[0].length),
  };
}

/**
 * The text of a quoted value. YAML writes a quote inside it as `\"` in double quotes, where a
 * backslash is `\\`, and as `''` in single ones.
 */
function stripQuotes(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  return value;
}

function parseScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner === "") return [];
    return inner.split(",").map((item) => stripQuotes(item.trim()));
  }
  return stripQuotes(trimmed);
}

/** Parse a raw frontmatter block into a flat record (scalars, booleans, inline arrays, `|`/`>` blocks). */
export function parseFrontmatterFields(rawFrontmatter: string): Record<string, unknown> {
  const lines = rawFrontmatter.split("\n");
  const out: Record<string, unknown> = {};

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined || line.trim() === "") continue;
    const match = line.match(/^([A-Za-z0-9_-]+):\s?(.*)$/);
    if (!match || match[1] === undefined) continue; // continuation lines handled by the block-scalar branch
    const key = match[1];
    const rest = match[2] ?? "";

    if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") {
      const literal = rest.startsWith("|");
      const block: string[] = [];
      let next = lines[i + 1];
      while (next !== undefined && (next.startsWith("  ") || next.trim() === "")) {
        block.push(next.replace(/^ {2}/, ""));
        i++;
        next = lines[i + 1];
      }
      while (block.length > 0 && (block[block.length - 1] ?? "").trim() === "") block.pop();
      out[key] = literal ? block.join("\n") : block.join(" ");
      continue;
    }

    out[key] = parseScalar(rest);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Codex skill policy (`skills/<name>/agents/openai.yaml`)
// ---------------------------------------------------------------------------

/**
 * The Codex policy for a skill that sets `disable-model-invocation: true`. Codex reads no
 * frontmatter switch; `policy.allow_implicit_invocation: false` in the skill's
 * `agents/openai.yaml` is its only lock, and `$skill` still invokes the skill explicitly.
 */
export const CODEX_EXPLICIT_ONLY_POLICY_YAML = "policy:\n  allow_implicit_invocation: false\n";

/** Where a skill's folder has it. */
export const CODEX_POLICY_FILE = "agents/openai.yaml";

const IMPLICIT_KEY = "allow_implicit_invocation";

/**
 * Read `policy.allow_implicit_invocation` from a skill's `agents/openai.yaml` with a line
 * parser (no YAML dependency — R9). The key counts only as a two-space child of a top-level
 * `policy:` line; anywhere else it throws, as does any value but `true` or `false`. Absent,
 * Codex's default applies: implicit invocation allowed.
 */
export function parseCodexPolicy(text: string): { allowImplicitInvocation: boolean } {
  let section: string | null = null;
  let allowImplicitInvocation = true;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const topLevel = line.match(/^([A-Za-z0-9_-]+):/);
    if (topLevel) section = topLevel[1] ?? null;
    if (!line.includes(IMPLICIT_KEY)) continue;
    const child = line.match(/^ {2}allow_implicit_invocation:(.*)$/);
    if (section !== "policy" || !child) {
      throw new Error(
        `agents/openai.yaml: ${IMPLICIT_KEY} must be a two-space child of a top-level "policy:" key, found "${line.trim()}"`,
      );
    }
    // One space before the `#` is enough, as `trim` takes the others. `\s+` began anew at each of them, so
    // that the time grew with the square of their number.
    const value = (child[1] ?? "").replace(/\s#.*$/, "").trim();
    if (value !== "true" && value !== "false") {
      throw new Error(
        `agents/openai.yaml: policy.${IMPLICIT_KEY} must be true or false, found "${value}"`,
      );
    }
    allowImplicitInvocation = value === "true";
  }
  return { allowImplicitInvocation };
}

// ---------------------------------------------------------------------------
// Loaders
// ---------------------------------------------------------------------------

/** A path of the source as the messages have it: `.agents/mcp/servers.json`. */
function shownPath(agentsDir: string, file: string): string {
  return path.relative(path.dirname(agentsDir), file).split(path.sep).join("/");
}

function refuseLink(agentsDir: string, file: string): never {
  throw new Error(
    printable(
      `${shownPath(agentsDir, file)} is a link, or behind one, that leads out of .agents/ or to nothing, so it was not read. Put the file or folder itself there`,
    ),
  );
}

/**
 * Whether the source has this file or folder. A link to nothing, there or on the way, is refused. Taken for
 * a part that the project does not have, it would empty the files that are generated from that part.
 */
function isThere(agentsDir: string, file: string): boolean {
  if (fs.existsSync(file)) return true;
  let at = agentsDir;
  for (const part of path.relative(agentsDir, file).split(path.sep)) {
    at = path.join(at, part);
    if (entryAt(at)?.isSymbolicLink() && !fs.existsSync(at)) refuseLink(agentsDir, file);
  }
  return false;
}

/**
 * The bytes of a file of the source. A link that leads out of `.agents/` is refused: a cloned repository
 * could have it lead to a file that only the user has, and the text would go into a generated file that
 * they commit. One that has more than `mostBytes`, or is no plain file, throws a `NotPlainFileError`, and so
 * does one that takes too much to parse as `form`.
 */
function readBytes(agentsDir: string, file: string, mostBytes: number, form?: ParsedForm): Buffer {
  if (isThere(agentsDir, file)) {
    if (!isInProject(fs.realpathSync(file), fs.realpathSync(agentsDir))) {
      refuseLink(agentsDir, file);
    }
    if (fs.statSync(file).isDirectory()) {
      const why = entryAt(file)?.isSymbolicLink()
        ? "is a link to a folder, so it was not read. Put the folder itself there"
        : "is a folder, where a file belongs";
      throw new Error(printable(`${shownPath(agentsDir, file)} ${why}`));
    }
  }
  try {
    return readPlainFile(file, mostBytes, form);
  } catch (err) {
    if (!(err instanceof NotPlainFileError)) throw err;
    throw new NotPlainFileError(shownPath(agentsDir, file), err.issue);
  }
}

/** The text of a file of the source that is parsed, by the rules of `readBytes`. */
const readSource = (agentsDir: string, file: string, form?: ParsedForm): string =>
  readBytes(agentsDir, file, MOST_CONFIG_BYTES, form).toString("utf-8");

/** What a file with these bytes has in it. Read as text, a picture would not come out as it went in. */
export const contentOf = (bytes: Buffer): FileContent =>
  isUtf8(bytes) ? bytes.toString("utf-8") : bytes;

/** The file at `file`, for a copy that is as it is. Only settings are parsed too, and only they have a limit. */
function loadCopied(
  agentsDir: string,
  file: string,
  relPath: string,
  isSettings = false,
): PassthroughFile {
  const bytes = isSettings
    ? readBytes(agentsDir, file, MOST_BYTES, "json")
    : readBytes(agentsDir, file, Number.POSITIVE_INFINITY);
  const content = contentOf(bytes);
  return { relPath, content, ...(isExecutable(file) ? { isExecutable: true } : {}) };
}

/** How many faults of a file are told, and how much of the start and the end of each, to fit on a screen. */
const MOST_FAULTS = 5;
const MOST_START = 200;
const MOST_END = 100;

const withoutMiddle = (text: string): string =>
  text.length > MOST_START + MOST_END
    ? `${text.slice(0, MOST_START)} ... ${text.slice(-MOST_END)}`
    : text;

/**
 * A text for an error, without its middle where it is long: a name or a value in the source can have 1 MB. It
 * is cut before it is made printable too, because that makes six characters of some.
 */
const shortened = (text: string): string => withoutMiddle(printable(withoutMiddle(text)));

/** What is wrong, in one line. A `ZodError` has its issues as JSON in its message, and can have many. */
function faultOf(err: unknown): string {
  if (!(err instanceof ZodError))
    return shortened(err instanceof Error ? err.message : String(err));
  const told = err.issues
    .slice(0, MOST_FAULTS)
    .map(({ path, message }) => (path.length > 0 ? `${path.join(".")}: ${message}` : message))
    .map(shortened);
  const left = err.issues.length - told.length;
  return [...told, ...(left > 0 ? [`and ${left} more`] : [])].join("; ");
}

/** What `parse` makes of a file of the source. It knows only the text, so its error gets the file's path here. */
function readParsed<T>(
  agentsDir: string,
  file: string,
  parse: (text: string) => T,
  form?: ParsedForm,
): T {
  const text = readSource(agentsDir, file, form);
  try {
    return parse(text);
  } catch (err) {
    throw new Error(printable(`${shownPath(agentsDir, file)}: ${faultOf(err)}`), { cause: err });
  }
}

/** What a JSON file of the source has, in the form of `schema`. */
const readJson = <T>(agentsDir: string, file: string, schema: ZodType<T>): T =>
  readParsed(agentsDir, file, (text) => schema.parse(JSON.parse(text)), "json");

function loadInstructionBlocks(agentsDir: string): {
  blocks: InstructionBlockFile[];
  order: string[];
} {
  const blocksDir = path.join(agentsDir, "instructions", "blocks");
  const orderPath = path.join(agentsDir, "instructions", "order.json");

  const order = readJson(agentsDir, orderPath, instructionOrderSchema);

  const onDisk = isThere(agentsDir, blocksDir)
    ? fs.readdirSync(blocksDir).filter((f) => f.endsWith(".md"))
    : [];

  // order.json must list every block exactly once (and nothing extra).
  const orderSet = new Set(order);
  if (orderSet.size !== order.length) {
    throw new Error("instructions/order.json contains duplicate entries");
  }
  for (const file of onDisk) {
    if (!orderSet.has(file)) {
      throw new Error(`instructions/order.json is missing block "${file}"`);
    }
  }
  for (const listed of order) {
    if (!onDisk.includes(listed)) {
      throw new Error(
        `instructions/order.json lists "${shortened(listed)}" but no such block file exists`,
      );
    }
  }

  const blocks = order.map((filename) =>
    readParsed(agentsDir, path.join(blocksDir, filename), (text) => {
      const { rawFrontmatter, body } = splitFrontmatter(text);
      const frontmatter = instructionBlockFrontmatterSchema.parse(
        parseFrontmatterFields(rawFrontmatter),
      );

      // title must match the block's single `##` heading. The words go to the last one of the line at once:
      // `(.+?)\s*$` looked for the end of the line behind each, in the square of the time. The `.` is for a
      // heading of spaces alone.
      const heading = body.match(/^##\s+(.*\S|.)/m);
      if (heading && heading[1] !== frontmatter.title) {
        throw new Error(`title "${frontmatter.title}" does not match its heading "${heading[1]}"`);
      }
      return { filename, frontmatter, rawFrontmatter, body };
    }),
  );

  return { blocks, order };
}

/** The skill in the folder `dirName`, but for its other files. Throws where it has not the form of the source. */
export function loadSkill(
  agentsDir: string,
  dirName: string,
): Omit<NeutralSkillFile, keyof SkillFolder> {
  const skillDir = path.join(agentsDir, "skills", dirName);
  const text = readSource(agentsDir, path.join(skillDir, "SKILL.md"));
  const policyPath = path.join(skillDir, CODEX_POLICY_FILE);
  const policyText = isThere(agentsDir, policyPath) ? readSource(agentsDir, policyPath) : null;
  try {
    const { rawFrontmatter, body } = splitFrontmatter(text);
    // Validate the whole skill (frontmatter shape + dirName equality + $ARGUMENTS rule +
    // the Codex policy that `disable-model-invocation: true` requires).
    const parsed = neutralSkillSchema.parse({
      frontmatter: parseFrontmatterFields(rawFrontmatter),
      body,
      dirName,
      ...(policyText === null ? {} : { codexPolicy: parseCodexPolicy(policyText) }),
    });
    return { dirName, frontmatter: parsed.frontmatter, rawFrontmatter, body };
  } catch (err) {
    // The parsers and the schema know only the text; name the skill it belongs to.
    throw new Error(printable(`skill "${dirName}": ${faultOf(err)}`), { cause: err });
  }
}

/** Whether `file` can go into a generated file: it is one, and no link leads out of the source to it. */
function isReadable(agentsDir: string, file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const real = fs.realpathSync(file);
  return isInProject(real, fs.realpathSync(agentsDir)) && fs.statSync(real).isFile();
}

/** Which of these paths, such as `.agents/skills/ship/notes.md`, git ignores (`ignoredByGit`). */
export type AskIgnored = (paths: string[]) => ReadonlySet<string>;

/** Where Claude Code has its copy of a skill. No other agent gets one (`skills.copyPath`). */
export const COPIED_SKILLS = ".claude/skills";

/** The other files of a skill. */
function loadSkillFolder(agentsDir: string, dirName: string, askIgnored: AskIgnored): SkillFolder {
  const dir = path.join(agentsDir, "skills", dirName);
  const shown = (rel: string) => shownPath(agentsDir, path.join(dir, rel));
  const copyOf = (rel: string) => `${COPIED_SKILLS}/${dirName}/${rel}`;
  const others = listFilesRecursive(dir)
    .filter((rel) => rel !== "SKILL.md" && rel !== CODEX_POLICY_FILE)
    .sort();
  const folder: SkillFolder = { files: [], linked: [], ignored: [], ignoredCopies: [] };
  // Most skills have none, and git is not started for them.
  if (others.length === 0) return folder;
  const all = ["SKILL.md", ...others];
  const ignored = askIgnored([...all.map(shown), ...all.map(copyOf)]);
  /** Whether git ignores this one. A rule for the whole skill, or for all of `.agents/`, says nothing of it. */
  const isIgnored = (rel: string, at: (rel: string) => string) =>
    ignored.has(at(rel)) && !ignored.has(at("SKILL.md"));
  for (const relPath of others) {
    const file = path.join(dir, relPath);
    if (isIgnored(relPath, shown)) folder.ignored.push(relPath);
    else if (!isReadable(agentsDir, file)) folder.linked.push(relPath);
    else if (isIgnored(relPath, copyOf)) folder.ignoredCopies.push(relPath);
    else folder.files.push(loadCopied(agentsDir, file, relPath));
  }
  return folder;
}

function loadSkills(
  agentsDir: string,
  inPlace: ReadonlySet<string>,
  askIgnored: AskIgnored,
): NeutralSkillFile[] {
  const skillsDir = path.join(agentsDir, "skills");
  if (!isThere(agentsDir, skillsDir)) return [];

  const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  const isSkillOrNothing = (dir: string) =>
    fs.existsSync(path.join(dir, "SKILL.md")) || !fs.existsSync(dir);
  const linked = entries.find(
    (e) => e.isSymbolicLink() && isSkillOrNothing(path.join(skillsDir, e.name)),
  );
  if (linked) {
    const shown = `.agents/skills/${linked.name}`;
    throw new Error(
      printable(`${shown} is a link, so it was not read. Put the folder itself there`),
    );
  }
  const dirs = entries
    .filter((e) => e.isDirectory() && !inPlace.has(e.name))
    .map((e) => e.name)
    .sort();

  return dirs.map((dirName) => ({
    ...loadSkill(agentsDir, dirName),
    ...loadSkillFolder(agentsDir, dirName, askIgnored),
  }));
}

/**
 * Declared plugin dependencies. ABSENT IS EMPTY, not an error: a scaffolded downstream project
 * declares none, and the catalogue that consumes this is OE-internal and payload-excluded. The
 * guard that a declaration EXISTS where one is required lives in `declared-plugins.test.ts`,
 * which is the only place that knows this repository is that case.
 */
function loadDeclaredPlugins(agentsDir: string): DeclaredPlugin[] {
  const pluginsPath = path.join(agentsDir, "plugins.json");
  if (!isThere(agentsDir, pluginsPath)) return [];
  return readJson(agentsDir, pluginsPath, declaredPluginsFileSchema);
}

function loadMcpServers(agentsDir: string): McpServerDef[] {
  const mcpPath = path.join(agentsDir, "mcp", "servers.json");
  if (!isThere(agentsDir, mcpPath)) return [];
  return readJson(agentsDir, mcpPath, mcpServersFileSchema);
}

function listFilesRecursive(root: string, rel = ""): string[] {
  const dirPath = path.join(root, rel);
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    // git's own, of a submodule or a clone in there.
    if (entry.name.toLowerCase() === ".git") continue;
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(root, childRel));
    } else {
      files.push(childRel);
    }
  }
  return files;
}

/** The agents that get the files of their folder in `.agents/targets/` as they are. */
export const PASSTHROUGH_TARGETS = ["claude", "codex", "opencode"] as const;

function loadTargetPassthrough(
  agentsDir: string,
  target: (typeof PASSTHROUGH_TARGETS)[number],
): PassthroughFile[] {
  const targetDir = path.join(agentsDir, "targets", target);
  if (!isThere(agentsDir, targetDir)) return [];
  return listFilesRecursive(targetDir)
    .sort()
    .map((relPath) => {
      // Settings with keys of the user's are parsed later, and so is the copy, which has the same limits.
      const isSettings = hasUserOwnedKeys(`.agents/targets/${target}/${relPath}`);
      return loadCopied(agentsDir, path.join(targetDir, relPath), relPath, isSettings);
    });
}

/** Why a source that is itself a link is refused, and what to do. */
export const LINKED_SOURCE = ".agents is a link. Put the folder itself there";

/**
 * Load and validate the entire neutral source at `agentsDir` (the `.agents/` root).
 * Throws on any structural or authoring-rule violation. `inPlace` has the skills in there that are not part
 * of it (`skillsInPlace` in speckit/records.ts). Without `askIgnored` no file counts as ignored.
 */
export function loadSource(
  agentsDir: string,
  inPlace: ReadonlySet<string> = new Set(),
  askIgnored: AskIgnored = () => new Set(),
): SourceModel {
  // `.agents -> .` would make every file of the project one of the source.
  if (entryAt(agentsDir)?.isSymbolicLink()) {
    throw new Error(LINKED_SOURCE);
  }
  const { blocks, order } = loadInstructionBlocks(agentsDir);
  return {
    blocks,
    order,
    skills: loadSkills(agentsDir, inPlace, askIgnored),
    mcpServers: loadMcpServers(agentsDir),
    claudePassthrough: loadTargetPassthrough(agentsDir, "claude"),
    codexPassthrough: loadTargetPassthrough(agentsDir, "codex"),
    opencodePassthrough: loadTargetPassthrough(agentsDir, "opencode"),
    declaredPlugins: loadDeclaredPlugins(agentsDir),
  };
}
