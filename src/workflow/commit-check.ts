/**
 * Sets up the commit check in one clone, or says what that would do (contracts/commit-check.md §4;
 * contracts/cli-workflow.md §6; FR-027, FR-028, D8).
 *
 * `setup.cjs` decides, writes and words the advice. This starts it and reads its answer: the JSON
 * for what happened, and its own sentences for the user, so the summary and a run by hand give the
 * same advice in the same words.
 *
 * It is always the package's copy, never the one in the project, which may be somebody else's
 * (research L58). Whatever goes wrong is an answer too, and nothing here throws.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { z } from "zod";
import { MARKER_FILENAME } from "../marker/schema";
import { TEMPLATES_ROOT } from "../templates-root";
import { gitEnv, gitPosition } from "./git";
import { quoted } from "./printable";

/** The project's file that checks a message, and the one that sets the check up in a clone. */
export const COMMIT_CHECK = ".outputease-workflow/commit-msg.cjs";
export const COMMIT_CHECK_SETUP = ".outputease-workflow/setup.cjs";

const SETUP = join(TEMPLATES_ROOT, "workflow", "outputease-workflow", "setup.cjs");
/** It runs git a few times, which is slow on some drives, and must not hold up a run for ever. */
const TIMEOUT_MS = 60_000;

const strings = z.array(z.string()).readonly();

/** What happened, or on a look ahead what would. */
export const commitCheckSchema = z.discriminatedUnion("kind", [
  /** The hook is put in place, and checks each commit in this clone. */
  z.object({ kind: z.literal("install") }),
  /**
   * It is there already. Its files are brought up to date if they are not, but for a launcher whose text
   * is the user's. `advice` then says so, and what to do where git skips it.
   */
  z.object({ kind: z.literal("current"), advice: strings.optional() }),
  /** Another tool runs the hooks, or the user has a hook or a commitlint. Nothing is changed. */
  z.object({
    kind: z.literal("skip"),
    /** What was found, in words that follow "because". */
    reason: z.string(),
    /** The same as data: a tool's name, a setting's value or a path. */
    detail: z.string(),
    /** The lines to add. Empty when there is nothing to add. They are in `advice` too. */
    lines: strings,
    /** The project's own commitlint configuration, whatever was found, or null (L62). */
    ownCommitlint: z.string().nullable(),
    /**
     * The command that turns the line on in this clone, for a hook that other repositories run too, where
     * that is still to be done (L74). It is in `advice` as well.
     */
    turnOn: z.string().optional(),
    /** What to do, line by line and ready to print: what to add and where, and what to delete. */
    advice: strings,
    /** Whether an earlier setup's hook is still there. `advice` then names what to delete. */
    staleLauncher: z.boolean(),
  }),
  z.object({
    kind: z.literal("fail"),
    /** Why, in words that follow "because", without a full stop at the end. */
    reason: z.string(),
    /** What to do before trying again, line by line. It can be empty. */
    advice: strings,
  }),
]);
export type CommitCheck = Readonly<z.infer<typeof commitCheckSchema>>;

/** A look ahead in a folder that the run makes a repository first: nobody can tell before that. */
export type CommitCheckAhead = CommitCheck | { readonly kind: "after-git-init" };

/** An update does not set the check up where the project's own copy of a file of it is gone (FR-043). */
export const commitCheckNotRunSchema = z.object({
  kind: z.literal("not-run"),
  /** As for a failure. */
  reason: z.string(),
  /** What is so meanwhile, and how to get the file back, line by line. */
  advice: strings,
});
export type CommitCheckNotRun = Readonly<z.infer<typeof commitCheckNotRunSchema>>;

/** What is so while a file is missing. The launcher has the clone's copy, and needs neither. */
const MEANWHILE = {
  [COMMIT_CHECK_SETUP]:
    "If the check is set up in this clone already, it goes on checking each commit.",
  [COMMIT_CHECK]:
    "A hook of another tool that runs that file stops every commit until the file is back.",
} as const;

/**
 * What an update says where `path` is not in the project. `kept` is the record's list: with the path
 * in it, the user had a file of their own there, which git may never have seen.
 */
export function commitCheckNotRun(
  path: keyof typeof MEANWHILE,
  kept: readonly string[],
): CommitCheckNotRun {
  const again = (list: string, what: string) =>
    `take ${what} out of \`${list}\` in ${MARKER_FILENAME}, then run \`outputease update\` again, which adds the file back.`;
  const ways = kept.includes(path)
    ? [`To set it up, ${again("kept", "that path")}`]
    : [
        `To set it up, run \`git checkout HEAD -- ${path}\`, then run \`outputease update\` again.`,
        `If git does not know that file, ${again("files", "its entry")}`,
      ];
  return { kind: "not-run", reason: `${path} is missing`, advice: [MEANWHILE[path], ...ways] };
}

const base = {
  hooksDir: z.string().optional(),
  lines: z.array(z.string()),
  staleLauncher: z.boolean(),
};
/** A `reason` is a code for other programs. The user gets the script's words for it instead. */
const because = { ...base, reason: z.string(), detail: z.string() };
/** The script's `--json` object. Strict, because both sides are this package's. */
const answerSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    ...base,
    outcome: z.enum(["installed", "would-install", "already-installed"]),
    hooksDir: z.string(),
  }),
  z.strictObject({
    ...because,
    outcome: z.enum(["skipped", "would-skip"]),
    turnOn: z.string().optional(),
    ownCommitlint: z.string().optional(),
  }),
  z.strictObject({ ...because, outcome: z.literal("failed") }),
]);
type Answer = z.infer<typeof answerSchema>;

