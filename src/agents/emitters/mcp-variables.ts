import type { AgentTargetId } from "../../schema/agent-targets";
import type { McpServerDef } from "../source-schemas";

/**
 * The environment variables that a server in `.agents/mcp/servers.json` names, in the form of each agent.
 * The source has Claude Code's, `${VAR}` and `${VAR:-default}`. An agent with another form does not replace
 * that text, and the server gets the text for its token.
 *
 * From each agent's docs, read on 2026-12-23. What Codex 0.156.1 and OpenCode 1.18.32 then really pass to a
 * server was looked at as well.
 */

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}/g;
const WHOLE = new RegExp(`^${REFERENCE.source}$`);
const BEARER = new RegExp(`^bearer +${REFERENCE.source}$`, "i");

interface Variable {
  name: string;
  hasDefault: boolean;
}

function variablesIn(text: string): Variable[] {
  return [...text.matchAll(REFERENCE)].map(([, name = "", fallback]) => ({
    name,
    hasDefault: fallback !== undefined,
  }));
}

/** The agents that have a form of their own for any text of a server's. None of them has one for a default. */
const FORMS: Partial<Record<AgentTargetId, (name: string) => string>> = {
  opencode: (name) => `{env:${name}}`,
  cursor: (name) => `\${env:${name}}`,
  windsurf: (name) => `\${env:${name}}`,
};

/** A text of a server's. `place` is where it stands, as a message has it: `args`, `env TOKEN`. */
export interface ServerText {
  key: "command" | "args" | "env" | "url" | "headers";
  /** In `env` and `headers`. */
  name?: string;
  place: string;
  text: string;
}

/** The texts of a server that can name a variable, or hold a token. */
export function textsOf(server: McpServerDef): ServerText[] {
  const { command, args = [], env = {}, url, headers = {} } = server;
  const one = (key: "command" | "args" | "url", text: string) => ({ key, place: key, text });
  const named = (key: "env" | "headers", word: string, table: Record<string, string>) =>
    Object.entries(table).map(([name, text]) => ({ key, name, place: `${word} ${name}`, text }));
  return [
    ...(command === undefined ? [] : [one("command", command)]),
    ...args.map((text) => one("args", text)),
    ...named("env", "env", env),
    ...(url === undefined ? [] : [one("url", url)]),
    ...named("headers", "header", headers),
  ];
}

