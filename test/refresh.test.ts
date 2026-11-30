import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { descriptorPath, readEndpoint, SERVICE_VERSION } from "../src/service-protocol.js";
import { join } from "node:path";
import { GraphStore, type Entity } from "../src/store.js";
import { SharedGraphStore } from "../src/shared-store.js";
import { collectInventory, edgeKey, gitIdentity, literals, type Inventory, type RefreshConfig } from "../src/refresh/inventory.js";
import { applyPlan, buildPlan, emptyManifest, type Manifest } from "../src/refresh/refresh.js";
import { stopService } from "./service-helpers.js";

process.env.PI_KNOWLEDGE_GRAPH_PORT = "0";
const emptyInventory = (): Inventory => ({ nodes: new Map(), edges: new Map(), complete: { repos: true, contexts: true, subscriptions: true }, issues: [], protectedEdgesFrom: new Set() });
async function fixture(fn: (graph: GraphStore, directory: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-refresh-"));
  const graph = new GraphStore(join(dir, "graph.lbug"));
  try { await fn(graph, dir); } finally { await graph.close(); await rm(dir, { recursive: true, force: true }); }
}
const env = { action: "upsert_entity", id: "environment:sandbox", entity_type: "Environment", name: "sandbox", source: "manual evidence" } as const;
const context = { action: "upsert_entity", id: "k8s-context:test", entity_type: "K8sContext", name: "test", description: "Inventory", source: "kubeconfig metadata" } as const;
const association = { action: "upsert_edge", from: context.id, to: env.id, edge_type: "IN_ENVIRONMENT", description: "Confirmed", source: "operator config" } as const;
const contextInventory = () => {
  const inventory = emptyInventory();
  inventory.nodes.set(env.id, { input: { ...env, source: "scanner", description: "do not overwrite manual evidence" }, domains: ["contexts"] });
  inventory.nodes.set(context.id, { input: context, domains: ["contexts"] });
  inventory.edges.set(edgeKey(context.id, "IN_ENVIRONMENT", env.id), { input: association, domains: ["contexts"] });
  return inventory;
};
const apply = async (graph: GraphStore, inventory: Inventory, manifest: Manifest) => {
  const plan = buildPlan(await graph.snapshot(), inventory, manifest);
  await applyPlan(graph, plan, async () => {});
  return plan.manifest;
};

test("refresh is idempotent, protects legacy facts, and prunes only its own unedited facts", async () => {
  await fixture(async (graph) => {
    const original = await graph.execute(env);
    const before = await graph.snapshot();
    const initial = buildPlan(before, contextInventory(), emptyManifest(graph.path));
    assert.equal(initial.operations.length, 2); // Dry-run planner has no graph side effects.
    assert.equal((await graph.snapshot()).totalNodes, 1);
    await applyPlan(graph, initial, async () => {});
    assert.equal(Object.keys(initial.manifest.nodes).length, 1);
    assert.equal(Object.keys(initial.manifest.edges).length, 1);
    assert.deepEqual(await graph.execute({ action: "get", id: env.id }), original);
    const second = buildPlan(await graph.snapshot(), contextInventory(), initial.manifest);
    assert.equal(second.operations.length, 0);
    const removal = buildPlan(await graph.snapshot(), emptyInventory(), second.manifest);
    assert.deepEqual(removal.operations.map((op) => op.input.action), ["delete_edge", "delete_entity"]);
    await applyPlan(graph, removal, async () => {});
    assert.equal((await graph.snapshot()).totalNodes, 1);
    assert.deepEqual(await graph.execute({ action: "get", id: env.id }), original);
    assert.equal(Object.keys(removal.manifest.nodes).length, 0);
  });
});

test("failed sources, operator edits, and foreign relationships prevent destructive pruning", async () => {
  await fixture(async (graph) => {
    await graph.execute(env);
    let manifest = await apply(graph, contextInventory(), emptyManifest(graph.path));
    const failed = emptyInventory(); failed.complete.contexts = false;
    assert.equal(buildPlan(await graph.snapshot(), failed, manifest).operations.length, 0);
    const other = await graph.execute({ ...env, id: "manual-env", name: "other" }) as Entity;
    await graph.execute({ ...association, to: other.id }); // Foreign, not owned by the refresh.
    const removal = buildPlan(await graph.snapshot(), emptyInventory(), manifest);
    const result = await applyPlan(graph, removal, async () => {});
    assert.equal(result.conflicts.length, 1);
    assert.match(result.conflicts[0]!.reason, /relationships/);
    assert.equal((await graph.snapshot()).totalEdges, 1);
    await graph.execute({ ...context, description: "Edited by an operator" });
    manifest = removal.manifest;
    const edited = buildPlan(await graph.snapshot(), emptyInventory(), manifest);
    assert.equal(edited.operations.length, 0);
    assert.equal(edited.manifest.nodes[context.id], undefined);
  });
});

test("CAS rejects concurrent edits and create races; cancellation does not mutate facts", async () => {
  await fixture(async (graph) => {
    await graph.execute(env);
    const manifest = await apply(graph, contextInventory(), emptyManifest(graph.path));
    const inventory = contextInventory(); inventory.nodes.get(context.id)!.input.description = "Inventory changed";
    const plan = buildPlan(await graph.snapshot(), inventory, manifest);
    const human = await graph.execute({ ...context, description: "Concurrent manual edit" });
    const result = await applyPlan(graph, plan, async () => {});
    assert.equal(result.conflicts.length, 1);
    assert.deepEqual(await graph.execute({ action: "get", id: context.id }), human);
    assert.equal(plan.manifest.nodes[context.id], undefined);
    const races = await Promise.all([graph.executeConditional({ ...context, id: "race" }, null), graph.executeConditional({ ...context, id: "race" }, null)]);
    assert.deepEqual(races.map((r) => r.applied), [true, false]);
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(graph.executeConditional({ ...context, id: "cancelled" }, null, cancelled.signal), /abort/i);
    await assert.rejects(graph.execute({ action: "get", id: "cancelled" }), /not found/);
  });
});

test("inventory resolves git and local module sources, excludes caches, and never outputs credentials", async () => {
  await fixture(async (graph, dir) => {
    const root = join(dir, "repos");
    const service = join(root, "service"), module = join(root, "module"), branch = join(root, "module-feature"), kube = join(dir, "kube");
    for (const path of [join(service, ".git"), join(module, ".git"), join(branch, ".git"), join(service, "monitoring", "prom"), join(service, ".terragrunt-cache", "ignored"), kube]) await mkdir(path, { recursive: true });
    await writeFile(join(module, "main.tf"), 'resource "null_resource" "test" {}');
    await writeFile(join(branch, "main.tf"), 'resource "null_resource" "test" {}');
    await writeFile(join(module, "example.hcl"), 'env = "example-not-a-real-environment"');
    await writeFile(join(service, "root.hcl"), 'inputs = {\n env = "sandbox"\n subscription_id = "11111111-1111-1111-1111-111111111111"\n password = "never-store-this"\n}\n');
    await writeFile(join(service, "terragrunt.hcl"), 'terraform {\n source = "git::https://user:never-store-this@gitlab.example/module.git?ref=v1"\n}');
    await writeFile(join(service, "monitoring", "prom", "terragrunt.hcl"), 'terraform {\n # source = "old-ref"\n source = "../../../module"\n}');
    await writeFile(join(service, ".terragrunt-cache", "ignored", "terragrunt.hcl"), 'source = "should-not-be-scanned"');
    await writeFile(join(kube, "config"), "not inspected by the test command stub");
    const config: RefreshConfig = { repoRoots: [root], kubeconfigDirectories: [kube], azureSubscriptions: true, contextEnvironments: { sandbox: ["sandbox"], "prod-shared-services": ["prod-shared-services"] } };
    const run = async (name: string, args: string[]) => {
      if (name === "git") return `git@gitlab.example:${args[1]!.includes("module") ? "module" : "service"}.git`;
      if (name === "kubectl") return 'sandbox\tsandbox\nprod-shared-services\tprod-shared-services\n';
      if (name === "az") return JSON.stringify([{ id: "11111111-1111-1111-1111-111111111111", name: "Subscription", state: "Enabled" }]);
      throw new Error("Unexpected command");
    };
    const inventory = await collectInventory(config, await graph.snapshot(), "/operator/config.json", run);
    assert.equal(inventory.nodes.size, 8);
    assert.ok(!inventory.nodes.has("environment:example-not-a-real-environment"));
    const calls = [...inventory.edges.values()].filter((f) => f.input.edge_type === "CALLS");
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.input.to!.endsWith(":module"));
    assert.match(calls[0]!.input.source!, /monitoring.*prom.*terragrunt/);
    assert.deepEqual(inventory.complete, { repos: true, contexts: true, subscriptions: true });
    assert.equal(inventory.protectedEdgesFrom.size, 0);
    assert.ok(!JSON.stringify([...inventory.nodes, ...inventory.edges, inventory.issues]).includes("never-store-this"));
    assert.ok([...inventory.nodes.values()].every((f) => f.input.stage === undefined));
    const failedAzure = await collectInventory(config, await graph.snapshot(), "/operator/config.json", async (name, args) => {
      if (name === "az") throw new Error("token=never-store-this"); return run(name, args);
    });
    assert.equal(failedAzure.complete.subscriptions, false);
    assert.ok(!failedAzure.issues.join(" ").includes("never-store-this"));
  });
});

