import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { GraphClient, boundedText } from "./api.js";
import { toolDescription, toolParameters } from "./tool-contract.js";
export async function runMcp() {
  const client = new GraphClient();
  // Low-level registration intentionally preserves the shared raw JSON Schema.
  const server = new Server({ name: "shared-ladybug-knowledge-graph", version: "0.2.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: "knowledge_graph", description: toolDescription, inputSchema: JSON.parse(JSON.stringify(toolParameters)) }] }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    if (request.params.name !== "knowledge_graph") throw new McpError(ErrorCode.InvalidParams, "Unknown tool");
    try { return { content: (await client.execute(request.params.arguments, process.cwd(), extra.signal)).content }; }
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
