import { findFile } from "./find-file";

/** The names under which Vitest looks for its settings. It reads one file, the first that it finds. */
const VITEST_CONFIG_NAME = /^vite(?:st)?\.config\.[cm]?[jt]s$/;

/**
 * The file that Vitest takes its settings from in an app's folder, by its name. `vitest.config.ts` is
 * the first name that Vitest looks for, so one that `init` adds would put the user's own out of use.
 */
export function findVitestConfig(dir: string): string | undefined {
  return findFile(dir, VITEST_CONFIG_NAME);
}
