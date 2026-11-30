import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import plugin from "../src/opencode.js";
import { toolParameters } from "../src/tool-contract.js";
import { stringify } from "yaml";
import { GraphClient } from "../src/api.js";
import { ONTOLOGY } from "../src/ontology.js";
import { readEndpoint, serviceRequest } from "../src/service-protocol.js";
import { defaultOntologyPath } from "../src/config.js";
import { ontologyEditTool } from "../src/ontology-editor.js";
import { stopService } from "./service-helpers.js";

test("native OpenCode registration and real MCP stdio coexist on one isolated database", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-adapters-"));
  const db = join(dir, "graph.lbug");
  const oldDB = process.env.MNEMOS_DB;
  const oldPort = process.env.MNEMOS_PORT;
  const oldOntology = process.env.MNEMOS_ONTOLOGY;
  const ontology = join(dir, "ontology.yaml");
  await copyFile(defaultOntologyPath, ontology);
  process.env.MNEMOS_ONTOLOGY = ontology;
  const aliased = dir + "/./graph.lbug";
  process.env.MNEMOS_DB = aliased; process.env.MNEMOS_PORT = "0";
  const selected = process.env.KG_TEST_PACKAGE ? (await import(process.env.KG_TEST_PACKAGE + "/src/opencode-bootstrap.mjs")).default : plugin;
  const tools = new Map<string, any>();
  const cleanup = await selected.setup({ location: { directory: dir }, tool: { transform(fn: any) { fn({ add(value: any) { tools.set(value.name, value); } }); } } } as any);
  const registered = tools.get("knowledge_graph");
  const editor = tools.get(ontologyEditTool.name);
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(process.env.KG_TEST_PACKAGE ?? ".", "scripts/mcp.mjs")], env: { ...process.env as Record<string,string>, MNEMOS_DB: db, MNEMOS_PORT: "0" }, stderr: "pipe" });
  const client = new Client({ name: "integration-test", version: "1" });
  try {
    assert.equal(plugin.id, "mnemos");
    assert.deepEqual(registered.input, JSON.parse(JSON.stringify(toolParameters)));
    const context = { signal: new AbortController().signal };
    const created = await registered.execute({ action: "upsert_entity", id: "shared", entity_type: "Project", name: "Both hosts" }, context);
    assert.equal(JSON.parse(created.content[0].text).name, "Both hosts");
    const core = new GraphClient();
    try {
      assert.equal((await core.execute({ action: "get", id: "shared" }, dir)).details.database, db);
    } finally { await core.close(); }
    const second = await registered.execute({ action: "get", id: "shared" }, context);
    assert.equal(JSON.parse(second.content[0].text).name, "Both hosts");
    const cli = resolve(process.env.KG_TEST_PACKAGE ?? ".", "scripts/cli.mjs");
    const readViaCli = await promisify(execFile)(process.execPath, [cli, "get", "shared"]);
    assert.equal(JSON.parse(readViaCli.stdout).name, "Both hosts");
    process.env.MNEMOS_DB = join(dir, "different.lbug");
    await assert.rejects(registered.execute({ action: "get", id: "shared" }, context), /path changed/);
    process.env.MNEMOS_DB = aliased;
    await client.connect(transport);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.find(t => t.name === "knowledge_graph")?.inputSchema, registered.input);
    assert.deepEqual(listed.tools.find(t => t.name === ontologyEditTool.name), ontologyEditTool);
    assert.equal(editor.description, ontologyEditTool.description);
    assert.deepEqual(editor.input, ontologyEditTool.inputSchema);
    const read = await client.callTool({ name: "knowledge_graph", arguments: { action: "get", id: "shared" } });
    assert.equal(JSON.parse((read.content as any)[0].text).name, "Both hosts");
    const badAction = await client.callTool({ name: "knowledge_graph", arguments: { action: "bad" } });
    assert.equal(badAction.isError, true);
    assert.match((badAction.content as any)[0].text, /unknown action "bad"/);
    const endpoint = (await readEndpoint(db))!;
    for (const invalid of [
      { action: "delete_entity", id: "shared", entity_type: "Repo" },
      { action: "search", id: "shared" },
    ]) {
      const unexpected = invalid.action === "search" ? "id" : "entity_type";
      const diagnosis = new RegExp(`unexpected field "${unexpected}" for action ${invalid.action}`);
      const rejected = await client.callTool({ name: "knowledge_graph", arguments: invalid });
      assert.equal(rejected.isError, true);
      assert.match((rejected.content as any)[0].text, diagnosis);
      await assert.rejects(promisify(execFile)(process.execPath, [cli, "request", "--input", JSON.stringify(invalid)]),
        (error: Error & { code?: number; stderr?: string }) => error.code === 2 && diagnosis.test(JSON.parse(error.stderr ?? "{}").error ?? ""));
      await assert.rejects(serviceRequest(endpoint, "/execute", invalid), diagnosis);
    }
    assert.equal(JSON.parse((await promisify(execFile)(process.execPath, [cli, "get", "shared"])).stdout).name, "Both hosts");
    const first = JSON.parse((await editor.execute({ action: "inspect" }, context)).content[0].text);
    const yaml = first.yaml + "\n# Requested change through MCP\n";
    const edit = await client.callTool({ name: ontologyEditTool.name, arguments: { action: "apply", base_sha256: first.base_sha256, yaml } });
    assert.equal(JSON.parse((edit.content as any)[0].text).applied, true);
    const after = JSON.parse((await editor.execute({ action: "inspect" }, context)).content[0].text);
    assert.equal(after.yaml, yaml);
    const opencodeYaml = yaml + "# Second requested change through OpenCode\n";
    const fromOpenCode = await editor.execute({ action: "apply", base_sha256: after.base_sha256, yaml: opencodeYaml }, context);
    assert.equal(JSON.parse(fromOpenCode.content[0].text).applied, true);
    assert.equal(await readFile(ontology, "utf8"), opencodeYaml);
    await client.close();
    if (typeof cleanup === "function") await cleanup();
  } finally {
    await client.close(); if (typeof cleanup === "function") await cleanup();
    await stopService(db);
    if (oldDB === undefined) delete process.env.MNEMOS_DB; else process.env.MNEMOS_DB = oldDB;
    if (oldPort === undefined) delete process.env.MNEMOS_PORT; else process.env.MNEMOS_PORT = oldPort;
    if (oldOntology === undefined) delete process.env.MNEMOS_ONTOLOGY; else process.env.MNEMOS_ONTOLOGY = oldOntology;
    await rm(dir, { recursive: true, force: true });
  }
});

