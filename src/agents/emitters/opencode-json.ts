import type { EmittedFile, Emitter } from "../types";
import { toOpencodeMcp } from "./mcp-shapes";
import { BLOCKS_SOURCE, jsonFile, MCP_SOURCE, serversForTarget } from "./shared";

/**
 * OpenCode `opencode.json` emitter (spec 008, R3/R5). Single owner of the whole
 * file: both `instructions-opencode-json` (addendum) and `mcp-opencode-json`
 * families resolve to the same builder, so generate dedupes the identical output.
 * Instructions come from AGENTS.md natively (opencode reads it), so `instructions`
 * only references opencode-scoped blocks when any exist — and because the
 * opencode config schema defines `instructions` as "additional instruction FILES
 * or patterns", each scoped block is emitted to `.opencode/instructions/<block>.md`
 * and the array carries those paths (never raw block bodies).
 */

const OPENCODE_PATH = "opencode.json";
const INSTRUCTIONS_DIR = ".opencode/instructions";

/**
 * OpenCode asks before a push, a pull request and its merge (the V1 `permission.bash`
 * object form), matching the Claude Code `ask` rules and Codex's push-consent.rules.
 * Claude Code takes `timeout`, `sudo`, `env` and a variable away before it compares a
 * command. OpenCode does not, so it has patterns for them. One for any variable
 * (`*=* git push *`) is left out: it also matches a long script that only names a push.
 * A ` *` at the end matches nothing too. `__tests__/push-ask-rules.test.ts` says what
 * they catch, and what they do not.
 */
export const OPENCODE_SHELL_ASK = {
  "git push": "ask",
  "git push *": "ask",
  "gh pr create": "ask",
  "gh pr create *": "ask",
  "gh pr merge": "ask",
  "gh pr merge *": "ask",
  "git -* push *": "ask",
  "gh pr new *": "ask",
  "gh -* pr create *": "ask",
  "gh -* pr new *": "ask",
  "gh pr -* create *": "ask",
  "gh pr -* new *": "ask",
  "gh -* pr merge *": "ask",
  "gh pr -* merge *": "ask",
  "timeout * git push *": "ask",
  "timeout * gh pr create *": "ask",
  "timeout * gh pr merge *": "ask",
  "sudo git push *": "ask",
  "sudo gh pr create *": "ask",
  "sudo gh pr merge *": "ask",
  "sudo * git push *": "ask",
  "sudo * gh pr create *": "ask",
  "sudo * gh pr merge *": "ask",
  "env * git push *": "ask",
  "env * gh pr create *": "ask",
  "env * gh pr merge *": "ask",
  "GIT_*=* git push *": "ask",
  "GH_*=* gh pr create *": "ask",
  "GH_*=* gh pr merge *": "ask",
} as const;

function buildOpencodeJson(ctx: Parameters<Emitter>[0]): EmittedFile[] {
  const opencodeBlocks = ctx.source.blocks.filter((b) => b.frontmatter.scope === "opencode");
  const files: EmittedFile[] = opencodeBlocks.map((b) => ({
    path: `${INSTRUCTIONS_DIR}/${b.filename}`,
    // Body verbatim — no trimming or re-wrapping, so the byte comparison stays checkable.
    content: b.body,
    target: ctx.target.id,
    family: "instructions-opencode-json",
    source: `${BLOCKS_SOURCE}/${b.filename}`,
  }));

  const config: Record<string, unknown> = { $schema: "https://opencode.ai/config.json" };
  if (opencodeBlocks.length > 0) {
    config.instructions = opencodeBlocks.map((b) => `${INSTRUCTIONS_DIR}/${b.filename}`);
  }
  config.mcp = toOpencodeMcp(serversForTarget(ctx));
  // A skill whose `targets:` leaves opencode out is denied by id (the V1 `permission.skill`
  // map: deny hides the skill and rejects loading it). Sorted; the key is omitted when empty.
  const deniedSkills = ctx.source.skills
    .filter((s) => s.frontmatter.targets && !s.frontmatter.targets.includes(ctx.target.id))
    .map((s) => s.dirName)
    .sort();
  config.permission = {
    bash: { ...OPENCODE_SHELL_ASK },
    ...(deniedSkills.length > 0
      ? { skill: Object.fromEntries(deniedSkills.map((id) => [id, "deny"])) }
      : {}),
  };
  files.push({
    path: OPENCODE_PATH,
    content: jsonFile(config),
    target: ctx.target.id,
    family: "mcp-opencode-json",
    source: MCP_SOURCE,
  });
  return files;
}

export const instructionsOpencodeJson: Emitter = (ctx) => buildOpencodeJson(ctx);
export const mcpOpencodeJson: Emitter = (ctx) => buildOpencodeJson(ctx);
