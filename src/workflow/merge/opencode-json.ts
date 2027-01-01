/**
 * OpenCode's `.opencode/opencode.json`: the rules text, and an ask before a push, a pull request or a merge
 * (data-model §4; contracts/cli-workflow.md §5; FR-018, FR-019; research L28 and L65).
 *
 * OpenCode goes by the last rule that matches, over every configuration of the project, so the order
 * of the keys is policy. An ask in the wrong place does nothing, or lets a command run that the user
 * had denied. Each one goes to the only place where it does neither. Where `permission.bash` of this
 * file has no such place, the asks are left out, and the user is told what to add and where.
 */
import { NUMBER_KEYS, numberKeysIn } from "../../plain-file";
import { asLines, printable } from "../printable";
import type { WorkflowMergeFile, WorkflowShellAskEntry } from "../render";
import { type MergeSections, mergeJsonEntries } from "./json-entries";
import { objectAt, valueAt } from "./json-text";
import {
  CONFIG_NAMES,
  type Config,
  configsFrom,
  covers,
  folderOf,
  LIST,
  listOf,
  readConfig,
  type ShellRule,
  shellRules,
  standingOf,
  stops,
  toolsOf,
  undoneIn,
  whyUnread,
} from "./opencode-rules";
import type { ByHand, MergeResult, MergeTarget } from "./target";

/** What an ask goes right after. The user's rules that follow are narrower, and keep the last word. */
const lastCovering = (keys: readonly string[], ask: string) =>
  keys.filter((pattern) => covers(pattern, ask)).at(-1) ?? null;

/**
 * The most steps that the comparison of a project's rules may take, which is about a second. No real
 * project comes near it. One that is made for that could keep this busy for years.
 */
const MOST_STEPS = 200_000_000;
const TOO_MUCH = "the project's rules for shell commands are too many or too long to compare";

const SECTIONS: MergeSections = { instructions: "strings", "permission.bash": lastCovering };

/** An ask that does nothing yet, and what the user's rules make of the commands it is for. */
interface Open {
  readonly ask: WorkflowShellAskEntry;
  /** What the lines have for it: a "deny" of the user's stays one. */
  readonly action: unknown;
  /** The first file that has it in `permission.bash`, when that is where it goes. */
  readonly there: string | undefined;
  /** The rule it goes right after, and those it goes before, as `standingOf` has them. */
  readonly rule: ShellRule | undefined;
  readonly narrower: readonly ShellRule[];
  /** Where in `permission` that is: `bash`, or a pattern for more tools than that. */
  readonly tool: string;
}

/** Why these lines cannot just be added to a configuration, and what to do instead, or null. */
function obstacle(data: unknown, hasBash: boolean): string | null {
  if (listOf(data) !== undefined) {
    return `it has a "${LIST}" list, and these lines go at the end of it`;
  }
  for (const setting of ["permission", ...(hasBash ? ["permission.bash"] : [])]) {
    const value = valueAt(data, setting.split("."));
    if (typeof value === "string") {
      return `its "${setting}" is ${JSON.stringify(value)}, which these lines replace`;
    }
  }
  return hasBash &&
    toolsOf(data).bash === undefined &&
    valueAt(data, ["tools", "bash"]) !== undefined
    ? 'its older "tools" setting has "bash", which these lines replace'
    : null;
}

/** The lines that give `asks` their place at the end of a `permissions` list. */
function linesForList(rules: readonly ShellRule[], asks: readonly Open[]): object {
  // There a rule that is said again can undo one that came after it. One that denies is safe, and so
  // are rules about nothing but a push, as long as none of the others is left out.
  const narrower = rules.filter((rule) => asks.some((one) => one.narrower.includes(rule)));
  const denies = ({ action }: ShellRule) => action === "deny";
  const areSafe = narrower.every(
    (rule) => denies(rule) || asks.some(({ ask }) => covers(ask.value, rule.pattern)),
  );
  const again = areSafe ? narrower : narrower.filter(denies);
  const last = [...asks.map(({ ask, action }) => ({ action, pattern: ask.value })), ...again];
  return {
    [LIST]: last.map(({ pattern, action }) => ({
      action: "shell",
      resource: pattern,
      effect: action,
    })),
  };
}

/**
 * The lines that give `asks` their place in the file at `path`. The user's rules there that count for
 * them are in the lines too, each ask right after the one that decides about it.
 */
