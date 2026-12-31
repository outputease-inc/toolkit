import type { z } from "zod";
import { MOST_CONFIG_BYTES, readPlainFile } from "../plain-file";
import { featuresSchema } from "../schema/config";

/**
 * Helpers shared by the dev-stacks and agent-stacks validators (previously
 * duplicated byte-for-byte in both files).
 */

/** The most entries of a dataset. The longest, of the dev stacks, has 232. */
const MOST_ENTRIES = 5_000;

/**
 * The dataset in a file, as JSON and as `schema` has it. Throws where the file cannot be read, is too large,
 * or is not JSON. A list that is too long is one fault, and no entry of it is looked at: 1 MB of empty
 * entries, each with 19 faults, took more than 3 GB of memory.
 */
export function readDataset<Entry extends z.ZodType>(filePath: string, schema: z.ZodArray<Entry>) {
  const bytes = readPlainFile(filePath, MOST_CONFIG_BYTES, "json");
  const json: unknown = JSON.parse(bytes.toString("utf-8"));
  const tooMany = `the list has more than ${MOST_ENTRIES} entries`;
  return { json, parseResult: schema.max(MOST_ENTRIES, tooMany).safeParse(json) };
}

/** Extract `has_*` keys from the features schema shape. */
export function getFeatureFlags(): Set<string> {
  const shape = featuresSchema.shape;
  return new Set(Object.keys(shape).filter((k) => k.startsWith("has_")));
}

/** DFS cycle detection over a dependency graph. Returns the cycle path or null. */
export function detectCycle(
  start: string,
  graph: Map<string, string[]>,
  globalVisited: Set<string>,
): string[] | null {
  const visited = new Set<string>();
  const stack = new Set<string>();
  const nodePath: string[] = [];

  function dfs(node: string): string[] | null {
    if (stack.has(node)) {
      const cycleStart = nodePath.indexOf(node);
      return nodePath.slice(cycleStart).concat(node);
    }
    if (visited.has(node) || globalVisited.has(node)) return null;
    visited.add(node);
    stack.add(node);
    nodePath.push(node);
    for (const dep of graph.get(node) ?? []) {
      const cycle = dfs(dep);
      if (cycle) return cycle;
    }
    stack.delete(node);
    nodePath.pop();
    return null;
  }

  const result = dfs(start);
  for (const v of visited) {
    globalVisited.add(v);
  }
  return result;
}
