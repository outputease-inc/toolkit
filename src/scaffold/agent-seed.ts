import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Eta } from "eta";
import { generate } from "../agents/generate";
import {
  augmentSkillFrontmatter,
  integrationOwnedSkills,
  type MigrationBlock,
  splitInstructions,
} from "../agents/migrate";
import { secretScanFile } from "../agents/secret-scan";
import {
  CODEX_EXPLICIT_ONLY_POLICY_YAML,
  contentOf,
  parseFrontmatterFields,
  splitFrontmatter,
} from "../agents/source";
import {
  type BlockScope,
  type McpServerDef,
  needsCommandFile,
  neutralSkillFrontmatterSchema,
} from "../agents/source-schemas";
import { listOfferedTargets } from "../agents/target-list";
import type { FileContent } from "../agents/types";
import { loadAgentTargets } from "../data/agent-targets-loader";
import type { AgentTargetId } from "../schema/agent-targets";
import { payloadPath, SCAFFOLDING_ROOT, TEMPLATES_ROOT } from "../templates-root";
import {
  getMcpServerDefs,
  type McpRuntime,
  mcpRuntimeForPm,
  resolveAgentStack,
} from "./agent-context";
import type { RenderedFile, TemplateData } from "./renderer";

/**
 * Scaffold-time neutral-source seed (spec 008, FR-003 / R8 / R10).
 *
 * The published toolkit scaffolds Claude as a *generated peer*, not a privileged
 * static tree: `init` materializes a neutral `.agents/` seed from the scaffold
 * templates, then runs the same generation engine the monorepo dogfoods. Because
 * the scaffold Claude files are Eta-parameterized (project name, framework, pm,
 * scope, spec-kit) while the engine is static, this module does the one seam the
 * engine deliberately lacks: a *pre-interpolation pass*. It renders the two
 * scaffold Eta templates with the concrete scaffold context, splits the rendered
 * CLAUDE.md into ordered scope-tagged blocks (render-whole-then-split — the
 * conditionals are already resolved, so the split is on final text and is
 * byte-preserving), relocates the template skill set into the neutral dialect,
 * and derives the MCP server list from the resolved agent stack. The engine then
 * emits every selected agent's config — Claude included — from that one seed.
 *
 * Byte-identity for a Claude-only scaffold is guaranteed by construction:
 * `splitInstructions` ↔ the instruction emitter's `join("")` round-trips the
 * rendered CLAUDE.md; `skills-copy` reverses the neutral-key augmentation; the
 * MCP shape is the same object the legacy `.mcp.json` used. The generic `.agents/`
 * seed is persisted only when a non-Claude target is selected (a Claude-only
 * scaffold reproduces the pre-feature tree exactly, with no `.agents/`).
 *
 * The seed is materialized into a throwaway temp dir and the engine runs in
 * `dryRun` mode, so this function performs no writes to the scaffold target —
 * it returns `RenderedFile[]` that flow through the normal rollback-tracked,
 * dry-run-aware writer alongside every other scaffold file.
 */

const eta = new Eta({
  views: SCAFFOLDING_ROOT,
  autoEscape: false,
  varName: "it",
  defaultExtension: ".eta",
});

/**
 * Sections whose content is Claude-specific in the scaffolded CLAUDE.md (they land
 * in CLAUDE.md but not the shared AGENTS.md). Empty, like the neutral migration profile
 * in migrate.ts, for the generic scaffold instruction set. Everything else is `core`.
 */
const SCAFFOLD_CLAUDE_SECTIONS = new Set<string>();

function scaffoldClassify(title: string): BlockScope {
  return SCAFFOLD_CLAUDE_SECTIONS.has(title) ? "claude" : "core";
}

/**
 * Each agent on offer as a choice in init's question, in the dataset's order. The id stands beside the
 * name because `--agents` takes the id.
 */
