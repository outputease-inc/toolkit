/**
 * Changes to a user's JSON file that leave every other byte as it was (data-model §4 rule 3).
 *
 * The file is never parsed and written out again: that loses its layout, a key written twice and
 * the spelling of its numbers. `JSON.parse` decides what is JSON and what it says; a scan of the
 * same text finds where each value stands, and a change is text put in, or taken out, there.
 *
 * What is put in is laid out as the file is: its line ending, its indentation, and one line or
 * several as the values beside it. Nothing here knows whose file it is or what it is for.
 */

/** A value's place in the text, brackets included. */
interface JsonNode {
  readonly start: number;
  readonly end: number;
  readonly bracket: "{" | "[" | null;
  readonly children: readonly JsonChild[];
}

/** An item of a list, or a member of an object, which starts at its key. */
interface JsonChild {
  readonly key: string | null;
  readonly start: number;
  readonly value: JsonNode;
}

/** For every value that has none. A list for each made 1 MB of numbers take 200 MB more. */
const NO_CHILDREN: readonly JsonChild[] = [];

export interface JsonText {
  /** The whole file, byte order mark included. */
  readonly text: string;
  /** What `JSON.parse` makes of it. Undefined for an empty file. */
  readonly data: unknown;
  readonly root: JsonNode | null;
}

/** Keys and list positions, from the top of the file down. */
export type JsonPath = readonly (string | number)[];

/** The file holds another type of value where an addition needs an object or a list. */
export interface WrongType {
  readonly wrongType: "an object" | "a list";
  readonly path: readonly string[];
}

/** Why nothing is merged into a file, as clauses that follow its name. */
export const NOT_JSON =
  "it is not plain JSON: it has a comment, a comma too many, or another mistake";
export const NOT_AN_OBJECT = "it holds something other than a JSON object";

const LINE_END = /\r\n|\n|\r/;

/** The file, or null when it is not JSON. Nothing but white space is an empty file, not a fault. */
export function parseJson(text: string): JsonText | null {
  const start = text.startsWith("\uFEFF") ? 1 : 0;
  const body = text.slice(start);
  if (/^[ \t\r\n]*$/.test(body)) return { text, data: undefined, root: null };
  try {
    return { text, data: JSON.parse(body), root: scan(text, start) };
  } catch {
    return null;
  }
}

/** Where each value stands. `text` is JSON from `at` on: `JSON.parse` has said so. */
function scan(text: string, at: number): JsonNode {
  /** Moves past white space, then past what `pattern` matches there, and returns that. */
  const take = (pattern: RegExp): string => {
    while (/[ \t\r\n]/.test(text[at] ?? "")) at++;
    pattern.lastIndex = at;
    const [found = ""] = pattern.exec(text) ?? [];
    at += found.length;
    return found;
  };

  const value = (): JsonNode => {
    const bracket = take(/[{[]/y);
    if (bracket !== "{" && bracket !== "[") {
      const { length } = take(/"[^"\\]*(?:\\.[^"\\]*)*"|[^\s,\]}]+/y);
      return { start: at - length, end: at, bracket: null, children: NO_CHILDREN };
    }
    const start = at - 1;
    const children: JsonChild[] = [];
    while (take(/[}\]]/y) === "") {
      const key = bracket === "{" ? take(/"[^"\\]*(?:\\.[^"\\]*)*"/y) : null;
      const keyStart = at - (key?.length ?? 0);
      take(/:/y);
      const child = value();
      children.push({
        key: key === null ? null : JSON.parse(key),
        start: key === null ? child.start : keyStart,
        value: child,
      });
      take(/,/y);
    }
    return { start, end: at, bracket, children };
  };
  return value();
}

/** A key's position. Of a key written twice the last one counts, as for `JSON.parse`. */
function childIndex(node: JsonNode, step: string | number): number {
  if (typeof step === "number") return step;
  return node.children.map(({ key }) => key).lastIndexOf(step);
}

function childAt(json: JsonText, path: JsonPath): { parent: JsonNode; index: number } {
  let parent = json.root;
  for (const [depth, step] of path.entries()) {
    const index = parent === null ? -1 : childIndex(parent, step);
    const child = parent?.children[index];
    if (parent === null || child === undefined) break;
    if (depth === path.length - 1) return { parent, index };
    parent = child.value;
  }
  throw new Error(`The JSON text has nothing at ${path.join(".")}`);
}