function readAnswer(stdout: string): Answer | null {
  try {
    return answerSchema.safeParse(JSON.parse(stdout)).data ?? null;
  } catch {
    return null;
  }
}

/** How each line of the script's own words that starts a message begins. */
const SPEAKS = "commit message check";
/** What the script says of its own writes. In the summary of a whole setup it would be wrong. */
const OF_ITSELF =
  /^(?:Nothing was changed\.$|Dry run: nothing was written\.$|The clone's copy of the check at |The launcher (?:was rewritten|differs) )/;

/** The script's words: a first line that ends in the reason, then the advice. */
function readWords(stderr: string): { reason: string; advice: string[] } {
  const lines = stderr.trimEnd().split(/\r?\n/);
  // A program that stands in for `node`, as version managers do, can have said something first.
  const at = Math.max(
    lines.findIndex((line) => line.startsWith(SPEAKS)),
    0,
  );
  const [first = "", ...rest] = lines.slice(at);
  const why = /, because (.*)$/.exec(first)?.[1] ?? first;
  return {
    reason: why.replace(/\.$/, ""),
    advice: rest.filter((line) => !OF_ITSELF.test(line)),
  };
}

/** The line of a crash that says what it was, where there is one. */
function complaint(stderr: string): string {
  const lines = stderr.split(/\r?\n/).filter((line) => line.trim() !== "");
  const line = lines.find((text) => /^\w*Error\b/.test(text)) ?? lines[0];
  return line === undefined ? "" : `: ${line.trim().replace(/\.$/, "")}`;
}

/**
 * The script runs with the project as its folder, and node first loads what NODE_OPTIONS names,
 * which can be a file there. A `node.exe` of the project's is never started: Bun looks for a bare name
 * in the PATH alone, on Windows too. The script finds git in the PATH by itself (L74).
 */
function scriptEnv(): NodeJS.ProcessEnv {
  const env = gitEnv();
  delete env.NODE_OPTIONS;
  return env;
}

function runScript(dir: string, dryRun: boolean, timeoutMs: number): CommitCheck {
  const position = gitPosition(dir);
  if (position.kind === "inside") {
    // The script would set the check up there, for commits that have nothing to do with the project.
    // The project's copy of it, which /first-run starts, stops there with the same words.
    return {
      kind: "fail",
      reason: `this folder is inside the git repository ${quoted(position.top)}, and the check would apply to every commit there`,
      advice: [
        "If this project should be a repository of its own, run `git init` in this folder first.",
        "If it belongs to that repository, set the workflow up in its top folder instead.",
      ],
    };
  }
  const { error, status, signal, stdout, stderr } = spawnSync(
    "node",
    [SETUP, ...(dryRun ? ["--dry-run"] : []), "--json"],
    { cwd: dir, env: scriptEnv(), encoding: "utf8", timeout: timeoutMs },
  );
  if (error !== undefined && error !== null) {
    return (error as NodeJS.ErrnoException).code === "ETIMEDOUT"
      ? { kind: "fail", reason: `it did not finish within ${timeoutMs / 1000} seconds`, advice: [] }
      : {
          kind: "fail",
          reason: `Node.js could not be started (${error.message})`,
          advice: ["Make sure that `node` works in this terminal."],
        };
  }

  const answer = readAnswer(stdout);
  if (answer?.outcome === "failed") return { kind: "fail", ...readWords(stderr) };
  if (answer !== null && status === 0) {
    switch (answer.outcome) {
      case "already-installed": {
        const { advice } = readWords(stderr);
        return { kind: "current", ...(advice.length > 0 ? { advice } : {}) };
      }
      case dryRun ? "would-install" : "installed":
        return { kind: "install" };
      case dryRun ? "would-skip" : "skipped": {
        const { detail, lines, ownCommitlint = null, turnOn, staleLauncher } = answer;
        const words = readWords(stderr);
        return { kind: "skip", ...words, detail, lines, ownCommitlint, turnOn, staleLauncher };
      }
    }
  }
  const ended = status === null ? `signal ${signal}` : `exit ${status}`;
  return {
    kind: "fail",
    reason: `its setup script gave no result that can be used (${ended})${complaint(stderr)}`,
    advice: [],
  };
}

/**
 * Sets up the commit check in the clone whose work tree has its top at `dir`. It fails, with nothing
 * written, where `dir` is a folder further down in one.
 */
export function setUpCommitCheck(dir: string, timeoutMs = TIMEOUT_MS): CommitCheck {
  return runScript(dir, false, timeoutMs);
}

/** What `setUpCommitCheck` would do. Read-only. `gitInit`: whether the run starts with that. */
export function probeCommitCheck(
  project: { readonly dir: string; readonly gitInit: false },
  timeoutMs?: number,
): CommitCheck;
export function probeCommitCheck(
  project: { readonly dir: string; readonly gitInit: boolean },
  timeoutMs?: number,
): CommitCheckAhead;
export function probeCommitCheck(
  { dir, gitInit }: { readonly dir: string; readonly gitInit: boolean },
  timeoutMs = TIMEOUT_MS,
): CommitCheckAhead {
  // The script would find no repository there, or answer for the one around the folder.
  return gitInit ? { kind: "after-git-init" } : runScript(dir, true, timeoutMs);
}
