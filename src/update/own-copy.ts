import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { semver } from "bun";
import { z } from "zod";
import { MANIFEST_PATH } from "../agents/generate";
import { MOST_BYTES, type ParsedForm, readPlainFile } from "../plain-file";
import { entryAt } from "../scaffold/writer";
import { projectCommands, projectManager } from "../upgrade/commands";
import { detectInstall, PACKAGE_DIR, withAncestors } from "../upgrade/detect";
import { compareSemver } from "../version/compare";
import { asLines, printable, quoted } from "../workflow/printable";
import { TOOLKIT_PACKAGE_NAME } from "./fetch";
import { LOCKFILES } from "./legacy-scaffold";

const packageSchema = z.object({
  devDependencies: z.object({ [TOOLKIT_PACKAGE_NAME]: z.string() }),
});

/** The text of the file `name` of a project, or undefined. `form` is for one that is parsed. */
function textFrom(projectDir: string, name: string, form?: ParsedForm): string | undefined {
  const path = join(projectDir, name);
  try {
    // A repository can bring a link that leads anywhere, and this is only advice.
    if (!entryAt(path)?.isFile()) return undefined;
    return readPlainFile(path, MOST_BYTES, form).toString("utf8");
  } catch {
    return undefined;
  }
}

/** What the JSON file `name` of a project has in the form of `schema`, or undefined. */
export function readFrom<T>(projectDir: string, name: string, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.safeParse(JSON.parse(textFrom(projectDir, name, "json") ?? "")).data;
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

/** A workspace, a catalog, a file or an address has one of these marks, and a range or a tag has none. */
const IS_ELSEWHERE = /[:/]/;
/** Each version that a range names, whole or in part: `0.6`, `0.6.2-rc.10`. */
const VERSIONS = /\d+(?:\.\d+)*(?:[-+][\w.-]+)?/g;
/**
 * A whole version. It goes into what the user is shown or asked to run. npm takes no number of more than 16
 * digits, and Bun's semver throws for one above 64 bits.
 */
const versionSchema = z.string().regex(/^\d{1,16}\.\d{1,16}\.\d{1,16}(?:-[\w.-]+)?$/);

/** Whether `range` takes `version`. A tag such as `latest` has no number, and can stand for any. */
const takes = (range: string, version: string): boolean =>
  !/\d/.test(range) || semver.satisfies(version, range);

const installedSchema = z.object({ version: versionSchema });

/** The version of the project's own copy that is installed, which a package of a workspace has at the root. */
function installedVersion(projectDir: string): string | undefined {
  for (const dir of withAncestors(projectDir)) {
    const found = readFrom(dir, `${PACKAGE_DIR}/package.json`, installedSchema);
    if (found) return found.version;
  }
  return undefined;
}

/** How each lock file gives a version of the toolkit that it holds. `bun.lockb` is no text. */
const LOCKED: Readonly<Record<string, RegExp>> = {
  "bun.lock": /\["@outputease\/toolkit@([^"]+)"/g,
  "package-lock.json": /node_modules\/@outputease\/toolkit": \{\s*"version": "([^"]+)"/g,
  "pnpm-lock.yaml": /^ {2}'?\/?@outputease\/toolkit@([^'(:]+)/gm,
  "yarn.lock": /^"@outputease\/toolkit@.*:\r?\n {2}version:? "?([^"\s]+)/gm,
};

/**
 * The version that the project's lock file has for `range`, with the name of that file. Another package of
 * a workspace can have a version of its own in it, so what counts is the newest that the range takes.
 */
function lockedVersion(
  projectDir: string,
  range: string,
): { where: string; version: string } | undefined {
  const pm = projectManager(projectDir);
  const names = LOCKFILES.filter(([, its]) => its === pm).map(([name]) => name);
  for (const dir of withAncestors(projectDir)) {
    const where = names.find((name) => existsSync(join(dir, name)));
    if (where === undefined) continue;
    const pattern = LOCKED[where];
    const found = pattern ? [...(textFrom(dir, where) ?? "").matchAll(pattern)] : [];
    const version = found
      .map(([, text]) => versionSchema.safeParse(text).data)
      .filter((text) => text !== undefined && takes(range, text))
      .sort((a = "", b = "") => semver.order(a, b))
      .at(-1);
    return version === undefined ? undefined : { where, version };
  }
  return undefined;
}

/** What shows that the project's own copy is older than `running`, or null where nothing does. */
function whyOlder(projectDir: string, range: string, running: string): string | null {
  if (!takes(range, running)) {
    const versions = range.match(VERSIONS) ?? [];
    if (versions.some((version) => compareSemver(version, running) > 0)) return null;
    return `${quoted(range)} in package.json does not take ${running}`;
  }
  const installed = installedVersion(projectDir);
  // CI installs what is locked, and a script here runs what is installed. So either can be the older one.
  const copies = [
    lockedVersion(projectDir, range),
    installed === undefined ? undefined : { where: "node_modules", version: installed },
  ];
  const older = copies.find((copy) => copy && semver.order(copy.version, running) < 0);
  return older ? `${older.where} has ${older.version}, not ${running}` : null;
}

/**
 * What to tell the user when the project's own copy of the toolkit stays older than `running`, which has
 * just written here. A range such as `^0.6.2` never takes 0.7.0, so no install raises that copy. And one
 * that takes `running` can still have an older version in the lock file, which an install keeps.
 *
 * Null where the copy is new enough or the range wants a newer toolkit, where there is nothing to judge,
 * and where nothing can go wrong after what `ran`.
 */
export function ownCopyAdvice(
  projectDir: string,
  running: string,
  ran: "update" | "speckit" = "update",
): string | null {
  const range = ownRange(projectDir);
  if (range === undefined || IS_ELSEWHERE.test(range)) return null;
  const why = whyOlder(projectDir, range, running);
  if (why === null) return null;
  const harms = [
    // By the version in .outputease, which only an update raises.
    ...(ran === "update" ? ["it can refuse to update the project"] : []),
    // Elsewhere nothing is generated, so there is nothing to check.
    ...(existsSync(join(projectDir, MANIFEST_PATH)) ? ["its `agents check` can fail"] : []),
  ];
  if (harms.length === 0) return null;
  const add = addCommand(projectDir, running);
  return asLines([
    `The project's own copy of the toolkit is older than this one: ${why}. A script or CI that runs \`outputease\` uses that copy. It does not know what ${running} writes, so ${harms.join(", and ")}. To raise it, run:`,
    `  ${add}`,
  ]);
}

const writtenSchema = z.object({ toolkitVersion: versionSchema });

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