/** The value at `path` in parsed data, or undefined where the data does not go that far. */
export function valueAt(data: unknown, path: JsonPath): unknown {
  return path.reduce<unknown>(
    (at, step) =>
      typeof at === "object" && at !== null && Object.hasOwn(at, step)
        ? (at as Record<string | number, unknown>)[step]
        : undefined,
    data,
  );
}

/** The object at `path` in parsed data, or undefined where there is none. */
export function objectAt(data: unknown, path: JsonPath): Record<string, unknown> | undefined {
  const value = valueAt(data, path);
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Text to put at `at`, in the place of `remove` characters. */
interface Edit {
  readonly at: number;
  readonly remove: number;
  readonly insert: string;
}

function edited(json: JsonText, edits: readonly Edit[]): JsonText {
  const text = [...edits]
    // From the end back, so that the places before each edit still hold.
    .sort((a, b) => b.at - a.at)
    .reduce(
      (t, { at, remove, insert }) => t.slice(0, at) + insert + t.slice(at + remove),
      json.text,
    );
  const next = parseJson(text);
  if (next === null) throw new Error("A change to a JSON file would have broken it");
  return next;
}

/** The white space that the line holding `at` starts with. */
function lineIndent(text: string, at: number): string {
  const lineStart = Math.max(text.lastIndexOf("\n", at), text.lastIndexOf("\r", at)) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart, at))?.[0] ?? "";
}

/** How the file is laid out, read from the file itself. */
interface Layout {
  readonly lineEnd: string;
  /** One step of indentation. */
  readonly indent: string;
  /** Between a comma or a colon and what follows on the same line. */
  readonly space: string;
}

/** The most spaces or tabs that a step of indentation can have. A wider one is taken for two spaces. */
const WIDEST_STEP = 16;

function layoutOf({ text, root }: JsonText): Layout {
  const nodes: JsonNode[] = root === null ? [] : [root];
  let indent: string | undefined;
  let space: string | undefined;
  for (const node of nodes) {
    if (indent !== undefined && space !== undefined) break;
    const outer = lineIndent(text, node.start);
    for (const { key, start, value } of node.children) {
      const inner = lineIndent(text, start);
      if (inner !== outer && inner.startsWith(outer)) {
        const step = inner.slice(outer.length);
        indent ??= step.length > WIDEST_STEP ? "  " : step;
      }
      if (key !== null) space ??= text[value.start - 1] === ":" ? "" : " ";
      nodes.push(value);
    }
  }
  return { lineEnd: LINE_END.exec(text)?.[0] ?? "\n", indent: indent ?? "  ", space: space ?? " " };
}

/** `value` as text: over several lines, the first one standing at `outer`, or on one line. */
function written(value: unknown, layout: Layout, outer: string | null): string {
  if (outer === null && layout.space === "") return JSON.stringify(value);
  // A line break or a tab inside a string is escaped, so each one here is JSON.stringify's own.
  const text = JSON.stringify(value, null, "\t");
  if (outer === null) return text.replace(/(,?)\n\t*/g, (_, comma) => (comma === "" ? "" : ", "));
  return text.replace(
    /\n(\t*)/g,
    (_, tabs) => layout.lineEnd + outer + layout.indent.repeat(tabs.length),
  );
}

/** Values that go in together, at one place in a list or an object. */
type Additions = readonly { readonly key: string | null; readonly value: unknown }[];

/** Puts `items` right after the child at `after`, the last one of `node`, or before the first for -1. */
function put(
  json: JsonText,
  node: JsonNode,
  items: Additions,
  layout: Layout,
  after = node.children.length - 1,
): Edit {
  const { text } = json;
  const { lineEnd, indent, space } = layout;
  const item = ({ key, value }: Additions[number], outer: string | null) =>
    (key === null ? "" : `${JSON.stringify(key)}:${outer === null ? space : " "}`) +
    written(value, layout, outer);

  const beside = node.children[Math.max(after, 0)];
  if (beside !== undefined) {
    // As the child beside them stands: on a line of its own, or with the others on theirs.
    const head = text.slice(0, beside.start);
    const ownLine = LINE_END.test(head.slice(head.trimEnd().length));
    const outer = lineIndent(text, beside.start);
    const severalLines = ownLine || LINE_END.test(text.slice(beside.start, beside.value.end));
    const gap = ownLine ? lineEnd + outer : space;
    const own = items.map((i) => item(i, severalLines ? outer : null));
    return after < 0
      ? { at: beside.start, remove: 0, insert: own.map((i) => `${i},${gap}`).join("") }
      : { at: beside.value.end, remove: 0, insert: own.map((i) => `,${gap}${i}`).join("") };
  }

  const at = node.start + 1;
  // In a file that is all on one line, except when it is an empty object.
  const oneLine = !LINE_END.test(text.slice(json.root?.start, json.root?.end));
  if (oneLine && node !== json.root) {
    return { at, remove: 0, insert: items.map((i) => item(i, null)).join(`,${space}`) };
  }
  const outer = lineIndent(text, node.start);
  const inner = outer + indent;
  const closed = LINE_END.test(text.slice(at, node.end));
  const insert =
    items.map((i) => lineEnd + inner + item(i, inner)).join(",") + (closed ? "" : lineEnd + outer);
  return { at, remove: 0, insert };
}

