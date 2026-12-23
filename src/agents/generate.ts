import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseToml } from "smol-toml";
import pkg from "../../package.json" with { type: "json" };
import { validateCrossField } from "../audit/validate-agent-targets";
import { loadAgentTargets } from "../data/agent-targets-loader";
import type {
  AgentPhase,
  AgentTarget,
  AgentTargetId,
  EmitterFamily,
} from "../schema/agent-targets";
import { getEmitter } from "./emitters";
import { classifyFidelity, renderFidelityMd } from "./fidelity";
import { loadSource, type SourceModel } from "./source";
import { type GeneratedManifest, type ManifestFile, manifestTargetsSchema } from "./source-schemas";
import { type EmittedFile, type EmitterContext, EmitterNotImplementedError } from "./types";

/**
 * Generate orchestrator (spec 008, contracts/cli-agents.md).
 *
 * Offline, deterministic, idempotent: same inputs -> byte-identical outputs
 * (POSIX paths, LF endings). Validates the mapping table (schema + cross-field)
 * and the neutral source BEFORE writing anything — invalid input writes zero
 * files. Emissions are collected fully in memory then written, so a validation
 * or unimplemented-family error leaves the tree untouched.
 */

export type GenerateExitCode = 0 | 1 | 2 | 4;

export interface GenerateOptions {
  /** Path to the `.agents/` neutral source root. */
  agentsDir: string;
  /** Repo root where generated artifacts are written. */
  repoRoot: string;
  /** Explicit target ids (honored exactly, overriding the phase filter). */
  targets?: AgentTargetId[];
  /** Which delivery phases are enabled when `targets` is unset (default: dogfood). */
  phases?: AgentPhase[];
  /** Print the would-write list, write nothing. */
  dryRun?: boolean;
  /** Injectable mapping table (default: bundled dataset via loader). */
  targetsData?: AgentTarget[];
}

/** Generate-owned meta output (fidelity report + human-readable summary). */
export interface MetaFile {
  path: string;
  content: string;
}

export interface GenerateResult {
  exitCode: GenerateExitCode;
  emitted: EmittedFile[];
  /** Generate-owned meta files (fidelity report + FIDELITY.md). */
  meta: MetaFile[];
  manifest: GeneratedManifest | null;
  errors: string[];
}

const OUTPUT_FILES = new Set(["generated.manifest.json", "fidelity-report.json", "FIDELITY.md"]);

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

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

