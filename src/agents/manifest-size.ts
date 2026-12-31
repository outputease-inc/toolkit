import { MOST_BYTES } from "../plain-file";
import { printable } from "../workflow/printable";
import type { GeneratedManifest } from "./source-schemas";

/** A manifest that was not written, because the toolkit's hooks would not read it and refuse every edit. */
export class LargeManifestError extends Error {
  override name = "LargeManifestError";
}

/** Each skill in there, and each agent, counts by itself. */
const HOLDS_MANY = [".agents/", ".agents/skills/", ".agents/targets/"];

/** A package manager fills these, and of no use to the user is the name of one package. */
const IS_INSTALLED = /\/(?:node_modules|\.venv|venv)\/$/;

function byFolder(
  files: readonly string[],
  folderOf: (file: string) => string | undefined,
): Map<string, string[]> {
  const folders = new Map<string, string[]>();
  for (const file of files) {
    const folder = folderOf(file);
    if (folder === undefined) continue;
    const others = folders.get(folder);
    if (others) others.push(file);
    else folders.set(folder, [file]);
  }
  return folders;
}

const bySize = (folders: Map<string, string[]>): [string, string[]][] =>
  [...folders].sort(([, a], [, b]) => b.length - a.length);

/** Down from `folder` as long as one in it has more than half of `files`, and no fewer than `least`. */
function narrowed(
  folder: string,
  files: readonly string[],
  least: number,
): { folder: string; count: number } {
  const below = byFolder(files, (file) => {
    const end = file.indexOf("/", folder.length);
    return end === -1 ? undefined : file.slice(0, end + 1);
  });
  const [main, next] = bySize(below);
  const isMost = main && main[1].length * 2 > files.length && main[1].length >= least;
  if (!isMost || IS_INSTALLED.test(folder)) return { folder, count: files.length };
  return narrowed(...main, Math.max(least, next?.[1].length ?? 0));
}

/**
 * The folder in `.agents/` that has the most of these files, and how many. No folder beside it has more. It is
 * `node_modules/`, and no package in there. For `.agents/`, `skills/` and `targets/`, only the files right in
 * them count.
 */
export function fullestFolder(files: readonly string[]): { folder: string; count: number } {
  const parts = byFolder(
    files,
    (file) => /^\.agents\/(?:(?:skills|targets)\/)?(?:[^/]+\/)?/.exec(file)?.[0],
  );
  const [first, second] = bySize(parts);
  const [folder, inside] = first ?? [".agents/", []];
  if (HOLDS_MANY.includes(folder)) return { folder, count: inside.length };
  return narrowed(folder, inside, second?.[1].length ?? 0);
}

/**
 * Throws where `text`, which is that of `manifest`, is more than the hooks read of one. `canIgnore` is
 * whether git can ignore single files of the source, and `gitFault` why it could not say which it does.
 * `isMigration` is `GenerateOptions.isMigration`.
 */
export function refuseLargeManifest(
  manifest: GeneratedManifest,
  text: string,
  {
    canIgnore,
    gitFault = "",
    isMigration = false,
  }: { canIgnore: boolean; gitFault?: string; isMigration?: boolean },
): void {
  if (Buffer.byteLength(text) <= MOST_BYTES) return;
  // What an agent gets a copy of is there too, also one that git ignores.
  const files = [
    ...manifest.sources.map((file) => file.path),
    ...manifest.files.map((file) => file.source),
  ];
  const { folder, count } = fullestFolder([...new Set(files)]);
  const where = `${HOLDS_MANY.includes(folder) ? "directly " : ""}in ${folder}: ${count.toLocaleString("en-US")}`;
  // Ignored or not, what is in `.agents/targets/` goes to the agents that have a folder there, and to Claude
  // Code goes all of a skill whose SKILL.md git ignores too.
  const [skill] = /^\.agents\/skills\/[^/]+\//.exec(folder) ?? [];
  const isSkill = folder === skill;
  const canLeaveOut =
    skill === undefined || manifest.sources.some((file) => file.path === `${skill}SKILL.md`);
  const isOfAgent = folder.startsWith(".agents/targets/");
  const helps = canIgnore && gitFault === "" && !isOfAgent && !isSkill && canLeaveOut;
  const orIgnore = helps ? ", or have git ignore them if they are not committed" : "";
  const [said] = gitFault.split("\n");
  const why = said
    ? `. git could not say which files it ignores, so those count too (${said})`
    : "";
  const advice = isMigration
    ? `the most would be ${where}. They are in .claude/ now. Move them out of there`
    : `the most are ${where}. Move them out of .agents/${orIgnore}${why}`;
  throw new LargeManifestError(
    printable(
      `.agents/generated.manifest.json would be larger than ${MOST_BYTES / 1024 / 1024} MB, and the toolkit's hooks do not read one of that size. It lists the files of .agents/, and ${advice}`,
    ),
  );
}
