/**
 * The toolkit's entries in a JSON file the user may already have (data-model §4; research R13,
 * L44, L45).
 *
 * One pass serves the first setup and every later run: on a first setup nothing is recorded yet.
 * An entry is known by its id, `<section>=<value>`, and never by where it stands. What the file
 * holds and the record does not name is the user's.
 */
import { isDeepStrictEqual } from "node:util";
import { RETIRED_ENTRIES, type WorkflowMergeEntry, type WorkflowMergeFile } from "../render";
import {
  appendJson,
  insertJson,
  type JsonPath,
  type JsonText,
  objectAt,
  parseJson,
  removeJson,
  replaceJson,
  valueAt,
} from "./json-text";
import type { MergeResult, MergeTarget } from "./target";

/**
 * How a section holds its entries: `strings` is a list of them, and `hooks` a list of groups, each
 * with a list of hooks known by their `command`. A function is for an object whose keys are the
 * entries, each with the value `ask`, and whose order counts. Of the `keys` that are there, it gives
 * the one that a new `key` goes right after, or null for the first place.
 */
export type SectionKind =
  | "strings"
  | "hooks"
  | ((keys: readonly string[], key: string) => string | null);

/** A merged file's sections. A section's name is the path of what holds it, with a dot between keys. */
export type MergeSections = Readonly<Record<string, SectionKind>>;

/** Where the entry with this id stands: a key, or the first of a list, and of each hook group. */
function placesOf(data: unknown, id: string, sections: MergeSections): JsonPath[] {
  const split = id.indexOf("=");
  const section = id.slice(0, split);
  const value = id.slice(split + 1);
  const kind = sections[section];
  const path = section.split(".");
  if (typeof kind === "function") {
    return Object.hasOwn(objectAt(data, path) ?? {}, value) ? [[...path, value]] : [];
  }
  const list = valueAt(data, path);
  if (!Array.isArray(list)) return [];
  if (kind === "strings") {
    const at = list.indexOf(value);
    return at < 0 ? [] : [[...path, at]];
  }
  return list.flatMap((item, group): JsonPath[] => {
    const hooks = valueAt(item, ["hooks"]);
    if (!Array.isArray(hooks)) return [];
    const at = hooks.findIndex((hook) => valueAt(hook, ["command"]) === value);
    return at < 0 ? [] : [[...path, group, "hooks", at]];
  });
}

/** The first of its places, or null. */
const find = (data: unknown, id: string, sections: MergeSections): JsonPath | null =>
  placesOf(data, id, sections)[0] ?? null;

/** An entry's item in its section's list. A hook gets a group of its own, never the user's. */
function listItem(entry: WorkflowMergeEntry): unknown {
  if (!("hook" in entry)) return entry.value;
  const { matcher, hook } = entry;
  return { ...(matcher === undefined ? {} : { matcher }), hooks: [hook] };
}

type Tree = { [key: string]: Tree | unknown[] | string };

/** `entries` as the JSON object that holds them and nothing else, after `skeleton`'s keys. */
function asObject(entries: readonly WorkflowMergeEntry[], skeleton: Tree = {}): Tree {
  const top: Tree = { ...skeleton };
  for (const entry of entries) {
    const keys = entry.section.split(".");
    const last = keys.pop() as string;
    let at = top;
    for (const key of keys) {
      at[key] ??= {};
      at = at[key] as Tree;
    }
    if ("action" in entry) {
      at[last] ??= {};
      (at[last] as Tree)[entry.value] = entry.action;
      continue;
    }
    at[last] ??= [];
    (at[last] as unknown[]).push(listItem(entry));
  }
  return top;
}

/**
 * What is the toolkit's of the entry at `path`: a hook's whole group when it holds nothing else. A
 * group with another hook in it, or a key the toolkit does not write, is the user's arrangement.
 */
function withOwnGroup(
  data: unknown,
  path: JsonPath,
  id: string,
  sections: MergeSections,
): JsonPath {
  if (sections[id.slice(0, id.indexOf("="))] !== "hooks") return path;
  const groupPath = path.slice(0, -2);
  const { matcher: _matcher, hooks, ...rest } = valueAt(data, groupPath) as Record<string, unknown>;
  return (hooks as unknown[]).length === 1 && Object.keys(rest).length === 0 ? groupPath : path;
}

