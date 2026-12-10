import {
  collectStaticFiles,
  deduplicateFiles,
  type RenderedFile,
  renderTemplates,
  type StaticTemplateGroup,
  type TemplateData,
} from "../../../scaffold/renderer";
import { tauriIconFiles } from "../../../scaffold/tauri-icons";
import type { PackageManagerName, ScaffoldScope } from "../../../schema/scaffold";
import { getAutomationDeps } from "../../shared/deps-builder";

/**
 * Static template groups for root-level docs (standalone/monorepo only).
 * README.md, CHANGELOG.md, CONTRIBUTING.md, SECURITY.md, INDEX.md, and CLAUDE.md
 * are scaffolded via .eta templates instead (see `getTemplateDirs` / `renderMonorepoTemplates`).
 * Only files without CLI-resolvable placeholders remain here: HANDOFF.md, LICENSE,
 * SETUP.md, TODO.md, plus legacy pipeline assets (toolkit.config.json, setup-placeholders.js,
 * verify-setup.js) that ship for users who run the deprecated `pipeline/run.ts` against
 * a scaffolded project.
 */
const ROOT_STATIC_GROUPS: StaticTemplateGroup[] = [
  { sourceDir: "root", outputPrefix: "" },
  { sourceDir: "docs", outputPrefix: "docs/" },
];

/**
 * Get scope-appropriate static template groups.
 * Root + docs are only included for standalone/monorepo scopes. Agent files (Claude
 * included) never come from here: `buildAgentFiles` emits them from the payload.
 */
export function getStaticTemplateGroups(scope: ScaffoldScope): StaticTemplateGroup[] {
  const groups: StaticTemplateGroup[] = [];

  if (scope === "standalone" || scope === "monorepo") {
    groups.push(...ROOT_STATIC_GROUPS);
  }

  return groups;
}

export function getTemplateDirs(framework: string): string[] {
  const dirs = ["base", "automation"];

  switch (framework) {
    case "next.js":
      dirs.push("web-app/next");
      break;
    case "astro":
      dirs.push("content-site/astro");
      break;
    case "capacitor":
      dirs.push("mobile-app/capacitor");
      break;
    case "tauri":
      dirs.push("desktop-app/tauri");
      break;
    case "bun-cli":
      dirs.push("cli-tool");
      break;
    case "library":
      dirs.push("library");
      break;
  }

  // `root` comes last so its comprehensive README.md / CHANGELOG.md / etc. overwrite
  // the minimal stubs in `base/` and `automation/`. Workspace scopes never include
  // `root`, so their sub-package READMEs come from `base/`.
  dirs.push("root");

  return dirs;
}

/**
 * Render templates for a full monorepo layout:
 * - Monorepo root templates (turbo.json, root package.json, etc.)
 * - App templates prefixed under apps/web/
 */
export function renderMonorepoTemplates(framework: string, data: TemplateData): RenderedFile[] {
  const files: RenderedFile[] = [];

  // 1. Monorepo root templates + automation, then `root` last so its comprehensive
  //    docs (README, CHANGELOG, etc.) overwrite minimal stubs in monorepo/automation.
  const monoFiles = renderTemplates(["monorepo", "automation", "root"], data);
  files.push(...monoFiles);

  // 2. App templates (base + framework) prefixed under apps/web/. The app is a workspace
  //    member, so it renders at the workspace-app scope: the commit hook (`prepare`) and its
  //    automation devDependencies belong to the root package.json, which lists them itself.
  const appDirs = getAppTemplateDirs(framework);
  // Only the package names matter here, not the version ranges.
  const automation = new Set(Object.keys(getAutomationDeps("")));
  const appData: TemplateData = {
    ...data,
    scope: "workspace-app",
    appName: `@${data.projectName}/web`,
    devDependencies: Object.fromEntries(
      Object.entries(data.devDependencies).filter(([name]) => !automation.has(name)),
    ),
    workspaceDeps: {
      [`@${data.projectName}/config-typescript`]: "workspace:*",
    },
  };
  const appFiles = renderTemplates(appDirs, appData);
  for (const file of appFiles) {
    // Spread, so a file's other fields (such as `encoding`) carry over.
    files.push({ ...file, relativePath: `apps/web/${file.relativePath}` });
  }
  files.push(...frameworkBinaryFiles(framework, "apps/web/"));
  files.push(...packageManagerRootFiles(data.pm.name, "monorepo"));

  // 3. Static template files (root + docs at monorepo root)
  const staticGroups = getStaticTemplateGroups("monorepo");
  const staticFiles = collectStaticFiles(staticGroups);

  return deduplicateFiles(files, staticFiles);
}

