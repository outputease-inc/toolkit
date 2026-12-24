import type { DevStackEntry, DevStackRoute } from "../schema/dev-stacks";
import type { ResolvedStack } from "../schema/scaffold";
import { envLocalPath } from "./env-local-template";

/**
 * Framework public-var prefix for the project's primary leaf route.
 * Total over the DevStackRoute enum; keyed on the PROJECT route
 * (stack.route), never a tool's own entry.route.
 */
export function clientPrefix(route: DevStackRoute): string {
  switch (route) {
    case "framework:nextjs":
      return "NEXT_PUBLIC_";
    case "framework:astro":
      return "PUBLIC_";
    case "platform:capacitor":
    case "platform:tauri":
      return "VITE_";
    default:
      return "";
  }
}

const preamble = (localPath: string) => `# Environment Variables
# Reference catalog of the env vars this project uses.
# Put real values in ${localPath} (git-ignored); never commit real secrets.

# Application
# APP_ENV=development
# PORT=3000`;

/**
 * Build a stack-aware environment example file from the resolved stack.
 * Always non-empty: the preamble + Application block ship even for a
 * zero-env stack, so the scaffold always writes a valid file.
 *
 * @param localPath - the file that takes the real values, from the project's root
 */
export function buildEnvExample(
  stack: ResolvedStack,
  localPath: string = envLocalPath("standalone"),
): string {
  const prefix = clientPrefix(stack.route);
  const emitted = new Set<string>();
  const blocks: string[] = [];

  const withEnv = stack.tools
    .filter(
      (t): t is DevStackEntry & { env: NonNullable<DevStackEntry["env"]> } =>
        Array.isArray(t.env) && t.env.length > 0,
    )
    .sort((a, b) => a.tool.localeCompare(b.tool));

  for (const t of withEnv) {
    const lines = [`# ${t.tool}`];
    let wrote = false;
    for (const v of t.env) {
      const name = `${v.clientExposed ? prefix : ""}${v.name}`;
      if (emitted.has(name)) continue;
      emitted.add(name);
      lines.push(`# ${v.purpose}`);
      if (v.whereToGet) lines.push(`# where to get: ${v.whereToGet}`);
      lines.push(`${name}=`);
      wrote = true;
    }
    if (wrote) blocks.push(lines.join("\n"));
  }

  return `${[preamble(localPath), ...blocks].join("\n\n")}\n`;
}
