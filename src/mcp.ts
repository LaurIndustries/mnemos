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
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: input } = request.params;
    if (name !== "knowledge_graph" && name !== ontologyEditTool.name) throw new McpError(ErrorCode.InvalidParams, "Unknown tool");
    try {
      if (name === ontologyEditTool.name) return await executeOntologyEdit(input, extra.signal);
      return { content: (await client.execute(input, process.cwd(), extra.signal)).content };
    }
    catch (error) { return { isError: true, content: [{ type: "text", text: boundedText(error instanceof Error ? error.message : String(error)) }] }; }
  });
  let closing = false;
  const close = async () => { if (closing) return; closing = true; await client.close(); await server.close(); };
  server.onclose = () => { void client.close(); };
  process.once("SIGINT", () => { void close(); });
  process.once("SIGTERM", () => { void close(); });
  await server.connect(new StdioServerTransport());
  return { server, close };
}
