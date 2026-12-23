import * as fs from "node:fs";
import * as path from "node:path";
import { crossesLink, entryAt } from "../scaffold/writer";
import { defaultOutputRoots } from "../update/neutral-source";
import { runGit } from "../workflow/git";
import { printable } from "../workflow/printable";
import { stripNeutralKeys } from "./emitters/shared";
import { generate, linkedFilesMessage } from "./generate";
import { CODEX_EXPLICIT_ONLY_POLICY_YAML, parseFrontmatterFields } from "./source";
import type { BlockScope, McpServerDef } from "./source-schemas";
import { workflowProjectRefusal } from "./workflow-project";

export { stripNeutralKeys };

/**
 * One-time migration (spec 008, R12). Moves the hand-authored CLAUDE.md + `.claude/`
 * + `.mcp.json` into the neutral `.agents/` source, runs generate, and proves the
 * result is byte-identical to the pre-migration tree (only declared normalizations
 * allowed). Refuses to run once `.agents/` exists.
 *
 * The pure pieces (splitInstructions, augmentSkillFrontmatter) are unit-tested;
 * executeMigration does the IO + the git-based byte-identity gate.
 */

// ---------------------------------------------------------------------------
// Instruction splitting (pure, byte-identity preserving)
// ---------------------------------------------------------------------------

export interface MigrationBlock {
  filename: string;
  scope: BlockScope;
  title: string | null;
  body: string;
  speckit: boolean;
}

const SPECKIT_START = "<!-- SPECKIT START -->";

/** Char offsets of every top-level `## ` heading, ignoring fenced code blocks. */
function sectionStarts(text: string): number[] {
  const starts: number[] = [];
  let inFence = false;
  let pos = 0;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) inFence = !inFence;
    if (!inFence && line.startsWith("## ")) starts.push(pos);
    pos += line.length + (i < lines.length - 1 ? 1 : 0);
  }
  return starts;
}

function headingTitle(sectionText: string): string {
  const nl = sectionText.indexOf("\n");
  const firstLine = nl === -1 ? sectionText : sectionText.slice(0, nl);
  return firstLine.replace(/^##\s+/, "").trimEnd();
}

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section"
  );
}

/**
 * Split CLAUDE.md into ordered, scope-tagged blocks such that concatenating every
 * block body in order reproduces the original byte-for-byte. The SPECKIT marker
 * block is split out of its containing section as a distinguished `speckit` block.
 */
export function splitInstructions(
  text: string,
  classify: (title: string) => BlockScope,
): MigrationBlock[] {
  const starts = sectionStarts(text);
  const segments: { title: string | null; body: string }[] = [];

  if (starts.length === 0) {
    segments.push({ title: null, body: text });
  } else {
    const first = starts[0] ?? 0;
    if (first > 0) segments.push({ title: null, body: text.slice(0, first) });
    for (let i = 0; i < starts.length; i++) {
      const body = text.slice(starts[i] ?? 0, starts[i + 1] ?? text.length);
      segments.push({ title: headingTitle(body), body });
    }
  }

  const withSpeckit: { title: string | null; body: string; speckit: boolean }[] = [];
  for (const seg of segments) {
    const idx = seg.body.indexOf(SPECKIT_START);
    if (idx > 0) {
      withSpeckit.push({ title: seg.title, body: seg.body.slice(0, idx), speckit: false });
      withSpeckit.push({ title: null, body: seg.body.slice(idx), speckit: true });
    } else if (idx === 0) {
      withSpeckit.push({ title: seg.title, body: seg.body, speckit: true });
    } else {
      withSpeckit.push({ ...seg, speckit: false });
    }
  }

  return withSpeckit.map((seg, i) => {
    const scope: BlockScope = seg.speckit
      ? "claude"
      : seg.title === null
        ? "core"
        : classify(seg.title);
    const slug = seg.speckit ? "speckit" : seg.title === null ? "preamble" : slugify(seg.title);
    return {
      filename: `${String(i).padStart(2, "0")}-${slug}.md`,
      scope,
      title: seg.title,
      body: seg.body,
      speckit: seg.speckit,
    };
  });
}

// ---------------------------------------------------------------------------
// Skill frontmatter augmentation (pure)
// ---------------------------------------------------------------------------

/**
 * Append the neutral-only routing keys to a skill's raw frontmatter:
 * - `args: substituted` when the body uses `$ARGUMENTS`
 * - `targets: [claude]` for OE-internal skills
 * Appending (rather than reordering) keeps the Claude copy byte-identical after
 * `stripNeutralKeys` removes them again.
 */
