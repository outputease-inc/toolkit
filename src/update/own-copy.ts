import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { semver } from "bun";
import { z } from "zod";
import { MANIFEST_PATH } from "../agents/generate";
import { readPlainFile } from "../plain-file";
import { entryAt } from "../scaffold/writer";
import { projectCommands } from "../upgrade/commands";
import { detectInstall } from "../upgrade/detect";
import { compareSemver } from "../version/compare";
import { asLines, printable, quoted } from "../workflow/printable";
import { TOOLKIT_PACKAGE_NAME } from "./fetch";

const packageSchema = z.object({
  devDependencies: z.object({ [TOOLKIT_PACKAGE_NAME]: z.string() }),
});

/** What the JSON file `name` of a project has in the form of `schema`, or undefined. */
export function readFrom<T>(projectDir: string, name: string, schema: z.ZodType<T>): T | undefined {
  const path = join(projectDir, name);
  try {
    // A repository can bring a link that leads anywhere, and this is only advice.
    if (!entryAt(path)?.isFile()) return undefined;
    return schema.safeParse(JSON.parse(readPlainFile(path).toString("utf8"))).data;
  } catch {
    return undefined;
  }
}

/** What package.json has for the project's own copy, where `init` puts it. */
const ownRange = (projectDir: string): string | undefined =>
  readFrom(projectDir, "package.json", packageSchema)?.devDependencies[TOOLKIT_PACKAGE_NAME];

/** What raises the copy in the project `dir`. cmd takes a bare `^` for itself, and PowerShell a bare `@`. */
const addCommand = (dir: string, version: string): string =>
  projectCommands(dir, `"${TOOLKIT_PACKAGE_NAME}@^${version}"`).add;

/** A tag has no number, and a workspace, a file or an address has one of these marks. */
const IS_RANGE = /^[^:/]*\d[^:/]*$/;
/** Each version that a range names, whole or in part: `0.6`, `0.6.2-rc.10`. */
const VERSIONS = /\d+(?:\.\d+)*(?:[-+][\w.-]+)?/g;

/**
 * What to tell the user when the project's own copy of the toolkit stays older than `running`, which has
 * just written here. A range such as `^0.6.2` never takes 0.7.0, so no install raises that copy.
 *
 * Null where the range takes `running` or wants a newer toolkit, where there is nothing to judge, and
 * where nothing can go wrong after what `ran`.
 */
export function ownCopyAdvice(
  projectDir: string,
  running: string,
  ran: "update" | "speckit" = "update",
): string | null {
  const range = ownRange(projectDir);
  if (range === undefined || !IS_RANGE.test(range) || semver.satisfies(running, range)) return null;
  const versions = range.match(VERSIONS) ?? [];
  if (versions.some((version) => compareSemver(version, running) > 0)) return null;
  const harms = [
    // By the version in .outputease, which only an update raises.
    ...(ran === "update" ? ["it can refuse to update the project"] : []),
    // Elsewhere nothing is generated, so there is nothing to check.
    ...(existsSync(join(projectDir, MANIFEST_PATH)) ? ["its `agents check` can fail"] : []),
  ];
  if (harms.length === 0) return null;
  const add = addCommand(projectDir, running);
  return asLines([
    `The project's own copy of the toolkit is older than this one: ${quoted(range)} in package.json does not take ${running}. A script or CI that runs \`outputease\` uses that copy. It does not know what ${running} writes, so ${harms.join(", and ")}. To raise it, run:`,
    `  ${add}`,
  ]);
}

/** The version goes into a command that the user is asked to run. */
const writtenSchema = z.object({
  toolkitVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/),
});

/**
 * What to tell the user before the faults that `running` finds, where a newer toolkit generated the
 * project's agent files last. Such a fault can be a text that the newer one changed or a form that it takes,
 * and to generate with this one would put the older text back. Null everywhere else.
 */
export function newerToolkitAdvice(
  projectDir: string,
  running: string,
  runningPath: string = fileURLToPath(import.meta.url),
): string | null {
  const newer = readFrom(projectDir, MANIFEST_PATH, writtenSchema)?.toolkitVersion;
  if (newer === undefined || compareSemver(newer, running) <= 0) return null;
  const install = detectInstall(runningPath, { cwd: projectDir });
  const isIts = install.kind === "project";
  const command = isIts ? addCommand(install.dir, newer) : "outputease upgrade";
  const where = isIts && install.dir !== projectDir ? ` in ${install.dir}` : "";
  return printable(
    `Toolkit ${newer} wrote this project's agent files last. This is the older ${running}, which can report what ${newer} has right. To raise it, run \`${command}\`${where}. Then check again.`,
  );
}
