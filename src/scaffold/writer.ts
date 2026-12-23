import {
  appendFileSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { RollbackEntry } from "../schema/scaffold";
import { type RenderedFile, renderedFileData } from "./renderer";

/**
 * Manages filesystem mutations and supports LIFO rollback on error.
 */
export class RollbackManager {
  private entries: RollbackEntry[] = [];

  trackFileCreated(path: string): void {
    this.entries.push({ type: "file-created", path });
  }

  /** Track a directory this run created; it did not exist before. */
  trackDirCreated(path: string): void {
    this.entries.push({ type: "dir-created", path });
  }

  /**
   * Track a pre-existing file this run changes. Pass its bytes as read (a Buffer), so
   * rollback restores a binary file intact; a string is restored as UTF-8.
   */
  trackFileModified(path: string, originalContent: string | Uint8Array): void {
    this.entries.push({ type: "file-modified", path, originalContent });
  }

  /**
   * Rollback all tracked mutations in LIFO order.
   *
   * A tracked directory did not exist before this run, so everything in it came
   * from the run (the writer or a later step such as post-install's install), and it
   * is removed recursively. Pre-existing directories are never tracked.
   */
  rollback(): void {
    const { rmSync } = require("node:fs") as typeof import("node:fs");
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]!;
      try {
        switch (entry.type) {
          case "file-created":
            if (existsSync(entry.path)) rmSync(entry.path);
            break;
          case "dir-created":
            if (existsSync(entry.path)) rmSync(entry.path, { recursive: true });
            break;
          case "file-modified":
            if (entry.originalContent !== undefined) {
              writeFileSync(entry.path, entry.originalContent);
            }
            break;
        }
      } catch {
        // Best-effort rollback — continue with remaining entries
      }
    }
  }

  get trackedEntries(): RollbackEntry[] {
    return [...this.entries];
  }
}

export interface WriteOptions {
  targetDir: string;
  dryRun: boolean;
  /** Overwrite pre-existing files, except protected ones (see `isProtectedPath`). */
  force?: boolean;
}

/** Root instruction files a user writes by hand. Never overwritten, even with `--force`. */
export const PROTECTED_INSTRUCTION_FILES: ReadonlySet<string> = new Set([
  "CLAUDE.md",
  "AGENTS.md",
  "GEMINI.md",
]);

/** `.env`, `.env.local`, `.env.example` and friends; not `.envrc`. */
const ENV_FILE_RE = /^\.env($|\.)/;

/**
 * True for a path `writeFiles` must never overwrite, even with `--force`: any
 * env file (matched on the basename, at any depth) and the root instruction
 * files in `PROTECTED_INSTRUCTION_FILES` (matched on the whole path, so
 * `docs/CLAUDE.md` is not protected).
 */
export function isProtectedPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  return ENV_FILE_RE.test(baseName(relativePath)) || PROTECTED_INSTRUCTION_FILES.has(normalized);
}

/** The last segment of a relative path, with either separator. */
function baseName(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

/** The line `writeFiles` writes above the ignore rules it adds to an existing `.gitignore`. */
const GITIGNORE_MERGE_HEADER = "# Added by outputease init";

/**
 * The text to append to an existing `.gitignore` so it gains the rendered rules it
 * lacks, or `""` when it lacks none. Lines compare trimmed. The rendered file is
 * read in blank-line-separated sections, and a section contributes only when one
 * of its rules is missing: then its missing rules, with those of its comment lines
 * the file does not already hold. Blank lines are never copied. The addition opens
 * with `header` and uses the file's own line ending.
 */
export function missingIgnoreRules(existing: string, rendered: string, header: string): string {
  const present = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const sections: string[][] = [[]];
  for (const raw of rendered.split(/\r?\n/)) {
    const line = raw.trim();
    const current = sections[sections.length - 1]!;
    if (line === "") {
      if (current.length > 0) sections.push([]);
    } else {
      current.push(line);
    }
  }

  const added: string[] = [];
  for (const section of sections) {
    if (section.every((line) => line.startsWith("#") || present.has(line))) continue;
    for (const line of section) {
      if (present.has(line)) continue;
      present.add(line);
      added.push(line);
    }
  }
  if (added.length === 0) return "";

  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const lead = existing === "" ? "" : existing.endsWith("\n") ? eol : eol + eol;
  return `${lead}${[header, ...added].join(eol)}${eol}`;
}

/** What stands at `path`, a link as a link. Below a file, as at a free path, that is nothing. */
export function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
}

/**
 * Whether the real path `real` is in the folder with the real path `realRoot`, but not in a `.git` of
 * it. A repository can bring a link to its own `.git`, and what is written there can have the next git
 * command start a program. git keeps a repository's files out of there, in any case of letters.
 */
export function isInProject(real: string, realRoot: string): boolean {
  if (real === realRoot) return true;
  const prefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  if (!real.startsWith(prefix)) return false;
  const parts = real.slice(prefix.length).split(sep);
  return !parts.some((part) => part.toLowerCase() === ".git");
}