export function listAgentTargetChoices(): { value: AgentTargetId; label: string; hint: string }[] {
  return listOfferedTargets().map(({ id, displayName }) => ({
    value: id,
    label: displayName,
    hint: id,
  }));
}

/**
 * What spec-kit calls each agent, in `specify init --integration <name>`. It refuses any other name:
 * with 0.12.3, `cursor` ends in "Unknown integration". The names are from its own list, which
 * `SPECKIT_INTEGRATIONS` in speckit/links.ts has for the pinned version, and a test holds them to it.
 */
const SPECKIT_NAMES: Readonly<Partial<Record<AgentTargetId, string>>> = {
  claude: "claude",
  codex: "codex",
  gemini: "gemini",
  opencode: "opencode",
  copilot: "copilot",
  cursor: "cursor-agent",
  // The agent of Windsurf is Devin by now, and reads `.devin/skills/`.
  windsurf: "devin",
};

/**
 * The single spec-kit integration to initialize for a selection. spec-kit installs
 * its commands for ONE integration per `specify init` ([C5] — `--integration` is not
 * repeatable), so prefer claude when present (back-compat with the pre-feature
 * scaffold) else the first spec-kit-supported selected target. Multi-harness spec-kit
 * is spec-kit's own concern (research R4, out of this feature's scope). Returns spec-kit's
 * name for it, or null when the selection has no spec-kit-supported target.
 */
export function primarySpecKitIntegration(targets: AgentTargetId[]): string | null {
  if (targets.includes("claude")) return "claude";
  return targets.map((target) => SPECKIT_NAMES[target]).find((name) => name !== undefined) ?? null;
}

export interface AgentSeedOptions {
  /** Rendered template context (drives the Eta instruction + settings templates). */
  templateData: TemplateData;
  /** Platform key + backend for MCP-server resolution (mirrors the legacy `.mcp.json`). */
  platformKey: string;
  backend?: string;
  /** Selected agent target ids (claude + any combination). */
  targets: AgentTargetId[];
  /**
   * Return the `.agents/` seed even for a Claude-only selection. Default: only when a
   * non-Claude target is selected. `outputease update` sets it for a project that already
   * keeps a neutral source, which `agents generate --targets claude` can narrow to Claude.
   */
  persistSource?: boolean;
}

export interface AgentSeedResult {
  /** Emitted agent configs + the secret scan + (when multi-agent) the persisted `.agents/` seed. */
  files: RenderedFile[];
  /** True for a Claude-only selection: `.agents/` is then omitted unless `persistSource`. */
  claudeOnly: boolean;
  /**
   * The paths the generate manifest lists as generated outputs (CLAUDE.md, AGENTS.md,
   * `.claude/settings.json`, ...): what the next `agents generate` rewrites from `.agents/`.
   */
  generatedPaths: string[];
  exitCode: number;
  errors: string[];
}

// ---------------------------------------------------------------------------
// Seed writers (byte-format canonical in agents/migrate.ts — kept in lockstep,
// guarded by the scaffold-parity byte gate)
// ---------------------------------------------------------------------------

function writeInstructionBlocks(agentsDir: string, blocks: MigrationBlock[]): void {
  const blocksDir = path.join(agentsDir, "instructions", "blocks");
  fs.mkdirSync(blocksDir, { recursive: true });
  for (const block of blocks) {
    const fm = block.speckit
      ? `scope: ${block.scope}\ntitle: ${block.title ?? "Spec-Kit Context"}\nspeckit: true`
      : `scope: ${block.scope}\ntitle: ${block.title ?? "Preamble"}`;
    fs.writeFileSync(path.join(blocksDir, block.filename), `---\n${fm}\n---\n${block.body}`);
  }
  fs.writeFileSync(
    path.join(agentsDir, "instructions", "order.json"),
    `${JSON.stringify(
      blocks.map((b) => b.filename),
      null,
      2,
    )}\n`,
  );
}

