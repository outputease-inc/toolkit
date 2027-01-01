import { needsCommandFile } from "../source-schemas";
import type { EmittedFile, Emitter } from "../types";

/** The text of `.opencode/commands/<name>.md` for a skill: its body under a minimal frontmatter. */
export function opencodeCommandText(description: string, body: string): string {
  return `---\ndescription: ${JSON.stringify(description)}\n---\n${body}`;
}

/**
 * OpenCode command-wrapper emitter (spec 008, R4). For each skill that needs one
 * (`needsCommandFile`), emits `.opencode/commands/<name>.md` — OpenCode substitutes
 * `$ARGUMENTS` natively, and adds what was typed to the end of a body without it, so
 * the body is kept verbatim under a minimal frontmatter. Skills scoped away from
 * opencode via `targets` are skipped.
 */
export const commandsMdOpencode: Emitter = (ctx): EmittedFile[] => {
  const wrapper = ctx.target.skills.wrapper;
  if (!wrapper) return [];
  return ctx.source.skills
    .filter((s) => needsCommandFile(s.frontmatter))
    .filter((s) => !s.frontmatter.targets || s.frontmatter.targets.includes(ctx.target.id))
    .map((skill) => ({
      path: `${wrapper.dir}/${skill.dirName}.md`,
      content: opencodeCommandText(skill.frontmatter.description, skill.body),
      target: ctx.target.id,
      family: "commands-md-opencode",
      source: `.agents/skills/${skill.dirName}/SKILL.md`,
    }));
};
