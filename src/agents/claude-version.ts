import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { HOOK_REQUIREMENTS } from "../facts";
import { MOST_BYTES, readPlainFile } from "../plain-file";
import { userEnv } from "../platform";
import { compareSemver } from "../version/compare";
import { claudeHookFile } from "./claude-settings";
import { CLAUDE_GUARD_HOOK_FILES } from "./guard-files";

/**
 * Whether the Claude Code on this machine is too old for the guards of a project. Nothing else tells the
 * user: an older one starts `node` with no script, which fails, and lets each call pass.
 */

/** The most arguments of a hook that are looked at. A guard has one or two. */
const MOST_ARGS = 1_000;

/** A hook in exec form. Every version starts one of the other form, which is a line for a shell. */
const execHookSchema = z.object({
  command: z.string(),
  args: z.array(z.string()).max(MOST_ARGS),
  onFailure: z.string().optional(),
});
/** What cannot be read is left out: the file is the user's too, and can have a hook of any other kind. */
const settingsSchema = z.object({
  hooks: z.record(
    z.string(),
    z.array(
      z.object({ hooks: z.array(execHookSchema.nullable().catch(null)) }).catch({ hooks: [] }),
    ),
  ),
});

/** A workflow project has the guards under names that end in `.cjs`. */
const GUARDS: ReadonlySet<string> = new Set(
  CLAUDE_GUARD_HOOK_FILES.flatMap((file) => [file, file.replace(/\.js$/, ".cjs")]),
);

/** The guards in exec form that Claude Code starts in this project. */
function guardsOf(projectDir: string): z.infer<typeof execHookSchema>[] {
  let settings: unknown;
  try {
    const path = join(projectDir, ".claude", "settings.json");
    settings = JSON.parse(readPlainFile(path, MOST_BYTES, "json").toString());
  } catch {
    return [];
  }
  return Object.values(settingsSchema.safeParse(settings).data?.hooks ?? {})
    .flat()
    .flatMap((group) => group.hooks)
    .filter((hook) => hook !== null)
    .filter((hook) => GUARDS.has(claudeHookFile(hook) ?? ""));
}

/** The version that `claude` gives itself, or null where there is none, or it says something else. */
function installedVersion(): string | null {
  const { status, stdout } = spawnSync("claude", ["--version"], {
    ...{ stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", env: userEnv() },
    // It is only advice, so nobody waits long for it.
    ...{ timeout: 3_000, killSignal: "SIGKILL" },
  });
  if (status !== 0) return null;
  const said = stripVTControlCharacters(stdout);
  return /^(\d+\.\d+\.\d+)\S* \(Claude Code\)/.exec(said)?.[1] ?? null;
}

/**
 * What to tell the user once a command has written the project's Claude Code settings, or kept them. Null
 * where the Claude Code here is new enough or missing, and where no guard asks for a version.
 */
export function claudeVersionWarning(projectDir: string): string | null {
  const guards = guardsOf(projectDir);
  if (guards.length === 0) return null;
  const version = installedVersion();
  if (version === null) return null;
  const { claudeCode, claudeCodeBlocks } = HOOK_REQUIREMENTS;
  const update = "To update Claude Code, run `claude update`.";
  if (compareSemver(version, claudeCode) < 0) {
    return `Claude Code ${version} is installed here, and the guards for secret files do not run in it. They need ${claudeCode} or later. ${update}`;
  }
  const blocks = guards.some((hook) => hook.onFailure === "block");
  if (blocks && compareSemver(version, claudeCodeBlocks) < 0) {
    return `Claude Code ${version} is installed here. Where a guard for secret files cannot start, for example without Node.js, that version lets the call pass. From ${claudeCodeBlocks} on, Claude Code stops it. ${update}`;
  }
  return null;
}
