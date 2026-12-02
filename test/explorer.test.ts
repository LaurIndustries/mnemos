import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { get } from "node:http";
import { loadLadybug, type QueryResult } from "../src/ladybug.js";
import { startExplorer } from "../src/explorer.js";
import { GraphStore, type GraphSnapshot } from "../src/store.js";

const lbug = loadLadybug();

test("explorer serves local assets and bounded graph data, without mutation or cross-origin access", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-explorer-"));
  const graph = new GraphStore(join(dir, "graph.lbug"));
  let explorer: Awaited<ReturnType<typeof startExplorer>> | undefined;
  try {
    await graph.execute({ action: "upsert_entity", id: "live", entity_type: "Repo", kind: "terragrunt", name: "Live <script>alert(1)</script>", source: "catalog" });
    await graph.execute({ action: "upsert_entity", id: "prod", entity_type: "Environment", name: "Production", stage: "production" });
    await graph.execute({ action: "upsert_edge", from: "live", to: "prod", edge_type: "TARGETS", source: "deployment config" });
    explorer = await startExplorer(() => graph.snapshot());
    assert.match(explorer.url, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/);
    const index = await fetch(explorer.url);
    assert.equal(index.status, 200);
    assert.match(index.headers.get("content-security-policy")!, /connect-src 'self'/);
    assert.equal(index.headers.get("referrer-policy"), "no-referrer");
    assert.equal(index.headers.get("access-control-allow-origin"), null);
    const html = await index.text();
    assert.match(html, /sigma\.js/);
    assert.match(html, /<title>Mnemos · Knowledge Graph<\/title>/);
    for (const [file, type] of [["mnemos-logo.svg", "image/svg+xml"], ["mnemos-icon.svg", "image/svg+xml"], ["mnemos-icon-32.png", "image/png"]]) {
      const icon: Response = await fetch(new URL(file!, explorer.url));
      assert.equal(icon.status, 200);
      assert.equal(icon.headers.get("content-type"), type);
      assert.ok((await icon.arrayBuffer()).byteLength > 100);
    }
    assert.doesNotMatch(html, /<script>alert/);
    for (const asset of ["app.js", "style.css", "sigma.js", "graphology.js", "graph-view.js"]) {
      const assetResponse: Response = await fetch(new URL(asset, explorer.url));
      assert.equal(assetResponse.status, 200);
      assert.ok((await assetResponse.text()).length > 100);
    }
    const response = await fetch(new URL("api/graph", explorer.url));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const data = await response.json() as any;
    assert.equal(data.totalNodes, 2);
    assert.equal(data.totalEdges, 1);
    assert.equal(data.truncated, false);
    assert.equal(data.nodes.find((n: any) => n.id === "live").name, "Live <script>alert(1)</script>");
    assert.equal(data.edges[0].from, "live");
    assert.equal(data.edges[0].to, "prod");
    assert.equal(data.edges[0].edge_type, "TARGETS");
    assert.equal(data.edges[0].source, "deployment config");
    const api = new URL("api/graph", explorer.url);
    assert.equal((await fetch(api, { method: "POST" })).status, 405);
    assert.equal((await fetch(api, { headers: { Origin: "https://evil.example.com" } })).status, 403);
    // fetch rewrites Host; use a raw HTTP client to exercise DNS-rebinding protection.
    const badHostStatus = await new Promise<number | undefined>((resolve, reject) => {
      get(api, { headers: { Host: "attacker.example.com" } }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject);
    });
    assert.equal(badHostStatus, 403);
    assert.equal((await fetch(new URL("/api/graph", explorer.url))).status, 404);
    assert.equal((await fetch(new URL("../api/graph", explorer.url))).status, 404);
    assert.equal((await fetch(new URL("secrets.txt", explorer.url))).status, 404);
    assert.equal((await fetch(api, { headers: { Origin: new URL(explorer.url).origin } })).status, 200);
    // Refresh reads current data through the same queue, not a stale startup copy.
    await graph.execute({ action: "upsert_entity", id: "dev", entity_type: "Environment", name: "Development" });
    assert.equal(((await (await fetch(api)).json()) as any).totalNodes, 3);
    const url = explorer.url;
    await explorer.close();
    await explorer.close();
    await assert.rejects(fetch(url));
  } finally { await explorer?.close(); await graph.close(); await rm(dir, { recursive: true, force: true }); }
});

test("explorer reports database errors without breaking the server", async () => {
  const explorer = await startExplorer(async () => { throw new Error("Database is locked"); });
  try {
    const response = await fetch(new URL("api/graph", explorer.url));
    assert.equal(response.status, 500);
    assert.equal(await response.text(), "Database is locked");
    assert.equal((await fetch(explorer.url)).status, 200);
  } finally { await explorer.close(); }
});

test("large snapshots disclose truncation and respect the entity cap", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-limit-"));
  const path = join(dir, "graph.lbug");
  const db = new lbug.Database(path, 256 * 1024 * 1024);
  const conn = new lbug.Connection(db);
  try {
    (await conn.query("CREATE NODE TABLE Repo(id STRING, name STRING, kind STRING, stage STRING, description STRING, source STRING, localPath STRING, gitlabUrl STRING, created_at STRING, updated_at STRING, PRIMARY KEY(id))") as QueryResult).close();
    (await conn.query("UNWIND range(1, 1002) AS i CREATE (:Repo {id: 'repo:' + CAST(i AS STRING), name: 'Repository', kind: 'generic'})") as QueryResult).close();
  } finally { await conn.close(); await db.close(); }
  const graph = new GraphStore(path);
  try {
    const snapshot = await graph.snapshot();
    assert.equal(snapshot.totalNodes, 1002);
    assert.equal(snapshot.nodes.length, 1000);
    assert.equal(snapshot.truncated, true);
  } finally { await graph.close(); await rm(dir, { recursive: true, force: true }); }
});

test("serialization failures return a clean 500 and the next snapshot succeeds", async () => {
  let calls = 0;
  const explorer = await startExplorer(async () => ({
    toJSON() {
      if (++calls === 1) throw new Error("Cannot serialize snapshot");
      return { totalNodes: 0, totalEdges: 0 };
    },
  }) as unknown as GraphSnapshot);
  try {
    const api = new URL("api/graph", explorer.url);
    const failed = await fetch(api);
    assert.equal(failed.status, 500);
    assert.equal(await failed.text(), "Cannot serialize snapshot");
    const succeeded = await fetch(api);
    assert.equal(succeeded.status, 200);
    assert.deepEqual(await succeeded.json(), { totalNodes: 0, totalEdges: 0 });
  } finally { await explorer.close(); }
});

test("empty graphs have a valid explorer snapshot", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-empty-"));
  const graph = new GraphStore(join(dir, "graph.lbug"));
  try {
    const snapshot = await graph.snapshot();
    assert.deepEqual(snapshot.nodes, []);
    assert.deepEqual(snapshot.edges, []);
    assert.equal(snapshot.totalNodes, 0);
    assert.equal(snapshot.totalEdges, 0);
    assert.equal(snapshot.truncated, false);
    await graph.close();
    await assert.rejects(graph.snapshot(), /closed/);
  } finally { await graph.close(); await rm(dir, { recursive: true, force: true }); }
});
