import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SpecKitResult } from "../schema/scaffold";
import { commandFolders } from "./links";
import { SPECKIT_REF, SPECKIT_VERSION } from "./pin";
import { digestIn, readRecords, recordedAs, skillsInPlace } from "./records";

/**
 * The other agents that still have spec-kit's commands of another version, for right after a run of specify
 * for this one. It writes for a single agent. A project that was for Codex alone and has Claude Code now is
 * refreshed for that one, and Codex's skills stay as they are.
 */
export function leftBehind(
  projectDir: string,
  integration: string,
): NonNullable<SpecKitResult["leftBehind"]> {
  const records = readRecords(projectDir);
  // Some agents share a folder. What a run for one of them wrote there is no older file of the other's.
  const current = new Set(
    records
      .filter(({ version }) => version === SPECKIT_VERSION)
      .flatMap(({ files }) => Object.keys(files)),
  );
  return records.flatMap(({ of, files }) => {
    if (of === integration) return [];
    const left = Object.keys(files).filter(
      (path) => !current.has(path) && existsSync(join(projectDir, path)),
    );
    const folders = commandFolders(of).filter((folder) =>
      left.some((path) => path.startsWith(`${folder}/`)),
    );
    return folders.length === 0 ? [] : [{ integration: of, folders }];
  });
}

/** Where the one command went that spec-kit took out of what it installs, in 1.3.0. */
const ISSUES =
  "Making GitHub issues from tasks is in spec-kit's extension `github` now. To have that, run `specify extension add github`.";

/**
 * What to say of the files that `watchCommands` finds, line by line. A skill is named by its folder: with an
 * empty one in `.agents/skills/`, which is the project's source, nothing could be generated any more.
 */
export function noLongerMadeLines(paths: readonly string[]): string[] {
  const hasSource = paths.some((path) => path.startsWith(".agents/targets/"));
  return [
    `Spec-kit ${SPECKIT_REF} does not write these files any more. They are from an older one, and were left as they are:`,
    ...paths.map((path) => `  ${path.replace(/(?<=\/)SKILL\.md$/, "")}`),
    ...(paths.some((path) => /\/speckit[-.]taskstoissues\b/.test(path)) ? [ISSUES] : []),
    hasSource
      ? "Delete them if you do not need them: all of them together, since one that is left under .agents/targets/ comes back. Then run `outputease agents generate`."
      : "Delete them if you do not need them.",
  ];
}

/** Where the toolkit has copies of Claude Code's skills of spec-kit's, with a source for them. */
const COPIES = [".agents/targets/claude/skills", ".agents/targets/codex/skills", ".codex/skills"];

/**
 * Takes note of the commands that spec-kit's record has for this agent, for right before a run of specify, and
 * returns what to ask after it: those that the run did not make again and that are still there, with their copies,
 * in path order. A new version can have fewer commands, or other names or another folder for them. `specify init`
 * leaves the older files as they are and takes them out of its record, so nothing names them after that.
 *
 * They are named and not deleted: the user can have changed one, or still use it.
 */
export function watchCommands(projectDir: string, integration: string): () => string[] {
  const recordNow = () => readRecords(projectDir).find(({ of }) => of === integration);
  const recorded = Object.keys(recordNow()?.files ?? {});
  // A cloned repository can have any path in a record, so only plain names count.
  const before = commandFolders(integration).flatMap((folder) =>
    [...new Set([folder, recordedAs(projectDir, folder)])].flatMap((start) =>
      recorded
        .filter((path) => path.startsWith(`${start}/`))
        .map((path) => path.slice(start.length + 1))
        .filter((name) => /^speckit[-.][\w.-]+(?:\/SKILL\.md)?$/.test(name))
        .map((name) => `${folder}/${name}`),
    ),
  );
  return () => {
    const now = recordNow();
    if (now === undefined) return [];
    const isThere = (path: string) => existsSync(join(projectDir, path));
    const left = [...new Set(before)].filter(
      (path) => isThere(path) && digestIn(projectDir, now, path) === undefined,
    );
    const copies = left
      .filter((path) => path.startsWith(".claude/skills/"))
      .flatMap((path) => COPIES.map((folder) => path.replace(".claude/skills", folder)));
    return [...left, ...copies.filter(isThere)].sort();
  };
}

/**
 * The skills of spec-kit's that Codex has twice, for right after a run of specify for it. Such a run puts them
 * into `.agents/skills/`. While the project was also for Claude Code, Codex had copies of that one's
 * (`codex-bridge.ts`), and they stay, at the version that they had.
 *
 * They are named and not deleted: the user can have changed one.
 */
export function codexTwice(projectDir: string, integration: string): string[] {
  if (integration !== "codex") return [];
  const copies = join(projectDir, ".agents", "targets", "codex", "skills");
  return [...skillsInPlace(projectDir)]
    .filter((name) => existsSync(join(copies, name, "SKILL.md")))
    .sort();
}