function linesFor(path: string, rules: readonly ShellRule[], asks: readonly Open[]): object {
  const counts = (rule: ShellRule, at: number) =>
    asks.some((one) => {
      const { value } = one.ask;
      // What switches an ask off that is here already goes before it. From a later file that is only
      // one that allows, because one that stops something would do less from an earlier place.
      if (one.there === path && (rule.path === path || !stops(rule.action))) {
        const its = rules.findIndex(({ tool, pattern }) => tool === "bash" && pattern === value);
        if (rule.tool === "bash" && at > its && covers(rule.pattern, value)) return true;
      }
      if (rule.path !== path) return false;
      // Those for every tool are there whole, or the others would be lost with these in their place.
      return rule.tool === "bash"
        ? rule === one.rule || (rule.tool === one.tool && one.narrower.includes(rule))
        : rule.tool === one.tool || rule.tool === one.rule?.tool;
    });
  const tools = new Map<string, Map<string, unknown>>();
  const put = (tool: string, pattern: string, action: unknown) => {
    const own = tools.get(tool) ?? new Map<string, unknown>();
    // Said twice, a rule has its last place.
    own.delete(pattern);
    tools.set(tool, own.set(pattern, action));
  };
  const putAll = (these: readonly Open[]) => {
    for (const { tool, ask, action } of these) put(tool, ask.value, action);
  };

  const shown = rules.filter(counts);
  // First those that no rule here decides about.
  putAll(asks.filter(({ rule }) => !shown.some((own) => own === rule)));
  for (const rule of shown) {
    put(rule.tool, rule.pattern, rule.action);
    putAll(asks.filter((one) => one.rule === rule));
  }
  const rank = (tool: string) =>
    tool === "bash" ? 1 : rules.some((rule) => rule.tool === tool && rule.late) ? 2 : 0;
  const inOrder = [...tools].sort(([one], [other]) => rank(one) - rank(other));
  const permission = inOrder.map(([tool, own]) => [
    tool,
    [...own.keys()].join() === "*" ? own.get("*") : Object.fromEntries(own),
  ]);
  return { permission: Object.fromEntries(permission) };
}

const listed = (names: readonly string[]) => new Intl.ListFormat("en").format(names);

const bashOf = (data: unknown) => objectAt(data, ["permission", "bash"]) ?? {};

/** What the project's configurations are, for OpenCode started in its top folder. */
interface Project {
  /** The toolkit's own file. */
  readonly own: string;
  readonly configs: readonly Config[];
  readonly rules: readonly ShellRule[];
}

/** What the toolkit's asks undo, or could undo, in a folder of the project's or in its top one. */
type Undone =
  /** The file that has such a rule. `unread` is why nobody can tell what it says, where that is so. */
  | { readonly path: string; readonly unread: string | null }
  /** It would take too long to find out. */
  | "busy";

/** The file that has the rule an ask goes beside, and so has to have the ask. */
function fileFor({ there, rule, narrower, tool }: Open, { own, configs, rules }: Project): string {
  if (rule?.setting === LIST) return rule.path;
  if (there !== undefined) return there;
  const inBash =
    rules.find((one) => one.tool === "bash" && one.setting !== LIST) ??
    configs.filter(({ data }) => toolsOf(data).bash !== undefined).at(-1);
  const beside =
    tool === "bash" && rule?.tool !== "bash"
      ? (inBash ?? rule)
      : (rule ?? narrower.find((one) => one.tool === tool));
  const last = configs.filter((config) => config.path !== own).at(-1);
  return (beside ?? last)?.path ?? own;
}

/**
 * The earlier files whose `permission.bash` has one of `asks` and does nothing, because the file at
 * `path` has one action for every command. Once that has rules too, OpenCode merges them, and the ask
 * would have its place there.
 */
function backWith(path: string, asks: readonly Open[], { configs }: Project): string[] {
  const at = configs.findIndex((config) => config.path === path);
  const isAction = ({ data }: Config) => typeof toolsOf(data).bash === "string";
  if (!configs.slice(at, at + 1).some(isAction)) return [];
  const before = configs.slice(0, at);
  return before
    .slice(before.map(isAction).lastIndexOf(true) + 1)
    .filter(({ data }) => asks.some(({ ask }) => Object.hasOwn(bashOf(data), ask.value)))
    .map((config) => config.path);
}

/**
 * Why `asks` are not in the file at `path`, and how the lines go in. `undone` is about a file of a
 * folder below the project's top.
 */
