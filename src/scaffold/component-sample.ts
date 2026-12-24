import { join } from "node:path";
import { findFile } from "./find-file";
import { RollbackManager, writeFiles } from "./writer";

/** What the component sample of a Next.js app reads, by its path in the app's folder. */
const SAMPLE_READS = ["tsconfig.json", "app/error.tsx"];

/** Next.js takes these names for the same page, and Vite looks for them before `error.tsx`. */
const OTHER_ERROR_PAGE = /^error\.(?:jsx?|ts)$/;

/**
 * Whether the component sample would read a file that is the user's, and not the one `init` writes: the
 * test could fail there for no fault of the user's. `appDir` is the app's folder in the project. The
 * writer says what it would keep, with `force` or without.
 */
export function sampleReadsUserFile(targetDir: string, appDir: string, force: boolean): boolean {
  const files = SAMPLE_READS.map((path) => ({ relativePath: join(appDir, path), content: "" }));
  const plan = writeFiles(files, { targetDir, dryRun: true, force }, new RollbackManager());
  if (plan.filesSkipped.length > 0) return true;
  return findFile(join(targetDir, appDir, "app"), OTHER_ERROR_PAGE) !== undefined;
}
