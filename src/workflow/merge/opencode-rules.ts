/**
 * What OpenCode makes of a project's configurations: which files it reads, and what they say together
 * about shell commands (research L28 and L65). Measured on 1.18.32, and in its `util/wildcard.ts`,
 * `v1/config/permission.ts` and `permission/policy.ts`.
 *
 * It merges the files key by key and goes by the last rule that matches, so a rule means nothing by
 * itself: what counts is its place among those of every file. Nothing here reads or writes a file.
 */
import { objectAt, parseJson, valueAt } from "./json-text";
import type { MergeTarget } from "./target";

/** The names a configuration can have. OpenCode reads both, in this order. */
export const CONFIG_NAMES = ["opencode.json", "opencode.jsonc"];

/**
 * The configurations OpenCode reads when it starts in `folder`, which is the project's top or a path in
 * it that ends with a slash. In its order: from the top down, then each `.opencode/` from there up. A
 * later one has the last word.
 */
export function configsFrom(folder = ""): string[] {
  const names = folder.split("/").slice(0, -1);
  const down = ["", ...names.map((_name, at) => `${names.slice(0, at + 1).join("/")}/`)];
  const up = down.map((at) => `${at}.opencode/`).reverse();
  return [...down, ...up].flatMap((at) => CONFIG_NAMES.map((name) => at + name));
}

/** Where OpenCode has to start to read a configuration, as `configsFrom` takes it. */
export const folderOf = (path: string): string =>
  path.replace(/((?<=^|\/)\.opencode\/)?[^/]*$/, "");

/**
 * Whether `pattern` matches all that `text` stands for, by OpenCode's `util/wildcard.ts`. A `*` in
 * `text` is any text at all, which only a `*` can match. A space and a star at the end also match nothing.
 *
 * On a character that does not fit, it goes back to the last star and takes one more there. The stars
 * before that one need no other try. A `RegExp` tries them all, and a file could keep it busy for years.
 * This takes at most as many steps as both lengths multiplied, which is still long for two long texts.
 */
export function covers(pattern: string, text: string): boolean {
  let at = 0;
  let to = 0;
  let star = -1;
  let from = 0;
  while (to < text.length) {
    if (pattern[at] === "*") {
      star = at++;
      from = to;
    } else if (pattern[at] === text[to] || (pattern[at] === "?" && text[to] !== "*")) {
      at++;
      to++;
    } else if (star >= 0) {
      at = star + 1;
      to = ++from;
    } else return false;
  }
  while (pattern[at] === "*") at++;
  return at === pattern.length || (at === pattern.length - 2 && pattern.endsWith(" *"));
}

/**
 * Whether one command can match both, on Windows too, where OpenCode does not mind the case. Of two that
 * stand for more than one command it reads only how they start, so it can say yes too often.
 */
function touches(pattern: string, other: string): boolean {
  const both = [pattern.toLowerCase(), other.toLowerCase()] as const;
  // Not with `split`: a pattern can have millions of these, and is looked at once for each ask.
  const [a = "", b = ""] = both.map((text) => /^[^*?]*/.exec(text)?.[0]);
  if (b === both[1]) return covers(...both);
  return a === both[0] ? covers(both[1], a) : a.startsWith(b) || b.startsWith(a);
}

/** One file, and what it says. */
export interface Config {
  readonly path: string;
  /** Undefined when it could not be read. */
  readonly data: unknown;
}

/** `text` without what `pattern` matches outside its strings. A string left open goes on to the end. */
const without = (text: string, pattern: string): string =>
  text.replace(new RegExp(`("[^"\\\\]*(?:\\\\[\\s\\S][^"\\\\]*)*(?:"|$))|${pattern}`, "g"), "$1");

/** What a file says. As OpenCode does, this passes over comments and a comma too many. */
export function readConfig(target: MergeTarget): unknown {
  if (target.kind === "absent" || target.text === undefined) return undefined;
  const { text } = target;
  const json = parseJson(text);
  if (json !== null) return json.data;
  const code = without(text, String.raw`//.*|/\*[\s\S]*?(?:\*/|$)`);
  return parseJson(without(code, String.raw`,(?=\s*[}\]])`))?.data;
}

/** Why nobody can tell here what a configuration says, although OpenCode reads it, or null. */
export function whyUnread(target: MergeTarget): string | null {
  return target.kind === "unusable" && target.text === undefined ? target.reason : null;
}

/** One rule for shell commands. */
export interface ShellRule {
  /** The first file that has it, which gives it its place. */
  readonly path: string;
  /** Which setting it is in, as the user knows it. */
  readonly setting: string;
  /** Its key in `permission`: `bash`, or a pattern for more tools than that. */
  readonly tool: string;
  readonly pattern: string;
  readonly action: unknown;
  /** Whether it comes after `permission.bash`, and so after an ask in there. */
  readonly late: boolean;
}

/** One action for everything, or an action for each pattern. */
const patternsOf = (value: unknown): [string, unknown][] =>
  Object.entries(objectAt(value, []) ?? { "*": value });

/** `permission` of a configuration, by tool. One action for everything is one for every tool. */
export function toolsOf(data: unknown): Record<string, unknown> {
  const permission = valueAt(data, ["permission"]);
  return permission === undefined ? {} : Object.fromEntries(patternsOf(permission));
}

export const listOf = (data: unknown) => valueAt(data, ["permissions"]);
export const LIST = "permissions";