function reasonFor(
  path: string,
  asks: readonly Open[],
  project: Project,
  undone: Undone | undefined,
): string {
  const { own, configs } = project;
  const [first] = asks;
  if (first !== undefined && stops(first.rule?.action)) {
    const { path: by, setting } = first.rule as ShellRule;
    const [its, of] = by === path ? ["its", ""] : ["the", ` of ${by}`];
    return `\`${first.ask.value}\` is stopped already by ${its} "${setting}" setting${of}`;
  }

  const data = configs.find((config) => config.path === path)?.data;
  const isInBash = asks.some(({ tool }) => tool === "bash");
  const back = isInBash ? backWith(path, asks, project) : [];
  const off = asks.filter(({ there, rule }) => there !== undefined && rule?.setting !== LIST);
  const reasons = [
    obstacle(data, isInBash),
    undone === undefined
      ? null
      : undone === "busy"
        ? `${TOO_MUCH}, so these lines could undo one of them`
        : `OpenCode reads it after ${undone.path} when it starts in that folder, and ${
            undone.unread === null
              ? "there these lines would undo what that file says about shell commands"
              : `these lines could undo what that file says about shell commands, which cannot be told here because ${undone.unread}`
          }`,
    back.length === 0
      ? null
      : `the "permission.bash" of ${listed(back)} would then count again, so delete it first`,
    off[0] === undefined
      ? null
      : `"${off[0].rule?.pattern}" has to come before ${listed(off.map(({ ask }) => `"${ask.value}"`))}, because OpenCode goes by the last rule that matches`,
  ].filter((reason) => reason !== null);
  const isAfter = asks.some(({ rule }) => rule?.tool !== "bash" && rule?.path === path);
  if (reasons.length === 0) {
    reasons.push(
      isInBash && isAfter
        ? 'its "permission" has rules for every tool, which "bash" has to come after'
        : `${isInBash ? "" : "its rules for every tool decide about these commands, and "}OpenCode goes by the last rule that matches, so keep this order`,
    );
  }
  const what = reasons.join(", and ");
  if (path !== own) return `the toolkit does not change this file, and ${what}`;
  const others = configs.map((config) => config.path).filter((other) => other !== own);
  return others.length > 0 ? `it is read together with ${listed(others)}, and ${what}` : what;
}

/**
 * Merges the toolkit's entries into `target`. `file` is what `renderWorkflowMergeEntries` gives for
 * `.opencode/opencode.json`, `recorded` the ids in the record's `workflow.merged` for it, and `retired`
 * those that the toolkit has no more. `read` gives another file of the project, and `named` the paths of
 * those with one of these names.
 *
 * An ask for something that the user's rules deny is not put in and not recorded, like an entry that
 * was there before, and a later run looks again. The asks that are left to the user are in `byHand`.
 */