export function augmentSkillFrontmatter(
  rawFrontmatter: string,
  body: string,
  opts: { targetsClaude: boolean },
): string {
  const additions: string[] = [];
  if (opts.targetsClaude) additions.push("targets: [claude]");
  if (body.includes("$ARGUMENTS")) additions.push("args: substituted");
  return additions.length > 0 ? `${rawFrontmatter}\n${additions.join("\n")}` : rawFrontmatter;
}

// ---------------------------------------------------------------------------
// Classification profiles + ownership
// ---------------------------------------------------------------------------

/**
 * What a migration treats as Claude-only. The default profile is neutral: every section
 * is `core` and every skill is shared. A repository with its own Claude-only sections
 * and skills passes a profile that names them.
 */
export interface MigrationProfile {
  /** Section titles whose content is Claude-specific (scope claude). */
  claudeSections: ReadonlySet<string>;
  /** Skills that migrate but stay Claude-scoped (targets: [claude]). */
  claudeSkills: ReadonlySet<string>;
}

export const NEUTRAL_MIGRATION_PROFILE: MigrationProfile = {
  claudeSections: new Set<string>(),
  claudeSkills: new Set<string>(),
};

/** OutputEase's own classification, selected with `--outputease-profile`. */
export const OUTPUTEASE_MIGRATION_PROFILE: MigrationProfile = {
  claudeSections: new Set(["Cowork Artifacts", "Agents & Skills"]),
  claudeSkills: new Set(["maintenance", "staleness-audit", "add-app", "add-package"]),
};

export function classifierFor(profile: MigrationProfile): (title: string) => BlockScope {
  return (title) => (profile.claudeSections.has(title) ? "claude" : "core");
}