/** Recursively list POSIX-relative file paths under a directory. */
function listFiles(root: string, rel = ""): string[] {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(root, childRel));
    else out.push(childRel);
  }
  return out;
}

function copyDir(sourceDir: string, destDir: string, skip?: (rel: string) => boolean): void {
  if (!fs.existsSync(sourceDir)) return;
  for (const rel of listFiles(sourceDir)) {
    if (skip?.(rel)) continue;
    const src = path.join(sourceDir, ...rel.split("/"));
    const dest = path.join(destDir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

/** A payload skill as `.agents/skills/<name>/` holds it. */
export interface NeutralSkill {
  /** The text of `SKILL.md`: the payload's, with the neutral routing keys added. */
  text: string;
  /**
   * The text of `agents/openai.yaml`, or null for a skill a model may invoke. Codex reads no
   * frontmatter switch, so a skill that disables model invocation needs its explicit-only policy.
   */
  codexPolicy: string | null;
}

/**
 * The neutral form of a payload `SKILL.md`. An app scaffold seeds `.agents/` with it, and a
 * workflow project (`workflow/render.ts`) receives it as plain files, so both get the same text.
 */
export function neutralSkill(payloadText: string): NeutralSkill {
  const { rawFrontmatter, body } = splitFrontmatter(payloadText);
  // Template skills exclude OE-internal ones, so none are Claude-scoped here.
  const augmented = augmentSkillFrontmatter(rawFrontmatter, body, { targetsClaude: false });
  const explicitOnly = parseFrontmatterFields(rawFrontmatter)["disable-model-invocation"] === true;
  return {
    text: `---\n${augmented}\n---\n${body}`,
    codexPolicy: explicitOnly ? CODEX_EXPLICIT_ONLY_POLICY_YAML : null,
  };
}

/** How the user starts a shipped skill in the agents of a project. */
export interface SkillStart {
  /** What they type, in Markdown, or null where none of the agents has a command for the skill. */
  typed: string | null;
  /** The agents without a command for it, by name. There the user asks the agent to follow `file`. */
  asked: string[];
  file: string;
}

/**
 * How the user starts a shipped skill in these agents. Claude Code has the command `/<name>` for each skill,
 * and another agent for one with a command file. In Codex it is `$<name>`, for any.
 */
export function skillStart(name: string, targets: readonly AgentTargetId[]): SkillStart {
  const payload = fs.readFileSync(payloadPath(`.claude/skills/${name}/SKILL.md`), "utf-8");
  const { rawFrontmatter } = splitFrontmatter(neutralSkill(payload).text);
  const hasFile = needsCommandFile(
    neutralSkillFrontmatterSchema.parse(parseFrontmatterFields(rawFrontmatter)),
  );
  const others = loadAgentTargets().filter(({ id }) => targets.includes(id) && id !== "codex");
  const asked = others.filter(
    ({ skills }) => skills.copyPath === null && !(hasFile && skills.wrapper !== null),
  );
  const forms = [
    ...(others.length > asked.length ? [`\`/${name}\``] : []),
    ...(targets.includes("codex") ? [`\`$${name}\``] : []),
  ];
  return {
    typed: forms.length > 1 ? `${forms[0]} (in Codex, ${forms[1]})` : (forms[0] ?? null),
    asked: asked.map(({ displayName }) => displayName),
    file: `.agents/skills/${name}/SKILL.md`,
  };
}

/**
 * Partition the scaffold `.claude/` template tree into the neutral source: each
 * non-owned `skills/<name>/SKILL.md` becomes a neutral skill (plus its explicit-only
 * `agents/openai.yaml` when it sets `disable-model-invocation: true`); every other file
 * (owned skills, extra skill assets, hooks, agents, docs, local hookify rules)
 * passes through verbatim under `targets/claude/`. `settings.json` is skipped —
 * the caller supplies the Eta-rendered variant.
 */
function partitionClaudeTemplateTree(
  agentsDir: string,
  templatesRoot: string = TEMPLATES_ROOT,
  specKit = true,
): void {
  const claudeTemplateDir = payloadPath(".claude", templatesRoot);
  const owned = integrationOwnedSkills(templatesRoot);
  for (const rel of listFiles(claudeTemplateDir)) {
    if (rel === "settings.json") continue; // Eta-rendered separately.
    // Design §5.8: `speckit-archive` is OE-authored so it survives the payload gate,
    // but it references `.specify/` and `archive/specs/` (SKILL.md:14) and would
    // dangle on the `--no-speckit` path. Emit spec-kit-shaped skills only when the
    // project actually gets spec-kit.
    if (!specKit && rel.startsWith("skills/speckit-")) continue;
    const skillMatch = rel.match(/^skills\/([^/]+)\/SKILL\.md$/);
    const name = skillMatch?.[1] ?? "";
    const isNeutralSkill = skillMatch && !owned.has(name);
    const src = path.join(claudeTemplateDir, rel);
    if (isNeutralSkill) {
      const { text, codexPolicy } = neutralSkill(fs.readFileSync(src, "utf-8"));
      const skillDir = path.join(agentsDir, "skills", name);
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), text);
      if (codexPolicy !== null) {
        // `loadSource` rejects a seed whose explicit-only skill has no policy.
        fs.mkdirSync(path.join(skillDir, "agents"), { recursive: true });
        fs.writeFileSync(path.join(skillDir, "agents", "openai.yaml"), codexPolicy);
      }
    } else {
      const dest = path.join(agentsDir, "targets", "claude", ...rel.split("/"));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    }
  }
}

function copyCodexTargetTemplates(
  agentsDir: string,
  templatesRoot: string = TEMPLATES_ROOT,
  specKit = true,
): void {
  const sourceDir = payloadPath(".codex", templatesRoot);
  if (!fs.existsSync(sourceDir)) return;
  copyDir(
    sourceDir,
    path.join(agentsDir, "targets", "codex"),
    (rel) => !specKit && rel.startsWith("skills/speckit-"),
  );
}

/** The payload's OpenCode tree (the guard plugin) becomes the OpenCode passthrough source. */
function copyOpencodeTargetTemplates(
  agentsDir: string,
  templatesRoot: string = TEMPLATES_ROOT,
): void {
  const sourceDir = payloadPath(".opencode", templatesRoot);
  if (!fs.existsSync(sourceDir)) return;
  copyDir(sourceDir, path.join(agentsDir, "targets", "opencode"));
}

/**
 * Materialize the toolkit-owned neutral source (neutral skills + Claude passthrough
 * tree) into `agentsDir`, derived from the payload's Claude tree (`payloadPath(".claude",
 * templatesRoot)`), its Codex tree and its OpenCode tree. The scaffold fold
 * (`buildAgentFiles`) calls it; `outputease update` reaches it only through
 * `renderScaffoldAgentFiles`, which renders the whole scaffold the same way. Never writes
 * `instructions/` (project-owned) or `mcp/` (stack-derived / user-owned). `settings.json`
 * is Eta-parameterized + user-tunable, so it is gated: `includeSettings: true` (with
 * `templateData`) renders it; `false` leaves it out.
 */
export function materializeToolkitSource(
  agentsDir: string,
  opts: {
    includeSettings: boolean;
    templateData?: TemplateData;
    templatesRoot?: string;
    /** Emit `speckit-*` skills? Defaults true; `buildAgentFiles` passes the scaffold's `specKit`. */
    specKit?: boolean;
  },
): void {
  const templatesRoot = opts.templatesRoot ?? TEMPLATES_ROOT;
  const specKit = opts.specKit ?? true;
  partitionClaudeTemplateTree(agentsDir, templatesRoot, specKit);
  copyCodexTargetTemplates(agentsDir, templatesRoot, specKit);
  copyOpencodeTargetTemplates(agentsDir, templatesRoot);
  if (opts.includeSettings) {
    if (!opts.templateData) {
      throw new Error("materializeToolkitSource: includeSettings requires templateData");
    }
    const settings = eta.render("claude/.claude/settings.json.eta", opts.templateData);
    const dest = path.join(agentsDir, "targets", "claude", "settings.json");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, settings);
  }
}

