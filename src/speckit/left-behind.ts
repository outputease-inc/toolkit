import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SpecKitResult } from "../schema/scaffold";
import { commandFolders } from "./links";
import { SPECKIT_VERSION } from "./pin";
import { readRecords, skillsInPlace } from "./records";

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
