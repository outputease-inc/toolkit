import type { AgentTarget } from "../schema/agent-targets";
import { printable } from "../workflow/printable";
import { variableNotes } from "./emitters/mcp-variables";
import { serversForTarget } from "./emitters/shared";
import {
  CLAUDE_GUARD_HOOK_FILES,
  CODEX_GUARD_HOOK_FILES,
  OPENCODE_GUARD_PLUGIN,
} from "./guard-files";
import type { NeutralSkillFile, SourceModel } from "./source";
import { type FidelityReport, type FidelityRow, needsCommandFile } from "./source-schemas";
import {
  CODEX_WORKFLOW_GUIDE_REQUIRED_FRAGMENTS,
  isCodexRequiredWorkflow,
} from "./workflow-contract";

/**
 * Fidelity classification (spec 008, R13, data-model §6). For every target,
 * classifies each neutral skill plus one instructions row, one mcp row and one
 * guards row; for the claude target it also lists the integration-owned
 * passthrough skills, and target passthrough trees are reported on their owning
 * targets as well.
 * Claude also gets the Claude-scoped asset classes, and a source with subagents gives every target a
 * row that says whether it has them. Deterministic (rows sorted) so the emitted report is byte-stable.
 *
 * Completeness invariant (FR-011/SC-004): every NeutralSkill × every target
 * appears exactly once. Externally installed assets never appear (FR-013) —
 * only the neutral source and the migrated target passthrough trees are
 * considered.
 */

/** Claude-only passthrough asset classes reported once each under the claude target. */
export const ASSET_CLASSES = ["docs", "hooks", "plugin-install-scripts", "settings"] as const;

/** Row id for the US7 path-scoped-rules divergence; also gates the report's note. */
const PATH_SCOPED_RULES_ITEM = "path-scoped-rules";

function instructionsRow(target: AgentTarget): FidelityRow {
  if (target.id === "claude") {
    return {
      item: "instructions",
      tier: "clean",
      reason: "CLAUDE.md (core + claude blocks, minus any carrying paths:)",
    };
  }
  const support = target.instructions.agentsMdSupport;
  if (support === "native") {
    return { item: "instructions", tier: "clean", reason: "reads AGENTS.md natively" };
  }
  if (support === "bridge") {
    return {
      item: "instructions",
      tier: "clean",
      reason: `bridged via ${target.instructions.bridge?.file ?? "settings"}`,
    };
  }
  return {
    item: "instructions",
    tier: "unplaceable",
    reason: "no AGENTS.md support and no bridge",
  };
}

/** From the docs of Antigravity, read on 2026-12-24. Gemini CLI takes such a server. */
const NO_SSE = "Antigravity does not support the sse transport";

function mcpRow(target: AgentTarget, source: SourceModel): FidelityRow {
  if (target.mcp.emit) {
    const { emit, alsoEmit } = target.mcp;
    const emits = `emits ${emit.path}${alsoEmit ? ` and ${alsoEmit.path}` : ""}`;
    const notes = serversForTarget({ source, target }).flatMap((server) => {
      const noSse = target.id === "gemini" && server.transport === "sse" ? [NO_SSE] : [];
      const variables = variableNotes(server, target.id).map(({ text }) => text);
      return [...noSse, ...variables].map((text) => `server ${server.name}: ${text}`);
    });
    if (notes.length === 0) return { item: "mcp", tier: "clean", reason: emits };
    return { item: "mcp", tier: "degraded", reason: [emits, ...notes].map(printable).join("; ") };
  }
  if (target.mcp.userGlobal) {
    return {
      item: "mcp",
      tier: "degraded",
      reason: `user-global only (${target.mcp.userGlobal.path}); apply required`,
    };
  }
  return { item: "mcp", tier: "unplaceable", reason: target.notes ?? "no MCP config target" };
}

/** Codex loads project hooks and subagents only once the repo's `.codex` layer is trusted. */
const CODEX_TRUST = "after the repo's .codex layer is trusted";

/**
 * Whether the secret and generated-file guards reach this target: the hook files in the
 * claude or codex passthrough's `hooks/`, or the OpenCode guard plugin.
 */
