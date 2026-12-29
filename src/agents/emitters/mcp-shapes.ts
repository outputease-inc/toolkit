import { stringify as stringifyToml } from "smol-toml";
import type { AgentTargetId } from "../../schema/agent-targets";
import type { McpServerDef } from "../source-schemas";
import { codexValue, withVariablesFor } from "./mcp-variables";

/**
 * Pure MCP shape transforms (spec 008, R5 / data-model §4). One neutral
 * `McpServerDef` renders into each vendor's shape, with the vendor's form of an
 * environment variable (`mcp-variables.ts`). Emitters wrap these to write
 * the concrete files; keeping the transforms pure makes them unit-testable and
 * reusable (e.g. apply reuses `toMcpServersObject` for the Windsurf user-global).
 */

type Entry = Record<string, unknown>;

/** Standard `mcpServers`-style entry (Claude, Cursor, Gemini, Copilot): explicit `type`. */
function serverEntry(server: McpServerDef): Entry {
  if (server.transport === "stdio") {
    const entry: Entry = { type: "stdio", command: server.command, args: server.args ?? [] };
    if (server.env) entry.env = server.env;
    return entry;
  }
  const entry: Entry = { type: server.transport, url: server.url };
  if (server.headers) entry.headers = server.headers;
  return entry;
}

function byName(servers: McpServerDef[], make: (s: McpServerDef) => Entry): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  for (const server of servers) out[server.name] = make(server);
  return out;
}

/** Claude and Copilot `.mcp.json`, Cursor `.cursor/mcp.json`, Devin: `{ mcpServers: { … } }`. */
export function toMcpServersObject(
  servers: McpServerDef[],
  agent: AgentTargetId,
): { mcpServers: Record<string, Entry> } {
  return { mcpServers: byName(servers, (server) => serverEntry(withVariablesFor(server, agent))) };
}

/** Just the `mcpServers` map value (merged into Gemini settings.json). */
export function toGeminiMcpServers(servers: McpServerDef[]): Record<string, Entry> {
  return byName(servers, serverEntry);
}

/** Antigravity `.agents/mcp_config.json`: no `type`, and `serverUrl` for a server on the web. */
export function toAntigravityMcp(servers: McpServerDef[]): { mcpServers: Record<string, Entry> } {
  const entry = ({ transport, command, args = [], env, url, headers }: McpServerDef): Entry =>
    transport === "stdio"
      ? { command, args, ...(env ? { env } : {}) }
      : { serverUrl: url, ...(headers ? { headers } : {}) };
  return { mcpServers: byName(servers, entry) };
}

/** OpenCode `opencode.json` `mcp` value: `type: local`, command-as-array, `environment`. */
export function toOpencodeMcp(servers: McpServerDef[]): Record<string, Entry> {
  return byName(servers, (neutral) => {
    const server = withVariablesFor(neutral, "opencode");
    if (server.transport === "stdio") {
      const entry: Entry = {
        type: "local",
        command: [server.command, ...(server.args ?? [])],
      };
      if (server.env) entry.environment = server.env;
      return entry;
    }
    const entry: Entry = { type: "remote", url: server.url };
    if (server.headers) entry.headers = server.headers;
    return entry;
  });
}

/** Codex's default `project_doc_max_bytes` is 32 KiB; this is the floor we always set. */
export const CODEX_DOC_BYTES_FLOOR = 65536;
/** Room left above AGENTS.md so a small edit does not move the cap. */
export const CODEX_DOC_HEADROOM_BYTES = 16384;

/** The cap for an AGENTS.md of `n` UTF-8 bytes: n plus headroom, rounded up to 4 KiB, never below the floor. */
export function codexProjectDocMaxBytes(n: number): number {
  return Math.max(CODEX_DOC_BYTES_FLOOR, Math.ceil((n + CODEX_DOC_HEADROOM_BYTES) / 4096) * 4096);
}

/** Codex has a key for each kind of value. One that has none is left out, and `variableNotes` names it. */
function codexEntry(server: McpServerDef): Entry {
  const { env = {}, headers = {} } = server;
  const plain: Record<string, string> = {};
  if (server.transport === "stdio") {
    const names: string[] = [];
    for (const [name, text] of Object.entries(env)) {
      const value = codexValue("env", name, text);
      if (value.kind === "text") plain[name] = text;
      if (value.kind === "variable") names.push(value.variable);
    }
    const entry: Entry = { command: server.command, args: server.args ?? [] };
    if (names.length > 0) entry.env_vars = names;
    // An empty table that the source has stays, or the file of such a project would change for nothing.
    const isEmpty = Object.keys(env).length === 0;
    if (server.env && (isEmpty || Object.keys(plain).length > 0)) entry.env = plain;
    return entry;
  }
  const entry: Entry = { url: server.url };
  const names: Record<string, string> = {};
  for (const [name, text] of Object.entries(headers)) {
    const value = codexValue("headers", name, text);
    if (value.kind === "text") plain[name] = text;
    if (value.kind === "variable") names[name] = value.variable;
    if (value.kind === "bearer") entry.bearer_token_env_var = value.variable;
  }
  if (Object.keys(plain).length > 0) entry.http_headers = plain;
  if (Object.keys(names).length > 0) entry.env_http_headers = names;
  return entry;
}

/** Codex `.codex/config.toml`: project settings plus `[mcp_servers.<name>]` TOML. */
export function toCodexToml(
  servers: McpServerDef[],
  scopeCaveat?: string | null,
  developerInstructions?: string,
  projectDocMaxBytes: number = CODEX_DOC_BYTES_FLOOR,
): string {
  const config: Record<string, unknown> = {
    project_doc_max_bytes: projectDocMaxBytes,
    // Who answers what `push-consent.rules` asks. Since 0.180.0 it is a model of Codex's by default.
    approvals_reviewer: "user",
  };
  if (developerInstructions && developerInstructions.trim() !== "") {
    config.developer_instructions = developerInstructions;
  }
  config.mcp_servers = byName(servers, codexEntry);
  const body = stringifyToml(config);
  const header = scopeCaveat ? `# ${scopeCaveat}\n\n` : "";
  return `${header}${body}\n`;
}
