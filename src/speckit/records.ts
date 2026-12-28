import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { loadSkill, splitFrontmatter } from "../agents/source";
import { NotPlainFileError, readPlainFile } from "../plain-file";
import { isInProject } from "../scaffold/writer";

const FOLDER = join(".specify", "integrations");
const END = ".manifest.json";
const recordSchema = z.object({ version: z.string(), files: z.record(z.string(), z.string()) });

const REGISTRY = join(".specify", "extensions", ".registry");
/** The most names in a list of the registry, and many times what any extension has. */
const MOST_NAMES = 10_000;
// What has another form lists nothing, and the rest of the file still counts, as for spec-kit itself.
const namesSchema = z.array(z.string()).max(MOST_NAMES).catch([]);
const extensionSchema = z
  .object({
    /** For each agent, the commands that it was given, by the names that the extension has for them. */
    registered_commands: z.record(z.string(), namesSchema).catch({}),
    registered_skills: namesSchema,
  })
  .catch({ registered_commands: {}, registered_skills: [] });
const registrySchema = z.object({ extensions: z.record(z.string(), extensionSchema) });

const SKILLS = join(".agents", "skills");
/** What spec-kit writes into the front matter of each of its skills, those of its extensions too. */
const MARK = /^metadata:[ \t]*\n(?:[ \t].*\n)*?[ \t]+author:[ \t]*(["']?)github-spec-kit\1[ \t]*$/m;

/** The `of` of the record of what spec-kit writes for every agent, its scripts and templates. */
export const SHARED_RECORD = "speckit";

/** What spec-kit keeps of a run of `specify init`: its version, and each file it wrote with its digest. */
export interface SpecKitRecord extends z.infer<typeof recordSchema> {
  /** The agent, by spec-kit's own name, or `SHARED_RECORD`. A cloned repository can have any other text here. */
  of: string;
}

/**
 * The text of `path`, a file that spec-kit wrote. A cloned repository brings such files, so one is read only
 * where it is a plain file of the project's. Any other throws, as one that is not there does.
 */
function readIts(projectDir: string, path: string): string {
  const real = realpathSync(join(projectDir, path));
  if (!isInProject(real, realpathSync(projectDir))) throw new Error("not in the project");
  return readPlainFile(real).toString("utf8");
}

/** What spec-kit keeps in the JSON file `path` of a project, or null where that is not to be read. */
function readKept<T>(projectDir: string, path: string, schema: z.ZodType<T>): T | null {
  try {
    return schema.parse(JSON.parse(readIts(projectDir, path)));
  } catch {
    return null;
  }
}

/** The names in a folder, none where it cannot be read. */
function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder).sort();
  } catch {
    return [];
  }
}

/**
 * Spec-kit's records in a project: one for each agent that it was set up for, and `SHARED_RECORD`. A run for
 * one agent leaves the records of the others as they are.
 */
export function readRecords(projectDir: string): SpecKitRecord[] {
  return namesIn(join(projectDir, FOLDER)).flatMap((name) => {
    if (!name.endsWith(END)) return [];
    const record = readKept(projectDir, join(FOLDER, name), recordSchema);
    return record === null ? [] : [{ of: name.slice(0, -END.length), ...record }];
  });
}

/**
 * The skills that spec-kit's extensions brought, by the names of their folders. None of them is in the
 * records above. `specify extension add` gives an agent the extension's commands first, and those of an
 * agent that has skills are skills. `registered_skills` has only the ones that it made after that, which for
 * Codex are none.
 */
function extensionSkills(projectDir: string): string[] {
  const extensions = readKept(projectDir, REGISTRY, registrySchema)?.extensions ?? {};
  return Object.values(extensions).flatMap(({ registered_commands, registered_skills }) => [
    ...Object.values(registered_commands)
      .flat()
      // The folder that specify gives a command: `speckit.git.commit` is in `speckit-git-commit`.
      .map((name) => `speckit-${name.replace(/^speckit\./, "").replaceAll(".", "-")}`),
    ...registered_skills,
  ]);
}

/**
 * Whose form a skill in `.agents/skills/` has. Null is for any other, and for one that cannot be read. One that
 * is too large to read counts as the source's, which refuses it by name. As spec-kit's it would be left out of
 * what is generated, and nobody would hear of it.
 */
function formOf(projectDir: string, name: string): "spec-kit" | "source" | null {
  try {
    const text = readIts(projectDir, join(SKILLS, name, "SKILL.md"));
    if (MARK.test(splitFrontmatter(text).rawFrontmatter)) return "spec-kit";
    loadSkill(join(projectDir, ".agents"), name);
    return "source";
  } catch (err) {
    return err instanceof NotPlainFileError ? "source" : null;
  }
}

/**
 * The skills in `.agents/skills/` that are spec-kit's, by name. It puts those for Codex there, and Codex reads
 * them where they are. So they are no part of the source beside them, and nothing is generated from them.
 *
 * Its records name them, and so does its mark in their text. Spec-kit's guide keeps the record of the
 * extensions out of git, so a clone has the mark alone. Neither is enough without the name that all of
 * them have: a cloned repository could bring both, and `agents check` would pass over any skill.
 *
 * One without the mark that has the form of the source is part of it, also where a record lists it. A user
 * who took the mark out has the skill generated for their other agents.
 */
export function skillsInPlace(projectDir: string): ReadonlySet<string> {
  const paths = readRecords(projectDir).flatMap(({ files }) => Object.keys(files));
  const names = paths.map((path) => /^\.agents\/skills\/([^/]+)\/SKILL\.md$/.exec(path)?.[1] ?? "");
  const listed = new Set([...names, ...extensionSkills(projectDir)]);
  const isIts = (name: string): boolean => {
    if (!/^speckit-[^/\\]+$/.test(name)) return false;
    const form = formOf(projectDir, name);
    return form === "spec-kit" || (form === null && listed.has(name));
  };
  return new Set([...listed, ...namesIn(join(projectDir, SKILLS))].filter(isIts));
}
