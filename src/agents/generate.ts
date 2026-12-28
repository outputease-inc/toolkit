import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseToml } from "smol-toml";
import pkg from "../../package.json" with { type: "json" };
import { validateCrossField } from "../audit/validate-agent-targets";
import { loadAgentTargets } from "../data/agent-targets-loader";
import { makeExecutable } from "../executable";
import { MOST_BYTES, NotPlainFileError, readPlainFile } from "../plain-file";
import { crossesLink, entryAt, isInProject } from "../scaffold/writer";
import type {
  AgentPhase,
  AgentTarget,
  AgentTargetId,
  EmitterFamily,
} from "../schema/agent-targets";
import { skillsInPlace } from "../speckit/records";
import { baselineHash, sha256 } from "../update/baseline";
import {
  comparableContent,
  hasUserOwnedKeys,
  type OwnedKeys,
  ownedKeysBeside,
  withLocalOwnedKeys,
} from "../update/user-owned";
import { asLines, printable } from "../workflow/printable";
import { getEmitter } from "./emitters";
import { copiedSkills, ownOfClaude } from "./emitters/skills-copy";
import { classifyFidelity, renderFidelityMd } from "./fidelity";
import { ignoredByGit, indexOf, isInRepository } from "./git-ignored";
import { LargeManifestError, refuseLargeManifest } from "./manifest-size";
import { type GeneratedRecord, isAsWritten, manifestKeeping, readGeneratedRecord } from "./record";
import { inlineTokens, lostVariables, type ServerNote } from "./server-notes";
import {
  type AskIgnored,
  COPIED_SKILLS,
  loadSource,
  type SkillFolder,
  type SourceModel,
} from "./source";
import {
  type GeneratedManifest,
  type ManifestFile,
  type ManifestSource,
  manifestTargetsSchema,
} from "./source-schemas";
import {
  type EmittedFile,
  type EmitterContext,
  EmitterNotImplementedError,
  type FileContent,
} from "./types";

/**
 * Generate orchestrator (spec 008, contracts/cli-agents.md).
 *
 * Offline, deterministic, idempotent: same inputs -> byte-identical outputs
 * (POSIX paths, LF endings). Validates the mapping table (schema + cross-field)
 * and the neutral source BEFORE writing anything — invalid input writes zero
 * files. Emissions are collected fully in memory then written, so a validation
 * or unimplemented-family error leaves the tree untouched.
 *
 * Nothing is written through a link (`crossesLink`). A cloned repository can bring
 * both the text, in `.agents/`, and the link that says where it goes.
 *
 * A generated file is replaced, also one that was edited by hand, which is how a merge conflict in one is
 * cleared. The manifest has the hash of what was last written (`record.ts`), so such an edit is known and
 * the result names it (`replaced`), with the place in `.agents/` where it belongs. A file stays when the
 * caller says so (`keep`), or when its agent is added and what stands there is not what the toolkit last
 * wrote for it, if it ever did: then it is the user's own (`notOurs`).
 *
 * A plugin that the user installed for the project stays in `.claude/settings.json`, unless the
 * source states the plugins itself (`ownedKeysBeside`). The manifest has the hash of the file
 * without it, which is the text that was generated.
 */

export type GenerateExitCode = 0 | 1 | 2 | 4;

export interface GenerateOptions {
  /**
   * Path to the `.agents/` neutral source root. For a dry run it can be a copy outside of `repoRoot`, as
   * `update` has one of the source as it will be. The manifest is read there too.
   */
  agentsDir: string;
  /** Repo root where generated artifacts are written. */
  repoRoot: string;
  /** Explicit target ids (honored exactly, overriding the phase filter). */
  targets?: AgentTargetId[];
  /** Which delivery phases are enabled when `targets` is unset (default: dogfood). */
  phases?: AgentPhase[];
  /** Print the would-write list, write nothing. */
  dryRun?: boolean;
  /** Paths of files to leave as they are. */
  keep?: ReadonlySet<string>;
  /** The source is only being made, from files that are in `.claude/`. An error says it of them. */
  isMigration?: boolean;
  /** Injectable mapping table (default: bundled dataset via loader). */
  targetsData?: AgentTarget[];
}

