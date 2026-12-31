import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { Eta } from "eta";
import type { PackageManagerConfig, ResolvedStack, ScaffoldScope } from "../schema/scaffold";
import { SCAFFOLDING_ROOT, TEMPLATES_ROOT } from "../templates-root";
import type { SkillStart } from "./agent-seed";
import type { ScriptNotes } from "./template-tokens";

/**
 * Template data passed to every .eta template as `it`.
 *
 * The optional derived fields (`installCommand`, `devCommand`, etc.) are populated
 * by `deriveTemplateTokens()` and let templates substitute CLI-resolvable values
 * via `<%= it.installCommand %>` instead of relying on legacy `[TOKEN]` brackets.
 */
export interface TemplateData {
  projectName: string;
  /** The npm scope of a new monorepo's own packages (`memberScope`), with its `@`. */
  memberScope: string;
  pm: PackageManagerConfig;
  frameworkConfig: ResolvedStack["frameworkConfig"];
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  stackSummary: string[];
  specKit: boolean;
  scope: ScaffoldScope;
  /** The agents the project is made for, so a template names only the files that it gets. */
  agentTargets: string[];
  /** The versions of Claude Code that its guards need (`HOOK_REQUIREMENTS`). */
  hookRequirements?: { claudeCode: string; claudeCodeBlocks: string };
  /** How the user starts these two skills in those agents (`skillStart`). */
  firstRun: SkillStart;
  quickstart: SkillStart;
  /** The command that starts a feature, as spec-kit names it for these agents (`specKitStartCommand`). */
  specKitStart: string;
  /** The program that alone has these commands, where the agent's name stands for two (`specKitProgram`). */
  specKitProgram?: string;
  /**
   * The backend whose packages the project has, from the flag or the preset. Left out for a
   * project without one, so a template checks it before it names one.
   */
  backend?: "supabase" | "standalone";
  /** The MCP servers the project gets, by name, and the files its agents read them from. */
  mcp?: { servers: string[]; files: string[] };
  /** The Claude Code plugins that the project's script installs, and those it only lists. */
  claudePlugins?: { active: string[]; offered: string[] };
  /** The license file that the folder had before init, by its name. */
  licenseFile?: string;
  /** The Vitest config that the app's folder had before init, by its name. */
  vitestConfig?: string;
  /** A Next.js app gets the plain sample test: a component test may not run with the files it has. */
  plainSample?: boolean;
  installCommand?: string;
  devCommand?: string;
  buildCommand?: string;
  testCommand?: string;
  testFileCommand?: string;
  testRunner?: string;
  lintCommand?: string;
  checkCommand?: string;
  auditCommand?: string;
  hookCommand?: string;
  commitCheck?: string;
  internalRange?: string;
  envLocal?: string;
  scriptNotes?: ScriptNotes;
  packageScriptNotes?: ScriptNotes;
  runtime?: string;
  language?: string;
  framework?: string;
  toolkitVersion?: string;
  date?: string;
  releaseDate?: string;
  defaultBranch?: string;
  /** The Cargo package name of a Tauri scaffold, from `rustCrateNames`. */
  rustCrate?: string;
  /** The Cargo library name of a Tauri scaffold (`main.rs` calls `<rustLib>::run()`). */
  rustLib?: string;
  /**
   * The scaffold persists `.agents/` and installs the toolkit: a standalone or monorepo
   * root with any non-Claude agent target. Gates the `agents:generate` / `agents:check`
   * scripts and the CI drift job.
   */
  agentsSource?: boolean;
  [key: string]: unknown;
}

/**
 * Rendered file — a path relative to the project root and its content.
 */
export interface RenderedFile {
  relativePath: string;
  /** The file's text, or for `encoding: "base64"` its bytes base64-encoded. */
  content: string;
  /** How `content` maps to the bytes on disk. Absent means `"utf8"`. */
  encoding?: "utf8" | "base64";
}

/**
 * What a rendered file puts on disk: the decoded bytes of a base64 file, otherwise
 * its text (written, and hashed, as UTF-8).
 */
export function renderedFileData(file: RenderedFile): string | Buffer {
  return file.encoding === "base64" ? Buffer.from(file.content, "base64") : file.content;
}

/**
 * Configuration for a static (non-Eta) template directory.
 */
export interface StaticTemplateGroup {
  /** Directory name under templates/ (e.g., "root") */
  sourceDir: string;
  /** Prefix added to each file's output path (e.g., "", ".claude/") */
  outputPrefix: string;
  /** File names to exclude from this group (matched against the relative path within sourceDir) */
  exclude?: Set<string>;
}

const eta = new Eta({
  views: SCAFFOLDING_ROOT,
  autoEscape: false,
  varName: "it",
  defaultExtension: ".eta",
});

