import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLadybug, type QueryResult } from "../src/ladybug.js";
import { GraphStore } from "../src/store.js";
import { GRAPH_SCHEMA, type GraphInput, type RepoKind } from "../src/ontology.js";

const lbug = loadLadybug();

async function fixture(fn: (store: GraphStore, path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-test-"));
  const path = join(dir, "graph.lbug");
  const store = new GraphStore(path);
  try { await fn(store, path); }
  finally { await store.close(); await rm(dir, { recursive: true, force: true }); }
}
const project = (id: string) => ({ action: "upsert_entity", id, entity_type: "Project", name: id } as const);
const repo = (id: string, kind: RepoKind = "terragrunt") =>
  ({ action: "upsert_entity", id, entity_type: "Repo", name: id, kind } as const);

test("schema exposes projects, repos, environments, contexts, subscriptions, and fixed relations", async () => {
  await fixture(async (s) => {
    assert.deepEqual(await s.execute({ action: "schema" }), GRAPH_SCHEMA);
    assert.deepEqual(Object.keys(GRAPH_SCHEMA.entities).sort(), ["Project", "Repo", "Environment", "K8sContext", "AzureSubscription"].sort());
    assert.deepEqual(Object.keys(GRAPH_SCHEMA.relationships), ["HAS_REPO", "CALLS", "TARGETS", "IN_ENVIRONMENT"]);
    assert.deepEqual(GRAPH_SCHEMA.relationships.IN_ENVIRONMENT.from, { entity_type: ["K8sContext", "AzureSubscription"] });
    assert.deepEqual(GRAPH_SCHEMA.relationships.IN_ENVIRONMENT.to, { entity_type: "Environment" });
    assert.deepEqual(GRAPH_SCHEMA.relationships.CALLS.from, { entity_type: "Repo", kind: "terragrunt" });
    assert.deepEqual(GRAPH_SCHEMA.relationships.CALLS.to, { entity_type: "Repo", kind: "terraform-module" });
  });
});

test("repo attributes, directed relationships, idempotency, persistence and detach deletion", async () => {
  await fixture(async (s, path) => {
    await s.execute({ ...project("project:one"), description: "A durable fact", source: "README.md" });
    const localPath = "/home/me/git/infra";
    const gitlabUrl = "git@gitlab.example.com:platform/infra.git";
    await s.execute({ ...repo("repo:infra"), localPath, gitlabUrl });
    await s.execute(repo("repo:module", "terraform-module"));
    const edge = { action: "upsert_edge", from: "project:one", to: "repo:infra", edge_type: "HAS_REPO", source: "tree" } as const;
    await s.execute(edge);
    await s.execute(edge);
    const calls = { action: "upsert_edge", from: "repo:infra", to: "repo:module", edge_type: "CALLS" } as const;
    await s.execute(calls);
    await s.execute(calls);
    const neighbors = await s.execute({ action: "neighbors", id: "project:one", direction: "out" }) as any;
    assert.equal(neighbors.edges.length, 1);
    assert.equal(neighbors.edges[0].from_id, "project:one");
    assert.equal(neighbors.edges[0].to_id, "repo:infra");
    assert.equal(neighbors.edges[0].neighbor_kind, "terragrunt");
    assert.equal(neighbors.edges[0].neighbor_localPath, localPath);
    assert.equal(neighbors.edges[0].neighbor_gitlabUrl, gitlabUrl);
    const outgoing = await s.execute({ action: "neighbors", id: "repo:infra", direction: "out" }) as any;
    assert.deepEqual(outgoing.edges.map((e: any) => e.edge_type), ["CALLS"]);
    const callers = await s.execute({ action: "neighbors", id: "repo:module", direction: "in", edge_type: "CALLS" }) as any;
    assert.equal(callers.edges[0].neighbor_id, "repo:infra");
    assert.equal(callers.edges[0].from_id, "repo:infra");
    assert.equal(callers.edges[0].to_id, "repo:module");
    assert.equal((await s.execute({ action: "neighbors", id: "repo:module", direction: "both", edge_type: "CALLS" }) as any).edges.length, 1);
    assert.equal((await s.execute({ action: "neighbors", id: "repo:module", direction: "out" }) as any).edges.length, 0);
    await s.execute({ ...project("project:one"), name: "Renamed" });
    // Kind and checkout metadata survive partial updates; empty strings explicitly clear text.
    await s.execute({ action: "upsert_entity", entity_type: "Repo", id: "repo:infra", name: "Infra" });
    const updated = await s.execute({ action: "get", id: "repo:infra" }) as any;
    assert.equal(updated.kind, "terragrunt");
    assert.equal(updated.localPath, localPath);
    assert.equal(updated.gitlabUrl, gitlabUrl);
    assert.equal((await s.execute({ action: "get", id: "project:one" }) as any).description, "A durable fact");
    assert.equal((await s.execute({ action: "search", query: "DURABLE", entity_type: "Project" }) as any).entities.length, 1);
    assert.equal((await s.execute({ action: "search", query: "GITLAB.EXAMPLE", kind: "terragrunt" }) as any).entities.length, 1);
    assert.equal((await s.execute({ action: "search", query: "/home/me/git", entity_type: "Repo" }) as any).entities.length, 1);
    assert.equal((await s.execute({ action: "search", kind: "terraform-module" }) as any).entities[0].id, "repo:module");
    assert.equal((await s.execute({ action: "search", query: "infra", kind: "terraform-module" }) as any).entities.length, 0);
    assert.equal((await s.execute({ action: "search", limit: 1 }) as any).entities.length, 1);
    await s.close();
    const reopened = new GraphStore(path);
    try {
      assert.equal((await reopened.execute({ action: "get", id: "project:one" }) as any).name, "Renamed");
      assert.equal((await reopened.execute({ action: "get", id: "repo:infra" }) as any).gitlabUrl, gitlabUrl);
      assert.deepEqual(await reopened.execute({ ...calls, action: "delete_edge" }), { deleted: 1 });
      assert.deepEqual(await reopened.execute({ ...calls, action: "delete_edge" }), { deleted: 0 });
      await reopened.execute(calls);
      await reopened.execute({ action: "delete_entity", id: "repo:infra" });
      assert.equal((await reopened.execute({ action: "neighbors", id: "project:one" }) as any).edges.length, 0);
      assert.equal((await reopened.execute({ action: "neighbors", id: "repo:module" }) as any).edges.length, 0);
      await assert.rejects(reopened.execute({ action: "get", id: "repo:infra" }), /not found/);
      const cleared = await reopened.execute({ ...repo("repo:module", "terraform-module"), localPath: "", gitlabUrl: "" }) as any;
      assert.equal(cleared.localPath, "");
      assert.equal(cleared.gitlabUrl, "");
    } finally { await reopened.close(); }
  });
});

test("endpoint types, repo kinds, removed types and runtime arguments are validated", async () => {
  await fixture(async (s) => {
    await s.execute(project("project"));
    await s.execute(repo("live"));
    await s.execute(repo("module", "terraform-module"));
    const invalidEdges: [GraphInput, RegExp][] = [
      [{ action: "upsert_edge", from: "live", to: "project", edge_type: "HAS_REPO" }, /does not allow/],
      [{ action: "upsert_edge", from: "project", to: "module", edge_type: "CALLS" }, /does not allow/],
      [{ action: "upsert_edge", from: "module", to: "live", edge_type: "CALLS" }, /requires terragrunt -> terraform-module/],
      [{ action: "upsert_edge", from: "missing", to: "module", edge_type: "CALLS" }, /not found/],
    ];
    for (const [input, error] of invalidEdges) await assert.rejects(s.execute(input), error);
    await assert.rejects(s.execute(repo("project")), /cannot change/);
    await assert.rejects(s.execute(repo("live", "terraform-module")), /kind cannot change/);
    await assert.rejects(s.execute({ action: "upsert_entity", id: "no-kind", entity_type: "Repo", name: "Missing kind" }), /Unknown repo kind/);
    await assert.rejects(s.execute({ ...repo("bad"), kind: "other" } as any), /Unknown repo kind/);
    await assert.rejects(s.execute({ ...project("bad"), localPath: "/tmp" }), /Repo-only/);
    for (const entity_type of ["File", "Symbol", "Person", "Concept", "Decision", "Alien"]) {
      await assert.rejects(s.execute({ ...project("bad"), entity_type } as any), /Unknown entity type/);
    }
    await assert.rejects(s.execute({ action: "neighbors", id: "project", edge_type: "CONTAINS" } as any), /Unknown edge type/);
    await assert.rejects(s.execute({ action: "upsert_edge", from: "live", to: "module", edge_type: "DEPENDS_ON_STATE" } as any), /Unknown edge type/);
    await assert.rejects(s.execute({ action: "search", kind: "other" } as any), /Unknown repo kind/);
    await assert.rejects(s.execute({ action: "search", limit: 101 }), /limit/);
    await assert.rejects(s.execute({ action: "upsert_entity" }), /id must/);
    await assert.rejects(s.execute({ ...project("bad"), name: " " }), /name must/);
    await assert.rejects(s.execute({ ...repo("bad"), localPath: "x".repeat(4097) }), /localPath/);
    assert.equal((await s.execute({ action: "get", id: "project" }) as any).entity_type, "Project");
    assert.equal((await s.execute({ action: "neighbors", id: "live" }) as any).edges.length, 0);
  });
});

test("generic repos can be grouped and searched, but cannot participate in CALLS", async () => {
  await fixture(async (s) => {
    await s.execute(project("project"));
    const result = await s.execute({ ...repo("docs", "generic"), localPath: "/work/docs", gitlabUrl: "https://gitlab.example.com/team/docs" }) as any;
    assert.equal(result.kind, "generic");
    await s.execute(repo("module", "terraform-module"));
    await s.execute(repo("live", "terragrunt"));
    await s.execute({ action: "upsert_edge", from: "project", to: "docs", edge_type: "HAS_REPO" });
    assert.equal((await s.execute({ action: "search", kind: "generic" }) as any).entities[0].id, "docs");
    for (const [from, to] of [["docs", "module"], ["live", "docs"]]) {
      await assert.rejects(s.execute({ action: "upsert_edge", from, to, edge_type: "CALLS" }), /requires terragrunt -> terraform-module/);
    }
  });
});

test("values cannot inject Cypher; concurrent operations serialize and cancellation is safe", async () => {
  await fixture(async (s) => {
    const id = "x' }) DELETE n; //";
    await Promise.all(Array.from({ length: 10 }, () => s.execute({ ...repo(id), localPath: id, gitlabUrl: id })));
    assert.equal((await s.execute({ action: "search" }) as any).entities.length, 1);
    assert.equal((await s.execute({ action: "get", id }) as any).localPath, id);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(s.execute(project("cancelled"), controller.signal), /abort/i);
    await assert.rejects(s.execute({ action: "get", id: "cancelled" }), /not found/);
    await s.close();
    await s.close();
    await assert.rejects(s.execute({ action: "schema" }), /closed/);
  });
});

test("environments support stage, many-to-many TARGETS, validation, and persistence", async () => {
  await fixture(async (s, path) => {
    await s.execute(repo("live"));
    await s.execute(repo("gitops", "generic"));
    for (const [id, name, stage] of [["environment:prod", "Production", "production"], ["environment:sqa", "SQA", "nonproduction"]] as const) {
      await s.execute({ action: "upsert_entity", entity_type: "Environment", id, name, stage, source: "confirmed environment catalog" });
    }
    await s.execute({ action: "upsert_entity", entity_type: "Environment", id: "unknown", name: "prod-looking-name" });
    assert.equal((await s.execute({ action: "get", id: "unknown" }) as any).stage, null);
    for (const from of ["live", "gitops"]) {
      for (const to of ["environment:prod", "environment:sqa"]) {
        const edge = { action: "upsert_edge", from, to, edge_type: "TARGETS", source: "deployment configuration" } as const;
        await s.execute(edge);
        await s.execute(edge);
      }
    }
    const targets = await s.execute({ action: "neighbors", id: "live", direction: "out", edge_type: "TARGETS" }) as any;
    assert.equal(targets.edges.length, 2);
    assert.deepEqual(targets.edges.map((e: any) => e.neighbor_stage).sort(), ["nonproduction", "production"]);
    const consumers = await s.execute({ action: "neighbors", id: "environment:prod", direction: "in", edge_type: "TARGETS" }) as any;
    assert.deepEqual(consumers.edges.map((e: any) => e.neighbor_id), ["gitops", "live"]);
    assert.equal((await s.execute({ action: "search", entity_type: "Environment", stage: "production" }) as any).entities[0].id, "environment:prod");
    assert.equal((await s.execute({ action: "search", stage: "nonproduction", query: "SQA" }) as any).entities.length, 1);
    await s.execute({ action: "upsert_entity", entity_type: "Environment", id: "environment:prod", name: "Prod renamed" });
    assert.equal((await s.execute({ action: "get", id: "environment:prod" }) as any).stage, "production");
    await s.execute({ action: "upsert_entity", entity_type: "Environment", id: "unknown", name: "Confirmed test", stage: "nonproduction" });
    await assert.rejects(s.execute({ action: "upsert_entity", entity_type: "Environment", id: "invalid", name: "Invalid", stage: "prod" } as any), /Unknown environment stage/);
    await assert.rejects(s.execute({ ...repo("invalid"), stage: "production" }), /Environment-only/);
    await assert.rejects(s.execute({ action: "upsert_entity", entity_type: "Environment", id: "invalid", name: "Invalid", kind: "generic" }), /Repo-only/);
    await assert.rejects(s.execute({ action: "search", stage: "prod" } as any), /Unknown environment stage/);
    await assert.rejects(s.execute({ action: "upsert_edge", from: "environment:prod", to: "live", edge_type: "TARGETS" }), /does not allow/);
    await assert.rejects(s.execute({ action: "upsert_edge", from: "live", to: "gitops", edge_type: "TARGETS" }), /does not allow/);
    await assert.rejects(s.execute({ ...project("environment:prod") }), /cannot change/);
    await s.close();
    const reopened = new GraphStore(path);
    try {
      assert.equal((await reopened.execute({ action: "get", id: "environment:prod" }) as any).stage, "production");
      assert.equal((await reopened.execute({ action: "neighbors", id: "environment:prod", direction: "in", edge_type: "TARGETS" }) as any).edges.length, 2);
      assert.deepEqual(await reopened.execute({ action: "delete_edge", from: "gitops", to: "environment:prod", edge_type: "TARGETS" }), { deleted: 1 });
      await reopened.execute({ action: "delete_entity", id: "environment:prod" });
      assert.equal((await reopened.execute({ action: "neighbors", id: "live", direction: "out", edge_type: "TARGETS" }) as any).edges.length, 1);
    } finally { await reopened.close(); }
  });
});

test("v3 databases migrate additively without losing repositories or module calls", async () => {
  await fixture(async (s, path) => {
    const db = new lbug.Database(path, 256 * 1024 * 1024);
    const conn = new lbug.Connection(db);
    try {
      const queries = [
        "CREATE NODE TABLE Project(id STRING, name STRING, description STRING, source STRING, kind STRING, localPath STRING, gitlabUrl STRING, created_at STRING, updated_at STRING, PRIMARY KEY(id))",
        "CREATE NODE TABLE Repo(id STRING, name STRING, description STRING, source STRING, kind STRING, localPath STRING, gitlabUrl STRING, created_at STRING, updated_at STRING, PRIMARY KEY(id))",
        "CREATE REL TABLE GROUP HAS_REPO(FROM Project TO Repo, description STRING, source STRING, created_at STRING, updated_at STRING)",
        "CREATE REL TABLE GROUP CALLS(FROM Repo TO Repo, description STRING, source STRING, created_at STRING, updated_at STRING)",
        "CREATE (:Project {id: 'p', name: 'Project', created_at: 'original'})",
        "CREATE (:Repo {id: 'live', name: 'Live', kind: 'terragrunt', localPath: '/work/live', created_at: 'original'})",
        "CREATE (:Repo {id: 'module', name: 'Module', kind: 'terraform-module'})",
        "MATCH (p:Project {id: 'p'}), (r:Repo {id: 'live'}) CREATE (p)-[:HAS_REPO {source: 'catalog'}]->(r)",
        "MATCH (a:Repo {id: 'live'}), (b:Repo {id: 'module'}) CREATE (a)-[:CALLS {source: 'terragrunt.hcl'}]->(b)",
      ];
      for (const query of queries) (await conn.query(query) as QueryResult).close();
    } finally { await conn.close(); await db.close(); }
    const live = await s.execute({ action: "get", id: "live" }) as any;
    assert.equal(live.localPath, "/work/live");
    assert.equal(live.created_at, "original");
    assert.equal(live.stage, null);
    assert.equal((await s.execute({ action: "get", id: "p" }) as any).created_at, "original");
    assert.equal((await s.execute({ action: "neighbors", id: "p", edge_type: "HAS_REPO" }) as any).edges[0].source, "catalog");
    assert.equal((await s.execute({ action: "neighbors", id: "live", direction: "out", edge_type: "CALLS" }) as any).edges[0].source, "terragrunt.hcl");
    await s.execute({ action: "upsert_entity", id: "environment:prod", entity_type: "Environment", name: "Production", stage: "production" });
    await s.execute({ action: "upsert_edge", from: "live", to: "environment:prod", edge_type: "TARGETS" });
    await s.close();
    const reopened = new GraphStore(path);
    try {
      assert.equal((await reopened.execute({ action: "neighbors", id: "live", direction: "out" }) as any).edges.length, 2);
      assert.equal((await reopened.execute({ action: "get", id: "live" }) as any).created_at, "original");
    } finally { await reopened.close(); }
  });
});

test("bulk inventory can persist hundreds of repositories and module calls", async () => {
  await fixture(async (s, path) => {
    for (let i = 0; i < 234; i++) {
      await s.execute({ ...repo(`repo:${i}`, i < 21 ? "terragrunt" : i < 164 ? "terraform-module" : "generic"),
        localPath: `/work/repositories/repository-${i}`, gitlabUrl: `https://gitlab.example.com/team/repository-${i}` });
    }
    for (let i = 0; i < 473; i++) {
      await s.execute({ action: "upsert_edge", from: `repo:${i % 21}`, to: `repo:${21 + Math.floor(i / 21)}`, edge_type: "CALLS", source: `/work/config-${i}/terragrunt.hcl:1` });
    }
    await s.close();
    const reopened = new GraphStore(path);
    try {
      assert.equal((await reopened.execute({ action: "get", id: "repo:233" }) as any).kind, "generic");
      assert.equal((await reopened.execute({ action: "neighbors", id: "repo:0", direction: "out", limit: 100 }) as any).edges.length, 23);
    } finally { await reopened.close(); }
  });
});

test("old ontologies are rejected without deleting or modifying their data", async () => {
  await fixture(async (s, path) => {
    const db = new lbug.Database(path, 64 * 1024 * 1024);
    const conn = new lbug.Connection(db);
    try {
      (await conn.query("CREATE NODE TABLE File(id STRING, PRIMARY KEY(id))") as QueryResult).close();
      (await conn.query("CREATE (:File {id: 'keep-me'})") as QueryResult).close();
    } finally { await conn.close(); await db.close(); }
    await assert.rejects(s.execute({ action: "search" }), /Incompatible knowledge graph schema/);
    await s.close();
    const checkDb = new lbug.Database(path, 64 * 1024 * 1024);
    const checkConn = new lbug.Connection(checkDb);
    try {
      const result = await checkConn.query("MATCH (n:File) RETURN n.id AS id") as QueryResult;
      assert.deepEqual(await result.getAll(), [{ id: "keep-me" }]);
      result.close();
    } finally { await checkConn.close(); await checkDb.close(); }
  });
});
