import { existsSync } from "node:fs";
import { join } from "node:path";
import { readMarkerSync } from "../marker/read";
import type { PackageManagerName } from "../schema/scaffold";
import { managerByFiles } from "../update/legacy-scaffold";
import { withAncestors } from "./detect";

/** What installs a package for the whole machine. */
export const ADD_GLOBAL: Record<PackageManagerName, string> = {
  bun: "bun add -g",
  npm: "npm install -g",
  pnpm: "pnpm add -g",
  yarn: "yarn global add",
};

/** What adds a dev dependency to a project, and what runs a program the project has installed. */
const IN_PROJECT: Record<PackageManagerName, { add: string; run: string }> = {
  bun: { add: "bun add -d", run: "bunx" },
  npm: { add: "npm install -D", run: "npx" },
  pnpm: { add: "pnpm add -D", run: "pnpm exec" },
  yarn: { add: "yarn add -D", run: "yarn" },
};

/** The package manager that the record in `dir` names. */
function recordedPackageManager(dir: string): PackageManagerName | undefined {
  const read = readMarkerSync(dir);
  return read.ok ? read.marker.scaffold?.pm : undefined;
}

/** The package manager by the record in `dir`, or else by its other files. What cannot be read names none. */
function packageManagerOf(dir: string): PackageManagerName | undefined {
  for (const find of [recordedPackageManager, managerByFiles]) {
    try {
      const pm = find(dir);
      if (pm) return pm;
    } catch {
      // This is only advice.
    }
  }
  return undefined;
}

/**
 * The package manager of the project `dir`. A package of a workspace has its record or its lock file in a
 * folder above it. Where nothing names one, it is Bun, as `init` has it.
 */
export function projectManager(dir: string): PackageManagerName {
  for (const at of withAncestors(dir)) {
    const pm = packageManagerOf(at);
    if (pm) return pm;
  }
  return "bun";
}

/**
 * The commands for the package `spec` in the project `dir`: one that makes it a dev dependency there,
 * and what runs its program from then on.
 */
export function projectCommands(dir: string, spec: string): { add: string; run: string } {
  const pm = projectManager(dir);
  const { add, run } = IN_PROJECT[pm];
  // pnpm refuses to add to the root of a workspace without it, and takes it in a project alone too.
  const atRoot = pm === "pnpm" && existsSync(join(dir, "pnpm-workspace.yaml"));
  return { add: `${add}${atRoot ? " -w" : ""} ${spec}`, run };
}