function guardsRow(target: AgentTarget, source: SourceModel): FidelityRow {
  const item = "guards";
  if (target.id === "claude" || target.id === "codex") {
    const [files, guards] =
      target.id === "claude"
        ? [source.claudePassthrough, CLAUDE_GUARD_HOOK_FILES]
        : [source.codexPassthrough, CODEX_GUARD_HOOK_FILES];
    const dir = `.${target.id}/hooks`;
    const present = new Set(files.map((file) => file.relPath));
    const missing = guards.filter((name) => !present.has(`hooks/${name}`));
    if (missing.length === guards.length) {
      return { item, tier: "unplaceable", reason: `no guard hook in ${dir}` };
    }
    const caveat = target.id === "codex" ? `; runs ${CODEX_TRUST}` : "";
    if (missing.length > 0) {
      return {
        item,
        tier: "degraded",
        reason: `missing: ${missing.join(", ")} from ${dir}${caveat}`,
      };
    }
    return { item, tier: "clean", reason: `${guards.join(", ")} in ${dir}${caveat}` };
  }
  if (target.id === "opencode") {
    const plugin = `.opencode/${OPENCODE_GUARD_PLUGIN}`;
    return source.opencodePassthrough.some((file) => file.relPath === OPENCODE_GUARD_PLUGIN)
      ? { item, tier: "clean", reason: `guard plugin ${plugin}` }
      : { item, tier: "unplaceable", reason: `no guard plugin ${plugin}` };
  }
  return { item, tier: "unplaceable", reason: "no guard copy for this target" };
}

/** The names of the subagents in a passthrough's `agents/` folder. */
const subagentsIn = (files: SourceModel["claudePassthrough"], extension: string): string[] =>
  files
    .flatMap(({ relPath }) => {
      const [folder, name = "", ...deeper] = relPath.split("/");
      return folder === "agents" && deeper.length === 0 && name.endsWith(extension)
        ? [name.slice(0, -extension.length)]
        : [];
    })
    .sort();

/**
 * The subagents that this target has. Claude Code and Codex have a format of their own each, which
 * nothing translates, so one written for Claude Code alone is missing from Codex, and every other agent
 * has none. A source without any gives no row.
 */
function subagentsRow(target: AgentTarget, source: SourceModel): FidelityRow[] {
  const item = "subagents";
  const forClaude = subagentsIn(source.claudePassthrough, ".md");
  const forCodex = subagentsIn(source.codexPassthrough, ".toml");
  if (forClaude.length === 0 && forCodex.length === 0) return [];
  if (target.id === "claude") {
    return forClaude.length === 0
      ? [{ item, tier: "unplaceable", reason: "no subagent in .claude/agents" }]
      : [{ item, tier: "clean", reason: `${forClaude.join(", ")} in .claude/agents` }];
  }
  if (target.id !== "codex") {
    return [{ item, tier: "unplaceable", reason: "no subagents for this target" }];
  }
  if (forCodex.length === 0) {
    return [{ item, tier: "unplaceable", reason: "no subagent in .codex/agents" }];
  }
  const missing = forClaude.filter((name) => !forCodex.includes(name));
  const caveat = `; loaded ${CODEX_TRUST}`;
  return missing.length === 0
    ? [{ item, tier: "clean", reason: `${forCodex.join(", ")} in .codex/agents${caveat}` }]
    : [
        {
          item,
          tier: "degraded",
          reason: `missing: ${missing.join(", ")} from .codex/agents${caveat}`,
        },
      ];
}

/**
 * A skill whose `targets:` leaves this target out. Claude enforces the scope by not
 * copying it and OpenCode by the `permission.skill` deny its opencode.json carries; a
 * target that reads `.agents/skills` in place still sees it.
 */
