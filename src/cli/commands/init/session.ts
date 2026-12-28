import pkg from "../../../../package.json" with { type: "json" };
import { getOptionalPluginEntries, resolveAgentStack } from "../../../scaffold/agent-context";
import { listAgentTargetChoices, primarySpecKitIntegration } from "../../../scaffold/agent-seed";
import { buildScaffoldPlan, summaryOptions } from "../../../scaffold/scaffold-plan";
import { agentAdvice, firstRunAdvice, nextSteps, specKitReady } from "../../../scaffold/summary";
import type { AgentTargetId } from "../../../schema/agent-targets";
import { outsideNotice } from "../../../speckit/outside";
import {
  type AdditiveRouteQuestion,
  BACKEND_QUESTION,
  RUNTIME_QUESTION,
} from "../../../tree/additive-routes";
import { DECISION_TREE, DECISION_TREE_LEAVES } from "../../../tree/definition";
import { choicesAt, getNodeById, onlyOption, takenAlone } from "../../../tree/traversal";
import { pluginChoices, routeChoices } from "./prompts";
import {
  AGENTS_QUESTION,
  AGENTS_TICKED,
  done,
  MADE_FIRST_COMMIT,
  NEW_PROJECT_SCOPES,
  NEXT_STEPS,
  PLUGINS_QUESTION,
  SCOPE_QUESTION,
  SPEC_KIT_DONE,
  SPEC_KIT_QUESTION,
  SPEC_KIT_STARTS,
  TITLE,
} from "./text";

/** One thing that `outputease init` asks or prints. An empty line is a mark on the step after it. */
export type SessionStep =
  | {
      kind: "question";
      id: string;
      message: string;
      /** clack shows a hint only on the row under the cursor, and on the ticked ones of many. */
      options: { label: string; hint?: string }[];
      /** Whether more than one can be chosen. */
      multiple: boolean;
      /** The labels that are chosen before the user does anything. */
      preselected: string[];
      /** The labels that the user leaves with. */
      answers: string[];
    }
  | {
      /**
       * `info` and `step` are clack's lines, inside its frame. The others come after it: `success` is
       * green, `command` is one to run, and a `note` belongs to the command before it.
       */
      kind: "info" | "step" | "success" | "heading" | "command" | "note" | "text";
      text: string;
      /** init prints an empty line before it. */
      gapBefore?: true;
    };

/** A whole run of `outputease init <name>`. */
export type InitSession = { name: string; intro: string; steps: SessionStep[]; outro: string };

/** The one path that the session shows. */
const NAME = "my-app";
const PROJECT_TYPE = "web-app";
const RUNTIME = "bun";
const BACKEND = "supabase";
const AGENTS: AgentTargetId[] = ["claude", "codex", "opencode", "cursor"];
const PLUGINS = ["superpowers", "coderabbit", "figma"];
const SCOPE = "standalone";

type Choice = { value: string; label: string; hint?: string | undefined };

function question(
  { id, message, choices }: { id: string; message: string; choices: readonly Choice[] },
  answers: string | readonly string[],
  ticked: readonly string[] = [],
): SessionStep {
  const labels = (values: readonly string[]) =>
    values.map((value) => {
      const choice = choices.find((c) => c.value === value);
      if (!choice) throw new Error(`"${message}" does not offer ${value}`);
      return choice.label;
    });
  return {
    kind: "question",
    id,
    message,
    options: choices.map(({ label, hint }) => ({ label, ...(hint === undefined ? {} : { hint }) })),
    multiple: typeof answers !== "string",
    preselected: labels(ticked),
    answers: labels([answers].flat()),
  };
}