/** Derive the neutral MCP server list from the resolved agent stack (order-preserving). */
function mcpServersFromStack(
  platformKey: string,
  runtime: McpRuntime,
  backend?: string,
): McpServerDef[] {
  return getMcpServerDefs(resolveAgentStack(platformKey, backend), runtime);
}

const renderedFile = (relativePath: string, content: FileContent): RenderedFile =>
  typeof content === "string"
    ? { relativePath, content }
    : { relativePath, content: content.toString("base64"), encoding: "base64" };

/**
 * Materialize the neutral `.agents/` seed for the scaffold context and generate
 * every selected target's config. Returns `RenderedFile[]` (no writes to the
 * scaffold target). A Claude-only selection returns the emitted Claude files and the
 * secret scan (no `.agents/`); any non-Claude target additionally returns the `.agents/`
 * seed so the scaffolded project has a working generate/check loop.
 */
export function buildAgentFiles(opts: AgentSeedOptions): AgentSeedResult {
  const claudeOnly = opts.targets.length === 1 && opts.targets[0] === "claude";
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oe-agent-seed-"));
  const agentsDir = path.join(tmpRoot, ".agents");

  try {
    // 1. Instructions: render the scaffold CLAUDE.md Eta, split the concrete text.
    const claudeMd = eta.render("claude/CLAUDE.md.eta", opts.templateData);
    writeInstructionBlocks(agentsDir, splitInstructions(claudeMd, scaffoldClassify));

    // 2. Skills + Claude passthrough tree (verbatim) + settings.json from its Eta.
    materializeToolkitSource(agentsDir, {
      includeSettings: true,
      templateData: opts.templateData,
      specKit: opts.templateData.specKit,
    });

    // 3. MCP servers from the resolved agent stack.
    const servers = mcpServersFromStack(
      opts.platformKey,
      mcpRuntimeForPm(opts.templateData.pm.name),
      opts.backend,
    );
    if (servers.length > 0) {
      const mcpDir = path.join(agentsDir, "mcp");
      fs.mkdirSync(mcpDir, { recursive: true });
      fs.writeFileSync(path.join(mcpDir, "servers.json"), `${JSON.stringify(servers, null, 2)}\n`);
    }

    // 4. Generate every selected target's config from the one seed (in-memory).
    const result = generate({ agentsDir, repoRoot: tmpRoot, targets: opts.targets, dryRun: true });

    const files = result.emitted.map((f) => renderedFile(f.path, f.content));
    // Every agent has the skills, and they all start the one script.
    files.push(secretScanFile());

    if (opts.persistSource ?? !claudeOnly) {
      // Persist the neutral source + generate-owned meta so the scaffolded project
      // has a working `agents generate`/`agents check` loop.
      for (const rel of listFiles(agentsDir)) {
        const bytes = fs.readFileSync(path.join(agentsDir, rel));
        files.push(renderedFile(`.agents/${rel}`, contentOf(bytes)));
      }
      for (const m of result.meta) {
        files.push({ relativePath: m.path, content: m.content });
      }
      if (result.manifest) {
        files.push({
          relativePath: ".agents/generated.manifest.json",
          content: `${JSON.stringify(result.manifest, null, 2)}\n`,
        });
      }
    }

    return {
      files,
      claudeOnly,
      generatedPaths: result.manifest?.files.map((f) => f.path) ?? [],
      exitCode: result.exitCode,
      errors: result.errors,
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}