function scopedAwayRow(item: string, scopedTo: string[], target: AgentTarget): FidelityRow {
  const scope = `scoped to ${scopedTo.join(", ")}`;
  if (target.id === "opencode") {
    return { item, tier: "skipped", reason: `${scope}; denied in opencode.json permission.skill` };
  }
  if (target.skills.readsAgentsSkillsDir) {
    return {
      item,
      tier: "visible-not-enforced",
      reason: `${scope}; ${target.displayName} reads .agents/skills in place and has no project-level skill switch`,
    };
  }
  if (target.skills.copyPath) {
    return { item, tier: "skipped", reason: `${scope}; not copied to ${target.skills.copyPath}` };
  }
  return { item, tier: "skipped", reason: scope };
}

/** Whether the Codex guide says how to run a skill, which it then names by path or in code marks. */
function hasCodexWorkflowGuide(files: SourceModel["codexPassthrough"], skillName: string): boolean {
  const guide = files.find((file) => file.relPath === "README.md")?.content.toString();
  if (guide === undefined) return false;
  const isNamed = [`/${skillName}/`, `\`${skillName}\``].some((name) => guide.includes(name));
  return (
    isNamed && CODEX_WORKFLOW_GUIDE_REQUIRED_FRAGMENTS.every((fragment) => guide.includes(fragment))
  );
}

function hasCodexSkillAdapter(files: SourceModel["codexPassthrough"], skillName: string): boolean {
  return files.some((file) => file.relPath === `skills/${skillName}/SKILL.md`);
}

function skillRow(skill: NeutralSkillFile, target: AgentTarget, source: SourceModel): FidelityRow {
  const scopedTo = skill.frontmatter.targets;
  if (scopedTo && !scopedTo.includes(target.id)) {
    return scopedAwayRow(skill.dirName, scopedTo, target);
  }
  const row = placedRow(skill, target, source);
  const isForUserAlone = skill.frontmatter["disable-model-invocation"] === true;
  if (!isForUserAlone || target.capabilities.modelInvocationControl) return row;
  // The agent finds the skill in `.agents/skills` and has no switch that would keep its model from it.
  return {
    ...row,
    tier: row.tier === "clean" ? "visible-not-enforced" : row.tier,
    reason: `${row.reason}; nothing keeps the model from starting it`,
  };
}

/** Where a target has a skill that is meant for it, and what is lost on the way there. */
function placedRow(skill: NeutralSkillFile, target: AgentTarget, source: SourceModel): FidelityRow {
  const item = skill.dirName;
  if (target.id === "claude") {
    return { item, tier: "clean", reason: "copied to .claude/skills (all keys honored)" };
  }
  if (target.id === "codex" && isCodexRequiredWorkflow(skill.dirName)) {
    if (hasCodexSkillAdapter(source.codexPassthrough, skill.dirName)) {
      return {
        item,
        tier: "target-native",
        reason: "Codex target owns a native adapter for this workflow",
      };
    }
  }
  if (skill.frontmatter.args === "substituted") {
    if (target.id === "codex" && isCodexRequiredWorkflow(skill.dirName)) {
      if (hasCodexWorkflowGuide(source.codexPassthrough, skill.dirName)) {
        return {
          item,
          tier: "target-native",
          reason: "Codex workflow guide adapts substituted arguments to trailing text",
        };
      }
    }
    if (target.skills.wrapper) {
      return { item, tier: "clean", reason: `arg wrapper in ${target.skills.wrapper.dir}` };
    }
    return {
      item,
      tier: "degraded",
      reason: "args arrive as trailing free text (no substitution)",
    };
  }
  if (target.skills.wrapper && needsCommandFile(skill.frontmatter)) {
    const only = target.capabilities.modelInvocationControl ? "; only the user may start it" : "";
    return { item, tier: "clean", reason: `command file in ${target.skills.wrapper.dir}${only}` };
  }
  return { item, tier: "clean", reason: "read in place from .agents/skills" };
}

function passthroughSkillNames(files: SourceModel["claudePassthrough"]): string[] {
  const names = new Set<string>();
  for (const file of files) {
    const match = file.relPath.match(/^skills\/([^/]+)\/SKILL\.md$/);
    if (match?.[1]) names.add(match[1]);
  }
  return [...names].sort();
}

