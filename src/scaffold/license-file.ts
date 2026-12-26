import { findFile } from "./find-file";

/** The names under which a license stands at the top of a repository, in any case. */
const LICENSE_NAME = /^(?:(?:un)?licen[cs]e|copying)(?:\.(?:md|txt|rst))?$/i;

/**
 * The license file in a folder, by its real name. `init` keeps such a file, so the README that it
 * writes beside it must not say that no license has been chosen.
 */
export function findLicenseFile(dir: string): string | undefined {
  return findFile(dir, LICENSE_NAME);
}
