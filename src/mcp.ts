import { readFile } from "node:fs/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { GraphClient, boundedText } from "./api.js";
import { executeOntologyEdit, ontologyEditTool } from "./ontology-editor.js";
import { toolDescription, toolParameters } from "./tool-contract.js";
export async function runMcp() {
  const client = new GraphClient();
  // Low-level registration intentionally preserves the shared raw JSON Schema.
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  const server = new Server({ name: "mnemos", version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
    { name: "knowledge_graph", description: toolDescription, inputSchema: JSON.parse(JSON.stringify(toolParameters)) },
    ontologyEditTool,
  ] }));
  const disconnected = new AbortController();
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: input } = request.params;
    if (name !== "knowledge_graph" && name !== ontologyEditTool.name) throw new McpError(ErrorCode.InvalidParams, "Unknown tool");
    try {
      const signal = AbortSignal.any([extra.signal, disconnected.signal]);
      signal.throwIfAborted();
      if (name === ontologyEditTool.name) return await executeOntologyEdit(input, signal);
      return { content: (await client.execute(input, process.cwd(), signal)).content };
    }
    catch (error) { return { isError: true, content: [{ type: "text", text: boundedText(error instanceof Error ? error.message : String(error)) }] }; }
  });
  let closing: Promise<void> | undefined;
  const close = () => closing ??= shutdown();
  const stop = () => { void close().catch(() => { process.exitCode = 1; }); };
  async function shutdown() {
    process.stdin.off("end", stop);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    disconnected.abort();
    try { await client.close(); }
    finally { await server.close(); }
  }
  server.onclose = stop;
  process.stdin.once("end", stop);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await server.connect(new StdioServerTransport());
    if (process.stdin.readableEnded) await close();
  } catch (error) {
    await close();
    throw error;
  }
  return { server, close };
}