/**
 * Merges `file`'s entries into `target`, by data-model §4's rules. `recorded` is the record's list
 * of ids for the file, empty on a first setup, and `retired` has those that the toolkit has no more.
 *
 * - An entry not recorded is put in and recorded, or left alone as the user's when it is there.
 * - A recorded entry that is retired is taken out, but for an ask that the user has given another
 *   value. To retire a whole section, keep its name in `sections`, or its entries stay in the file.
 *   Any other that the toolkit does not ship is the user's, and only leaves the record.
 * - A recorded hook that says something else now is replaced where it stands, and with it the
 *   matcher of a group that holds nothing else (L55). Where the user has put the same command in a
 *   second group, the toolkit's is the one with its matcher, and no matcher is changed.
 * - A recorded entry the user took out stays out, and stays recorded.
 *
 * A file that cannot be merged into is skipped whole, never merged in part. New items go after
 * everything in their list, which Codex needs to keep trusting the user's hooks (L44). A new key goes
 * where its section says, and one that is there stays where it stands.
 */
export function mergeJsonEntries(
  target: MergeTarget,
  file: WorkflowMergeFile,
  recorded: readonly string[],
  sections: MergeSections,
  retired = RETIRED_ENTRIES,
): MergeResult {
  const unrecorded = file.entries.filter(({ id }) => !recorded.includes(id));
  const skip = (reason: string, entries = unrecorded): MergeResult => ({
    kind: "skipped",
    reason,
    add: entries.length === 0 ? "" : JSON.stringify(asObject(entries), null, 2),
    missing: entries.map(({ id }) => id),
    owned: [...recorded],
  });
  if (target.kind === "unusable") return skip(target.reason);
  const before = target.kind === "absent" ? "" : target.text;
  const parsed = parseJson(before);
  if (parsed === null) {
    return skip("it is not plain JSON: it has a comment, a comma too many, or another mistake");
  }
  let json: JsonText = parsed;

  const isShipped = (id: string) => file.entries.some((entry) => entry.id === id);
  const removed: string[] = [];
  for (const id of recorded.filter((id) => retired.includes(id) && !isShipped(id))) {
    const path = find(json.data, id, sections);
    if (path === null) continue;
    const isKey = typeof sections[id.slice(0, id.indexOf("="))] === "function";
    if (isKey && valueAt(json.data, path) !== "ask") continue;
    json = removeJson(json, withOwnGroup(json.data, path, id, sections));
    removed.push(id);
  }

  const refreshed: string[] = [];
  for (const entry of file.entries) {
    if (!("hook" in entry) || !recorded.includes(entry.id)) continue;
    const places = placesOf(json.data, entry.id, sections);
    const { data } = json;
    const matcherAt = (hook: JsonPath) => valueAt(data, [...hook.slice(0, -2), "matcher"]);
    const path = places.find((hook) => matcherAt(hook) === entry.matcher) ?? places[0];
    if (path === undefined) continue;
    const own = places.length > 1 ? path : withOwnGroup(data, path, entry.id, sections);
    const next = own === path ? entry.hook : listItem(entry);
    if (isDeepStrictEqual(valueAt(json.data, own), next)) continue;
    json = replaceJson(json, own, next);
    refreshed.push(entry.id);
  }

  const added = unrecorded.filter(({ id }) => find(json.data, id, sections) === null);
  // Among keys that are there, a new one has a place. Each is found before any goes in.
  const placed = added.flatMap((entry) => {
    const kind = sections[entry.section];
    const keys = Object.keys(objectAt(json.data, entry.section.split(".")) ?? {});
    if (typeof kind !== "function" || !("action" in entry) || keys.length === 0) return [];
    return [{ entry, after: kind(keys, entry.value) }];
  });
  if (added.length > 0) {
    const skeleton = target.kind === "absent" ? file.skeleton : {};
    const rest = added.filter((entry) => !placed.some((other) => other.entry === entry));
    const next = appendJson(json, asObject(rest, skeleton));
    if ("wrongType" in next) {
      const { path, wrongType } = next;
      return skip(
        path.length === 0
          ? "it holds something other than a JSON object"
          : `its "${path.join(".")}" is not ${wrongType}`,
        added,
      );
    }
    json = next;
    // From the last on, because each goes right after the same key as the ones that follow it.
    for (const { entry, after } of placed.reverse()) {
      json = insertJson(json, [...entry.section.split("."), entry.value], entry.action, after);
    }
  }

  const addedIds = added.map(({ id }) => id);
  return {
    kind: "merged",
    text: json.text === before ? null : json.text,
    owned: [...recorded.filter(isShipped), ...addedIds],
    added: addedIds,
    removed,
    refreshed,
    lacking: recorded.filter((id) => isShipped(id) && find(json.data, id, sections) === null),
  };
}