test("unresolved and dynamic references protect owned edges from that repo", async () => {
  await fixture(async (graph, dir) => {
    const root = join(dir, "repo"); await mkdir(join(root, ".git"), { recursive: true });
    await writeFile(join(root, "terragrunt.hcl"), 'terraform {\n source = "${local.module_source}"\n}');
    const inventory = await collectInventory({ repoRoots: [root], kubeconfigDirectories: [], azureSubscriptions: false, contextEnvironments: {} }, await graph.snapshot(), "/config", async () => "git@gitlab.example:repo.git");
    assert.equal(inventory.protectedEdgesFrom.size, 1);
    assert.equal(inventory.complete.contexts, false);
    assert.equal(inventory.complete.subscriptions, false);
    assert.equal(inventory.edges.size, 0);
  });
});

test("literal parsing ignores comments and dynamic values; git identity strips authentication", () => {
  assert.deepEqual(literals('/*\n env = "bad"\n*/\n env = "sandbox" # comment\nsource = "git::ssh://git@host/a.git?ref=v1"\nsource = "${local.source}"'), [
    { key: "env", value: "sandbox", line: 4 }, { key: "source", value: "git::ssh://git@host/a.git?ref=v1", line: 5 },
  ]);
  assert.equal(gitIdentity("git::https://user:secret@host/repo.git//subdir?token=secret"), "host/repo");
  assert.equal(gitIdentity("git@host:repo.git///?ref=v1"), "host/repo");
});