/** The text of spec-kit's own list of what it installed for an agent, or null when it has none. */
export function integrationManifest(repoRoot: string, integration: string): string | null {
  const file = path.join(repoRoot, ".specify", "integrations", `${integration}.manifest.json`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : null;
}

/**
 * Skills owned by a spec-kit integration or extension manifest — passthrough,
 * kept in generated `.claude/` (R4 ownership rule). Derived, never hardcoded:
 * the manifest-tracked skills + the git-extension `speckit-git-*` commands.
 */
export function integrationOwnedSkills(repoRoot: string): Set<string> {
  const owned = new Set<string>();
  const raw = integrationManifest(repoRoot, "claude") ?? "";
  for (const match of raw.matchAll(/skills\/([a-z0-9-]+)\//g)) {
    if (match[1]) owned.add(match[1]);
  }
  const gitCmdDir = path.join(repoRoot, ".specify", "extensions", "git", "commands");
  if (fs.existsSync(gitCmdDir)) {
    for (const file of fs.readdirSync(gitCmdDir)) {
      const m = file.match(/^speckit\.git\.([a-z0-9-]+)\.md$/);
      if (m) owned.add(`speckit-git-${m[1]}`);
    }
  }
  return owned;
}

// ---------------------------------------------------------------------------
// Migration execution (IO + git-based byte-identity gate)
// ---------------------------------------------------------------------------

export interface MigrationOptions {
  repoRoot: string;
  classify?: (title: string) => BlockScope;
  /** Classification profile; neutral when omitted. `classify` overrides its section split. */
  profile?: MigrationProfile;
  dryRun?: boolean;
}

export interface MigrationRecordRow {
  file: string;
  verdict: "identical" | "justified";
  normalization?: string;
}

export interface MigrationResult {
  exitCode: 0 | 1 | 3;
  record: MigrationRecordRow[];
  unexplained: string[];
  errors: string[];
  /** The rendered migration record, also written to `MIGRATION_RECORD_FILE`. */
  recordMarkdown: string;
}

/** The migration record's name, written at the repo root. */
export const MIGRATION_RECORD_FILE = "migration-record.md";

function mcpServersFromDotMcp(text: string): McpServerDef[] {
  const parsed = JSON.parse(text) as { mcpServers?: Record<string, Record<string, unknown>> };
  const out: McpServerDef[] = [];
  for (const [name, cfg] of Object.entries(parsed.mcpServers ?? {})) {
    const transport = (cfg.type as McpServerDef["transport"]) ?? "stdio";
    const server: McpServerDef = { name, transport };
    if (typeof cfg.command === "string") server.command = cfg.command;
    if (Array.isArray(cfg.args)) server.args = cfg.args as string[];
    if (cfg.env && typeof cfg.env === "object") server.env = cfg.env as Record<string, string>;
    if (typeof cfg.url === "string") server.url = cfg.url;
    if (cfg.headers && typeof cfg.headers === "object") {
      server.headers = cfg.headers as Record<string, string>;
    }
    out.push(server);
  }
  return out;
}

/**
 * Files whose regenerated form is expected to differ from the pre-migration
 * original by a declared, benign normalization (not an unexplained diff).
 */
const DECLARED_NORMALIZATIONS: Record<string, string> = {
  ".mcp.json": "json-canonical (2-space, one array element per line)",
};

export function executeMigration(opts: MigrationOptions): MigrationResult {
  const { repoRoot } = opts;
  const profile = opts.profile ?? NEUTRAL_MIGRATION_PROFILE;
  const classify = opts.classify ?? classifierFor(profile);
  const agentsDir = path.join(repoRoot, ".agents");

  // The command asks this too, before its questions. Here it holds for any caller.
  const refusal = workflowProjectRefusal(repoRoot, "migrate");
  if (refusal !== null) {
    return { exitCode: 3, record: [], unexplained: [], errors: [refusal], recordMarkdown: "" };
  }

  if (fs.existsSync(agentsDir)) {
    return {
      exitCode: 3,
      record: [],
      unexplained: [],
      errors: [".agents/ already exists — migration has already run (refusing to overwrite)"],
      recordMarkdown: "",
    };
  }

  // Preflight, before anything changes: never overwrite or follow whatever sits at the record's
  // path. lstat, so a dangling symlink counts as present.
  const recordPath = path.join(repoRoot, MIGRATION_RECORD_FILE);
  if (fs.lstatSync(recordPath, { throwIfNoEntry: false })) {
    return {
      exitCode: 3,
      record: [],
      unexplained: [],
      errors: [
        `${MIGRATION_RECORD_FILE} already exists at the repo root; move it aside and re-run`,
      ],
      recordMarkdown: "",
    };
  }

  // A link among the files would be copied as the text it leads to, which can be a file that only the
  // user has, and the one it replaces would not be written. So none may be there.
  const refuse = (message: string): MigrationResult => ({
    exitCode: 3,
    record: [],
    unexplained: [],
    errors: [printable(message)],
    recordMarkdown: "",
  });
  const listed = runGit(repoRoot, ["ls-files", "-z", ".claude"]);
  if (listed.status !== 0) {
    const said = listed.error?.message ?? listed.stderr.trim();
    return refuse(`git could not list the project's files, so nothing was migrated: ${said}`);
  }
  const tracked = listed.stdout.split("\0").filter(Boolean);
  // What it moves, and what generate then writes.
  const places = ["CLAUDE.md", ".mcp.json", ...defaultOutputRoots(), ...tracked];
  const isSubmodule = (rel: string) => entryAt(path.join(repoRoot, rel))?.isDirectory() === true;
  const links = places.filter((rel) => crossesLink(repoRoot, rel));
  const inTheWay = [...new Set([...links, ...tracked.filter(isSubmodule)])];
  if (inTheWay.length > 0) {
    const named = inTheWay.slice(0, 3).join(", ");
    const more = inTheWay.length > 3 ? `, and ${inTheWay.length - 3} more` : "";
    return refuse(
      `cannot migrate a link, a file behind one, or a submodule: ${named}${more}. Put the file or folder itself there and re-run`,
    );
  }

  // 1. Split CLAUDE.md into blocks.
  const claudeMdPath = path.join(repoRoot, "CLAUDE.md");
  const claudeMd = fs.readFileSync(claudeMdPath, "utf-8");
  const blocks = splitInstructions(claudeMd, classify);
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

  // 2. Partition tracked .claude/ files: neutral skills vs passthrough.
  const owned = integrationOwnedSkills(repoRoot);
  for (const rel of tracked) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) continue;
    const skillMatch = rel.match(/^\.claude\/skills\/([^/]+)\/SKILL\.md$/);
    const isNeutralSkill = skillMatch && !owned.has(skillMatch[1] ?? "");
    if (isNeutralSkill && skillMatch) {
      const name = skillMatch[1] ?? "";
      const original = fs.readFileSync(abs, "utf-8");
      const fenceEnd = original.indexOf("\n---", 4);
      const rawFm = original.slice(4, fenceEnd);
      const bodyStart = original.indexOf("\n", fenceEnd + 1) + 1;
      const body = original.slice(bodyStart);
      const newFm = augmentSkillFrontmatter(rawFm, body, {
        targetsClaude: profile.claudeSkills.has(name),
      });
      const dest = path.join(agentsDir, "skills", name, "SKILL.md");
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, `---\n${newFm}\n---\n${body}`);
      // Codex reads no frontmatter switch: a skill that disables model invocation needs its
      // explicit-only policy, or the generate below rejects the neutral source.
      if (parseFrontmatterFields(rawFm)["disable-model-invocation"] === true) {
        const policy = path.join(agentsDir, "skills", name, "agents", "openai.yaml");
        fs.mkdirSync(path.dirname(policy), { recursive: true });
        fs.writeFileSync(policy, CODEX_EXPLICIT_ONLY_POLICY_YAML);
      }
    } else {
      const dest = path.join(agentsDir, "targets", "claude", rel.slice(".claude/".length));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(abs, dest);
    }
  }

  // 3. Migrate .mcp.json -> .agents/mcp/servers.json.
  const mcpPath = path.join(repoRoot, ".mcp.json");
  if (fs.existsSync(mcpPath)) {
    const servers = mcpServersFromDotMcp(fs.readFileSync(mcpPath, "utf-8"));
    fs.mkdirSync(path.join(agentsDir, "mcp"), { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "mcp", "servers.json"),
      `${JSON.stringify(servers, null, 2)}\n`,
    );
  }

  // 4. Snapshot the pre-generate content of every pre-existing file the migration
  //    touches, THEN generate. Comparing regenerated-vs-pre-migration content (not
  //    vs git HEAD) makes the gate the true byte-identity claim, immune to any
  //    unrelated uncommitted changes already in the working tree.
  const migratedFiles = ["CLAUDE.md", ".mcp.json", ...tracked];
  const preContent = new Map<string, string>();
  for (const rel of migratedFiles) {
    const abs = path.join(repoRoot, ...rel.split("/"));
    if (fs.existsSync(abs)) preContent.set(rel, fs.readFileSync(abs, "utf-8"));
  }

  const gen = generate({ agentsDir, repoRoot });
  if (gen.exitCode !== 0 || gen.linked.length > 0) {
    const errors =
      gen.linked.length > 0 ? [linkedFilesMessage(gen.linked, "agents migrate")] : gen.errors;
    const again = "The migration is not complete. Delete .agents/ before you run it again.";
    const nothing = { record: [], unexplained: [], recordMarkdown: "" };
    return { exitCode: 1, ...nothing, errors: [...errors, again] };
  }

  // 5. Byte-identity gate: every changed migrated file must be a declared normalization.
  const record: MigrationRecordRow[] = [];
  const unexplained: string[] = [];
  for (const [rel, before] of preContent) {
    const abs = path.join(repoRoot, ...rel.split("/"));
    const after = fs.existsSync(abs) ? fs.readFileSync(abs, "utf-8") : "";
    if (after === before) {
      record.push({ file: rel, verdict: "identical" });
      continue;
    }
    const norm = DECLARED_NORMALIZATIONS[rel];
    if (norm) {
      record.push({ file: rel, verdict: "justified", normalization: norm });
    } else {
      unexplained.push(rel);
      record.push({ file: rel, verdict: "justified", normalization: "UNEXPLAINED" });
    }
  }

  const recordMarkdown = renderMigrationRecord(record, unexplained);
  // "wx" (O_CREAT|O_EXCL) fails on an existing path, including a link planted after the preflight.
  fs.writeFileSync(recordPath, recordMarkdown, { flag: "wx" });

  return {
    recordMarkdown,
    exitCode: unexplained.length === 0 ? 0 : 1,
    record,
    unexplained,
    errors:
      unexplained.length === 0
        ? []
        : [`byte-identity gate failed: ${unexplained.length} unexplained diff(s)`],
  };
}

