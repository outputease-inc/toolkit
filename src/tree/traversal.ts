import * as p from "@clack/prompts";
import { DECISION_TREE, DECISION_TREE_LEAVES } from "./definition";
import type { DecisionTreeLeaf, DecisionTreeNode, DecisionTreeOption } from "./schema";

/**
 * Find a decision tree node by its ID.
 */
export function getNodeById(id: string): DecisionTreeNode | undefined {
  return DECISION_TREE.find((n) => n.id === id);
}

/**
 * Find a leaf by its ID (the leaf's own `id` field, not the LEAVES key).
 */
export function findLeafByPath(leafId: string): DecisionTreeLeaf | undefined {
  return Object.values(DECISION_TREE_LEAVES).find((l) => l.id === leafId);
}

/** What the tree ends with: a leaf, or the workflow alone, for which there is none. */
export type TreeResult = { kind: "leaf"; leaf: DecisionTreeLeaf } | { kind: "workflow" };

/** What an option without a next node leads to. Undefined where its leaf is missing. */
function endOf(option: DecisionTreeOption): TreeResult | undefined {
  if (option.terminal === "workflow") return { kind: "workflow" };
  const leaf = DECISION_TREE_LEAVES[option.value];
  return leaf && { kind: "leaf", leaf };
}

/**
 * Result of walking a decision tree path programmatically.
 */
export interface WalkResult {
  complete: boolean;
  /** Left out where the path ends with the workflow alone. */
  leafId?: string;
  nextNodeId?: string;
  error?: string;
}

/**
 * Walk the tree with pre-determined answers (for testing / non-interactive use).
 */
export function walkTreePath(answers: Array<{ nodeId: string; value: string }>): WalkResult {
  let currentNodeId = DECISION_TREE[0]?.id;

  for (const answer of answers) {
    if (!currentNodeId) {
      return { complete: false, error: "Tree exhausted before all answers consumed" };
    }

    const node = getNodeById(currentNodeId);
    if (!node) {
      return { complete: false, error: `Node "${currentNodeId}" not found` };
    }

    if (node.id !== answer.nodeId) {
      return {
        complete: false,
        error: `Expected node "${answer.nodeId}" but at "${node.id}"`,
      };
    }

    const option = node.options.find((o) => o.value === answer.value);
    if (!option) {
      return {
        complete: false,
        error: `Option "${answer.value}" not found in node "${node.id}"`,
      };
    }

    if (option.disabled) {
      return {
        complete: false,
        error: `Option "${answer.value}" is disabled: ${option.disabledReason}`,
      };
    }

    if (option.next === null) {
      // Terminal — look up what it leads to
      const end = endOf(option);
      if (!end) {
        return {
          complete: false,
          error: `No leaf found for terminal option "${option.value}"`,
        };
      }
      return end.kind === "leaf" ? { complete: true, leafId: end.leaf.id } : { complete: true };
    }

    currentNodeId = option.next;
  }

  return { complete: false, nextNodeId: currentNodeId };
}

/** The option of a node that leaves nothing to choose: init takes it, and says so. */
export function onlyOption(node: DecisionTreeNode): DecisionTreeOption | undefined {
  const enabled = node.options.filter((o) => !o.disabled);
  return enabled.length === 1 ? enabled[0] : undefined;
}

/** What init says where it takes the only option of a question. */
export const takenAlone = (question: string, { label }: { label: string }): string =>
  `${question} ${label}`;

/** What the question of a node offers. */
export const choicesAt = (node: DecisionTreeNode) =>
  node.options.map((o) => ({
    value: o.value,
    label: o.label,
    hint: o.disabled ? o.disabledReason : o.hint,
  }));

/**
 * Run the interactive decision tree using @clack/prompts.
 * Returns what it ends with, or undefined if the user cancelled.
 */
export async function runInteractiveTree(): Promise<TreeResult | undefined> {
  let currentNodeId: string | undefined = DECISION_TREE[0]?.id;

  while (currentNodeId) {
    const node = getNodeById(currentNodeId);
    if (!node) break;

    // Auto-select when only one option is available
    const auto = onlyOption(node);
    if (auto) {
      p.log.info(takenAlone(node.question, auto));
      if (auto.next === null) {
        return endOf(auto);
      }
      currentNodeId = auto.next;
      continue;
    }

    const result = await p.select({
      message: node.question,
      options: choicesAt(node),
    });

    if (p.isCancel(result)) {
      return undefined;
    }

    const chosen = node.options.find((o) => o.value === result);
    if (!chosen || chosen.disabled) continue;

    if (chosen.next === null) {
      return endOf(chosen);
    }

    currentNodeId = chosen.next;
  }

  return undefined;
}