test("refresh refuses writes to old owners without conditional-refresh capability", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-refresh-old-owner-"));
  const path = join(dir, "graph.lbug");
  let writes = 0;
  const server = createServer((req, res) => {
    if (req.method === "POST") writes++;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ version: SERVICE_VERSION, database: path, pid: process.pid, explorer: process.env.PI_KNOWLEDGE_GRAPH_EXPLORER === "1" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const graph = new SharedGraphStore(path);
  try {
    await writeFile(descriptorPath(path), JSON.stringify({ version: SERVICE_VERSION, database: path, pid: process.pid, port: (server.address() as AddressInfo).port, token: "a".repeat(48) }));
    await assert.rejects(graph.executeConditional(context, null), /predates conditional refresh/);
    assert.equal(writes, 0);
  } finally { await graph.close(); await new Promise<void>((resolve) => server.close(() => resolve())); await rm(dir, { recursive: true, force: true }); }
});

test("authenticated shared refresh endpoint enforces atomic expectations without exposing browser writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-refresh-http-"));
  const graph = new SharedGraphStore(join(dir, "graph.lbug"));
  try {
    const created = await graph.executeConditional(context, null);
    assert.equal(created.applied, true);
    assert.equal((await graph.executeConditional(context, null)).applied, false);
    const endpoint = (await readEndpoint(graph.path))!;
    const url = `http://127.0.0.1:${endpoint.port}`;
    const response = await fetch(`${url}/refresh`, { method: "POST", headers: { "Content-Type": "application/json", Origin: url, Authorization: `Bearer ${endpoint.token}` }, body: JSON.stringify({ input: context, expected: null }) });
    assert.equal(response.status, 403);
    assert.equal((await graph.executeConditional({ action: "delete_entity", id: context.id }, created.state)).applied, true);
  } finally { await graph.close(); await stopService(graph.path); await rm(dir, { recursive: true, force: true }); }
});
