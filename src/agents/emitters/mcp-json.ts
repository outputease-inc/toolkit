import type { EmittedFile, Emitter } from "../types";
import { toMcpServersObject } from "./mcp-shapes";
import { jsonFile, MCP_SOURCE, serversForTarget } from "./shared";

/**
 * JSON MCP config emitter (spec 008, R5). `mcp-json-mcpServers` writes the
 * `mcpServers` shape for Claude and Copilot (root `.mcp.json`), Cursor
 * (`.cursor/mcp.json`) and Devin Local (`.devin/mcp_config.json`).
 * Output path comes from the target's `mcp.emit.path` (data-driven).
 */

export const mcpJsonMcpServers: Emitter = (ctx): EmittedFile[] => {
  const emit = ctx.target.mcp.emit;
  if (!emit) return [];
  return [
    {
      path: emit.path,
      content: jsonFile(toMcpServersObject(serversForTarget(ctx))),
      target: ctx.target.id,
      family: "mcp-json-mcpServers",
      source: MCP_SOURCE,
    },
  ];
};