/** Where a text takes something from the user, in the form of any agent: `${A}`, `${env:A}`, `{file:~/a}`. */
const TAKES = /\$?\{file:([^}]+)|(?:\$\{(?:env:)?|\{env:)([^{}$]+)/gi;

/**
 * What a server gets from the user, each once: the names of variables, and files by their path. A form that
 * only one agent knows counts for all, because the source's text goes through as it stands. And whatever else
 * stands in `${...}` is told too: better one name too many than one that is sent without a word.
 */
export const takenFromUser = (server: McpServerDef): string[] => [
  ...new Set(
    textsOf(server).flatMap(({ text }) =>
      // An agent takes all up to the brace for the path, so all of it is shown.
      [...text.matchAll(TAKES)].map(([, file, name = ""]) =>
        file === undefined ? name.replace(/:.*$/s, "").trim() : `file ${file.trim()}`,
      ),
    ),
  ),
];

/** The server with its variables in the agent's form. For Codex, which has none, see `codexValue`. */
export function withVariablesFor(server: McpServerDef, agent: AgentTargetId): McpServerDef {
  const form = FORMS[agent];
  if (form === undefined) return server;
  const change = (text: string) => text.replace(REFERENCE, (_, name: string) => form(name));
  const changeAll = (table: Record<string, string>) =>
    Object.fromEntries(Object.entries(table).map(([name, text]) => [name, change(text)]));
  const { command, args, env, url, headers } = server;
  return {
    ...server,
    ...(command === undefined ? {} : { command: change(command) }),
    ...(args === undefined ? {} : { args: args.map(change) }),
    ...(env === undefined ? {} : { env: changeAll(env) }),
    ...(url === undefined ? {} : { url: change(url) }),
    ...(headers === undefined ? {} : { headers: changeAll(headers) }),
  };
}

/**
 * How Codex gets a value of `env` or `headers`: as plain text, or by the name of a variable, for which it has
 * keys of its own. `none`: it has no key for such a value.
 */
export type CodexValue =
  | { kind: "text" | "none" }
  | { kind: "variable" | "bearer"; variable: string };

export function codexValue(key: "env" | "headers", name: string, text: string): CodexValue {
  if (variablesIn(text).length === 0) return { kind: "text" };
  const bearer = /^authorization$/i.test(name) ? BEARER.exec(text)?.[1] : undefined;
  if (key === "headers" && bearer !== undefined) return { kind: "bearer", variable: bearer };
  const variable = WHOLE.exec(text)?.[1];
  // A server gets a variable of Codex's own environment, and nothing gives it another name there.
  if (variable === undefined || (key === "env" && variable !== name)) return { kind: "none" };
  return { kind: "variable", variable };
}

/** What becomes of a variable that an agent does not get as the source has it. */
export interface VariableNote {
  text: string;
  /** The agent's docs do not say. It may work. */
  isUnknown?: true;
}

const shown = ({ name }: Pick<Variable, "name">): string => `\${${name}}`;

/** Each of these variables once, in a sentence. */
function listed(variables: Variable[]): { names: string; isOne: boolean } {
  const names = [...new Set(variables.map(shown))];
  const last = names.pop() ?? "";
  const isOne = names.length === 0;
  return { names: isOne ? last : `${names.join(", ")} and ${last}`, isOne };
}

function withoutDefault(place: string, variables: Variable[]): VariableNote[] {
  const lost = variables.filter(({ hasDefault }) => hasDefault);
  if (lost.length === 0) return [];
  const { names, isOne } = listed(lost);
  const what = isOne ? "loses its default, so it has" : "lose their defaults, so they have";
  return [{ text: `in ${place}, ${names} ${what} to be set` }];
}

function codexNotes({ key, name = "", place, text }: ServerText): VariableNote[] {
  const variables = variablesIn(text);
  if (key !== "env" && key !== "headers") {
    const { names, isOne } = listed(variables);
    const what = isOne ? "is not replaced by its value" : "are not replaced by their values";
    return [{ text: `in ${place}, ${names} ${what}` }];
  }
  if (codexValue(key, name, text).kind !== "none") return withoutDefault(place, variables);
  const isRenamed = key === "env" && WHOLE.test(text);
  const why = isRenamed
    ? `is passed on under its own name only. Use \${${name}} there`
    : `has to be the whole value${key === "headers" ? ', or all of it after "Bearer "' : ""}`;
  return [{ text: `${place} is left out, because a variable ${why}` }];
}

/** What the user has to know of the variables that a server names, for this agent. None, where all is well. */
export function variableNotes(server: McpServerDef, agent: AgentTargetId): VariableNote[] {
  const texts = textsOf(server).filter(({ text }) => variablesIn(text).length > 0);
  if (texts.length === 0) return [];
  if (agent === "codex") return texts.flatMap(codexNotes);
  if (agent === "copilot") {
    const places = texts.filter(({ key }) => key !== "env" && key !== "headers");
    return [...new Set(places.map(({ place }) => place))].map((place) => ({
      text: `the docs do not say that a variable is read in ${place}`,
      isUnknown: true,
    }));
  }
  if (agent === "gemini") {
    // Gemini CLI has the form of the source.
    const text =
      "the docs of Antigravity have no form for a variable, so it may not replace one by its value";
    return [{ text, isUnknown: true }];
  }
  if (agent === "windsurf") {
    const text = `the docs of Devin Local have ${shown({ name: "env:VAR" })} for OAuth alone, so it may not be replaced by its value`;
    return [{ text, isUnknown: true }];
  }
  if (FORMS[agent] === undefined) return [];
  return texts.flatMap(({ place, text }) => withoutDefault(place, variablesIn(text)));
}
