import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { NotPlainFileError, readPlainFile } from "../plain-file";
import { type PackageManagerName, packageManagerNameSchema } from "../schema/scaffold";
import { LOCKFILES } from "../update/legacy-scaffold";

/**
 * Result of workspace detection.
 */
export interface WorkspaceInfo {
  detected: boolean;
  type?: "turborepo" | "pnpm" | "npm-workspaces";
  /** Whether the workspace type is supported for scaffolding in V1 */
  supported?: boolean;
  /** Apps directory (e.g., "apps") */
  appsDir?: string;
  /** Packages directory (e.g., "packages") */
  packagesDir?: string;
  /** Root package.json workspaces globs */
  workspaces?: string[];
  /** The package manager that the workspace is on, and what says so. Left out where nothing does. */
  packageManager?: { name: PackageManagerName; from: string };
}

/** Where a new member goes, whatever folders the workspace has. */
const MEMBER_DIRS = { appsDir: "apps", packagesDir: "packages" };

const PNPM_WORKSPACE = "pnpm-workspace.yaml";

/**
 * Detect workspace type by checking for workspace-related files.
 *
 * Detection order:
 * 1. turbo.json → Turborepo (supported in V1)
 * 2. pnpm-workspace.yaml → pnpm workspace (not supported in V1)
 * 3. package.json with "workspaces" field → npm/yarn/bun workspace
 */
export function detectWorkspace(dir: string): WorkspaceInfo {
  const manifest = readManifest(dir);
  const workspaces = globsIn(manifest?.workspaces);
  const packageManager = packageManagerOf(dir, manifest?.packageManager);

  // Check for Turborepo
  if (existsSync(join(dir, "turbo.json"))) {
    return {
      detected: true,
      type: "turborepo",
      supported: true,
      ...MEMBER_DIRS,
      workspaces,
      packageManager,
    };
  }

  // Check for pnpm workspace
  if (existsSync(join(dir, PNPM_WORKSPACE))) {
    return {
      detected: true,
      type: "pnpm",
      supported: false,
      packageManager,
    };
  }

  // Check for npm/yarn/bun workspaces in package.json
  if (workspaces && workspaces.length > 0) {
    return {
      detected: true,
      type: "npm-workspaces",
      supported: true,
      ...MEMBER_DIRS,
      workspaces,
      packageManager,
    };
  }

  return { detected: false };
}

/**
 * What to do where the new project in `memberDir` is in none of the folders that the workspace at `root`
 * lists, so that its install passes it over. Null where one of them has it, and where that cannot be read.
 */
export function notAMember(root: string, memberDir: string): string | null {
  const folder = folderIn(root, memberDir);
  try {
    const { detected, workspaces } = detectWorkspace(root);
    if (!detected) return null;
    // pnpm looks at no other list where it has its own.
    const ofPnpm = existsSync(join(root, PNPM_WORKSPACE));
    const globs = ofPnpm ? pnpmGlobs(root) : (workspaces ?? []);
    if (isListed(globs, folder)) return null;
    const list = ofPnpm ? `packages in ${PNPM_WORKSPACE}` : "workspaces in package.json";
    return `${folder} is not a member of this workspace yet. Add "${dirname(folder)}/*" to ${list}.`;
  } catch {
    return null;
  }
}

/**
 * Whether npm takes `memberDir` for a member of the workspace at `root`. It goes by package.json alone, and
 * knows no other file with such a list. False where that cannot be read.
 */
export function isNpmMember(root: string, memberDir: string): boolean {
  try {
    return isListed(globsIn(readManifest(root)?.workspaces) ?? [], folderIn(root, memberDir));
  } catch {
    return false;
  }
}

const folderIn = (root: string, memberDir: string): string =>
  relative(root, memberDir).split(sep).join("/");

/** Whether one of the globs has the folder. One with `!` in front leaves folders out. */
const isListed = (globs: readonly string[], folder: string): boolean =>
  globs.some(
    (glob) => !glob.startsWith("!") && new Bun.Glob(glob.replace(/^\.\/|\/$/g, "")).match(folder),
  );

/** The list of a pnpm workspace. */
function pnpmGlobs(root: string): string[] {
  const file = Bun.YAML.parse(readPlainFile(join(root, PNPM_WORKSPACE)).toString("utf-8"));
  return globsIn((file as { packages?: unknown } | null)?.packages) ?? [];
}

/** The globs of a `workspaces` field: the list itself, or its `packages`, as Bun and Yarn allow. */
function globsIn(field: unknown): string[] | undefined {
  const list = Array.isArray(field) ? field : (field as { packages?: unknown } | null)?.packages;
  return Array.isArray(list) ? list.filter((glob) => typeof glob === "string") : undefined;
}

/**
 * `field` is the `packageManager` of package.json. Lock files count only where one manager has them all. A
 * new pnpm workspace has neither yet, but a file that is pnpm's own.
 */
function packageManagerOf(dir: string, field: unknown): WorkspaceInfo["packageManager"] {
  const named = typeof field === "string" ? field.split("@")[0] : undefined;
  const { data } = packageManagerNameSchema.safeParse(named);
  if (data) return { name: data, from: '"packageManager" in package.json' };

  const [first, ...rest] = LOCKFILES.filter(([file]) => existsSync(join(dir, file)));
  if (first && rest.every(([, name]) => name === first[1])) {
    return { name: first[1], from: first[0] };
  }
  return existsSync(join(dir, PNPM_WORKSPACE)) ? { name: "pnpm", from: PNPM_WORKSPACE } : undefined;
}

/**
 * The root's package.json. One that is no plain file, or too large, throws and is named: without it nobody
 * can say where a new project belongs.
 */
function readManifest(dir: string): { workspaces?: unknown; packageManager?: unknown } | undefined {
  const pkgPath = join(dir, "package.json");
  if (!existsSync(pkgPath)) return undefined;

  try {
    return JSON.parse(readPlainFile(pkgPath).toString("utf-8")) ?? undefined;
  } catch (err) {
    if (err instanceof NotPlainFileError) throw err;
    return undefined;
  }
}