export function classifyFidelity(source: SourceModel, targets: AgentTarget[]): FidelityReport {
  const perTarget: Record<string, FidelityRow[]> = {};
  const neutralSkillNames = new Set(source.skills.map((skill) => skill.dirName));
  for (const target of targets) {
    const rows: FidelityRow[] = [
      instructionsRow(target),
      mcpRow(target, source),
      guardsRow(target, source),
      ...subagentsRow(target, source),
    ];
    for (const skill of source.skills) rows.push(skillRow(skill, target, source));
    if (target.id === "claude") {
      for (const name of passthroughSkillNames(source.claudePassthrough)) {
        rows.push({
          item: name,
          tier: "integration-owned",
          reason: "owned by a spec-kit integration/extension manifest",
        });
      }
      for (const cls of ASSET_CLASSES) {
        rows.push({ item: cls, tier: "claude-scoped", reason: "Claude-only passthrough asset" });
      }
      const scoped = source.blocks.filter((b) => b.frontmatter.paths !== undefined);
      if (scoped.length > 0) {
        rows.push({
          item: PATH_SCOPED_RULES_ITEM,
          tier: "claude-scoped",
          reason: `${scoped.length} path-scoped block(s) deferred to .claude/rules/; inline elsewhere`,
        });
      }
    }
    if (target.id === "codex") {
      for (const name of passthroughSkillNames(source.codexPassthrough)) {
        if (neutralSkillNames.has(name)) continue;
        rows.push({
          item: name,
          tier: isCodexRequiredWorkflow(name) ? "target-native" : "integration-owned",
          reason: isCodexRequiredWorkflow(name)
            ? "Codex target owns a native adapter for this workflow"
            : "Codex target owns this passthrough skill",
        });
      }
    }
    if (target.id === "opencode") {
      for (const name of passthroughSkillNames(source.opencodePassthrough)) {
        if (neutralSkillNames.has(name)) continue;
        rows.push({
          item: name,
          tier: "target-native",
          reason: "OpenCode target owns this passthrough skill",
        });
      }
    }
    rows.sort((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0));
    perTarget[target.id] = rows;
  }
  return { perTarget };
}

/** Human-readable FIDELITY.md (committed alongside fidelity-report.json). */
export function renderFidelityMd(report: FidelityReport, targets: AgentTarget[]): string {
  const lines: string[] = [
    "# Fidelity Report",
    "",
    "Per-target translation fidelity of the neutral source.",
    "Tiers: clean, target-native, degraded, skipped, visible-not-enforced, claude-scoped, integration-owned, unplaceable.",
    "",
  ];
  for (const target of targets) {
    const rows = report.perTarget[target.id] ?? [];
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.tier, (counts.get(row.tier) ?? 0) + 1);
    const summary = [...counts.entries()]
      .sort()
      .map(([tier, n]) => `${tier} ${n}`)
      .join(", ");
    lines.push(
      `## ${target.displayName} (${target.id})`,
      "",
      summary,
      "",
      "| Item | Tier | Reason |",
      "|------|------|--------|",
    );
    // A name of the project's can have the mark that ends a cell.
    const cell = (text: string) => text.replaceAll("|", "\\|");
    for (const row of rows) lines.push(`| ${cell(row.item)} | ${row.tier} | ${cell(row.reason)} |`);
    lines.push("");
  }
  // FR-023 (spec 010 US7): the one per-target asymmetry that is deliberate, not
  // a translation gap to be closed. Emitted only when the source actually has a
  // path-scoped block, so it never claims a mechanism a project does not use.
  const hasScopedRules = Object.values(report.perTarget).some((rows) =>
    rows.some((row) => row.item === PATH_SCOPED_RULES_ITEM),
  );
  if (hasScopedRules) {
    lines.push(
      "## Deliberate divergences",
      "",
      "**Path-scoped instruction blocks are a Claude-only mechanism.** A block carrying",
      "`paths:` is emitted to `.claude/rules/<block>.md`, which Claude Code loads only when",
      "working with a matching file. Codex, Gemini and OpenCode read `AGENTS.md` and have no",
      "equivalent deferral, so the same block stays inline there. Removing it would delete",
      "the material rather than defer it. `CLAUDE.md` is therefore no longer a superset of",
      "`AGENTS.md`. This is a design decision, not a gap to close.",
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}
