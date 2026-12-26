import { join } from "node:path";

/**
 * The one place that knows where the toolkit's templates live. Node builtins only:
 * `scripts/sync-templates.ts` and `scripts/sync-check.ts` import it too.
 *
 * The payload (what a scaffold receives as `.claude/`, `.codex/`, `.opencode/` and
 * `.mcp.json`) ships under `templates/payload/` with the leading dot dropped, so a session in
 * this repository does not load the shipped copy as a second, nested `.claude/` directory.
 * Code names payload files by their project-relative path and maps it here.
 */
export const TOOLKIT_ROOT: string = join(import.meta.dirname, "..");
export const TEMPLATES_ROOT: string = join(TOOLKIT_ROOT, "templates");
export const SCAFFOLDING_ROOT: string = join(TEMPLATES_ROOT, "scaffolding");

export const PAYLOAD_DIRNAME = "payload";
export const PAYLOAD_ROOTS = [".claude", ".codex", ".opencode", ".mcp.json"] as const;

/**
 * ".claude/skills/x/" -> "payload/claude/skills/x/"; ".mcp.json" -> "payload/mcp.json".
 * Accepts `\` separators and a leading `./`. Throws `"<p>" is not a payload path` when the
 * first segment is not one of PAYLOAD_ROOTS.
 */
export function toPayloadRel(projectRel: string): string {
  let normalized = projectRel.replace(/\\/g, "/");
  if (normalized.startsWith("./")) normalized = normalized.slice(2);
  const first = normalized.split("/")[0] ?? "";
  if (!(PAYLOAD_ROOTS as readonly string[]).includes(first)) {
    throw new Error(`"${projectRel}" is not a payload path`);
  }
  return `${PAYLOAD_DIRNAME}/${normalized.slice(1)}`;
}

/** Absolute path of a payload file or directory, named by its project-relative path. */
export function payloadPath(projectRel: string, templatesRoot: string = TEMPLATES_ROOT): string {
  return join(templatesRoot, ...toPayloadRel(projectRel).split("/"));
}
