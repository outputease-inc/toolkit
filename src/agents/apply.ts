import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { z } from "zod";
import { loadAgentTargets } from "../data/agent-targets-loader";
import type { AgentTarget, AgentTargetId, EmitterFamily } from "../schema/agent-targets";
import { skillsInPlace } from "../speckit/records";
import { toCodexToml, toMcpServersObject } from "./emitters/mcp-shapes";
import { takenFromUser } from "./emitters/mcp-variables";
import { jsonFile, serversForTarget } from "./emitters/shared";
import { inlineTokens, lostVariables, type ServerNote } from "./server-notes";
import { loadSource } from "./source";
import type { McpServerDef } from "./source-schemas";
import { listOfferedTargets } from "./target-list";

/**
 * User-global apply (spec 008, FR-023). For targets whose MCP config is
 * user-global (Devin Local `~/.config/devin/mcp_config.json`, optionally
 * Codex `~/.codex/config.toml`), merges ONLY the servers named in the neutral
 * source, preserving every unmanaged entry. Idempotent (a second run is a no-op);
 * an unparseable user file exits 1 without writing.
 *
 * The source comes with the project, which can be anybody's, and the agent starts these servers in every
 * project from then on. So each is named with its command, and the user's own server of a name stays
 * unless they ask for the project's.
 */

export interface ApplyOptions {
  agentsDir: string;
  targets: AgentTargetId[];
  dryRun?: boolean;
  /** Put the project's server in place of the user's own of that name, where the two differ. */
  replace?: boolean;
  /** Override `~` expansion (for tests). */
  homeDir?: string;
  targetsData?: AgentTarget[];
}

/** One of the project's servers. `kept`: the user has another one of that name, which stays. */
export interface ApplyServer {
  name: string;
  status: "added" | "changed" | "unchanged" | "kept";
  /** Its command, or its address. */
  runs: string;
}

export interface ApplyChange {
  target: string;
  path: string;
  status: "created" | "updated" | "unchanged" | "error";
  detail?: string;
  /** Left out where the file was not looked at, or could not be read. */
  servers?: ApplyServer[];
  /** Left out in the same cases. */
  lost?: ServerNote[];
}

export interface ApplyResult {
  exitCode: 0 | 1;
  changes: ApplyChange[];
  /** Where a token stands as plain text in the project's servers (`inlineTokens`). */
  tokens: string[];
}

function expandHome(p: string, home: string): string {
  return p.replace(/^~(?=[/\\]|$)/, home);
}

const tableSchema = z.record(z.string(), z.unknown());

/** What becomes of the servers in a user's file. `text` is the file's new text, or null when it stays. */
type Merged = { servers: ApplyServer[]; text: string | null } | { error: string };

/**
 * What an agent starts for a server, or the address that it opens, and the variables that go with it. The
 * project can be somebody else's, so the user has to see which of their own variables a server gets. A value
 * can be private, so only names are shown.
 */
function runsOf(server: McpServerDef): string {
  const { transport, command = "", args = [], url = "", env = {} } = server;
  const words = [command, ...args].map((word) =>
    /^[^\s"'\\]+$/.test(word) ? word : JSON.stringify(word),
  );
  const sets = transport === "stdio" ? Object.keys(env) : [];
  const gets = takenFromUser(server);
  const told = [
    ...(sets.length > 0 ? [`sets ${sets.join(", ")}`] : []),
    ...(gets.length > 0 ? [`gets your ${gets.join(", ")}`] : []),
  ].join("; ");
  return `${transport === "stdio" ? words.join(" ") : url}${told && ` (${told})`}`;
}

function mergeManaged(
  family: EmitterFamily,
  existing: string | null,
  servers: McpServerDef[],
  { target, replace }: { target: AgentTarget; replace: boolean },
): Merged {
  const isToml = family === "mcp-toml-codex";
  let config: unknown = {};
  if (existing !== null) {
    try {
      config = isToml ? parseToml(existing) : JSON.parse(existing);
    } catch {
      return { error: `user config is not valid ${isToml ? "TOML" : "JSON"}` };
    }
  }
  // JSON is the `mcpServers` shape (Devin Local, Cursor-style user files).
  const key = isToml ? "mcp_servers" : "mcpServers";
  const root = tableSchema.safeParse(config);
  const table = tableSchema.safeParse(root.data?.[key] ?? {});
  if (!root.success || !table.success) {
    return { error: `user config has something other than a table of servers at ${key}` };
  }
  // In the emitter's own shape, so that what was applied before is known again.
  const managed = isToml
    ? (parseToml(toCodexToml(servers, target.mcp.scopeCaveat)).mcp_servers as Record<
        string,
        unknown
      >)
    : toMcpServersObject(servers, target.id).mcpServers;

  const written: Record<string, unknown> = {};
  const told = servers.map((server): ApplyServer => {
    const { name } = server;
    const isThere = Object.hasOwn(table.data, name);
    const isSame = isThere && isDeepStrictEqual(table.data[name], managed[name]);
    if (!isThere || (replace && !isSame)) written[name] = managed[name];
    const status = !isThere ? "added" : isSame ? "unchanged" : replace ? "changed" : "kept";
    return { name, status, runs: runsOf(server) };
  });
  if (Object.keys(written).length === 0) return { servers: told, text: null };
  const next = { ...root.data, [key]: { ...table.data, ...written } };
  return { servers: told, text: isToml ? `${stringifyToml(next)}\n` : jsonFile(next) };
}

/** The agents on offer that `apply` has a place for. */
export const appliedTargets = (): AgentTargetId[] =>
  listOfferedTargets()
    .filter((target) => target.mcp.userGlobal !== null)
    .map((target) => target.id);

export function apply(opts: ApplyOptions): ApplyResult {
  const targetsData = opts.targetsData ?? loadAgentTargets();
  const source = loadSource(opts.agentsDir, skillsInPlace(path.dirname(opts.agentsDir)));
  const home = opts.homeDir ?? os.homedir();
  const changes: ApplyChange[] = [];
  const tokens = inlineTokens(source.mcpServers);

  for (const id of opts.targets) {
    const target = targetsData.find((t) => t.id === id);
    const userGlobal = target?.mcp.userGlobal;
    if (!target || !userGlobal) {
      changes.push({ target: id, path: "", status: "error", detail: "no user-global MCP config" });
      continue;
    }
    const filePath = expandHome(userGlobal.path, home);
    const servers = serversForTarget({ source, target });
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf-8") : null;

    const merged = mergeManaged(userGlobal.family, existing, servers, {
      target,
      replace: opts.replace ?? false,
    });
    if ("error" in merged) {
      changes.push({ target: id, path: filePath, status: "error", detail: merged.error });
      return { exitCode: 1, changes, tokens };
    }
    const told = { servers: merged.servers, lost: lostVariables({ source, target }) };
    if (merged.text === null) {
      changes.push({ target: id, path: filePath, status: "unchanged", ...told });
      continue;
    }
    if (!opts.dryRun) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, merged.text);
    }
    const status = existing === null ? "created" : "updated";
    changes.push({ target: id, path: filePath, status, ...told });
  }

  return { exitCode: changes.some(({ status }) => status === "error") ? 1 : 0, changes, tokens };
}