/** The text of one template, by its path below `templates/scaffolding/`. */
export const renderTemplate = (path: string, data: Partial<TemplateData>): string =>
  eta.render(path, data);

/**
 * Render all templates for a given project type and return the rendered files.
 */
export function renderTemplates(templateDirs: string[], data: TemplateData): RenderedFile[] {
  const files: RenderedFile[] = [];

  for (const dir of templateDirs) {
    const fullDir = join(SCAFFOLDING_ROOT, dir);
    if (!existsSync(fullDir)) continue;
    collectTemplates(fullDir, fullDir, data, files);
  }

  return files;
}

/**
 * Recursively find and render .eta templates in a directory. A template that renders to nothing makes
 * no file: that is how one leaves itself out of a project that has no use for it.
 */
function collectTemplates(
  baseDir: string,
  currentDir: string,
  data: TemplateData,
  files: RenderedFile[],
): void {
  const entries = readdirSync(currentDir);

  for (const entry of entries) {
    const fullPath = join(currentDir, entry);
    const stat = statSync(fullPath);

    if (stat.isDirectory()) {
      collectTemplates(baseDir, fullPath, data, files);
    } else if (entry.endsWith(".eta")) {
      // Relative template path from SCAFFOLDING_ROOT for eta.render
      const templatePath = relative(SCAFFOLDING_ROOT, fullPath);
      // Output path strips .eta extension and is relative to baseDir
      const relFromBase = relative(baseDir, fullPath);
      const outputPath = relFromBase.replace(/\.eta$/, "").replace(/\\/g, "/");

      let content = eta.render(templatePath, data);
      if (content.trim() === "") continue;
      // package.json is assembled from partials + `forEach` loops, and eta's
      // newline handling (autoTrim) collapses the entries onto single lines and
      // fuses closing braces — valid JSON, but mangled whitespace. Normalize any
      // rendered package.json to canonical 2-space JSON. Guarded: a non-JSON or
      // JSONC render falls back to the raw output rather than breaking the scaffold.
      if (outputPath === "package.json" || outputPath.endsWith("/package.json")) {
        try {
          content = manifestText(content);
        } catch {
          // leave the raw render untouched
        }
      }
      files.push({ relativePath: outputPath, content });
    }
  }
}

/**
 * A package.json as package managers write it: indented with two spaces, each list of packages in order,
 * and no empty one. Yarn sees to that with every install, which would show as a change of the user's.
 */
function manifestText(text: string): string {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  for (const key of ["dependencies", "devDependencies"]) {
    const packages = Object.entries(manifest[key] ?? {});
    if (packages.length === 0) delete manifest[key];
    else manifest[key] = Object.fromEntries(packages.sort(([a], [b]) => (a < b ? -1 : 1)));
  }
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Collect static (non-Eta) template files and return them as RenderedFile[].
 * Reads files verbatim from the specified template directories.
 */
export function collectStaticFiles(groups: StaticTemplateGroup[]): RenderedFile[] {
  const files: RenderedFile[] = [];

  for (const group of groups) {
    const fullDir = join(TEMPLATES_ROOT, group.sourceDir);
    if (!existsSync(fullDir)) continue;
    walkStaticDir(fullDir, fullDir, group.outputPrefix, group.exclude, files);
  }

  return files;
}

/**
 * Merge static files into rendered files, with rendered (Eta) files taking precedence.
 * If a static file has the same relativePath as a rendered file, the rendered version wins.
 */
export function deduplicateFiles(
  renderedFiles: RenderedFile[],
  staticFiles: RenderedFile[],
): RenderedFile[] {
  const renderedPaths = new Set(renderedFiles.map((f) => f.relativePath));
  const uniqueStaticFiles = staticFiles.filter((f) => !renderedPaths.has(f.relativePath));
  return [...renderedFiles, ...uniqueStaticFiles];
}

/**
 * Recursively read all files from a directory and build RenderedFile entries.
 */
function walkStaticDir(
  baseDir: string,
  currentDir: string,
  outputPrefix: string,
  exclude: Set<string> | undefined,
  files: RenderedFile[],
): void {
  const entries = readdirSync(currentDir);

  for (const entry of entries) {
    const fullPath = join(currentDir, entry);
    const stat = statSync(fullPath);

    if (stat.isDirectory()) {
      walkStaticDir(baseDir, fullPath, outputPrefix, exclude, files);
    } else {
      const relFromBase = relative(baseDir, fullPath).replace(/\\/g, "/");
      if (exclude?.has(relFromBase)) continue;
      const outputPath = outputPrefix ? `${outputPrefix}${relFromBase}` : relFromBase;
      const content = readFileSync(fullPath, "utf-8");
      files.push({ relativePath: outputPath, content });
    }
  }
}
