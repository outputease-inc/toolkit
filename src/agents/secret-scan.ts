import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { readPlainFile } from "../plain-file";
import type { RenderedFile } from "../scaffold/renderer";
import { TEMPLATES_ROOT } from "../templates-root";
import { gitPosition } from "../workflow/git";
import { printable } from "../workflow/printable";

/** The script that the skills scan a project for secrets with, whatever its agents are. */
export const SECRET_SCAN = ".outputease-workflow/secret-scan.cjs";

/**
 * The sha256 of each script that the toolkit has shipped, the oldest first and this version's last. A
 * workspace can have one that no record names, and so can the top folder of a repository, where the user
 * copied it. By this list such a file is known as the toolkit's, with no edit in it, and which of two is older.
 *
 * A changed script needs its hash here: after the last one, or in its place if no release has that one.
 */
export const SHIPPED_SCANS: string[] = [
  "ebe1ddd860da5d0c44b8707be8fe37731398685e0843392892ae873e0362496f",
  "270145ddd96c627b5b4e38af45dfe3211ac815a67efbc38c779615a70abec5d0",
];

/** Where `script` is in `SHIPPED_SCANS`, or -1 for one that the toolkit did not ship as it is. */
export function scanVersion(script: string | Buffer): number {
  // git can check it out with CRLF.
  const text = script.toString("utf8").replaceAll("\r\n", "\n");
  return SHIPPED_SCANS.indexOf(createHash("sha256").update(text).digest("hex"));
}

/** `scanVersion` of the script in `dir`. -1 too where there is none, or none that can be read. */
export function scanVersionIn(dir: string): number {
  try {
    return scanVersion(readPlainFile(join(dir, SECRET_SCAN)));
  } catch {
    return -1;
  }
}

const TEMPLATE = join(TEMPLATES_ROOT, "workflow", "outputease-workflow", "secret-scan.cjs");

/** The script as an app project gets it. A workflow project has the same from `workflow/render.ts`. */
export const secretScanFile = (): RenderedFile => ({
  relativePath: SECRET_SCAN,
  content: readFileSync(TEMPLATE, "utf8"),
});

/**
 * What to tell the user where an update brings the script. The skills that need it are changed files, which
 * `git commit -a` takes, and the script is a new one, which it leaves out.
 */
export const secretScanAdded = (dryRun: boolean): string =>
  `${dryRun ? "Would add" : "Added"} ${SECRET_SCAN}, the script that the skills look for secrets with. Commit it with the rest, so that every clone has it.`;

/**
 * What to tell the user where the skills do not find the script in `dir`: below the top folder of a
 * repository that has none, or an older one. Null in any other place. Outside a repository the scan itself
 * says that there is nothing to look at.
 */
export function secretScanWarning(dir: string): string | null {
  const script = join(dir, SECRET_SCAN);
  if (!existsSync(script)) return null;
  const position = gitPosition(dir);
  if (position.kind !== "inside") return null;
  const wanted = join(position.top, SECRET_SCAN);
  const there = scanVersionIn(position.top);
  const isOlder = there !== -1 && there < scanVersionIn(dir);
  if (existsSync(wanted) && !isOlder) return null;
  const [what, purpose] = isOlder
    ? ["the script there is older than this project's", "To bring it up to date"]
    : ["the script is not there, so no secret scan runs here", "To have it"];
  return printable(
    `The skills start the secret scan from the top folder of the git repository. That is ${normalize(position.top)}, and ${what}. ${purpose}, copy ${script} to ${wanted}, and commit it.`,
  );
}