/** Generate-owned meta output (fidelity report + human-readable summary). */
export interface MetaFile {
  path: string;
  content: string;
}

/** A file to write. */
type Artifact = Pick<EmittedFile, "path" | "content" | "isExecutable">;

/** A generated file, and where in `.agents/` a change to it belongs. */
export interface GeneratedFile {
  path: string;
  source: string;
}

/**
 * The files that had another text than the toolkit last wrote there. One that is only behind its source is
 * in no list, but for `kept`.
 */
interface Edits {
  /** Left as they are, because of `GenerateOptions.keep`. One with the right text already is left out. */
  kept: GeneratedFile[];
  /** Written over. */
  replaced: GeneratedFile[];
  /** Left as they are, because they are the user's own, from before their agent was here or since it left. */
  notOurs: GeneratedFile[];
}

/**
 * `emitted` and `meta` have every file, those that were not written too. A dry run says what a real one would.
 * After a failure only `errors` has something, and `replaced` when files were written before it.
 */
export interface GenerateResult extends Edits {
  exitCode: GenerateExitCode;
  emitted: EmittedFile[];
  /**
   * The files of a skill that Claude Code gets no copy of, by path in the project, each list as in
   * `SkillFolder`. One that it has from `.agents/targets/claude/` is in none.
   */
  notCopied: Omit<SkillFolder, "files">;
  /**
   * Why git could not say which files of a skill it ignores, in its own words, so that Claude Code gets a
   * copy of those too. Null where it could, where no agent gets a copy, and outside of a repository.
   */
  gitFault: string | null;
  /** What an agent does not get of a server, although its file is written. */
  lost: ServerNote[];
  /** `inlineTokens`. */
  tokens: string[];
  /** Generate-owned meta files (fidelity report + FIDELITY.md). */
  meta: MetaFile[];
  manifest: GeneratedManifest | null;
  /**
   * The files that were not written because their path is a link or goes through one. One whose text is the
   * right one already is left out.
   */
  linked: string[];
  errors: string[];
}

/** Where `generate` keeps its record of what it wrote. */
export const MANIFEST_PATH = ".agents/generated.manifest.json";
/** What `generate` writes into the folder of its source. The last one is for Antigravity, which reads it there. */
const OUTPUT_FILES = new Set([
  "generated.manifest.json",
  "fidelity-report.json",
  "FIDELITY.md",
  "mcp_config.json",
]);

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/**
 * Every family an enabled target references, plus the implicit copy/passthrough
 * triggers. The copy/passthrough emitters are only invoked when they have
 * something to emit (skills present / passthrough tree non-empty), so a target
 * that consumes them contributes nothing when the source is empty.
 */
function familiesFor(target: AgentTarget, source: SourceModel): Set<EmitterFamily> {
  const families = new Set<EmitterFamily>();
  if (target.instructions.addendum) families.add(target.instructions.addendum.emitter);
  if (target.instructions.bridge) families.add(target.instructions.bridge.emitter);
  if (target.mcp.emit) families.add(target.mcp.emit.family);
  if (target.mcp.alsoEmit) families.add(target.mcp.alsoEmit.family);
  if (target.skills.wrapper && source.skills.length > 0) families.add(target.skills.wrapper.family);
  if (target.skills.copyPath !== null && source.skills.length > 0) families.add("skills-copy");
  if (target.id === "claude" && source.claudePassthrough.length > 0)
    families.add("claude-passthrough");
  if (target.id === "claude" && source.blocks.some((b) => b.frontmatter.paths !== undefined))
    families.add("claude-rules");
  if (target.id === "codex" && source.codexPassthrough.length > 0)
    families.add("codex-passthrough");
  if (target.id === "opencode" && source.opencodePassthrough.length > 0)
    families.add("opencode-passthrough");
  return families;
}

/** Whether the agent reads AGENTS.md, by itself or through a bridge. */
const readsAgentsMd = ({ instructions }: AgentTarget): boolean =>
  instructions.agentsMdSupport === "native" || instructions.agentsMdSupport === "bridge";