test("MCP accepts code-point limits and points clipped schema output to the complete CLI", { timeout: 20_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-adapter-limits-"));
  const db = join(dir, "graph.lbug"), ontology = join(dir, "ontology.yaml");
  const config = structuredClone(ONTOLOGY);
  config.entities.Project.attributes.marker = { type: "string", maxLength: 4 };
  // Large human descriptions don't require unreasonable numbers of tables.
  const large = "Descriptive ontology text. ".repeat(1150);
  config.entities.Project.description = large;
  config.entities.Repo.description = large;
  config.entities.ZLast = { description: "Unclipped marker", attributes: {} };
  const env = { ...process.env as Record<string, string>, MNEMOS_DB: db, MNEMOS_ONTOLOGY: ontology, MNEMOS_PORT: "0", MNEMOS_EXPLORER: "0" };
  const scripts = resolve(process.env.KG_TEST_PACKAGE ?? ".", "scripts");
  const client = new Client({ name: "limit-test", version: "1" });
  try {
    await writeFile(ontology, stringify(config));
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(scripts, "mcp.mjs")], env }));
    const call = (args: Record<string, unknown>) => client.callTool({ name: "knowledge_graph", arguments: args });
    const schema = await call({ action: "schema" });
    assert.match((schema.content as any)[0].text, /knowledge-graph schema with matching ontology settings/);
    const cli = await promisify(execFile)(process.execPath, [join(scripts, "cli.mjs"), "schema"], { env });
    assert.equal(JSON.parse(cli.stdout).entities.ZLast.description, "Unclipped marker");
    const emoji = "🚀", name = emoji.repeat(512), marker = emoji.repeat(4);
    const write = { action: "upsert_entity", entity_type: "Project", id: "unicode", name, attributes: { marker } };
    const created = await call(write);
    assert.equal(created.isError, undefined);
    assert.equal(JSON.parse((created.content as any)[0].text).name, name);
    assert.equal(JSON.parse((created.content as any)[0].text).marker, marker);
    assert.equal((await call({ ...write, name: name + emoji })).isError, true);
    assert.equal((await call({ ...write, attributes: { marker: marker + emoji } })).isError, true);
  } finally { await client.close(); await stopService(db); await rm(dir, { recursive: true, force: true }); }
});
