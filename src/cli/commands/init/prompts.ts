import * as p from "@clack/prompts";
import type { AgentStackEntry } from "../../../schema/agent-stacks";
import type { AdditiveRouteQuestion } from "../../../tree/additive-routes";
import { takenAlone } from "../../../tree/traversal";

/** What an additive-route question offers. */
export const routeChoices = ({ options }: AdditiveRouteQuestion) =>
  options.map(({ value, label, hint }) => ({ value, label, hint }));

/** One row of the terminal has room for this much of a plugin's purpose. */
const pluginHint = (purpose: string): string =>
  purpose.length > 64 ? `${purpose.slice(0, 61)}...` : purpose;

/** What the question about the optional Claude Code plugins offers. */
export const pluginChoices = (plugins: readonly AgentStackEntry[]) =>
  plugins.map(({ tool, purpose }) => ({ value: tool, label: tool, hint: pluginHint(purpose) }));

/**
 * Prompt the user for an additive-route choice (runtime, backend).
 * Auto-selects when only one option is available. Returns null on Ctrl+C.
 */
export async function askAdditiveRouteQuestion(
  question: AdditiveRouteQuestion,
): Promise<string | null> {
  // Auto-select when only one option is available
  if (question.options.length === 1) {
    const auto = question.options[0];
    if (auto) {
      p.log.info(takenAlone(question.question, auto));
      return auto.value;
    }
  }

  const result = await p.select({
    message: question.question,
    options: routeChoices(question),
  });
  if (p.isCancel(result)) return null;
  return result as string;
}
