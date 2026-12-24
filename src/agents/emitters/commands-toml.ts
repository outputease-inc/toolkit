import { stringify as stringifyToml } from "smol-toml";
import { needsCommandFile } from "../source-schemas";
import type { EmittedFile, Emitter } from "../types";

/**
 * Gemini command-wrapper emitter (spec 008, R4). For each skill that needs one
 * (`needsCommandFile`), emits `.gemini/commands/<name>.toml` whose `prompt` embeds
 * Gemini's `{{args}}` placeholder (rewritten from the neutral `$ARGUMENTS`). Without
 * it Gemini adds the whole command to the end. Skills scoped away from gemini via
 * `targets` are skipped.
 */
export const commandsTomlGemini: Emitter = (ctx): EmittedFile[] => {
  const wrapper = ctx.target.skills.wrapper;
  if (!wrapper) return [];
  return ctx.source.skills
    .filter((s) => needsCommandFile(s.frontmatter))
    .filter((s) => !s.frontmatter.targets || s.frontmatter.targets.includes(ctx.target.id))
    .map((skill) => {
      const prompt = skill.body.replaceAll("$ARGUMENTS", "{{args}}");
      const toml = stringifyToml({ description: skill.frontmatter.description, prompt });
      return {
        path: `${wrapper.dir}/${skill.dirName}.toml`,
        content: `${toml}\n`,
        target: ctx.target.id,
        family: "commands-toml-gemini",
        source: `.agents/skills/${skill.dirName}/SKILL.md`,
      };
    });
};
