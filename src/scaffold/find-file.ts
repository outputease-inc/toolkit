import { readdirSync } from "node:fs";

/**
 * The first file in a folder whose name fits, by its real name. A folder that is not there, or that
 * cannot be listed, has none.
 */
export function findFile(dir: string, name: RegExp): string | undefined {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !entry.isDirectory() && name.test(entry.name))
      .map((entry) => entry.name)
      .sort()[0];
  } catch {
    return undefined;
  }
}