/**
 * True when writing `fullPath` could land somewhere other than a real file inside
 * `realRoot` (the target dir's real path): the path is itself a symlink, or it (or,
 * for a path still to be created, its nearest existing ancestor) resolves outside
 * the root or into its `.git`, as through a symlinked `apps/` that points elsewhere. A
 * path that cannot be resolved counts as escaping. `outputease update` applies the same
 * rule to its writes.
 */
export function escapesTarget(fullPath: string, realRoot: string): boolean {
  let probe = fullPath;
  let entry = entryAt(probe);
  if (entry?.isSymbolicLink()) return true;
  while (!entry) {
    const parent = dirname(probe);
    if (parent === probe) return true;
    probe = parent;
    entry = entryAt(probe);
  }
  try {
    return !isInProject(realpathSync(probe), realRoot);
  } catch {
    return true;
  }
}

/**
 * Whether a link stands at `path` or on the way to it, below `root`. That is the rule for a file whose
 * text comes from the project, which can be anybody's: written through a link, even one to another
 * place in the project, it could replace a file that the user has there and git does not.
 */
export function crossesLink(root: string, path: string): boolean {
  let at = root;
  for (const part of path.split("/")) {
    at = join(at, part);
    const entry = entryAt(at);
    if (!entry) return false;
    if (entry.isSymbolicLink()) return true;
  }
  return false;
}

/**
 * Moves the finished file `from` to `to`, in the same folder, where nothing may stand. When
 * something does, a link to nothing included, it throws `EEXIST` and leaves both. A rename would
 * replace a file that came in since the caller looked.
 */
export function moveToNewPath(from: string, to: string, link = linkSync): void {
  try {
    link(from, to);
  } catch {
    // Something stands there, and then this throws too. Or the drive has no hard links, as FAT has
    // none: the copy replaces nothing either, but a process killed during it leaves it cut short.
    const file = openSync(to, "wx", statSync(from).mode & 0o777);
    let whole = false;
    try {
      writeFileSync(file, readFileSync(from));
      whole = true;
    } finally {
      closeSync(file);
      if (!whole) rmSync(to, { force: true });
    }
  }
  rmSync(from, { force: true });
}

/** `dir` and those of its ancestors that do not exist yet, outermost first. */
function missingDirs(dir: string): string[] {
  const missing: string[] = [];
  let probe = dir;
  while (lstatSync(probe, { throwIfNoEntry: false }) === undefined) {
    missing.unshift(probe);
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  return missing;
}

/** Map a write failure to the scaffold's error messages. */
function writeError(err: unknown, relativePath: string): unknown {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "ENOSPC") return new Error(`Disk full: cannot write ${relativePath}`);
  if (code === "EACCES" || code === "EPERM") {
    return new Error(`Permission denied: cannot write ${relativePath}`);
  }
  return err;
}

/**
 * Register a SIGINT handler that triggers rollback and exits with code 130.
 * Returns a cleanup function to remove the handler.
 */
export function registerSigintHandler(rollback: RollbackManager): () => void {
  const handler = () => {
    rollback.rollback();
    process.exit(130);
  };
  process.on("SIGINT", handler);
  return () => process.removeListener("SIGINT", handler);
}

/**
 * Validate the target directory before writing.
 *
 * - Workspace scopes (`workspace-app` / `workspace-package`) refuse to scaffold
 *   into a non-empty `apps/<name>` / `packages/<name>` dir — that dir belongs to
 *   an existing package and overwriting it would clobber user code.
 * - Standalone / monorepo create a fresh project root; they refuse only when a
 *   project already lives there (a `package.json` / `turbo.json` is present).
 *
 * Whatever this allows, `writeFiles` keeps every file that already exists, except
 * that an existing `.gitignore` gains the ignore rules it lacks. `--force` bypasses
 * the refusal here and lets `writeFiles` overwrite existing files, except protected
 * ones (env files and the root CLAUDE.md, AGENTS.md and GEMINI.md, see
 * `isProtectedPath`). An overwritten or merged file is tracked as `file-modified`,
 * so rollback restores it rather than deleting it.
 */
export function validateTargetDir(targetDir: string, scope: string, force = false): void {
  if (force) return;
  if (!existsSync(targetDir)) return;

  const entries = readdirSync(targetDir);
  if (entries.length === 0) return;

  if (scope === "workspace-app" || scope === "workspace-package") {
    throw new Error(
      `Target directory already exists and is not empty: ${targetDir}. ` +
        "Choose a different name or pass --force to overwrite.",
    );
  }

  const criticalFiles = ["package.json", "turbo.json"];
  const found = entries.filter((e) => criticalFiles.includes(e));
  if (found.length > 0) {
    throw new Error(
      `Target directory already contains ${found.join(", ")}. ` +
        "Choose a different directory or pass --force to overwrite.",
    );
  }
}

