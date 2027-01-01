import type { AgentTarget } from "../../schema/agent-targets";
import type { NeutralSkillFile, PassthroughFile, SourceModel } from "../source";
import type { EmittedFile, Emitter } from "../types";
import { stripNeutralKeys } from "./shared";

/** The skills that `target` gets a copy of. One that reads `.agents/skills` in place gets none. */
export const copiedSkills = (target: AgentTarget, source: SourceModel): NeutralSkillFile[] =>
  target.skills.copyPath === null
    ? []
    : source.skills.filter(
        ({ frontmatter }) => !frontmatter.targets || frontmatter.targets.includes(target.id),
      );

/** The files that Claude Code has from `.agents/targets/claude/`, by path in the project. */
export const ownOfClaude = (source: SourceModel): ReadonlySet<string> =>
  new Set(source.claudePassthrough.map(({ relPath }) => `.claude/${relPath}`));

/**
 * Skills copy emitter (spec 008, R4). Copies each neutral skill to the target's
 * `skills.copyPath` (Claude `.claude/skills/`). The neutral-only routing keys
 * (`args`, `targets`) are stripped from the frontmatter — Claude ignores them, so
 * dropping them makes the Claude copy byte-identical to the pre-migration skill.
 * The body (including any `$ARGUMENTS`) is copied verbatim; Claude substitutes it.
 *
 * The other files of the skill's folder go with it as they are, because `SKILL.md` names them by
 * their path from there. Where `.agents/targets/claude/` has the same one, that is Claude Code's.
 */
export const skillsCopy: Emitter = ({ target, source }): EmittedFile[] => {
  const copyPath = target.skills.copyPath;
  const own = ownOfClaude(source);
  return copiedSkills(target, source).flatMap((skill) => {
    const fileOf = ({ relPath, ...file }: PassthroughFile): EmittedFile => ({
      ...file,
      path: `${copyPath}/${skill.dirName}/${relPath}`,
      target: target.id,
      family: "skills-copy",
      source: `.agents/skills/${skill.dirName}/${relPath}`,
    });
    const text = `---\n${stripNeutralKeys(skill.rawFrontmatter)}\n---\n${skill.body}`;
    const others = skill.files.map(fileOf).filter(({ path }) => !own.has(path));
    return [fileOf({ relPath: "SKILL.md", content: text }), ...others];
  });
};
