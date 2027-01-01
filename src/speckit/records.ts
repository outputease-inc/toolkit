import { readdirSync, realpathSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import { loadSkill, splitFrontmatter } from "../agents/source";
import {
  costOf,
  MOST_BYTES,
  NotPlainFileError,
  NUMBER_KEYS,
  numberKeysIn,
  readPlainFile,
  readPlainStart,
} from "../plain-file";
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

const PRESETS = join(".specify", "presets", ".registry");
const presetSchema = z
  .object({
    /** Absent in what an older spec-kit wrote, which has it for on. */
    enabled: z.boolean().catch(true),
    registered_commands: z.record(z.string(), namesSchema).catch({}),
    /** A list up to 0.12.3, and one for each agent since. */
    registered_skills: z
      .union([z.array(z.string()).max(MOST_NAMES), z.record(z.string(), namesSchema)])
      .catch([]),
  })
  .catch({ enabled: false, registered_commands: {}, registered_skills: [] });
const presetsSchema = z.object({ presets: z.record(z.string(), presetSchema) });

const SKILLS = join(".agents", "skills");
/** The author in the front matter of spec-kit's own skills. Up to 1.0.5 it is that of its extensions' skills too. */
const MARK = /^metadata:[ \t]*\n(?:[ \t].*\n)*?[ \t]+author:[ \t]*(["']?)github-spec-kit\1[ \t]*$/m;

/** What the front matter of every skill that spec-kit writes has, whoever its extension is by. */
const COMPATIBILITY =
  /^compatibility:[ \t]*(["']?)Requires spec-kit project structure with \.specify\/ directory\1[ \t]*$/m;

/**
 * Where a skill of an extension comes from, as spec-kit has it since 1.0.6, when the author became that of the
 * extension: `git:commands/speckit.git.commit.md`, or `extension:git` once `specify init` has written it again,
 * as each refresh of the toolkit does. A preset's has the same two forms. The version is the extension's, and
 * comes right after it. A skill of an older spec-kit has none, so one in which a user made the author their own
 * stays theirs. An author can have more than one line, and an empty one among them.
 *
 * No part of the pattern looks for the end of the source's value, since each way to split many spaces before
 * it would be tried.
 */
const OF_EXTENSION =
  /^metadata:[ \t]*\n(?:(?:[ \t].*)?\n)*?[ \t]+source:[ \t]*["']?[a-z0-9-]+:[^\s:/\\"'][^:\\\n]*\n[ \t]+version:[ \t]*\S/m;

/** Whether spec-kit wrote a skill, by its front matter. */
const hasMark = (front: string): boolean =>
  MARK.test(front) || (COMPATIBILITY.test(front) && OF_EXTENSION.test(front));

/** The `of` of the record of what spec-kit writes for every agent, its scripts and templates. */
export const SHARED_RECORD = "speckit";

/** What spec-kit keeps of a run of `specify init`: its version, and each file it wrote with its digest. */
export interface SpecKitRecord extends z.infer<typeof recordSchema> {
  /** The agent, by spec-kit's own name, or `SHARED_RECORD`. A cloned repository can have any other text here. */
  of: string;
}

/**
 * Where `path` leads, a file that spec-kit wrote. A cloned repository brings such files, so one is read only
 * where it is the project's. Any other throws, as one that is not there does.
 */
function placeOf(projectDir: string, path: string): string {
  const real = realpathSync(join(projectDir, path));
  if (!isInProject(real, realpathSync(projectDir))) throw new Error("not in the project");
  return real;
}

/** What may still be read of files that are all kept. */
interface Left {
  bytes: number;
  numberKeys: number;
}
const most = (): Left => ({ bytes: MOST_BYTES, numberKeys: NUMBER_KEYS.most });

/**
 * What spec-kit keeps in the JSON file `path` of a project, or null where that is not to be read. What was read
 * is taken off `left`, also of a file that is then refused.
 */
function readKept<T>(
  projectDir: string,
  path: string,
  schema: z.ZodType<T>,
  left = most(),
): T | null {
  try {
    const { bytes, isWhole } = readPlainStart(placeOf(projectDir, path), left.bytes);
    left.bytes -= bytes.length;
    const text = bytes.toString("utf8");
    if (!isWhole || costOf(text, "json") !== null) return null;
    const numberKeys = numberKeysIn(text);
    if (numberKeys > left.numberKeys) return null;
    left.numberKeys -= numberKeys;
    return schema.parse(JSON.parse(text));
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

/** How much there is to read at `path`, and 0 where that cannot be read. */
function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/**
 * Spec-kit's records in a project: one for each agent that it was set up for, and `SHARED_RECORD`. A run for
 * one agent leaves the records of the others as they are. All of them are kept, so they have one maximum
 * together, as large as that of one file: 100 records of 5 MB took 4.9 GB.
 *
 * Those past the maximum are left out. A real one has 2 KB, and no key that is a number. So the smallest are read
 * first: a large file that a cloned project has beside them would leave them out otherwise, and nobody would
 * hear of a change of the user's that a run of specify wrote over.
 */
export function readRecords(projectDir: string): SpecKitRecord[] {
  const left = most();
  const names = namesIn(join(projectDir, FOLDER)).filter((name) => name.endsWith(END));
  const files = names.map((name) => ({ name, size: sizeOf(join(projectDir, FOLDER, name)) }));
  const records = new Map<string, SpecKitRecord>();
  for (const { name } of files.sort((a, b) => a.size - b.size)) {
    const record = readKept(projectDir, join(FOLDER, name), recordSchema, left);
    if (record !== null) records.set(name, { of: name.slice(0, -END.length), ...record });
  }
  return names.flatMap((name) => records.get(name) ?? []);
}

/**
 * The name that spec-kit's records have for what is at `path`, which can be a folder: by where it is, so for one
 * that is reached through a link, where that leads. The same as `path` where it is not there.
 */
export function recordedAs(projectDir: string, path: string): string {
  try {
    return relative(realpathSync(projectDir), placeOf(projectDir, path)).split(sep).join("/");
  } catch {
    return path;
  }
}

/** The digest that `record` has for the file at `path`. A link that was made after that run is not in its name. */
export const digestIn = (
  projectDir: string,
  { files }: SpecKitRecord,
  path: string,
): string | undefined => files[path] ?? files[recordedAs(projectDir, path)];

/** The folder that specify gives a command where an agent has skills: `speckit.git.commit` is in `speckit-git-commit`. */
const skillOf = (command: string): string =>
  `speckit-${command.replace(/^speckit\./, "").replaceAll(".", "-")}`;

/**
 * Whether a preset that is on in the project has a text for this command of spec-kit's, for whichever agent. For
 * one that got the toolkit's copy of another's skill, spec-kit has no entry.
 */
export function hasPresetFor(projectDir: string, command: string): boolean {
  const presets = readKept(projectDir, PRESETS, presetsSchema)?.presets ?? {};
  return Object.values(presets).some(
    ({ enabled, registered_commands, registered_skills }) =>
      enabled &&
      (Object.values(registered_commands).flat().includes(command) ||
        Object.values(registered_skills).flat().includes(skillOf(command))),
  );
}

/** What spec-kit keeps of the extensions in the project, by their ids. */
const extensionsIn = (projectDir: string) =>
  readKept(projectDir, REGISTRY, registrySchema)?.extensions ?? {};

/**
 * The commands of extensions in a project, each with the id of its extension. They are there by the name that
 * the extension has for them, which need not have spec-kit's own in it, and by that of their skill's folder.
 */
export function extensionCommands(projectDir: string): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(extensionsIn(projectDir)).flatMap(([id, { registered_commands }]) =>
      Object.values(registered_commands)
        .flat()
        .flatMap((name): [string, string][] => [
          [name, id],
          [skillOf(name), id],
        ]),
    ),
  );
}

/**
 * The skills that spec-kit's extensions brought, by the names of their folders. None of them is in the
 * records above. `specify extension add` gives an agent the extension's commands first, and those of an
 * agent that has skills are skills. `registered_skills` has only the ones that it made after that, which for
 * Codex are none.
 */
function extensionSkills(projectDir: string): string[] {
  return Object.values(extensionsIn(projectDir)).flatMap(
    ({ registered_commands, registered_skills }) => [
      ...Object.values(registered_commands).flat().map(skillOf),
      ...registered_skills,
    ],
  );
}

/**
 * Whose form a skill in `.agents/skills/` has. Null is for any other, and for one that cannot be read. One that
 * is too large to read counts as the source's, which refuses it by name. As spec-kit's it would be left out of
 * what is generated, and nobody would hear of it.
 */
function formOf(projectDir: string, name: string): "spec-kit" | "source" | null {
  try {
    const text = readPlainFile(placeOf(projectDir, join(SKILLS, name, "SKILL.md"))).toString(
      "utf8",
    );
    if (hasMark(splitFrontmatter(text).rawFrontmatter)) return "spec-kit";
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
 * who took the mark out has the skill generated for their other agents. In one of an extension, that is
 * `metadata:` or `compatibility:`, since the author can be anyone.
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
