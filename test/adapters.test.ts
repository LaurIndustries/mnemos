import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import plugin from "../src/opencode.js";
import { toolParameters } from "../src/tool-contract.js";
import { stopService } from "./service-helpers.js";

test("native OpenCode registration and real MCP stdio coexist on one isolated database", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-adapters-"));
  const db = join(dir, "graph.lbug");
  const oldDB = process.env.PI_KNOWLEDGE_GRAPH_DB;
  const oldPort = process.env.PI_KNOWLEDGE_GRAPH_PORT;
  process.env.PI_KNOWLEDGE_GRAPH_DB = db; process.env.PI_KNOWLEDGE_GRAPH_PORT = "0";
  const selected = process.env.KG_TEST_PACKAGE ? (await import(process.env.KG_TEST_PACKAGE + "/src/opencode-bootstrap.mjs")).default : plugin;
  let registered: any;
  const cleanup = await selected.setup({ location: { directory: dir }, tool: { transform(fn: any) { fn({ add(value: any) { registered = value; } }); } } } as any);
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(process.env.KG_TEST_PACKAGE ?? ".", "scripts/mcp.mjs")], env: { ...process.env as Record<string,string>, PI_KNOWLEDGE_GRAPH_DB: db, PI_KNOWLEDGE_GRAPH_PORT: "0" }, stderr: "pipe" });
  const client = new Client({ name: "integration-test", version: "1" });
  try {
    assert.equal(plugin.id, "shared-ladybug-knowledge-graph");
    assert.deepEqual(registered.input, JSON.parse(JSON.stringify(toolParameters)));
    const context = { signal: new AbortController().signal };
    const created = await registered.execute({ action: "upsert_entity", id: "shared", entity_type: "Project", name: "Both hosts" }, context);
    assert.equal(JSON.parse(created.content[0].text).name, "Both hosts");
    await client.connect(transport);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools[0].inputSchema, registered.input);
    const read = await client.callTool({ name: "knowledge_graph", arguments: { action: "get", id: "shared" } });
    assert.equal(JSON.parse((read.content as any)[0].text).name, "Both hosts");
    assert.equal((await client.callTool({ name: "knowledge_graph", arguments: { action: "bad" } })).isError, true);
    await client.close();
    if (typeof cleanup === "function") await cleanup();
  } finally {
    await client.close(); if (typeof cleanup === "function") await cleanup();
    await stopService(db);
    if (oldDB === undefined) delete process.env.PI_KNOWLEDGE_GRAPH_DB; else process.env.PI_KNOWLEDGE_GRAPH_DB = oldDB;
    if (oldPort === undefined) delete process.env.PI_KNOWLEDGE_GRAPH_PORT; else process.env.PI_KNOWLEDGE_GRAPH_PORT = oldPort;
    await rm(dir, { recursive: true, force: true });
  }
});
