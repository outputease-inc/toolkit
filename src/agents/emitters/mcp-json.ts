import type { EmittedFile, Emitter } from "../types";
import { toAntigravityMcp, toMcpServersObject } from "./mcp-shapes";
import { jsonFile, MCP_SOURCE, serversForTarget } from "./shared";

/**
 * JSON MCP config emitters (spec 008, R5). `mcp-json-mcpServers` writes the
 * `mcpServers` shape for Claude and Copilot (root `.mcp.json`), Cursor
 * (`.cursor/mcp.json`) and Devin Local (`.devin/mcp_config.json`), and
 * `mcp-json-antigravity` Antigravity's own.
 * Output path comes from the target's `mcp.emit.path` or `mcp.alsoEmit.path` (data-driven).
 */

export const mcpJsonMcpServers: Emitter = (ctx): EmittedFile[] => {
  const emit = ctx.target.mcp.emit;
  if (!emit) return [];
  return [
    {
      path: emit.path,
      content: jsonFile(toMcpServersObject(serversForTarget(ctx), ctx.target.id)),
      target: ctx.target.id,
      family: "mcp-json-mcpServers",
      source: MCP_SOURCE,
    },
  ];
};

export const mcpJsonAntigravity: Emitter = (ctx): EmittedFile[] => {
  const emit = ctx.target.mcp.alsoEmit;
  if (!emit) return [];
  return [
    {
      path: emit.path,
      content: jsonFile(toAntigravityMcp(serversForTarget(ctx))),
      target: ctx.target.id,
      family: "mcp-json-antigravity",
      source: MCP_SOURCE,
    },
  ];
};