/**
 * Write rendered files to the target directory.
 * Tracks all mutations for rollback. Returns the scaffold result metadata.
 *
 * A file that already exists is overwritten (`filesModified`) when `force` is set
 * and the path is not protected (`isProtectedPath`). Otherwise it is left alone
 * (`filesSkipped`), except an existing `.gitignore` that lacks some of the rendered
 * rules: those are appended under `GITIGNORE_MERGE_HEADER`, the user's bytes above
 * untouched (`filesMerged`). A path that is a symlink, or that resolves outside the
 * target dir (see `escapesTarget`), is never written, overwritten or merged, even
 * with `force`: it is left alone (`filesSkipped`). The same decisions are made, and
 * reported, in a dry run. A base64 file (`encoding: "base64"`) is written as its
 * decoded bytes.
 */
export function writeFiles(
  files: RenderedFile[],
  options: WriteOptions,
  rollback: RollbackManager,
): {
  filesCreated: string[];
  filesModified: string[];
  filesSkipped: string[];
  filesMerged: string[];
  dirsCreated: string[];
} {
  const filesCreated: string[] = [];
  const filesModified: string[] = [];
  const filesSkipped: string[] = [];
  const filesMerged: string[] = [];
  const dirsCreated = new Set<string>();
  // Paths written earlier in THIS scaffold. A repeat path (rendered templates
  // can collide, e.g. README.md from two groups) is a self-overwrite, not a
  // pre-existing user file — it must not be tracked as `file-modified`.
  const seenThisRun = new Set<string>();
  // Pre-existing paths kept or merged in THIS scaffold. A repeat of one is left
  // alone and listed once; it is never mistaken for a self-overwrite.
  const keptThisRun = new Set<string>();

  const targetRoot = resolve(options.targetDir);
  // A target dir that does not exist yet holds nothing this run did not create, so
  // only a pre-existing one needs the symlink check.
  const realRoot = existsSync(targetRoot) ? realpathSync(targetRoot) : undefined;

  for (const file of files) {
    const fullPath = join(options.targetDir, file.relativePath);
    const resolvedPath = resolve(fullPath);
    if (resolvedPath !== targetRoot && !resolvedPath.startsWith(targetRoot + sep)) {
      throw new Error(`Path traversal blocked: ${file.relativePath}`);
    }
    const dir = dirname(fullPath);
    if (realRoot && !seenThisRun.has(fullPath) && escapesTarget(fullPath, realRoot)) {
      if (!keptThisRun.has(fullPath)) {
        keptThisRun.add(fullPath);
        filesSkipped.push(file.relativePath);
      }
      continue;
    }
    const preExisted = !seenThisRun.has(fullPath) && existsSync(fullPath);
    if (preExisted && (!options.force || isProtectedPath(file.relativePath))) {
      if (keptThisRun.has(fullPath)) continue;
      keptThisRun.add(fullPath);
      const isGitignore = baseName(file.relativePath) === ".gitignore";
      // The merge reads the file as text; rollback restores the bytes as read.
      const original = isGitignore ? readFileSync(fullPath) : undefined;
      const addition = original
        ? missingIgnoreRules(original.toString("utf-8"), file.content, GITIGNORE_MERGE_HEADER)
        : "";
      if (original === undefined || addition === "") {
        filesSkipped.push(file.relativePath);
        continue;
      }
      if (!options.dryRun) {
        // Tracked first, so even a partial append is rolled back.
        rollback.trackFileModified(fullPath, original);
        try {
          // Append, so the user's bytes above the addition are never rewritten.
          appendFileSync(fullPath, addition, "utf-8");
        } catch (err) {
          throw writeError(err, file.relativePath);
        }
      }
      filesMerged.push(file.relativePath);
      continue;
    }
    // Capture pre-existing content BEFORE the write so rollback can restore it.
    // Files the scaffold did not own (existed before this run) must be restored,
    // not deleted, if a later step fails or the user interrupts. Read as bytes, so a
    // binary file (a Tauri icon under --force) comes back intact.
    const originalContent = preExisted && !options.dryRun ? readFileSync(fullPath) : undefined;
    seenThisRun.add(fullPath);

    if (!options.dryRun) {
      try {
        // Create the directory if needed. Only the directories this call creates are
        // tracked (the target dir too, when it is one of them); rollback removes them
        // recursively. A directory that already existed is never tracked: rollback
        // must not touch it.
        if (!existsSync(dir)) {
          const missing = missingDirs(dir);
          mkdirSync(dir, { recursive: true });
          for (const created of missing) {
            rollback.trackDirCreated(created);
            if (resolve(created).startsWith(targetRoot + sep)) dirsCreated.add(created);
          }
        }

        writeFileSync(fullPath, renderedFileData(file));
        if (preExisted) {
          rollback.trackFileModified(fullPath, originalContent ?? Buffer.alloc(0));
        } else {
          rollback.trackFileCreated(fullPath);
        }
      } catch (err) {
        throw writeError(err, file.relativePath);
      }
    }

    if (preExisted) {
      filesModified.push(file.relativePath);
    } else {
      filesCreated.push(file.relativePath);
    }
  }

  return {
    filesCreated,
    filesModified,
    filesSkipped,
    filesMerged,
    dirsCreated: [...dirsCreated].map((d) => relative(options.targetDir, d)),
  };
}