/** The questions about the kind of project, down to its leaf. Only the first has more than one answer. */
function treeSteps(): { steps: SessionStep[]; leafId: string } {
  const steps: SessionStep[] = [];
  let node: (typeof DECISION_TREE)[number] | undefined = DECISION_TREE[0];
  while (node) {
    const only = onlyOption(node);
    const { id, question: message } = node;
    steps.push(
      only
        ? { kind: "info", text: takenAlone(message, only) }
        : question({ id, message, choices: choicesAt(node) }, PROJECT_TYPE),
    );
    const taken = only ?? node.options.find(({ value }) => value === PROJECT_TYPE);
    if (!taken?.next) {
      const leaf = taken && DECISION_TREE_LEAVES[taken.value];
      if (!leaf) break;
      return { steps, leafId: leaf.id };
    }
    node = getNodeById(taken.next);
  }
  throw new Error(`The decision tree has no way from ${PROJECT_TYPE} to a project`);
}

/** Lines that init prints together, after an empty one. */
function group(...lines: Exclude<SessionStep, { kind: "question" }>[]): SessionStep[] {
  return lines.map((line, i) => (i === 0 ? { ...line, gapBefore: true } : line));
}

const routeQuestion = (asked: AdditiveRouteQuestion, answer: string): SessionStep =>
  question({ id: asked.id, message: asked.question, choices: routeChoices(asked) }, answer);

/** clack's own words for a yes or no question. */
const YES_OR_NO: Choice[] = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];

/**
 * One whole run of `outputease init`, as data, for a page that shows it: a web app with Supabase for four
 * agents, on a machine that has uv and no specify. What it asks and prints is taken from the code that
 * does so, and `session.test.ts` plays the real init against it.
 *
 * Left out on purpose are the lines that change with the machine or the run: the look for uv, how many
 * files were made and how fast, and what was changed in spec-kit's files.
 */
export function resolveInitSession(): InitSession {
  const { steps: tree, leafId } = treeSteps();
  const plan = buildScaffoldPlan(
    {
      projectName: NAME,
      leafId,
      runtime: RUNTIME,
      backend: BACKEND,
      pm: "bun",
      scope: SCOPE,
      agentTargets: AGENTS,
      specKit: true,
    },
    pkg.version,
    { selectedPlugins: PLUGINS },
  );
  const closing = summaryOptions(plan);
  const plugins = getOptionalPluginEntries(
    resolveAgentStack(plan.leaf.platformKey, plan.effectiveBackend),
  );
  const texts = (lines: readonly string[]) =>
    group(...lines.map((text) => ({ kind: "text" as const, text })));

  const steps: SessionStep[] = [
    ...tree,
    routeQuestion(RUNTIME_QUESTION, RUNTIME),
    routeQuestion(BACKEND_QUESTION, BACKEND),
    question(
      { id: "agents", message: AGENTS_QUESTION, choices: listAgentTargetChoices() },
      AGENTS,
      AGENTS_TICKED,
    ),
    question(
      { id: "plugins", message: PLUGINS_QUESTION, choices: pluginChoices(plugins) },
      PLUGINS,
    ),
    { kind: "info", text: outsideNotice({ uv: true, specify: null, installsGit: false }) },
    question({ id: "spec-kit", message: SPEC_KIT_QUESTION, choices: YES_OR_NO }, "yes", ["yes"]),
    question({ id: "scope", message: SCOPE_QUESTION, choices: NEW_PROJECT_SCOPES }, SCOPE),
    { kind: "step", text: SPEC_KIT_STARTS },
    { kind: "step", text: SPEC_KIT_DONE },
    { kind: "success", text: MADE_FIRST_COMMIT, gapBefore: true },
    ...group(
      { kind: "heading", text: NEXT_STEPS },
      ...nextSteps(NAME, plan.pm, closing, { kind: "committed" }).flatMap(({ command, notes }) => [
        { kind: "command" as const, text: command },
        ...notes.map((text) => ({ kind: "note" as const, text })),
      ]),
    ),
    ...texts(agentAdvice(closing)),
    ...texts(firstRunAdvice(closing)),
    {
      kind: "success",
      text: specKitReady(primarySpecKitIntegration(AGENTS) ?? "claude"),
      gapBefore: true,
    },
  ];
  return { name: NAME, intro: TITLE, steps, outro: done(NAME, `./${NAME}`) };
}
