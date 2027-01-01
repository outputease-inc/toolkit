import type {
  FrameworkConfig,
  PackageManagerConfig,
  PackageManagerName,
  ScaffoldScope,
} from "../schema/scaffold";
import { JAVA_FLOOR } from "../tree/prereqs";
import { envLocalPath } from "./env-local-template";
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
  /** Runs every test. At a monorepo's root that is the `test` script, which is turbo's. */
  testCommand: string;
  /** Runs one test file, from the folder of the package that has it. */
  testFileCommand: string;
  /** The name of the test runner that `testScript` starts. */
  testRunner: "Bun test" | "Vitest";
  lintCommand: string;
  checkCommand: string;
  /** Checks every installed package for known vulnerabilities: a command of the manager's own. */
  auditCommand: string;
  /** What the `dev` and `build` scripts do in this framework's scaffold, told at its root. */
  scriptNotes: ScriptNotes;
  /** The same, told in the package's own folder, which in a new monorepo is `apps/web`. */
  packageScriptNotes: ScriptNotes;
  runtime: string;
  language: string;
  framework: string;
  toolkitVersion: string;
  date: string;
  releaseDate: string;
  defaultBranch: string;
  floors: Record<string, string>;
  /** The package.json `test` script: `bun test` on bun, `vitest run` elsewhere. */
  testScript: string;
  /** tsconfig `compilerOptions.types`, from {@link tsconfigTypes}. */
  tsTypes: string[];
  /** SHA-pinned GitHub Action references for the scaffold's workflows. */
  ciActions: typeof CI_ACTIONS;
  /** The Node major the scaffold's CI runs on. */
  nodeVersion: string;
  /** The JDK major that a mobile project asks for, to build its Android app. */
  javaVersion: string;
  /** The exact version of the selected package manager. */
  pmVersion: string;
  /** The exact Bun version, for CI jobs that need Bun whatever the package manager. */
  bunVersion: string;
  /** The root package.json script that installs the commit hook, from {@link commitHookSetup}. */
  hookScript: CommitHookSetup["script"];
  /** What a person runs once per clone where the install may not run that script. */
  hookCommand: CommitHookSetup["manual"];
  /** What the commit hook runs, from {@link commitCheckCommand}. */
  commitCheck: string;
  /** The version with which a monorepo's packages name each other. npm refuses `workspace:`. */
  internalRange: "workspace:*" | "*";
  /** The local env file, from the project's root: {@link envLocalPath}. */
  envLocal: string;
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
 * What a commit-msg hook runs to have commitlint check the message. git names the message's file, in a
 * linked worktree by its whole path, which can have blanks in it.
 */
export function commitCheckCommand(pm: PackageManagerConfig): string {
  return `${pm.exec} commitlint --edit "$1"`;
}

/**
 * What generates a project's agent files after a change in `.agents/`. A member of a workspace has
 * no script for it (`hasScript`), and no toolkit among its packages. `claude/CLAUDE.md.eta` names the
 * same commands.
 */
export function generateAgentsCommand(pm: PackageManagerConfig, hasScript: boolean): string {
  if (hasScript) return `${pm.run} agents:generate`;
  return `${pm.name === "bun" ? "bunx" : "npx"} @outputease/toolkit@latest agents generate`;
}

/**
 * The ambient type packages a scaffold's tsconfig names explicitly: the runtime's
 * (`bun` on bun, `node` elsewhere, matching the test runner the deps builder
 * installs), plus `vite/client` for the Vite-built frameworks. A CLI is always `bun`: its
 * scripts build and run it with Bun, whatever installs its packages.
 */
