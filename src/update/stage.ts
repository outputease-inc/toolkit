import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export type StagingDir = {
  path: string;
  cleanup: () => Promise<void>;
};

export async function createStagingDir(): Promise<StagingDir> {
  const suffix = randomBytes(4).toString("hex");
  const base = join(tmpdir(), `outputease-update-${suffix}-`);
  const path = await mkdtemp(base);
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
  };
}

/** Writes a rendered file at its project-relative path, where the diff and the commit read it. */
export async function stageFile(
  staging: StagingDir,
  relativePath: string,
  data: string | Buffer,
): Promise<void> {
  const abs = join(staging.path, ...relativePath.split("/"));
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, data);
}