/** A markdown table cell: a pipe or a line break in a file name must not break the row. */
function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

export function renderMigrationRecord(record: MigrationRecordRow[], unexplained: string[]): string {
  const lines = [
    "# Migration Record: Neutral Agent Source",
    "",
    "One-time proof that the neutral source regenerates the pre-migration tree with",
    "only declared normalizations.",
    "",
    "## Declared normalizations",
    "",
    "- `json-canonical`: JSON reformatted to 2-space indent with one array element per line.",
    "- `arguments-frontmatter`: neutral-only `args`/`targets` keys appended to migrated skills",
    "  (stripped from the Claude copy, so `.claude/` skills stay byte-identical).",
    "",
    "## Changed pre-existing files",
    "",
    "| File | Verdict |",
    "|------|---------|",
    ...record.map(
      (r) =>
        `| ${cell(r.file)} | ${cell(r.verdict === "justified" && r.normalization !== "UNEXPLAINED" ? `justified(${r.normalization})` : r.normalization === "UNEXPLAINED" ? "**UNEXPLAINED**" : "identical")} |`,
    ),
    "",
    unexplained.length === 0
      ? "**Gate: PASS** — zero unexplained diffs."
      : `**Gate: FAIL** — ${unexplained.length} unexplained diff(s): ${unexplained.map(cell).join(", ")}`,
    "",
  ];
  return lines.join("\n");
}
