import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeExecutable } from "../executable";

export type StagingDir = {
  path: string;
  cleanup: () => Promise<void>;
  /** The same without a pause, for a process that is about to end. */
  cleanupSync: () => void;
};

export async function createStagingDir(): Promise<StagingDir> {
  const suffix = randomBytes(4).toString("hex");
  const base = join(tmpdir(), `outputease-update-${suffix}-`);
  // Without a pause, so that no signal comes between the folder and the caller that knows of it.
  const path = mkdtempSync(base);
  let cleaned = false;
  return {
    path,
    cleanup: async () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      await rm(path, { recursive: true, force: true });
    },
    cleanupSync: () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      rmSync(path, { recursive: true, force: true });
    },
  };
}

/**
 * Writes a rendered file at its project-relative path, where the diff and the commit read it. Without a
 * pause, so that `cleanupSync` never has a file come in while it removes the folder. One that is
 * `isExecutable` can be started in the project too, once `commitActions` has put it there.
 */
export async function stageFile(
  staging: StagingDir,
  relativePath: string,
  data: string | Buffer,
  isExecutable = false,
): Promise<void> {
  const abs = join(staging.path, ...relativePath.split("/"));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, data);
  if (isExecutable) makeExecutable(abs);
}
