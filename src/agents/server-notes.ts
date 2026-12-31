import { asLines, printable } from "../workflow/printable";
import { textsOf, variableNotes } from "./emitters/mcp-variables";
import { MCP_SOURCE, serversForTarget } from "./emitters/shared";
import { hasKnownToken, type McpServerDef } from "./source-schemas";
import type { EmitterContext } from "./types";

/** What an agent does not get of a server in `.agents/mcp/servers.json`. */
export interface ServerNote {
  target: string;
  server: string;
  text: string;
}

/**
 * The variables that this agent loses. Where its docs only do not say what becomes of one, the fidelity
 * report has that alone: a message on each run would be for something that may work.
 */
export function lostVariables(ctx: Pick<EmitterContext, "source" | "target">): ServerNote[] {
  const target = ctx.target.id;
  return serversForTarget(ctx).flatMap((server) =>
    variableNotes(server, target)
      .filter(({ isUnknown }) => !isUnknown)
      .map(({ text }) => ({ target, server: server.name, text })),
  );
}

/** What a command says of `lostVariables`. */
export function lostVariablesMessage(notes: readonly ServerNote[]): string {
  return asLines([
    `Not every agent gets each variable that ${MCP_SOURCE} names:`,
    ...notes.map(({ target, server, text }) => `  ${target}, server ${server}: ${text}`),
  ]);
}

/**
 * Where a server has a token as plain text, each place once. The schema refuses one in `env`, and only this
 * looks at the rest: a refusal would stop `generate`, `check` and `update` in a project that works.
 */
export function inlineTokens(servers: readonly McpServerDef[]): string[] {
  const places = servers.flatMap((server) =>
    textsOf(server)
      .filter(({ text }) => hasKnownToken(text))
      .map(({ place }) => `server ${server.name}, ${place}`),
  );
  return [...new Set(places)];
}

/** What a command says of `inlineTokens`. */
export function inlineTokensMessage(places: readonly string[]): string {
  return printable(
    `What looks like a token stands as plain text in ${MCP_SOURCE}, and is copied into the file of each agent, for git to take: ${places.join("; ")}. Put it into an environment variable, and write \${NAME} there. A token that was pushed already has to be replaced.`,
  );
}