/**
 * What the configurations say about shell commands together, in the order OpenCode goes by. It merges
 * them key by key: a key of two files has the place of the first and the value of the second, and
 * anything but two objects of rules is replaced as a whole.
 */
export function shellRules(configs: readonly Config[]): ShellRule[] {
  type Rules = Map<string, Pick<ShellRule, "path" | "action">>;
  const tools = new Map<string, { setting: string; isObject: boolean; rules: Rules }>();
  const put = (path: string, setting: string, tool: string, value: unknown): void => {
    if (!covers(tool, "bash")) return;
    const before = tools.get(tool);
    const isObject = objectAt(value, []) !== undefined;
    const rules: Rules = before?.isObject && isObject ? before.rules : new Map();
    for (const [pattern, action] of patternsOf(value)) {
      rules.set(pattern, { path: rules.get(pattern)?.path ?? path, action });
    }
    tools.set(tool, { setting, isObject, rules });
  };
  // The older form, of all files, comes before the first of the newer.
  for (const { path, data } of configs) {
    for (const [tool, on] of Object.entries(objectAt(data, ["tools"]) ?? {})) {
      put(path, "tools", tool, on ? "allow" : "deny");
    }
  }
  for (const { path, data } of configs) {
    for (const [tool, value] of Object.entries(toolsOf(data))) {
      put(path, tool === "bash" ? "permission.bash" : "permission", tool, value);
    }
  }
  const shell = [...tools.keys()].indexOf("bash");
  const all = [...tools].flatMap(([tool, { setting, rules }], at) => {
    const late = shell >= 0 && at > shell;
    return [...rules].map(([pattern, rule]) => ({ ...rule, setting, tool, pattern, late }));
  });

  // The newest form, which is read last and has another name for the shell.
  const last = configs.filter(({ data }) => listOf(data) !== undefined).at(-1);
  const list = listOf(last?.data);
  for (const item of Array.isArray(list) ? list : []) {
    const [tool, pattern] = [valueAt(item, ["action"]), valueAt(item, ["resource"])];
    if (typeof tool !== "string" || typeof pattern !== "string" || !covers(tool, "shell")) continue;
    const { path } = last as Config;
    const action = valueAt(item, ["effect"]);
    all.push({ path, setting: LIST, tool: "bash", pattern, action, late: true });
  }
  return all;
}

export const stops = (action: unknown) => action === "ask" || action === "deny";

/** What decides about the commands that a pattern stands for. */
interface Standing {
  /** The rule that decides about all of them: the last one that covers the pattern. */
  readonly rule: ShellRule | undefined;
  /** The rules after that one which decide about some of them. */
  readonly narrower: readonly ShellRule[];
}

export function standingOf(command: string, rules: readonly ShellRule[]): Standing {
  const at = rules.map(({ pattern }) => covers(pattern, command)).lastIndexOf(true);
  const after = rules.slice(at + 1).filter(({ pattern }) => touches(pattern, command));
  return { rule: rules[at], narrower: after };
}

/**
 * The first rule that stops something in `before`, and that no longer does in `after`, where these asks
 * are in the toolkit's file. Only those that `isMeant` holds for are looked at. `spend` tells whether that
 * many steps may still be taken. Where they may not, a rule can be given that does nothing in `before`.
 */
export function undoneIn(
  before: readonly ShellRule[],
  after: readonly ShellRule[],
  asks: readonly string[],
  isMeant: (rule: ShellRule) => boolean,
  spend: (steps: number) => boolean,
): ShellRule | undefined {
  const decidesOn = (pattern: string, rules: readonly ShellRule[]) =>
    rules.filter((rule) => covers(rule.pattern, pattern)).at(-1);
  /** Each ask that decides about its command now, with what did before, and its place. */
  const asked = asks.flatMap((ask) => {
    const now = decidesOn(ask, after);
    if (now?.pattern !== ask || now.action === "deny") return [];
    const { rule, narrower } = standingOf(ask, before);
    return [{ decides: new Set([rule, ...narrower]), at: after.indexOf(now) }];
  });
  const keyOf = ({ tool, pattern }: ShellRule) => JSON.stringify([tool, pattern]);
  // Of two with one key the first counts, which is put in last.
  const places = new Map(after.map((rule, at) => [keyOf(rule), at] as const).reverse());
  const isUndone = (rule: ShellRule): boolean => {
    const { pattern, action } = rule;
    const place = places.get(keyOf(rule));
    // The asks are an object, and that takes the place of one action for everything.
    if (place === undefined) {
      const now = decidesOn(pattern, after)?.action;
      if (now !== "deny" && now !== action) return true;
    }
    if (action !== "deny") return false;
    return asked.some(({ decides, at }) => (place ?? -1) <= at && decides.has(rule));
  };
  /** Whether no later rule covers all that this one is for. The last one of all most often does. */
  const isLastWord = ({ pattern }: ShellRule, at: number): boolean => {
    for (let later = before.length - 1; later > at; later--) {
      const { pattern: other } = before[later] as ShellRule;
      if (spend(1 + other.length * pattern.length) && covers(other, pattern)) return false;
    }
    return true;
  };
  // That is asked last. It looks at every later rule, and a file can have thousands.
  return before.find(
    (rule, at) => stops(rule.action) && isMeant(rule) && isUndone(rule) && isLastWord(rule, at),
  );
}
