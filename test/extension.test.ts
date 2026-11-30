import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extension from "../src/index.js";
import { stopService } from "./service-helpers.js";
import { descriptorPath, readEndpoint } from "../src/service-protocol.js";

// Test databases must not contend with the user's standard HTTP port.
process.env.MNEMOS_PORT = "0";
delete process.env.MNEMOS_EXPLORER;

test("Pi entry point registers the tool, reports data, and cleans up on shutdown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-extension-"));
  const previous = process.env.MNEMOS_DB;
  process.env.MNEMOS_DB = join(dir, "graph.lbug");
  let tool: any;
  let shutdown: any;
  let startup: any;
  let command: any;
  const messages: any[] = [];
  const launches: string[][] = [];
  const api = {
    exec: async (command: string, args: string[]) => { launches.push([command, ...args]); return { code: 0 }; },
    registerTool: (value: any) => { if (value.name === "knowledge_graph") tool = value; },
    registerCommand: (name: string, value: any) => { assert.equal(name, "kg"); command = value; },
    on: (name: string, value: any) => {
      if (name === "session_shutdown") shutdown = value;
      else { assert.equal(name, "session_start"); startup = value; }
    },
    sendMessage: (value: any) => { messages.push(value); },
  } as unknown as ExtensionAPI;
  try {
    extension(api);
    assert.equal(tool.name, "knowledge_graph");
    assert.deepEqual(tool.parameters.properties.entity_type.enum, ["Project", "Repo", "Environment", "K8sContext", "AzureSubscription"]);
    assert.deepEqual(tool.parameters.properties.kind.enum, ["terraform-module", "terragrunt", "generic"]);
    assert.deepEqual(tool.parameters.properties.edge_type.enum, ["HAS_REPO", "CALLS", "TARGETS", "IN_ENVIRONMENT"]);
    assert.deepEqual(tool.parameters.properties.stage.enum, ["production", "nonproduction"]);
    assert.equal(tool.parameters.properties.localPath.type, "string");
    assert.equal(tool.parameters.properties.gitlabUrl.type, "string");
    const ctx = { cwd: dir, mode: "print", ui: { notify: (message: string) => assert.fail(message) } };
    const setupErrors: string[] = [];
    const invalidCtx = { ...ctx, ui: { notify: (message: string, severity: string) => {
      assert.equal(severity, "error"); setupErrors.push(message);
    } } };
    process.env.MNEMOS_DB = "";
    await command.handler("url", invalidCtx);
    await command.handler("schema", invalidCtx);
    assert.equal(setupErrors.length, 2);
    for (const message of setupErrors) assert.match(message, /MNEMOS_DB cannot be empty/);
    process.env.MNEMOS_DB = join(dir, "graph.lbug");
    await assert.rejects(stat(descriptorPath(join(dir, "graph.lbug"))), { code: "ENOENT" });
    await startup({}, ctx);
    await command.handler("schema", ctx);
    assert.match(messages[0].content, /graph.lbug/);
    assert.match(messages[0].content, /Project --HAS_REPO--> Repo/);
    assert.match(messages[0].content, /Repo --TARGETS--> Environment/);
    assert.match(messages[0].content, /K8sContext \/ AzureSubscription --IN_ENVIRONMENT--> Environment/);
    assert.match(messages[0].content, /### Environment/);
    assert.match(messages[0].content, /Repo \(kind=terragrunt\) --CALLS--> Repo \(kind=terraform-module\)/);
    assert.match(messages[0].content, /\*\*localPath\*\* — Optional/);
    assert.match(messages[0].content, /\*\*gitlabUrl\*\* — Optional/);
    assert.doesNotMatch(messages[0].content, /edge_kind_rules|edge_rules|"version":/);
    await assert.rejects(stat(descriptorPath(join(dir, "graph.lbug"))), { code: "ENOENT" });
    await command.handler("url", { ...ctx, mode: "tui" });
    const url = messages.at(-1).content.match(/http:\/\/127\.0\.0\.1:\d+\//)[0];
    assert.match(messages.at(-1).content, /other local users/);
    assert.equal((await fetch(url)).status, 200);
    assert.deepEqual(launches, []);
    assert.equal(process.env.MNEMOS_EXPLORER, undefined);
    const call = (input: unknown) => tool.execute("test", input, undefined, undefined, ctx);
    const schema = JSON.parse((await call({ action: "schema" })).content[0].text);
    assert.equal(schema.entities.Project.description, "A logical project that groups repositories.");
    assert.equal(schema.relationships.CALLS.from.kind, "terragrunt");
    assert.equal(schema.relationships.CALLS.to.kind, "terraform-module");
    const env = await call({ action: "upsert_entity", id: "env:prod", entity_type: "Environment", name: "Production", stage: "production" });
    assert.equal(JSON.parse(env.content[0].text).stage, "production");
    const result = await call({ action: "upsert_entity", id: "p", entity_type: "Project", name: "Project" });
    assert.equal(JSON.parse(result.content[0].text).id, "p");
    assert.equal(result.details.truncated, false);
    const snapshot = await (await fetch(new URL("api/graph", url))).json() as any;
    assert.equal(snapshot.totalNodes, 2);
    for (const entity_type of ["K8sContext", "AzureSubscription"]) {
      await call({ action: "upsert_entity", id: entity_type, entity_type, name: entity_type, source: "verified inventory" });
      await call({ action: "upsert_edge", from: entity_type, to: "env:prod", edge_type: "IN_ENVIRONMENT", source: "verified association" });
    }
    const expanded = await (await fetch(new URL("api/graph", url))).json() as any;
    assert.equal(expanded.totalNodes, 4);
    assert.equal(expanded.totalEdges, 2);
    assert.equal(expanded.schema.version, 5);
    assert.ok(expanded.edges.every((edge: any) => edge.edge_type === "IN_ENVIRONMENT"));
    await command.handler("", ctx);
    assert.ok(messages.at(-1).content.includes(url)); // Reuse the shared service URL.
    assert.deepEqual(launches, []); // Headless mode never opens a desktop app.
    await command.handler("", { ...ctx, mode: "tui" });
    assert.deepEqual(launches, [process.platform === "darwin" ? ["open", url]
      : process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler", url] : ["xdg-open", url]]);
    await shutdown();
    assert.equal((await fetch(url)).status, 200); // Closing a client leaves the owner running.
    await assert.rejects(call({ action: "get", id: "p" }), /explorer setting differs/);
    await command.handler("url", ctx); // A new client can opt in without changing the owner.
    assert.ok(messages.at(-1).content.includes(url));
    assert.equal(JSON.parse((await call({ action: "get", id: "p" })).content[0].text).name, "Project");
  } finally {
    delete process.env.MNEMOS_EXPLORER;
    await shutdown?.();
    await stopService(join(dir, "graph.lbug"));
    if (previous === undefined) delete process.env.MNEMOS_DB;
    else process.env.MNEMOS_DB = previous;
    await rm(dir, { recursive: true, force: true });
  }
});


test("default graph is user-wide across working directories and shutdown affects only its client", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-default-"));
  const previousDB = process.env.MNEMOS_DB;
  const previousAgent = process.env.PI_CODING_AGENT_DIR;
  delete process.env.MNEMOS_DB;
  process.env.PI_CODING_AGENT_DIR = dir;
  const path = join(dir, "knowledge-graph", "graph.lbug");
  const session = (cwd: string) => {
    let tool: any, shutdown: any, command: any;
    extension({ registerTool: (value: any) => { if (value.name === "knowledge_graph") tool = value; },
      registerCommand: (_name: string, value: any) => { command = value; },
      on: (name: string, value: any) => { if (name === "session_shutdown") shutdown = value; } } as unknown as ExtensionAPI);
    return { call: (input: any) => tool.execute("test", input, undefined, undefined, { cwd, mode: "print" }),
      open: async () => {
        let notification = "";
        await command.handler("url", { cwd, mode: "print", ui: { notify: (message: string) => { notification = message; } } });
        assert.match(notification, /explorer setting differs/);
      },
      close: () => shutdown() };
  };
  const a = session(join(dir, "project-a")), b = session(join(dir, "project-b"));
  try {
    await a.call({ action: "schema" });
    await assert.rejects(stat(descriptorPath(path)), { code: "ENOENT" });
    const result = await a.call({ action: "upsert_entity", id: "shared", entity_type: "Project", name: "Shared" });
    assert.equal(result.details.database, path);
    const owner = (await readEndpoint(path))!;
    await a.open();
    assert.equal((await readEndpoint(path))?.pid, owner.pid);
    assert.equal((await fetch(`http://127.0.0.1:${owner.port}/`)).status, 404);
    assert.equal(JSON.parse((await a.call({ action: "get", id: "shared" })).content[0].text).name, "Shared");
    await a.close();
    assert.equal(JSON.parse((await b.call({ action: "get", id: "shared" })).content[0].text).name, "Shared");
    // Recreating the first session's client still sees the same durable graph.
    assert.equal(JSON.parse((await a.call({ action: "get", id: "shared" })).content[0].text).name, "Shared");
  } finally {
    await a.close(); await b.close(); await stopService(path);
    if (previousDB === undefined) delete process.env.MNEMOS_DB; else process.env.MNEMOS_DB = previousDB;
    if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousAgent;
    await rm(dir, { recursive: true, force: true });
  }
});

test("Pi with MNEMOS_EXPLORER=1 eagerly starts the owner at session start", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-pi-eager-"));
  const path = join(dir, "graph.lbug");
  const oldDb = process.env.MNEMOS_DB, oldExplorer = process.env.MNEMOS_EXPLORER;
  let start!: (...args: any[]) => Promise<void>, end!: () => Promise<void>;
  const messages: string[] = [];
  try {
    process.env.MNEMOS_DB = path; process.env.MNEMOS_EXPLORER = "1";
    extension({
      registerTool() {}, registerCommand() {},
      on(name: string, handler: any) {
        if (name === "session_start") start = handler;
        if (name === "session_shutdown") end = handler;
      },
    } as unknown as ExtensionAPI);
    assert.equal(await readEndpoint(path), undefined);
    await start({}, { cwd: dir, mode: "print", ui: { notify: (message: string) => messages.push(message) } });
    assert.deepEqual(messages, []);
    const owner = await readEndpoint(path);
    assert.ok(owner);
    assert.equal((await fetch(`http://127.0.0.1:${owner.port}/api/graph`)).status, 200);
  } finally {
    if (oldDb === undefined) delete process.env.MNEMOS_DB; else process.env.MNEMOS_DB = oldDb;
    if (oldExplorer === undefined) delete process.env.MNEMOS_EXPLORER; else process.env.MNEMOS_EXPLORER = oldExplorer;
    await end?.(); await stopService(path); await rm(dir, { recursive: true, force: true });
  }
});
