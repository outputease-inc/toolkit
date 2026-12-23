/**
 * What a workflow setup needs on the machine: git, and Node.js itself (research R5; D7, L6).
 *
 * The toolkit runs on Bun, so it can be running where Node.js is missing, but the guards and the
 * commit check run on Node.js later, without it. Unlike `init`'s check of an app's runtime, this
 * one has no "continue anyway": a project set up without either would block every commit.
 */
import { type PrereqResult, runPrereqCheck } from "../scaffold/preflight";
import { isGitAvailable } from "../speckit/install";
import { WORKFLOW_GIT_PREREQ, WORKFLOW_NODE_PREREQ } from "../tree/prereqs";
import type { PrereqCheck } from "../tree/schema";
import type { Refusal } from "./situation";

/** What is wrong with the machine's Node.js, or null. */
function nodeFault(): string | null {
  const found: PrereqResult = runPrereqCheck(WORKFLOW_NODE_PREREQ);
  // Bun puts a `node` of its own on the PATH where there is none, for example under `bunx`. It
  // answers "object" here, and it is gone once the toolkit exits.
  const probe = runPrereqCheck({
    ...WORKFLOW_NODE_PREREQ,
    detect: { kind: "binary", cmd: "node", args: ["-p", "typeof Bun"] },
  });
  const answer = probe.version;
  if (!probe.available && found.version === undefined) return "Node.js was not found.";
  if (answer !== "undefined") {
    return "Node.js was not found: the `node` command here is a stand-in that Bun provides.";
  }
  if (found.available) return null;
  return `Node.js is too old. ${found.reason ?? "It gives no version number"}.`;
}

function install({ installHint: { command, url } }: PrereqCheck): string {
  return command === undefined
    ? `Install it from ${url}`
    : `Install it with \`${command}\`, or from ${url}`;
}

/** Null when the machine has both, else the refusal, which names everything that is missing. */
export function workflowPreflight(): Refusal | null {
  const faults: string[] = [];
  // Not `runPrereqCheck`: this one also looks where a git installed a moment ago is on Windows.
  if (!isGitAvailable()) faults.push(`git was not found. ${install(WORKFLOW_GIT_PREREQ)}`);
  const node = nodeFault();
  if (node !== null) faults.push(`${node} ${install(WORKFLOW_NODE_PREREQ)}`);
  if (faults.length === 0) return null;
  return {
    kind: "refuse",
    exitCode: 3,
    message: [
      `${WORKFLOW_NODE_PREREQ.reason}, so nothing was changed.`,
      ...faults.map((fault) => `  ${fault}`),
      "When that is done, open a new terminal and run this command again.",
    ].join("\n"),
  };
}