/** Run every applicable emitter; collect their files. May throw EmitterNotImplementedError. */
function dispatch(
  enabled: AgentTarget[],
  allTargets: AgentTarget[],
  source: SourceModel,
): EmittedFile[] {
  const out: EmittedFile[] = [];
  const baseCtx = { allTargets, enabledTargets: enabled, source };

  // Global AGENTS.md — emitted once if any enabled target reads it (native/bridge).
  const agentsMdReader = enabled.find(readsAgentsMd);
  if (agentsMdReader) {
    const ctx: EmitterContext = { ...baseCtx, target: agentsMdReader };
    out.push(...getEmitter("instructions-agentsmd")(ctx));
  }

  for (const target of enabled) {
    const ctx: EmitterContext = { ...baseCtx, target };
    for (const family of familiesFor(target, source)) {
      out.push(...getEmitter(family)(ctx));
    }
  }
  return out;
}

const isSame = (one: FileContent, other: FileContent): boolean =>
  Buffer.from(one).equals(Buffer.from(other));

/** Dedupe identical same-path outputs (gemini/opencode double-family). Conflicting content throws. */
function dedupeByPath(files: EmittedFile[]): EmittedFile[] {
  const byPath = new Map<string, EmittedFile>();
  for (const file of files) {
    const existing = byPath.get(file.path);
    if (existing === undefined) {
      byPath.set(file.path, file);
    } else if (!isSame(existing.content, file.content)) {
      // Two MCP families on one path are targets sharing a config file (claude and copilot share
      // .mcp.json), which differ only when a server's `targets` list names one of them.
      const mcpPair = existing.family.startsWith("mcp-") && file.family.startsWith("mcp-");
      const hint = mcpPair
        ? `; a server in .agents/mcp/servers.json whose "targets" list names only one of them gives the shared file two contents, so list both targets on that server or neither`
        : "";
      throw new Error(
        `emit conflict: "${file.path}" produced with differing content for ${existing.target} (${existing.family}) and ${file.target} (${file.family})${hint}`,
      );
    }
  }
  return [...byPath.values()];
}

/** The file at `abs`, or where a link there leads. Undefined for a folder, a device, or a link to nothing. */
function fileAt(abs: string): fs.Stats | undefined {
  try {
    const found = fs.statSync(abs);
    return found.isFile() ? found : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Hash every neutral-source file: all `.agents/**` except `OUTPUT_FILES`, the skills `inPlace`,
 * which spec-kit changes and nothing is generated from, and what no commit brings to anybody else:
 * git's own files and those that it ignores. The manifest is committed, and would have the names of
 * what only this user has. Where it ignores all of them, that says nothing of one file, and all are there.
 */
function computeSourceHashes(
  agentsDir: string,
  inPlace: ReadonlySet<string>,
  askIgnored: AskIgnored,
): { sources: ManifestSource[]; areAllIgnored: boolean } {
  const found: { path: string; abs: string; isLink: boolean }[] = [];
  const realSource = fs.realpathSync(agentsDir);
  const skillsDir = path.join(agentsDir, "skills");
  /**
   * A link that leads out of the source, or to nothing, stands for itself: what is there is not read. One to
   * a folder of the source stands for that place, because in the copy that `update` generates from it has
   * another text (`linkInCopy`).
   */
  const contentAt = (abs: string, isLink: boolean): FileContent => {
    if (isLink) {
      const real = fs.existsSync(abs) ? fs.realpathSync(abs) : undefined;
      if (real === undefined || !isInProject(real, realSource)) return fs.readlinkSync(abs);
      if (!fileAt(real)) return toPosix(path.relative(realSource, real));
    }
    return fs.readFileSync(abs);
  };
  const walk = (abs: string): void => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childAbs = path.join(abs, entry.name);
      if (abs === skillsDir && inPlace.has(entry.name)) continue;
      if (entry.name.toLowerCase() === ".git") continue;
      if (entry.isDirectory()) {
        walk(childAbs);
      } else {
        const isTopLevelOutput =
          path.dirname(childAbs) === agentsDir && OUTPUT_FILES.has(entry.name);
        if (isTopLevelOutput) continue;
        found.push({
          path: toPosix(path.relative(path.dirname(agentsDir), childAbs)),
          abs: childAbs,
          isLink: entry.isSymbolicLink(),
        });
      }
    }
  };
  walk(agentsDir);
  const ignored = askIgnored(found.map((file) => file.path));
  const areAllIgnored = found.every((file) => ignored.has(file.path));
  const sources = found
    .filter((file) => areAllIgnored || !ignored.has(file.path))
    .map((file) => ({ path: file.path, sha256: sha256(contentAt(file.abs, file.isLink)) }))
    .sort((a, b) => a.path.localeCompare(b.path));
  return { sources, areAllIgnored };
}