export function mergeOpencode(
  target: MergeTarget,
  file: WorkflowMergeFile,
  recorded: readonly string[],
  retired: readonly string[] | undefined,
  read: (path: string) => MergeTarget,
  named: (names: readonly string[]) => readonly string[],
): MergeResult {
  const seen = new Map<string, Config[]>();
  const unread = new Map<string, string>();
  let numberKeys = 0;
  /** Why `one` is not parsed. Those of the folders are all kept, so they have one maximum together. */
  const tooCostly = (path: string, one: MergeTarget): string | null => {
    if (folderOf(path) === "" || one.kind === "absent") return null;
    numberKeys += numberKeysIn(one.text ?? "");
    return numberKeys > NUMBER_KEYS.most
      ? `the configurations in this project's folders have more than ${NUMBER_KEYS.most} ${NUMBER_KEYS.what}`
      : null;
  };
  const other = (path: string): Config[] => {
    const known = seen.get(path);
    if (known !== undefined) return known;
    const one = read(path);
    const why = whyUnread(one) ?? tooCostly(path, one);
    if (why !== null) unread.set(path, why);
    const data = why === null ? readConfig(one) : undefined;
    const found = one.kind === "absent" ? [] : [{ path, data }];
    seen.set(path, found);
    return found;
  };
  /** What OpenCode reads when it starts in `folder`, where the toolkit's file says `data`. */
  const configsIn = (folder: string, data: unknown): Config[] =>
    configsFrom(folder).flatMap((path) =>
      path === file.path ? (data === undefined ? [] : [{ path, data }]) : other(path),
    );
  const own = readConfig(target);
  const configs = configsIn("", own);
  const rules = shellRules(configs);
  const project: Project = { own: file.path, configs, rules };
  const others = configs.map(({ path }) => path).filter((path) => path !== file.path);

  const asks = file.entries.filter((entry): entry is WorkflowShellAskEntry => "action" in entry);
  const ours = asks
    .filter(({ id, value }) => recorded.includes(id) && valueAt(bashOf(own), [value]) === "ask")
    .map(({ value }) => value);
  const bash = Object.entries(bashOf(own));
  /** The toolkit's file with these rules for the shell. */
  const withBash = (these: readonly (readonly [string, unknown])[]) => ({
    ...objectAt(own, []),
    permission: { ...objectAt(own, ["permission"]), bash: Object.fromEntries(these) },
  });
  /** The toolkit's file as it would be without its asks. An empty "bash" of theirs would still count. */
  const without = (): unknown => {
    if (ours.length === 0) return own;
    const theirs = bash.filter(([key]) => !ours.includes(key));
    if (theirs.length > 0) return withBash(theirs);
    const { bash: _none, ...permission } = objectAt(own, ["permission"]) ?? {};
    return { ...objectAt(own, []), permission };
  };
  /** The toolkit's file with `more` asks, each where `mergeJsonEntries` puts it. */
  const withMore = (more: readonly string[]): unknown => {
    const keys = bash.map(([key]) => key);
    const at = (place: string | null) =>
      more
        .filter((ask) => !keys.includes(ask) && lastCovering(keys, ask) === place)
        .map((ask) => [ask, "ask"] as const);
    return withBash([...at(null), ...bash.flatMap((rule) => [rule, ...at(rule[0])])]);
  };
  let inFolders: readonly string[] | undefined;
  let left = MOST_STEPS;
  const spend = (steps: number): boolean => {
    left -= steps;
    return left >= 0;
  };
  /**
   * The first other file with a rule that the toolkit's asks undo, where OpenCode starts in the
   * project's top folder, or in one below it with a configuration of its own. One of those that cannot be
   * read here counts as one with such a rule. With `more`, it is about those alone: what the asks that
   * are there undo already is no reason to leave another one out.
   */
  const undoneBy = (more: readonly string[] = []): Undone | undefined => {
    const values = more.length > 0 ? more : ours;
    if (values.length === 0) return undefined;
    inFolders ??= named(CONFIG_NAMES).filter((path) => folderOf(path) !== "");
    const [before, after] = [more.length > 0 ? own : without(), withMore(more)];
    for (const folder of new Set(["", ...inFolders.map(folderOf)])) {
      const [was, is] = [
        shellRules(configsIn(folder, before)),
        shellRules(configsIn(folder, after)),
      ];
      // A folder far down has many places to look in, and can have the rules of as many files.
      if (!spend(folder.length ** 2 + 300 * (was.length + is.length))) return "busy";
      // The top folder's have been looked at already, and are named whatever they say.
      const [hidden] = configsFrom(folder).filter(
        (path) => folderOf(path) !== "" && unread.has(path),
      );
      if (hidden !== undefined) return { path: hidden, unread: unread.get(hidden) ?? null };
      // In the top folder the user has put the rules of the toolkit's own file in the order they want.
      const isMeant = ({ path }: ShellRule) => folder !== "" || path !== file.path;
      const undone = undoneIn(was, is, values, isMeant, spend);
      if (left < 0) return "busy";
      if (undone === undefined) continue;
      const inFolder = inFolders.find((path) => folderOf(path) === folder);
      const path = undone.path === file.path ? inFolder : undone.path;
      if (path !== undefined) return { path, unread: null };
    }
    return undefined;
  };

  // An ask that a file has is told where a later rule lets the command run all the same. One that the
  // user took out, or gave a value that lets it run, is as they want it.
  const open = asks.flatMap((ask): Open[] => {
    const { rule, narrower } = standingOf(ask.value, rules);
    const same = rules.filter(({ pattern }) => pattern === ask.value);
    const now = same.find(({ tool }) => tool === "bash");
    if (now !== undefined && (rule === now || !stops(now.action))) return [];
    const first = configs.find(({ data }) => Object.hasOwn(bashOf(data), ask.value));
    if (first === undefined && recorded.includes(ask.id)) return [];
    // Among the rules for every tool, only one that stops something can be meant for a push.
    const isKnown = first !== undefined || same.some(({ action }) => stops(action));
    if (isKnown && stops(rule?.action)) return [];

    const early = narrower.find((one) => one.tool !== "bash" && !one.late);
    const isLate = rule?.late === true && rule.setting !== LIST;
    const tool = (isLate || early !== undefined ? (rule ?? early)?.tool : undefined) ?? "bash";
    const its = now?.action ?? bashOf(first?.data)[ask.value];
    // Not where a later file's one action has taken the place of the rules it is among.
    const there = tool === "bash" && now !== undefined ? first?.path : undefined;
    return [{ ask, action: its === "deny" ? its : ask.action, there, rule, narrower, tool }];
  });

  // Another file's rules are merged with this one's key by key, and a key of both has the place of the
  // first. An ask here can then undo a rule there that denies.
  const elsewhere = others.length > 0 || obstacle(own, true) !== null;
  // What keeps the other entries out of the file keeps the asks out too. They then need their order told.
  const isAsk = (entry: WorkflowMergeFile["entries"][number]) =>
    "action" in entry && !recorded.includes(entry.id);
  const besides = file.entries.filter((entry) => !isAsk(entry));
  const canMerge =
    mergeJsonEntries(target, { ...file, entries: besides }, recorded, SECTIONS, retired).kind ===
    "merged";
  const placeOf = ({ ask, there, rule, tool }: Open): "file" | "user" | "nowhere" => {
    if (there !== undefined || elsewhere) return "user";
    if (rule?.action === "deny" && !rule.late) return "nowhere";
    // Among the rules for every tool, where the toolkit puts none.
    if (tool !== "bash" || undoneBy([ask.value]) !== undefined) return "user";
    if (canMerge || rules.length === 0) return "file";
    return stops(rule?.action) ? "nowhere" : "user";
  };
  const placed = open.map((one) => ({ ...one, place: placeOf(one) }));
  const goesIn = placed.filter(({ place }) => place === "file").map(({ ask }) => ask);
  const entries = file.entries.filter(
    (entry) => !("action" in entry) || recorded.includes(entry.id) || goesIn.includes(entry),
  );
  const merged = mergeJsonEntries(target, { ...file, entries }, recorded, SECTIONS, retired);
  // Without one of the asks nothing is lacking where another rule stops the same command.
  const isStopped = (id: string) =>
    asks.some((ask) => ask.id === id && stops(standingOf(ask.value, rules).rule?.action));
  const result: MergeResult =
    merged.kind === "merged"
      ? { ...merged, lacking: merged.lacking.filter((id) => !isStopped(id)) }
      : merged;

  const forUser = placed.filter(
    // One that goes in can stop another's command too.
    ({ place, ask }) => place === "user" && !goesIn.some(({ value }) => covers(value, ask.value)),
  );
  /**
   * What the asks that are there undo, or could. The configuration came after the setup, or they would
   * not be the toolkit's. They stay.
   */
  const noteOn = (undone: Undone): ByHand => {
    if (undone === "busy") {
      const reason = `${TOO_MUCH}, so the toolkit's rules for a push in this file could undo one of them. To go by the others alone, delete "permission.bash" here. A push then asks only if they say so`;
      return { path: file.path, reason, add: "", missing: [] };
    }
    // An empty "bash" left there would still take the place of a "deny" for every command.
    const reason = `OpenCode reads ${file.path} after this file, so the toolkit's rules for a push there ${
      undone.unread === null
        ? "undo what this file says about shell commands"
        : `could undo what this file says about shell commands, which cannot be told here because ${undone.unread}`
    }. To go by this file, delete "permission.bash" there. A push then asks only if this file says so`;
    return { path: undone.path, reason: printable(reason), add: "", missing: [] };
  };
  if (forUser.length === 0) {
    const undone = undoneBy();
    if (undone !== undefined) return { ...result, byHand: [noteOn(undone)] };
    // A root file is named whatever it says (contracts/update-workflow.md §4).
    const path = others.find((name) => !name.includes("/"));
    if (ours.length === 0 || path === undefined) return result;
    const reason = `the toolkit does not change this file. The rules for a push are in ${file.path}, which OpenCode reads as well`;
    return { ...result, byHand: [{ path, reason: printable(reason), add: "", missing: [] }] };
  }

  // Only what would let a push run is to be added, when there is any.
  const lacking = forUser.filter(({ rule }) => !stops(rule?.action));
  const toAdd = lacking.length > 0 ? lacking : forUser;
  const files = [...new Set(toAdd.map((one) => fileFor(one, project)))];
  const byHand = files.map((path): ByHand => {
    const these = toAdd.filter((one) => fileFor(one, project) === path);
    const isList = listOf(configs.find((config) => config.path === path)?.data) !== undefined;
    const lines = isList ? linesForList(rules, these) : linesFor(path, rules, these);
    const values = these.map(({ ask }) => ask.value);
    const undoes = elsewhere ? undefined : undoneBy(values);
    return {
      path,
      reason: printable(reasonFor(path, these, project, undoes)),
      add: asLines(JSON.stringify(lines, null, 2).split("\n")),
      missing: lacking.length === 0 ? [] : these.map(({ ask }) => ask.id),
    };
  });
  const undone = undoneBy();
  return { ...result, byHand: undone === undefined ? byHand : [...byHand, noteOn(undone)] };
}