/**
 * Get template directories for app-only templates (no monorepo root, no claude).
 */
export function getAppTemplateDirs(framework: string): string[] {
  const dirs = ["base"];
  switch (framework) {
    case "next.js":
      dirs.push("web-app/next");
      break;
    case "astro":
      dirs.push("content-site/astro");
      break;
    case "capacitor":
      dirs.push("mobile-app/capacitor");
      break;
    case "tauri":
      dirs.push("desktop-app/tauri");
      break;
    case "bun-cli":
      dirs.push("cli-tool");
      break;
    case "library":
      dirs.push("library");
      break;
  }
  return dirs;
}

/**
 * The binary files a framework's app needs beside its templates: the Tauri bundle icons,
 * without which the Rust side does not compile. Base64-encoded. `prefix` is where the
 * app sits in the render: `"apps/web/"` in a monorepo, `""` where the target dir is the
 * app (standalone, workspace-app, workspace-package). Every render path that emits the
 * framework's templates calls this.
 */
export function frameworkBinaryFiles(framework: string, prefix: string): RenderedFile[] {
  const files = framework === "tauri" ? tauriIconFiles() : [];
  return files.map((file) => ({ ...file, relativePath: `${prefix}${file.relativePath}` }));
}

/**
 * The package manager's own config at a project root that owns its install: standalone
 * or monorepo, never a workspace member. bun and npm need nothing here.
 *
 * - yarn: a yarn scaffold pins Yarn 4, which defaults to Plug'n'Play and leaves no
 *   node_modules, while the templates assume one (Biome's `$schema` path, Capacitor's
 *   native paths, commitlint's shared config). `.yarnrc.yml` selects the node-modules linker.
 * - pnpm: a pnpm scaffold pins pnpm 12, which fails the install (ERR_PNPM_IGNORED_BUILDS)
 *   on a dependency build script nobody has ruled on. simple-git-hooks has one, and the
 *   project's own `prepare` script installs the hook, so `allowBuilds` denies it. pnpm reads
 *   settings from `pnpm-workspace.yaml` only, and reads a workspace's projects from that
 *   file's `packages`, never from package.json's `workspaces`: a monorepo root lists the
 *   template's globs there too, or pnpm would link the root alone.
 */
export function packageManagerRootFiles(
  pm: PackageManagerName,
  scope: "standalone" | "monorepo",
): RenderedFile[] {
  if (pm === "yarn") {
    return [{ relativePath: ".yarnrc.yml", content: "nodeLinker: node-modules\n" }];
  }
  if (pm === "pnpm") {
    const packages = scope === "monorepo" ? 'packages:\n  - "apps/*"\n  - "packages/*"\n' : "";
    return [
      {
        relativePath: "pnpm-workspace.yaml",
        content: `${packages}allowBuilds:\n  simple-git-hooks: false\n`,
      },
    ];
  }
  return [];
}

/**
 * Render templates for a workspace app (no root configs like biome.json/.gitignore).
 */
export function renderWorkspaceAppTemplates(framework: string, data: TemplateData): RenderedFile[] {
  const etaFiles = renderTemplates(getAppTemplateDirs(framework), data);
  const excludeInWorkspace = new Set(["biome.json", ".gitignore"]);
  // Workspace scopes get no static files: root/docs belong at the workspace root.
  return [
    ...etaFiles.filter((f) => !excludeInWorkspace.has(f.relativePath)),
    ...frameworkBinaryFiles(framework, ""),
  ];
}

/**
 * Render templates for a workspace package (no root configs like biome.json/.gitignore).
 */
export function renderWorkspacePackageTemplates(
  framework: string,
  data: TemplateData,
): RenderedFile[] {
  const etaFiles = renderTemplates(getAppTemplateDirs(framework), data);
  const excludeInWorkspace = new Set(["biome.json", ".gitignore"]);
  // Workspace scopes get no static files: root/docs belong at the workspace root.
  return [
    ...etaFiles.filter((f) => !excludeInWorkspace.has(f.relativePath)),
    ...frameworkBinaryFiles(framework, ""),
  ];
}