/** Run every applicable emitter; collect their files. May throw EmitterNotImplementedError. */
function dispatch(
  enabled: AgentTarget[],
  allTargets: AgentTarget[],
  source: SourceModel,
): EmittedFile[] {
  const out: EmittedFile[] = [];
  const baseCtx = { allTargets, enabledTargets: enabled, source };

  // Global AGENTS.md — emitted once if any enabled target reads it (native/bridge).
  const agentsMdReader = enabled.find(
    (t) =>
      t.instructions.agentsMdSupport === "native" || t.instructions.agentsMdSupport === "bridge",
  );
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

/** Dedupe identical same-path outputs (gemini/opencode double-family). Conflicting content throws. */
function dedupeByPath(files: EmittedFile[]): EmittedFile[] {
  const byPath = new Map<string, EmittedFile>();
  for (const file of files) {
    const existing = byPath.get(file.path);
    if (existing === undefined) {
      byPath.set(file.path, file);
    } else if (existing.content !== file.content) {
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

/** Hash every neutral-source file (all `.agents/**` except the 3 generate-owned outputs). */
function computeSourceHashes(
  agentsDir: string,
  repoRoot: string,
): { path: string; sha256: string }[] {
  const results: { path: string; sha256: string }[] = [];
  const walk = (abs: string): void => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childAbs = path.join(abs, entry.name);
      if (entry.isDirectory()) {
        walk(childAbs);
      } else {
        const isTopLevelOutput =
          path.dirname(childAbs) === agentsDir && OUTPUT_FILES.has(entry.name);
        if (isTopLevelOutput) continue;
        results.push({
          path: toPosix(path.relative(repoRoot, childAbs)),
          sha256: sha256(fs.readFileSync(childAbs, "utf-8")),
        });
      }
    }
  };
  walk(agentsDir);
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

function buildManifest(
  targets: AgentTargetId[],
  emitted: EmittedFile[],
  meta: MetaFile[],
  sources: { path: string; sha256: string }[],
): GeneratedManifest {
  const emitterFiles: ManifestFile[] = emitted.map((f) => ({
    path: f.path,
    sha256: sha256(f.content),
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

function writeArtifacts(
  emitted: EmittedFile[],
  meta: MetaFile[],
  manifest: GeneratedManifest,
  repoRoot: string,
  agentsDir: string,
): void {
  for (const file of [...emitted, ...meta]) {
    const abs = path.join(repoRoot, ...file.path.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, file.content);
  }
  fs.writeFileSync(
    path.join(agentsDir, "generated.manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

/**
 * The delivery phases generated when no target list is given: `agents generate` on a first
 * run, and `agents migrate`, which takes no `--targets`.
 */
export const DEFAULT_GENERATE_PHASES: readonly AgentPhase[] = ["dogfood"];

export function generate(opts: GenerateOptions): GenerateResult {
  const { agentsDir, repoRoot } = opts;

  if (!fs.existsSync(agentsDir)) {
    return {
      exitCode: 2,
      emitted: [],
      meta: [],
      manifest: null,
      errors: [`neutral source not found at ${agentsDir} — run "outputease agents migrate" first`],
    };
  }

  // Mapping table: schema (loader throws) + cross-field.
  let targetsData: AgentTarget[];
  try {
    targetsData = opts.targetsData ?? loadAgentTargets();
  } catch (err) {
    return {
      exitCode: 1,
      emitted: [],
      meta: [],
      manifest: null,
      errors: [`mapping table invalid: ${msg(err)}`],
    };
  }
  const crossFieldErrors = validateCrossField(targetsData).filter((i) => i.severity === "error");
  if (crossFieldErrors.length > 0) {
    return {
      exitCode: 1,
      emitted: [],
      meta: [],
      manifest: null,
      errors: crossFieldErrors.map((i) => `[${i.rule}] ${i.tool}: ${i.details}`),
    };
  }

  // Neutral source.
  let source: SourceModel;
  try {
    source = loadSource(agentsDir);
  } catch (err) {
    return {
      exitCode: 1,
      emitted: [],
      meta: [],
      manifest: null,
      errors: [`neutral source invalid: ${msg(err)}`],
    };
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
    return {
      exitCode: 4,
      emitted: [],
      meta: [],
      manifest: null,
      errors: [`emit error: ${msg(err)}${hint}`],
    };
  }

  const budgetError = codexDocBudgetError(deduped);
  if (budgetError) {
    return { exitCode: 4, emitted: [], meta: [], manifest: null, errors: [budgetError] };
  }

  // Fidelity report (generate-owned meta, written into .agents/ + listed in the manifest).
  const fidelity = classifyFidelity(source, enabled);
  const meta: MetaFile[] = [
    { path: ".agents/fidelity-report.json", content: `${JSON.stringify(fidelity, null, 2)}\n` },
    { path: ".agents/FIDELITY.md", content: renderFidelityMd(fidelity, enabled) },
  ];

  const manifest = buildManifest(
    enabled.map((t) => t.id),
    deduped,
    meta,
    computeSourceHashes(agentsDir, repoRoot),
  );

  if (!opts.dryRun) {
    try {
      writeArtifacts(deduped, meta, manifest, repoRoot, agentsDir);
    } catch (err) {
      return {
        exitCode: 4,
        emitted: deduped,
        meta,
        manifest,
        errors: [`write error: ${msg(err)}`],
      };
    }
  }

  return { exitCode: 0, emitted: deduped, meta, manifest, errors: [] };
}

/**
 * Codex silently truncates AGENTS.md at `project_doc_max_bytes`. The emitted cap is
 * derived from the AGENTS.md it bounds, so a mismatch means the pair drifted apart:
 * fail before writing rather than ship a file Codex would cut. UTF-8 byte counts.
 */
export function codexDocBudgetError(
  emitted: Pick<EmittedFile, "path" | "content">[],
): string | null {
  const agents = emitted.find((f) => f.path === "AGENTS.md");
  const config = emitted.find((f) => f.path === ".codex/config.toml");
  if (!agents || !config) return null;
  const cap = (parseToml(config.content) as { project_doc_max_bytes?: number })
    .project_doc_max_bytes;
  if (typeof cap !== "number") return null;
  const bytes = Buffer.byteLength(agents.content, "utf-8");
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
    parsed = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  } catch (err) {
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