/**
 * The file with `additions` in it: an object's members go into the object under the same key, a
 * list's items at the end of the list, and a key the file lacks in with its whole value. A single
 * value whose key is taken is left as the user has it. Only text is put in, never taken out.
 */
export function appendJson(
  json: JsonText,
  additions: Readonly<Record<string, unknown>>,
): JsonText | WrongType {
  const layout = layoutOf(json);
  if (json.root === null) {
    const insert =
      written(additions, layout, "") + (LINE_END.test(json.text) ? "" : layout.lineEnd);
    return edited(json, [{ at: json.text.startsWith("\uFEFF") ? 1 : 0, remove: 0, insert }]);
  }

  const edits: Edit[] = [];
  const into = (node: JsonNode, value: object, path: readonly string[]): WrongType | null => {
    const isList = Array.isArray(value);
    if (node.bracket !== (isList ? "[" : "{")) {
      return { wrongType: isList ? "a list" : "an object", path };
    }
    const fresh: { key: string | null; value: unknown }[] = [];
    if (isList) {
      fresh.push(...value.map((item) => ({ key: null, value: item })));
    } else {
      for (const [key, member] of Object.entries(value)) {
        const own = node.children[childIndex(node, key)];
        if (own === undefined) {
          fresh.push({ key, value: member });
        } else if (typeof member === "object" && member !== null) {
          const wrong = into(own.value, member, [...path, key]);
          if (wrong !== null) return wrong;
        }
      }
    }
    if (fresh.length > 0) edits.push(put(json, node, fresh, layout));
    return null;
  };
  return into(json.root, additions, []) ?? edited(json, edits);
}

/**
 * The file with a new member at `path`, right after the member `after` of its object, or first for
 * null. The object must be there and hold one. A key written twice stands where it is written first:
 * `JSON.parse` gives it that place, and the last value.
 */
export function insertJson(
  json: JsonText,
  path: readonly string[],
  value: unknown,
  after: string | null,
): JsonText {
  const { parent, index } = childAt(json, path.slice(0, -1));
  const node = (parent.children[index] as JsonChild).value;
  const at = after === null ? -1 : node.children.findIndex(({ key }) => key === after);
  const member = { key: path.at(-1) as string, value };
  return edited(json, [put(json, node, [member], layoutOf(json), at)]);
}

/** The file with the value at `path` replaced where it stands. `path` must be there. */
export function replaceJson(json: JsonText, path: JsonPath, value: unknown): JsonText {
  const { parent, index } = childAt(json, path);
  const { start, end } = (parent.children[index] as JsonChild).value;
  const outer = LINE_END.test(json.text.slice(start, end)) ? lineIndent(json.text, start) : null;
  const insert = written(value, layoutOf(json), outer);
  return edited(json, [{ at: start, remove: end - start, insert }]);
}

/** The file without the item or member at `path`, nor the comma it needed. `path` must be there. */
export function removeJson(json: JsonText, path: JsonPath): JsonText {
  const { parent, index } = childAt(json, path);
  const child = parent.children[index] as JsonChild;
  const previous = parent.children[index - 1];
  const next = parent.children[index + 1];
  const [from, to] =
    previous !== undefined
      ? [previous.value.end, child.value.end]
      : [
          next === undefined ? parent.start + 1 : child.start,
          next === undefined ? parent.end - 1 : next.start,
        ];
  return edited(json, [{ at: from, remove: to - from, insert: "" }]);
}
