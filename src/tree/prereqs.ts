import { NODE_CI_VERSION } from "../scaffold/versions";
import type { PrereqCheck } from "./schema";

/**
 * Shared `PrereqCheck` constants reused across leaves and runtime mappings.
 *
 * Adding a new toolkit-wide prereq:
 *   1. Add a `const FOO_PREREQ: PrereqCheck = { ... }` here.
 *   2. Reference it from any leaf's `prerequisites: [FOO_PREREQ, ...]` array
 *      in `tree/definition.ts`, OR from a runtime entry in
 *      `tree/additive-routes.ts:RUNTIME_PREREQ_MAPPINGS`.
 *
 * Adding a new detector kind (e.g. `deno`, `cargo-with-version`):
 *   1. Extend `prereqIdSchema` in `tree/schema.ts` with the new discriminator.
 *   2. Handle the new kind in `runPrereqCheck` in `scaffold/preflight.ts`.
 *   3. Add a constant here if it's reusable across leaves.
 *
 * Adding a new runtime option (e.g. Deno):
 *   1. Add the option to `RUNTIME_QUESTION.options` in `additive-routes.ts`.
 *   2. Add an entry to `RUNTIME_PREREQ_MAPPINGS` with the runtime's prereqs
 *      and any leaf-level prereq kinds the runtime supersedes (e.g. picking
 *      Deno would supersede both `"bun"` and `"node"` detect kinds).
 */

export const BUN_PREREQ: PrereqCheck = {
  name: "Bun",
  detect: { kind: "bun" },
  severity: "required",
  reason: "Bun is the runtime + package manager + test runner for this stack",
  installHint: {
    url: "https://bun.sh",
    command:
      process.platform === "win32"
        ? 'powershell -c "irm bun.sh/install.ps1 | iex"'
        : "curl -fsSL https://bun.sh/install | bash",
  },
};

export const NODE_PREREQ: PrereqCheck = {
  name: `Node.js ${NODE_CI_VERSION}+`,
  detect: { kind: "node", minVersion: `${NODE_CI_VERSION}.0.0` },
  severity: "required",
  reason: "Node was selected as the runtime for this project",
  installHint: {
    url: "https://nodejs.org",
    command:
      process.platform === "win32"
        ? "winget install OpenJS.NodeJS.LTS"
        : `Install Node.js ${NODE_CI_VERSION} or later from your platform package manager or https://nodejs.org`,
  },
};

/** The same Node.js, for a project whose own runtime is Bun. */
export const HOOKS_NODE_PREREQ: PrereqCheck = {
  ...NODE_PREREQ,
  reason: "The safety hooks and the commit check run on it",
};

export const PNPM_PREREQ: PrereqCheck = {
  name: "pnpm",
  detect: { kind: "pnpm" },
  severity: "required",
  reason: "pnpm is the package manager for the Node runtime path",
  installHint: {
    url: "https://pnpm.io/installation",
    command: "npm install -g pnpm",
  },
};

/** Capacitor 8 compiles its own Android code as Java 21, which an older JDK cannot do. */
export const JAVA_FLOOR = "21";

/** Capacitor 8 brings Gradle 8.14, which runs on Java 24 at most. Capacitor 9 has a later Gradle. */
const JAVA_LIMIT = "25";

export const JAVA_PREREQ: PrereqCheck = {
  name: `Java JDK ${JAVA_FLOOR}`,
  detect: { kind: "java", minVersion: JAVA_FLOOR, belowVersion: JAVA_LIMIT },
  severity: "recommended",
  reason: "required by the Android Gradle build",
  installHint: {
    // Without a version the page offers the newest one first.
    url: `https://adoptium.net/temurin/releases/?version=${JAVA_FLOOR}`,
    command:
      process.platform === "win32"
        ? `winget install EclipseAdoptium.Temurin.${JAVA_FLOOR}.JDK`
        : `Install JDK ${JAVA_FLOOR} via your platform package manager or from the page below`,
  },
};

const WORKFLOW_REASON = "The guards and the commit check need git and Node.js";

/**
 * Lower than what an app project asks for: a workflow setup joins a project that has a Node.js
 * version of its own, or none, and its scripts need no more. The commit hook in `setup.cjs` and
 * the README name this number too.
 */
const WORKFLOW_NODE_FLOOR = "20";

/** What `outputease workflow` needs on the machine, whatever language the project is in. */
export const WORKFLOW_GIT_PREREQ: PrereqCheck = {
  name: "git",
  detect: { kind: "binary", cmd: "git", args: ["--version"] },
  severity: "required",
  reason: WORKFLOW_REASON,
  installHint: {
    url: "https://git-scm.com/downloads",
    ...(process.platform === "win32" ? { command: "winget install --id Git.Git" } : {}),
  },
};

export const WORKFLOW_NODE_PREREQ: PrereqCheck = {
  name: `Node.js ${WORKFLOW_NODE_FLOOR}+`,
  detect: { kind: "node", minVersion: `${WORKFLOW_NODE_FLOOR}.0.0` },
  severity: "required",
  reason: WORKFLOW_REASON,
  installHint: {
    url: NODE_PREREQ.installHint.url,
    ...(process.platform === "win32" ? { command: NODE_PREREQ.installHint.command } : {}),
  },
};
