import type {
  FrameworkConfig,
  PackageManagerConfig,
  PackageManagerName,
  ScaffoldScope,
} from "../schema/scaffold";
import { CI_ACTIONS, FLOOR_RANGES, NODE_CI_VERSION, PACKAGE_MANAGER_VERSIONS } from "./versions";

/**
 * Derived template tokens for use in Eta templates.
 * Maps high-level scaffold inputs to common doc placeholders so that templates
 * can substitute CLI-resolvable values via `<%= it.x %>` instead of leaving
 * `[BRACKET]` placeholders for the user to fill manually.
 */
export interface DerivedTemplateTokens {
  installCommand: string;
  devCommand: string;
  buildCommand: string;
  testCommand: string;
  lintCommand: string;
  runtime: string;
  language: string;
  framework: string;
  toolkitVersion: string;
  date: string;
  releaseDate: string;
  defaultBranch: string;
  licenseType: string;
  floors: Record<string, string>;
  /** The package.json `test` script: `bun test` on bun, `vitest run` elsewhere. */
  testScript: string;
  /** tsconfig `compilerOptions.types`, from {@link tsconfigTypes}. */
  tsTypes: string[];
  /** SHA-pinned GitHub Action references for the scaffold's workflows. */
  ciActions: typeof CI_ACTIONS;
  /** The Node major the scaffold's CI runs on. */
  nodeVersion: string;
  /** The exact version of the selected package manager. */
  pmVersion: string;
  /** The exact Bun version, for CI jobs that need Bun whatever the package manager. */
  bunVersion: string;
  /** The root package.json script that installs the commit hook, from {@link commitHookSetup}. */
  hookScript: CommitHookSetup["script"];
}

export type CommitHookSetup = {
  /** The lifecycle script that runs `simple-git-hooks`. */
  script: "prepare" | "postinstall";
  /** A command to run once per clone, for a root whose install may not run that script. */
  manual?: string;
};

/** Frameworks whose scaffold is built to publish to a registry: a library, and a CLI. */
const PUBLISHABLE_FRAMEWORKS: ReadonlySet<string> = new Set(["library", "bun-cli"]);

/**
 * How a repository root (standalone or monorepo) installs its commit hook.
 *
 * Yarn 2+ does not support `prepare`, so a yarn root installs the hook from `postinstall`,
 * except a standalone publishable one (a library or a CLI): its `postinstall` would run in
 * every consumer's install, `npm i -g` included, where simple-git-hooks (a devDependency) is
 * missing. That root keeps `prepare`, which no registry install runs. A monorepo root is a
 * private workspace root, never published.
 *
 * Since 4.14 Yarn runs no postinstall by default (`enableScripts`), and its docs do not say
 * whether that covers the project's own root, so every yarn root also gets the one-time
 * command, which init prints. `enableScripts` is a security default, left as Yarn sets it. A
 * workspace member gets no hook: the workspace root, which this scaffold did not write, owns it.
 */
export function commitHookSetup(
  pm: PackageManagerName,
  scope: ScaffoldScope,
  framework: string,
): CommitHookSetup {
  if (pm !== "yarn") return { script: "prepare" };
  const script =
    scope === "standalone" && PUBLISHABLE_FRAMEWORKS.has(framework) ? "prepare" : "postinstall";
  const ownsRoot = scope === "standalone" || scope === "monorepo";
  return ownsRoot ? { script, manual: "yarn simple-git-hooks" } : { script };
}

/**
 * The ambient type packages a scaffold's tsconfig names explicitly: the runtime's
 * (`bun` on bun, `node` elsewhere, matching the test runner the deps builder
 * installs), plus `vite/client` for the Vite-built frameworks.
 */
export function tsconfigTypes(framework: string, pm: PackageManagerName): string[] {
  const types = [pm === "bun" ? "bun" : "node"];
  if (framework === "capacitor" || framework === "tauri") types.push("vite/client");
  return types;
}

/**
 * The Cargo names of a Tauri scaffold. `crate` (the package name) is the project name
 * without its `@scope/`, every character outside `[a-z0-9_-]` replaced by `-`, and
 * `app-` in front when it starts with a digit. `lib` is `crate` with `-` as `_` plus
 * `_lib`, the suffix keeping it distinct from the binary's name, which on Windows
 * would otherwise collide (rust-lang/cargo#8519).
 */
export function rustCrateNames(projectName: string): { crate: string; lib: string } {
  const bare = projectName.replace(/^@[^/]+\//, "").replace(/[^a-z0-9_-]/g, "-");
  const crate = /^[0-9]/.test(bare) ? `app-${bare}` : bare;
  return { crate, lib: `${crate.replace(/-/g, "_")}_lib` };
}

const FRAMEWORK_DISPLAY: Record<string, string> = {
  "next.js": "Next.js",
  astro: "Astro",
  capacitor: "Capacitor",
  tauri: "Tauri",
  "bun-cli": "Bun CLI",
  library: "TypeScript Library",
};

/**
 * Derive Eta template tokens from scaffold inputs.
 *
 * @param pm - resolved package manager config
 * @param frameworkConfig - resolved framework config (from decision tree leaf)
 * @param scope - scaffold scope (picks the commit hook script, {@link commitHookSetup})
 * @param toolkitVersion - version of @outputease/toolkit performing the scaffold
 */
export function deriveTemplateTokens(
  pm: PackageManagerConfig,
  frameworkConfig: FrameworkConfig,
  scope: ScaffoldScope,
  toolkitVersion: string,
): DerivedTemplateTokens {
  const today = new Date().toISOString().slice(0, 10);
  const runtime = pm.name === "bun" ? "bun" : "node";

  return {
    installCommand: pm.install,
    devCommand: `${pm.run} dev`,
    buildCommand: `${pm.run} build`,
    testCommand: pm.name === "bun" ? "bun test" : `${pm.run} test`,
    lintCommand: `${pm.run} lint`,
    runtime,
    language: "TypeScript",
    framework: FRAMEWORK_DISPLAY[frameworkConfig.framework] ?? frameworkConfig.framework,
    toolkitVersion,
    date: today,
    releaseDate: today,
    defaultBranch: "main",
    licenseType: "MIT",
    floors: FLOOR_RANGES,
    testScript: pm.name === "bun" ? "bun test" : "vitest run",
    tsTypes: tsconfigTypes(frameworkConfig.framework, pm.name),
    ciActions: CI_ACTIONS,
    nodeVersion: NODE_CI_VERSION,
    pmVersion: PACKAGE_MANAGER_VERSIONS[pm.name],
    bunVersion: PACKAGE_MANAGER_VERSIONS.bun,
    hookScript: commitHookSetup(pm.name, scope, frameworkConfig.framework).script,
  };
}