export function tsconfigTypes(framework: string, pm: PackageManagerName): string[] {
  const types = [pm === "bun" || framework === "bun-cli" ? "bun" : "node"];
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

/** The folders of a new monorepo's own packages, which are their names too. */
const MONOREPO_MEMBERS: ReadonlySet<string> = new Set(["web", "config-typescript"]);

/**
 * The npm scope that a new monorepo's packages share: the project's own where its name has one, and else
 * its name. Yarn refuses two packages of one name, so in `@acme/web`, whose app would be called the same,
 * it is `@acme-web`.
 */
export function memberScope(projectName: string): string {
  if (!projectName.startsWith("@")) return `@${projectName}`;
  const [scope = "", name = ""] = projectName.split("/");
  return MONOREPO_MEMBERS.has(name) ? `${scope}-${name}` : scope;
}

const FRAMEWORK_DISPLAY: Record<string, string> = {
  "next.js": "Next.js",
  astro: "Astro",
  capacitor: "Capacitor",
  tauri: "Tauri",
  "bun-cli": "Bun CLI",
  library: "TypeScript Library",
};

export type ScriptNotes = { dev: string; build: string };

/** `dist` is the folder that the build writes, as the reader of the notes finds it. */
function scriptNotes(framework: string, dist: string): ScriptNotes {
  switch (framework) {
    case "astro":
      return { dev: "Start the dev server", build: `Build the site into ${dist}` };
    case "capacitor":
      return { dev: "Start the web app's dev server", build: `Build the web app into ${dist}` };
    case "tauri":
      return { dev: "Start the desktop app in development", build: "Build the desktop installers" };
    case "bun-cli":
      return { dev: "Run the CLI from source", build: `Bundle the CLI into ${dist}` };
    case "library":
      return { dev: "Rebuild on every change", build: `Compile into ${dist}` };
    default:
      return { dev: "Start the dev server", build: "Build for production" };
  }
}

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
  const testScript = pm.name === "bun" ? "bun test" : "vitest run";
  const packageTest = pm.name === "bun" ? "bun test" : `${pm.run} test`;
  // npm keeps a script's arguments for itself unless `--` comes before them.
  const fileArgument = pm.name === "npm" ? "-- <file>" : "<file>";
  const monorepo = scope === "monorepo";
  const commitHook = commitHookSetup(pm.name, scope, frameworkConfig.framework);

  return {
    installCommand: pm.install,
    devCommand: `${pm.run} dev`,
    buildCommand: `${pm.run} build`,
    testCommand: monorepo ? `${pm.run} test` : packageTest,
    testFileCommand: `${packageTest} ${fileArgument}`,
    testRunner: testScript === "bun test" ? "Bun test" : "Vitest",
    lintCommand: `${pm.run} lint`,
    // Yarn 1 has a `check` of its own, which passes without Biome. A root can meet Yarn 1 too:
    // without Corepack, a release before 1.22.20 ignores the version that package.json pins.
    checkCommand: pm.name === "yarn" ? "yarn run check" : `${pm.run} check`,
    // Yarn's looks at one package's direct dependencies unless it is told to go further.
    auditCommand: pm.name === "yarn" ? "yarn npm audit --all --recursive" : `${pm.name} audit`,
    scriptNotes: scriptNotes(frameworkConfig.framework, monorepo ? "apps/web/dist/" : "dist/"),
    packageScriptNotes: scriptNotes(frameworkConfig.framework, "dist/"),
    runtime,
    language: "TypeScript",
    framework: FRAMEWORK_DISPLAY[frameworkConfig.framework] ?? frameworkConfig.framework,
    toolkitVersion,
    date: today,
    releaseDate: today,
    defaultBranch: "main",
    floors: FLOOR_RANGES,
    testScript,
    tsTypes: tsconfigTypes(frameworkConfig.framework, pm.name),
    ciActions: CI_ACTIONS,
    nodeVersion: NODE_CI_VERSION,
    javaVersion: JAVA_FLOOR,
    pmVersion: PACKAGE_MANAGER_VERSIONS[pm.name],
    bunVersion: PACKAGE_MANAGER_VERSIONS.bun,
    hookScript: commitHook.script,
    hookCommand: commitHook.manual,
    commitCheck: commitCheckCommand(pm),
    internalRange: pm.name === "npm" ? "*" : "workspace:*",
    envLocal: envLocalPath(scope),
  };
}
