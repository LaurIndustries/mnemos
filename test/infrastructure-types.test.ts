import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLadybug, type QueryResult } from "../src/ladybug.js";
import { GraphStore } from "../src/store.js";

const lbug = loadLadybug();

async function fixture(fn: (store: GraphStore, path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-infrastructure-"));
  const path = join(dir, "graph.lbug");
  const store = new GraphStore(path);
  try { await fn(store, path); }
  finally { await store.close(); await rm(dir, { recursive: true, force: true }); }
}

const entity = (id: string, entity_type: "K8sContext" | "AzureSubscription" | "Environment") =>
  ({ action: "upsert_entity", id, entity_type, name: id, source: "confirmed inventory" } as const);

test("contexts and subscriptions associate with multiple environments, preserve metadata, and persist", async () => {
  await fixture(async (store, path) => {
    const context = entity("k8s-context:team:prod", "K8sContext");
    const subscription = entity("azure-subscription:verified-uuid", "AzureSubscription");
    for (const input of [context, subscription]) {
      const node = await store.execute({ ...input, description: "Explicit catalog entry" }) as any;
      assert.equal(node.entity_type, input.entity_type);
      assert.equal(node.kind, null);
      assert.equal(node.stage, null); // Names do not imply stage, environments, or deployment.
      assert.equal(node.localPath, null);
      assert.equal(node.gitlabUrl, null);
    }
    assert.equal((await store.execute({ action: "search", entity_type: "Environment" }) as any).entities.length, 0);
    await store.execute(entity("env:prod", "Environment"));
    await store.execute(entity("env:test", "Environment"));
    for (const from of [context.id, subscription.id]) {
      for (const to of ["env:prod", "env:test"]) {
        const edge = { action: "upsert_edge", from, to, edge_type: "IN_ENVIRONMENT", source: "verified association" } as const;
        await store.execute(edge);
        await store.execute(edge); // Idempotency across both native source/endpoint pairs.
      }
    }
    assert.equal((await store.snapshot()).totalEdges, 4);
    for (const input of [context, subscription]) {
      assert.equal((await store.execute({ action: "neighbors", id: input.id, direction: "out", edge_type: "IN_ENVIRONMENT" }) as any).edges.length, 2);
      assert.equal((await store.execute({ action: "search", entity_type: input.entity_type, query: "TEAM" }) as any).entities.length, input === context ? 1 : 0);
      const existing = await store.execute({ action: "get", id: input.id }) as any;
      const updated = await store.execute({ action: "upsert_entity", id: input.id, entity_type: input.entity_type, name: "Renamed" }) as any;
      assert.equal(updated.source, existing.source);
      assert.equal(updated.description, existing.description);
      assert.equal(updated.created_at, existing.created_at);
    }
    const incoming = await store.execute({ action: "neighbors", id: "env:prod", direction: "in", edge_type: "IN_ENVIRONMENT" }) as any;
    assert.deepEqual(incoming.edges.map((edge: any) => edge.neighbor_type).sort(), ["AzureSubscription", "K8sContext"]);
    assert.ok(incoming.edges.every((edge: any) => edge.source === "verified association"));
    await store.close();
    const reopened = new GraphStore(path);
    try {
      assert.equal((await reopened.snapshot()).totalEdges, 4);
      const edge = { action: "delete_edge", from: subscription.id, to: "env:test", edge_type: "IN_ENVIRONMENT" } as const;
      assert.deepEqual(await reopened.execute(edge), { deleted: 1 });
      assert.deepEqual(await reopened.execute(edge), { deleted: 0 });
      await reopened.execute({ action: "delete_entity", id: context.id });
      assert.equal((await reopened.snapshot()).totalEdges, 1);
      await reopened.execute({ action: "delete_entity", id: "env:prod" });
      assert.equal((await reopened.snapshot()).totalEdges, 0);
    } finally { await reopened.close(); }
  });
});

test("IN_ENVIRONMENT restricts endpoint types, preserves global identity, and rejects misplaced attributes", async () => {
  await fixture(async (store) => {
    await store.execute(entity("context", "K8sContext"));
    await store.execute(entity("subscription", "AzureSubscription"));
    await store.execute(entity("env", "Environment"));
    await store.execute({ action: "upsert_entity", id: "repo", entity_type: "Repo", name: "Repo", kind: "generic" });
    await store.execute({ action: "upsert_entity", id: "project", entity_type: "Project", name: "Project" });
    for (const [from, to] of [["env", "context"], ["env", "subscription"], ["context", "subscription"], ["repo", "env"], ["project", "env"]]) {
      await assert.rejects(store.execute({ action: "upsert_edge", from, to, edge_type: "IN_ENVIRONMENT" }), /does not allow/);
    }
    await assert.rejects(store.execute({ action: "upsert_edge", from: "context", to: "missing", edge_type: "IN_ENVIRONMENT" }), /not found/);
    for (const input of [entity("context", "K8sContext"), entity("subscription", "AzureSubscription")]) {
      await assert.rejects(store.execute({ ...input, kind: "generic" }), /Repo-only/);
      await assert.rejects(store.execute({ ...input, localPath: "/tmp/credentials" }), /Repo-only/);
      await assert.rejects(store.execute({ ...input, stage: "production" }), /Environment-only/);
      await assert.rejects(store.execute({ action: "upsert_edge", from: input.id, to: "env", edge_type: "TARGETS" }), /does not allow/);
    }
    await assert.rejects(store.execute(entity("context", "AzureSubscription")), /cannot change/);
    assert.equal((await store.snapshot()).totalEdges, 0);
  });
});

test("v4 migrates additively to v5, preserving all prior entities, relationships, and timestamps", async () => {
  await fixture(async (store, path) => {
    const db = new lbug.Database(path, 256 * 1024 * 1024);
    const conn = new lbug.Connection(db);
    const rows = async (query: string) => {
      const result = await conn.query(query) as QueryResult;
      try { return await result.getAll(); } finally { result.close(); }
    };
    let originalNodes, originalEdges;
    try {
      for (const type of ["Project", "Repo", "Environment"]) {
        await rows(`CREATE NODE TABLE ${type}(id STRING, name STRING, description STRING, source STRING,
          kind STRING, stage STRING, localPath STRING, gitlabUrl STRING, created_at STRING, updated_at STRING, PRIMARY KEY(id))`);
      }
      for (const [type, from, to] of [["HAS_REPO", "Project", "Repo"], ["CALLS", "Repo", "Repo"], ["TARGETS", "Repo", "Environment"]]) {
        await rows(`CREATE REL TABLE GROUP ${type}(FROM ${from} TO ${to}, description STRING, source STRING, created_at STRING, updated_at STRING)`);
      }
      await rows("CREATE (:Project {id: 'p', name: 'Project', source: 'inventory', created_at: 'original', updated_at: 'original'})");
      await rows("CREATE (:Repo {id: 'live', name: 'Live', kind: 'terragrunt', localPath: '/work/live', created_at: 'original', updated_at: 'original'})");
      await rows("CREATE (:Repo {id: 'module', name: 'Module', kind: 'terraform-module', gitlabUrl: 'https://gitlab.example/module', created_at: 'original'})");
      await rows("CREATE (:Environment {id: 'prod', name: 'Production', stage: 'production', created_at: 'original'})");
      for (const [fromType, from, edge, toType, to] of [["Project", "p", "HAS_REPO", "Repo", "live"], ["Repo", "live", "CALLS", "Repo", "module"], ["Repo", "live", "TARGETS", "Environment", "prod"]]) {
        await rows(`MATCH (a:${fromType} {id: '${from}'}), (b:${toType} {id: '${to}'}) CREATE (a)-[:${edge} {source: 'original evidence', created_at: 'original', updated_at: 'original'}]->(b)`);
      }
      originalNodes = await rows(`MATCH (n) RETURN n.id AS id, label(n) AS entity_type, n.name AS name,
        n.description AS description, n.source AS source, n.kind AS kind, n.stage AS stage, n.localPath AS localPath,
        n.gitlabUrl AS gitlabUrl, n.created_at AS created_at, n.updated_at AS updated_at ORDER BY id`);
      originalEdges = await rows(`MATCH (a)-[r]->(b) RETURN a.id AS from, b.id AS to, label(r) AS edge_type,
        r.description AS description, r.source AS source, r.created_at AS created_at, r.updated_at AS updated_at ORDER BY from, edge_type, to`);
    } finally { await conn.close(); await db.close(); }
    const migrated = await store.snapshot();
    assert.equal(migrated.schema.version, 5);
    assert.deepEqual(migrated.nodes, originalNodes);
    assert.deepEqual(migrated.edges, originalEdges);
    assert.equal(migrated.totalNodes, 4);
    assert.equal(migrated.totalEdges, 3);
    await store.execute(entity("context", "K8sContext"));
    await store.execute(entity("subscription", "AzureSubscription"));
    for (const from of ["context", "subscription"]) {
      await store.execute({ action: "upsert_edge", from, to: "prod", edge_type: "IN_ENVIRONMENT" });
    }
    assert.equal((await store.snapshot()).totalEdges, 5);
    await store.close();
    const reopened = new GraphStore(path);
    try {
      const snapshot = await reopened.snapshot();
      assert.equal(snapshot.totalNodes, 6);
      assert.equal(snapshot.totalEdges, 5);
      assert.deepEqual(snapshot.nodes.filter((node) => !["context", "subscription"].includes(node.id)), originalNodes);
      assert.deepEqual(snapshot.edges.filter((edge) => edge.edge_type !== "IN_ENVIRONMENT"), originalEdges);
    } finally { await reopened.close(); }
  });
});