/** The text of the file at `MANIFEST_PATH`. */
export function manifestText(manifest: GeneratedManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function buildManifest(
  targets: AgentTargetId[],
  emitted: EmittedFile[],
  meta: MetaFile[],
  sources: { path: string; sha256: string }[],
): GeneratedManifest {
  const owned = ownedKeysBeside(emitted);
  const emitterFiles: ManifestFile[] = emitted.map((f) => ({
    path: f.path,
    sha256: sha256(f.content),
    ...(hasUserOwnedKeys(f.path, owned)
      ? { baseline: baselineHash(f.path, f.content, owned) }
      : {}),
    target: f.target,
    source: f.source,
    family: f.family,
  }));
  const metaFiles: ManifestFile[] = meta.map((m) => ({
    path: m.path,
    sha256: sha256(m.content),
    target: "shared" as const,
    source: "<generated>",
    family: "fidelity" as const,
  }));
  const files = [...emitterFiles, ...metaFiles].sort((a, b) => a.path.localeCompare(b.path));
  return { toolkitVersion: pkg.version, targets: [...targets].sort(), files, sources };
}

/** The files that a run wrote or found right already, or on a dry run would write. */
export function writtenFiles(result: GenerateResult): EmittedFile[] {
  const left = [...result.kept, ...result.notOurs].map((file) => file.path);
  const unwritten = new Set([...result.linked, ...left]);
  return result.emitted.filter((file) => !unwritten.has(file.path));
}

/** What a command says of `GenerateResult.linked`. The repository chooses the names. */
export function linkedFilesMessage(paths: readonly string[], command: string): string {
  const named = paths.slice(0, 3);
  const more = paths.length > named.length ? `, and ${paths.length - named.length} more` : "";
  return printable(
    `Not written: ${paths.length} file(s) whose path is a link or goes through one, which ${command} never writes through: ${named.join(", ")}${more}. To have them written, put a file or folder of the project's own where the link is.`,
  );
}

/** The files with where each is generated from, below one another. For `asLines`. */
function withSources(files: readonly GeneratedFile[]): string[] {
  const width = Math.max(...files.map((file) => file.path.length));
  return files.map((file) => `  ${file.path.padEnd(width)}   from ${file.source}`);
}

/** What a command says of the edited files that it kept, once it is done. */
export function keptFilesMessage(files: readonly GeneratedFile[]): string {
  return asLines([
    "Edited by hand, but generated. Make the change in .agents/, then run `outputease agents generate`. Generate replaces hand edits, so move them first. Until then `outputease agents check` reports them:",
    ...withSources(files),
  ]);
}

/** What a command says of `GenerateResult.replaced`. */
export function replacedFilesMessage(files: readonly GeneratedFile[], dryRun: boolean): string {
  return asLines([
    `${dryRun ? "Would replace" : "Replaced"} ${files.length} file(s) that were edited by hand. Make such a change in .agents/ instead:`,
    ...withSources(files),
  ]);
}

/** What a command says of `GenerateResult.notOurs`. */
export function ownFilesMessage(files: readonly GeneratedFile[], dryRun: boolean): string {
  return asLines([
    `${dryRun ? "Would leave" : "Left"} ${files.length} file(s) alone that the toolkit has no record of writing. Move one away to have it generated:`,
    ...withSources(files),
  ]);
}

/**
 * The families that copy the files of `.agents/`. A video can be among them. Its source has no limit, so neither
 * has the copy.
 */
const COPY_FAMILIES: ReadonlySet<EmitterFamily> = new Set([
  "skills-copy",
  "claude-passthrough",
  "codex-passthrough",
  "opencode-passthrough",
]);

/** The copies that an update looks into. These have a limit, as every file has that is no copy. */
const READ_COPIES: ReadonlySet<string> = new Set([".claude/settings.json", ".codex/hooks.json"]);

/** What becomes of the files that are not as the record has them. One behind a link is `linked` alone. */
function findEdits(
  emitted: readonly EmittedFile[],
  repoRoot: string,
  record: GeneratedRecord | null,
  targetsData: readonly AgentTarget[],
  keep: ReadonlySet<string>,
): Edits {
  const owned = ownedKeysBeside(emitted);
  const hadAgentsMd = targetsData.some((t) => record?.targets.has(t.id) && readsAgentsMd(t));
  /** Whether no agent of the last run has this file. */
  const isForNewAgent = ({ target }: EmittedFile): boolean =>
    target === "shared" ? !hadAgentsMd : !record?.targets.has(target);

  const edits: Edits = { kept: [], replaced: [], notOurs: [] };
  for (const file of emitted) {
    const abs = path.join(repoRoot, ...file.path.split("/"));
    if (crossesLink(repoRoot, file.path) || !fileAt(abs)) continue;
    const isOnlyCopied = COPY_FAMILIES.has(file.family) && !READ_COPIES.has(file.path);
    const most = isOnlyCopied ? Number.POSITIVE_INFINITY : MOST_BYTES;
    const local = readPlainFile(abs, most);
    const compared = (data: string | Buffer) => comparableContent(file.path, data, owned);
    if (compared(local).equals(compared(file.content))) continue;
    const recorded = record?.files.get(file.path);
    const last = recorded ?? record?.leftOut.get(file.path);
    const named = { path: file.path, source: file.source };
    if (keep.has(file.path)) edits.kept.push(named);
    else if (last && isAsWritten(file.path, local, last, owned)) continue;
    else if (record && !recorded && (record.notOurs.has(file.path) || isForNewAgent(file))) {
      edits.notOurs.push(named);
    } else edits.replaced.push(named);
  }
  return edits;
}

/** Whether the file at `abs` has this in it. Its size is asked first, since a link can lead to a device. */
function hasContent(abs: string, content: FileContent): boolean {
  const bytes = Buffer.from(content);
  return fileAt(abs)?.size === bytes.length && fs.readFileSync(abs).equals(bytes);
}

/** What to write at `abs`: what was generated, with the user's own keys of the file there. */
function contentFor(file: Artifact, abs: string, owned: OwnedKeys): FileContent {
  if (!hasUserOwnedKeys(file.path, owned) || !fileAt(abs)) return file.content;
  return withLocalOwnedKeys(file.path, file.content, fs.readFileSync(abs), owned);
}

/**
 * The real path that the file `abs` would have once it is there, found as the system does it: `..` goes up
 * from where a link leads. Empty where the links lead to no file, or up again from a folder that is not there
 * yet, also one that this run makes.
 */
function realPathOf(abs: string): string {
  let at = path.parse(abs).root;
  const rest = abs.slice(at.length).split(path.sep);
  let links = 0;
  try {
    for (let part = rest.shift(); part !== undefined; part = rest.shift()) {
      const isLast = rest.length === 0;
      if (part === "" || part === "." || part === "..") {
        if (isLast) return "";
        if (part === "..") at = path.dirname(at);
        continue;
      }
      const next = path.join(at, part);
      const entry = entryAt(next);
      if (entry?.isSymbolicLink()) {
        links++;
        if (links > 40) return "";
        const to = fs.readlinkSync(next);
        const { root } = path.parse(to);
        if (root !== "") at = root;
        rest.unshift(...to.slice(root.length).replaceAll("/", path.sep).split(path.sep));
        continue;
      }
      if (entry ? !isLast && !entry.isDirectory() : rest.includes("..")) return "";
      at = next;
    }
  } catch {
    // A folder that this user cannot open, or a name that is too long.
    return "";
  }
  return at;
}

/** Writes the files, but for those that `GenerateResult.linked` is about. Returns their paths. */
function writeArtifacts(files: Artifact[], repoRoot: string, dryRun: boolean): string[] {
  const realRoot = fs.realpathSync(repoRoot);
  const owned = ownedKeysBeside(files);
  const behindLinks: Artifact[] = [];
  /** What this run writes, by the real path. */
  const contents = new Map<string, FileContent>();
  for (const file of files) {
    // Before mkdir, which follows a linked parent.
    if (crossesLink(repoRoot, file.path)) {
      behindLinks.push(file);
      continue;
    }
    const abs = path.join(realRoot, ...file.path.split("/"));
    const content = contentFor(file, abs, owned);
    contents.set(abs, content);
    if (dryRun) continue;
    if (!hasContent(abs, content)) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    // Up to toolkit 0.6 a copy never got this. `check` does not ask for it, or it would fail in the
    // projects that have such a copy.
    if (file.isExecutable) makeExecutable(abs);
  }
  // Only now, since a link can lead to one of the others: `CLAUDE.md -> AGENTS.md`.
  const isRight = ({ path: rel, content }: Artifact): boolean => {
    const abs = path.join(repoRoot, ...rel.split("/"));
    const isThere = fileAt(abs) !== undefined;
    const real = isThere ? fs.realpathSync(abs) : dryRun ? realPathOf(abs) : "";
    const written = contents.get(real);
    return written === undefined ? isThere && hasContent(abs, content) : isSame(written, content);
  };
  return behindLinks.filter((file) => !isRight(file)).map((file) => file.path);
}

/**
 * The delivery phases generated when no target list is given: `agents generate` on a first
 * run, and `agents migrate`, which takes no `--targets`.
 */
export const DEFAULT_GENERATE_PHASES: readonly AgentPhase[] = ["dogfood"];

function failed(exitCode: GenerateExitCode, errors: string[]): GenerateResult {
  const nothing = { emitted: [], meta: [], linked: [], kept: [], replaced: [], notOurs: [] };
  const notCopied = { linked: [], ignored: [], ignoredCopies: [] };
  const notes = { notCopied, gitFault: null, lost: [], tokens: [] };
  return { exitCode, ...nothing, ...notes, manifest: null, errors };
}

function notCopiedFor(targets: AgentTarget[], source: SourceModel): GenerateResult["notCopied"] {
  const skills = targets.flatMap((target) => copiedSkills(target, source));
  const own = ownOfClaude(source);
  const all = (which: keyof GenerateResult["notCopied"]) =>
    skills.flatMap(({ dirName, [which]: files }) =>
      files
        .filter((rel) => !own.has(`${COPIED_SKILLS}/${dirName}/${rel}`))
        .map((rel) => `.agents/skills/${dirName}/${rel}`),
    );
  return { linked: all("linked"), ignored: all("ignored"), ignoredCopies: all("ignoredCopies") };
}

export function generate(opts: GenerateOptions): GenerateResult {
  const { agentsDir, repoRoot, dryRun = false } = opts;

  if (!fs.existsSync(agentsDir)) {
    return failed(2, [
      `neutral source not found at ${agentsDir}. Run "outputease agents migrate" first`,
    ]);
  }

  // Mapping table: schema (loader throws) + cross-field.
  let targetsData: AgentTarget[];
  try {
    targetsData = opts.targetsData ?? loadAgentTargets();
  } catch (err) {
    return failed(1, [`mapping table invalid: ${msg(err)}`]);
  }
  const crossFieldErrors = validateCrossField(targetsData).filter((i) => i.severity === "error");
  if (crossFieldErrors.length > 0) {
    return failed(
      1,
      crossFieldErrors.map((i) => `[${i.rule}] ${i.tool}: ${i.details}`),
    );
  }

  // Neutral source. The project has spec-kit's record, and a copy of `.agents/` elsewhere does not.
  const inPlace = skillsInPlace(repoRoot);
  let source: SourceModel;
  const faults: string[] = [];
  const index = indexOf(repoRoot);
  try {
    source = loadSource(agentsDir, inPlace, (paths) =>
      ignoredByGit(repoRoot, paths, (said) => faults.push(said), index),
    );
  } catch (err) {
    return failed(1, [`neutral source invalid: ${msg(err)}`]);
  }

  const enabledPhases = opts.phases ?? DEFAULT_GENERATE_PHASES;
  const enabled = opts.targets
    ? targetsData.filter((t) => opts.targets?.includes(t.id))
    : targetsData.filter((t) => enabledPhases.includes(t.phase));

  // Emit (may hit an unimplemented family or a real conflict → exit 4, nothing written).
  let deduped: EmittedFile[];
  try {
    deduped = dedupeByPath(dispatch(enabled, targetsData, source));
  } catch (err) {
    const hint =
      err instanceof EmitterNotImplementedError
        ? ` (re-run generate once implemented; idempotent so safe)`
        : "";
    return failed(4, [`emit error: ${msg(err)}${hint}`]);
  }

  const budgetError = codexDocBudgetError(deduped);
  if (budgetError) return failed(4, [budgetError]);

  // Fidelity report (generate-owned meta, written into .agents/ + listed in the manifest).
  const fidelity = classifyFidelity(source, enabled);
  const meta: MetaFile[] = [
    { path: ".agents/fidelity-report.json", content: `${JSON.stringify(fidelity, null, 2)}\n` },
    { path: ".agents/FIDELITY.md", content: renderFidelityMd(fidelity, enabled) },
  ];

  /** Not among `faults`, which are for a message about the copies of a skill. */
  let sourceFault: string | undefined;
  const noteFault = (said: string) => {
    sourceFault = said;
  };
  const { sources, areAllIgnored } = computeSourceHashes(agentsDir, inPlace, (paths) =>
    ignoredByGit(repoRoot, paths, noteFault, index),
  );
  const built = buildManifest(
    enabled.map((t) => t.id),
    deduped,
    meta,
    sources,
  );

  /** What the files of `replaced` had in them. */
  const edited = new Map<GeneratedFile, Buffer>();
  const absOf = (file: GeneratedFile) => path.join(repoRoot, ...file.path.split("/"));
  try {
    const record = readGeneratedRecord(agentsDir);
    const edits = findEdits(deduped, repoRoot, record, targetsData, opts.keep ?? new Set());
    for (const file of edits.replaced) edited.set(file, fs.readFileSync(absOf(file)));
    const kept = new Set([...edits.kept, ...edits.notOurs].map((file) => file.path));
    const files = [...deduped.filter((file) => !kept.has(file.path)), ...meta];
    /** The manifest once the files in `linked` were not written. */
    const recordOf = (linked: readonly string[]) => {
      const manifest = manifestKeeping(built, record, { kept, linked: new Set(linked) });
      const content = manifestText(manifest);
      const canIgnore = isInRepository(repoRoot) && !areAllIgnored;
      const { isMigration } = opts;
      refuseLargeManifest(manifest, content, { canIgnore, gitFault: sourceFault, isMigration });
      return { manifest, content };
    };
    // One that is too large has to stop the run before there is anything written.
    if (!dryRun) recordOf(writeArtifacts(files, repoRoot, true));
    const linked = writeArtifacts(files, repoRoot, dryRun);
    // Last, as the record of what was written.
    const { manifest, content } = recordOf(linked);
    linked.push(...writeArtifacts([{ path: MANIFEST_PATH, content }], repoRoot, dryRun));
    const notCopied = notCopiedFor(enabled, source);
    const hasCopies = enabled.some((target) => target.skills.copyPath !== null);
    return {
      ...{ exitCode: 0, emitted: deduped, meta, manifest, linked },
      ...edits,
      notCopied,
      gitFault: (hasCopies ? faults[0] : undefined) ?? null,
      lost: enabled.flatMap((target) => (target.mcp.emit ? lostVariables({ source, target }) : [])),
      tokens: inlineTokens(source.mcpServers),
      errors: [],
    };
  } catch (err) {
    // The next run finds the generated text in these, and has no edit left to name.
    const replaced = [...edited].filter(([file, was]) => !hasContent(absOf(file), was));
    const isRefusal = err instanceof NotPlainFileError || err instanceof LargeManifestError;
    const result = failed(4, [isRefusal ? msg(err) : `write error: ${msg(err)}`]);
    return { ...result, replaced: replaced.map(([file]) => file) };
  }
}

/**
 * Codex silently truncates AGENTS.md at `project_doc_max_bytes`. The emitted cap is
 * derived from the AGENTS.md it bounds, so a mismatch means the pair drifted apart:
 * fail before writing rather than ship a file Codex would cut. UTF-8 byte counts.
 */
export function codexDocBudgetError(emitted: Artifact[]): string | null {
  const agents = emitted.find((f) => f.path === "AGENTS.md");
  const config = emitted.find((f) => f.path === ".codex/config.toml");
  if (!agents || !config) return null;
  const cap = (parseToml(config.content.toString()) as { project_doc_max_bytes?: number })
    .project_doc_max_bytes;
  if (typeof cap !== "number") return null;
  const bytes = Buffer.byteLength(agents.content);
  return bytes > cap
    ? `AGENTS.md is ${bytes} bytes but .codex/config.toml project_doc_max_bytes is ${cap}; Codex would drop the tail`
    : null;
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The target set a prior generate produced, read from the manifest's recorded `targets`.
 * Lets `agents generate`/`check` default to *this project's* scaffolded set rather than the
 * phase default — a subset-scaffolded consumer project (e.g. claude+codex+opencode, no gemini)
 * must not regenerate/expect the un-selected targets. The file entries cannot stand in for the
 * recorded set: a target whose outputs are all shared or deduped into another target's (copilot's
 * `.mcp.json` under claude's) owns no entry. A manifest written before `targets` existed falls
 * back to its entries' distinct non-`shared` targets. Returns null when no manifest exists
 * (first generate / migrate) or it names no target, so the caller falls back to the phase
 * default.
 */
export function readManifestTargets(agentsDir: string): AgentTargetId[] | null {
  const manifestPath = path.join(agentsDir, "generated.manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  let parsed: { targets?: unknown; files?: { target?: string }[] };
  try {
    parsed = JSON.parse(readPlainFile(manifestPath).toString("utf-8"));
  } catch (err) {
    if (err instanceof NotPlainFileError) throw err;
    // A manifest that exists but does not parse (a merge conflict, a truncated write) must not
    // fall back to the phase default: that default still includes targets this project has
    // deliberately left (gemini since 2026-09-11), and regenerating would resurrect them.
    throw new Error(
      `${manifestPath} exists but does not parse (${err instanceof Error ? err.message : String(err)}). ` +
        "Resolve the conflict in the manifest first, or pass --targets explicitly.",
    );
  }

  if (parsed.targets !== undefined) {
    const recorded = manifestTargetsSchema.safeParse(parsed.targets);
    if (!recorded.success) {
      // Same reasoning as a parse failure: guessing would regenerate the wrong set.
      throw new Error(
        `${manifestPath} has a malformed "targets" list (${recorded.error.issues[0]?.message ?? "invalid"}). ` +
          "Fix it, or pass --targets explicitly.",
      );
    }
    return recorded.data.length > 0 ? recorded.data : null;
  }

  const set = new Set<string>();
  for (const file of parsed.files ?? []) {
    if (file.target && file.target !== "shared") set.add(file.target);
  }
  return set.size > 0 ? ([...set] as AgentTargetId[]) : null;
}

/** What a command says where the manifest names no agent. `then` is what to do after that. */
export const noTargetsMessage = (command: string, then = ""): string =>
  `This project's ${MANIFEST_PATH} names no agent targets, so ${command} cannot tell which agents it targets. Run \`outputease agents generate --targets <ids>\` (for example \`--targets claude codex\`)${then}.`;

/**
 * The agents of the last run, for a command that was given none, or undefined before the first run. Throws
 * where the manifest names none: the default set would bring agents that this project does not have.
 */
export function recordedTargets(agentsDir: string, command: string): AgentTargetId[] | undefined {
  const targets = readManifestTargets(agentsDir) ?? undefined;
  if (!targets && fs.existsSync(path.join(agentsDir, "generated.manifest.json"))) {
    throw new Error(noTargetsMessage(command));
  }
  return targets;
}

/**
 * The generated files of a project that were edited by hand, or the errors with which its source cannot be
 * generated from. Throws where `readManifestTargets` does.
 */
export function editedGeneratedFiles(
  repoRoot: string,
): Pick<GenerateResult, "replaced" | "errors"> {
  const agentsDir = path.join(repoRoot, ".agents");
  const targets = readManifestTargets(agentsDir);
  if (!targets) return { replaced: [], errors: [] };
  const { replaced, errors } = generate({ agentsDir, repoRoot, targets, dryRun: true });
  return { replaced, errors };
}
