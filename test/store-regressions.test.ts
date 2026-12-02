import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { loadLadybug, type QueryResult } from "../src/ladybug.js";
import { GraphStore, type GraphSnapshot } from "../src/store.js";
import { ONTOLOGY } from "../src/ontology.js";
import { SharedGraphStore } from "../src/shared-store.js";
import { startExplorer } from "../src/explorer.js";
import { startService } from "../src/service.js";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { deferred } from "./async-helpers.js";
import { startTestService, stopService } from "./service-helpers.js";

const lbug = loadLadybug();

const project = (id: string) => ({ action: "upsert_entity", id, name: id, entity_type: "Project" } as const);

test("missing manifest cannot adopt a legacy-shaped custom relationship", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-unknown-rel-"));
  const path = join(dir, "graph.lbug");
  const native = async (fn: (rows: (query: string) => Promise<Record<string, unknown>[]>) => Promise<void>) => {
    const db = new lbug.Database(path, 64 * 1024 * 1024);
    const conn = new lbug.Connection(db);
    try {
      await fn(async query => {
        const r = await conn.query(query) as QueryResult;
        try { return await r.getAll(); } finally { r.close(); }
      });
    } finally { await conn.close(); await db.close(); }
  };
  const config = structuredClone(ONTOLOGY);
  config.relationships.OWNS = { description: "Custom relationship", from: { entity_type: "Project" }, to: { entity_type: "Project" }, attributes: { rank: { type: "number", required: true, immutable: true } } };
  const graph = new GraphStore(path, config);
  try {
    await native(async rows => {
      await rows("CREATE NODE TABLE Project(id STRING, name STRING, description STRING, source STRING, created_at STRING, updated_at STRING, PRIMARY KEY(id))");
      await rows("CREATE REL TABLE GROUP OWNS(FROM Project TO Project, description STRING, source STRING, created_at STRING, updated_at STRING)");
      await rows("CREATE (a:Project {id: 'a'}), (b:Project {id: 'b'}), (a)-[:OWNS {source: 'original evidence'}]->(b)");
    });
    await assert.rejects(graph.snapshot(), /unknown table OWNS/);
    await assert.rejects(stat(`${path}.ontology.json`), { code: "ENOENT" });
    await native(async rows => {
      assert.deepEqual(await rows("MATCH (a)-[r:OWNS]->(b) RETURN a.id AS src, b.id AS dst, r.source AS evidence"), [{ src: "a", dst: "b", evidence: "original evidence" }]);
      assert.ok(!(await rows("CALL table_info('OWNS') RETURN name")).some(col => col.name === "rank"));
    });
  } finally { await graph.close(); await rm(dir, { recursive: true, force: true }); }
});

test("entity-only stores reopen and serve graph snapshots with no edges", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-entity-only-"));
  const path = join(dir, "graph.lbug"), yaml = join(dir, "ontology.yaml");
  const config = structuredClone(ONTOLOGY);
  config.relationships = {};
  const graph = new GraphStore(path, config);
  let client: SharedGraphStore | undefined;
  const oldPort = process.env.MNEMOS_PORT;
  const oldExplorer = process.env.MNEMOS_EXPLORER;
  process.env.MNEMOS_PORT = "0"; process.env.MNEMOS_EXPLORER = "1";
  try {
    await graph.execute(project("only"));
    await graph.close();
    await writeFile(yaml, stringify(config));
    client = new SharedGraphStore(path, yaml);
    await startTestService(path, yaml);
    const url = await client.url();
    for (const result of [await client.snapshot(), await (await fetch(new URL("api/graph", url))).json() as GraphSnapshot]) {
      assert.equal(result.nodes[0]?.id, "only");
      assert.equal(result.totalEdges, 0);
      assert.deepEqual(result.edges, []);
    }
    assert.deepEqual((await client.execute({ action: "neighbors", id: "only" }) as { edges: unknown[] }).edges, []);
    await assert.rejects(client.execute({ action: "neighbors", id: "missing" }), /not found/);
    await assert.rejects(client.execute({ action: "neighbors", id: "only", edge_type: "HAS_REPO" }), /does not match tool JSON schema/);
  } finally {
    if (oldPort === undefined) delete process.env.MNEMOS_PORT; else process.env.MNEMOS_PORT = oldPort;
    if (oldExplorer === undefined) delete process.env.MNEMOS_EXPLORER; else process.env.MNEMOS_EXPLORER = oldExplorer;
    await graph.close(); await client?.close(); await stopService(path); await rm(dir, { recursive: true, force: true });
  }
});

test("neighbor projection keeps authoritative metadata and separates colliding custom values", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-neighbor-"));
  const config = structuredClone(ONTOLOGY);
  config.entities.Repo.attributes.owner = { type: "string" };
  for (const key of ["from_id", "neighbor_id", "Neighbor_Owner", "noncolliding"]) config.relationships.HAS_REPO.attributes[key] = { type: "string" };
  const graph = new GraphStore(join(dir, "graph.lbug"), config);
  try {
    await graph.execute(project("project"));
    await graph.execute({ action: "upsert_entity", id: "repo", entity_type: "Repo", name: "Repo", kind: "generic", attributes: { owner: "entity owner" } });
    const attributes = { from_id: "custom source", neighbor_id: "custom neighbor", Neighbor_Owner: "custom owner", noncolliding: "flat" };
    await graph.execute({ action: "upsert_edge", from: "project", to: "repo", edge_type: "HAS_REPO", attributes });
    const { edges: [edge] } = await graph.execute({ action: "neighbors", id: "project" }) as { edges: Record<string, unknown>[] };
    assert.equal(edge!.from_id, "project");
    assert.equal(edge!.to_id, "repo");
    assert.equal(edge!.neighbor_id, "repo");
    assert.equal(edge!.neighbor_owner, "entity owner");
    assert.equal(edge!.noncolliding, "flat");
    assert.deepEqual(edge!.edge_attributes, { from_id: attributes.from_id, neighbor_id: attributes.neighbor_id, Neighbor_Owner: attributes.Neighbor_Owner });
  } finally { await graph.close(); await rm(dir, { recursive: true, force: true }); }
});

test("abort after mutation and before commit rolls back across reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-rollback-"));
  const path = join(dir, "graph.lbug");
  let graph = new GraphStore(path);
  try {
    await graph.snapshot();
    const entered = deferred<void>(), release = deferred<void>();
    const signal = new AbortController();
    const internal = graph as unknown as { dispatch: (input: ReturnType<typeof project>) => Promise<unknown> };
    const dispatch = internal.dispatch.bind(graph);
    internal.dispatch = async input => {
      const result = await dispatch(input);
      entered.resolve();
      await release.promise;
      return result;
    };
    const id = "interrupted";
    const operation = graph.execute(project(id), signal.signal);
    const rejected = assert.rejects(operation, { name: "AbortError" });
    await entered.promise;
    signal.abort(); release.resolve();
    await rejected;
    await graph.close(); graph = new GraphStore(path);
    await assert.rejects(graph.execute({ action: "get", id }), /not found/);
    await graph.execute(project("later"));
    assert.equal((await graph.snapshot()).nodes[0]?.id, "later");
  } finally { await graph.close(); await rm(dir, { recursive: true, force: true }); }
});

test("a disconnected snapshot settles before its queue barrier and runs no native queries", { timeout: 10_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-snapshot-abort-"));
  const graph = new GraphStore(join(dir, "graph.lbug"));
  const gate = deferred<void>(), queued = deferred<void>(), disconnected = deferred<void>();
  const cancelled = new AbortController();
  let explorer: Awaited<ReturnType<typeof startExplorer>> | undefined;
  try {
    await graph.execute(project("queued"));
    const internal = graph as unknown as { queue: (run: () => Promise<void>) => Promise<void>; rows: (query: string, params?: any) => Promise<unknown> };
    const barrier = internal.queue(() => gate.promise);
    const rows = internal.rows.bind(graph);
    const queries: string[] = [];
    internal.rows = (query, params) => { queries.push(query); return rows(query, params); };
    let request = 0;
    let abortedWork: Promise<void> | undefined;
    explorer = await startExplorer(signal => {
      const work = graph.snapshot(signal);
      if (++request === 1) {
        signal.addEventListener("abort", () => disconnected.resolve(), { once: true });
        abortedWork = assert.rejects(work, { name: "AbortError" });
        queued.resolve();
      }
      return work;
    });
    const api = new URL("api/graph", explorer.url);
    const cancelledFetch = assert.rejects(fetch(api, { signal: cancelled.signal }), { name: "AbortError" });
    await queued.promise;
    cancelled.abort();
    await disconnected.promise;
    await abortedWork;
    assert.deepEqual(queries, []);
    gate.resolve();
    await Promise.all([barrier, cancelledFetch]);
    assert.deepEqual(queries, []);
    const live = await fetch(api);
    assert.equal(live.status, 200);
    assert.equal((await live.json() as GraphSnapshot).nodes[0]?.id, "queued");
    assert.ok(queries.length > 0);
  } finally { gate.resolve(); await explorer?.close(); await graph.close(); await rm(dir, { recursive: true, force: true }); }
});

test("cancelled queue entries are removed immediately without reordering survivors", async () => {
  const graph = new GraphStore("unused-queue-test.lbug");
  const gate = deferred<void>(), started = deferred<void>();
  const internal = graph as unknown as {
    queue: (run: () => Promise<void>, signal?: AbortSignal) => Promise<void>;
    waiting: ReadonlySet<unknown>;
  };
  const order: number[] = [];
  const barrier = internal.queue(async () => { started.resolve(); await gate.promise; });
  await started.promise;
  const first = internal.queue(async () => { order.push(1); });
  let cancelledRuns = 0;
  try {
    for (let i = 0; i < 200; i++) {
      const controller = new AbortController();
      const job = internal.queue(async () => { cancelledRuns++; }, controller.signal);
      assert.equal(internal.waiting.size, 2);
      controller.abort();
      await assert.rejects(job, error => error === controller.signal.reason);
      assert.equal(internal.waiting.size, 1);
    }
    const second = internal.queue(async () => { order.push(2); });
    assert.deepEqual(order, []);
    gate.resolve();
    await Promise.all([barrier, first, second]);
    assert.deepEqual(order, [1, 2]);
    assert.equal(cancelledRuns, 0);
  } finally { gate.resolve(); await graph.close(); }
});

test("service recovers a snapshot admission slot while running native work stays serialized", { timeout: 12_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-snapshot-admission-"));
  const gate = deferred<void>(), started = deferred<void>(), full = deferred<void>(), reclaimed = deferred<void>();
  const runningAborted = deferred<void>();
  const original = GraphStore.prototype.snapshot;
  const controllers: AbortController[] = [];
  const calls: Promise<number | undefined>[] = [];
  let service: Awaited<ReturnType<typeof startService>> | undefined;
  let admitted = 0, queries = 0;
  const timer = new AbortController();
  const deadline = delay(8000, undefined, { signal: timer.signal }).then(() => { throw new Error("snapshot admission test deadline"); });
  const wait = <T>(work: Promise<T>) => Promise.race([work, deadline]);
  GraphStore.prototype.snapshot = function (signal) {
    if (++admitted === 1) {
      signal!.addEventListener("abort", () => runningAborted.resolve(), { once: true });
      const store = this as unknown as { rows: (...args: any[]) => Promise<unknown> };
      const rows = store.rows.bind(this);
      store.rows = async (...args) => {
        if (++queries === 1) { started.resolve(); await gate.promise; }
        return rows(...args);
      };
    }
    if (admitted === 128) full.resolve();
    if (admitted === 129) reclaimed.resolve();
    return original.call(this, signal);
  };
  try {
    service = await startService(join(dir, "graph.lbug"), 0, 0);
    const api = new URL("http://127.0.0.1:" + service.endpoint.port + "/snapshot");
    const snapshot = (controller?: AbortController) => new Promise<number | undefined>((resolve, reject) => {
      const req = request(api, { signal: controller?.signal, agent: false, headers: { Authorization: "Bearer " + service!.endpoint.token } }, res => {
        res.on("error", reject);
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject);
      req.end();
    });
    const enqueue = () => {
      const controller = new AbortController();
      controllers.push(controller);
      const call = snapshot(controller).catch(error => {
        if (error.name !== "AbortError") throw error;
        return undefined;
      });
      calls.push(call);
      return controller;
    };
    enqueue();
    await wait(started.promise);
    for (let i = 1; i < 128; i++) enqueue();
    await wait(full.promise);
    assert.equal(await wait(snapshot()), 503);
    controllers[0]!.abort();
    assert.equal(await wait(calls[0]!), undefined);
    await wait(runningAborted.promise);
    assert.equal(await wait(snapshot()), 503, "running native work still holds its slot");
    controllers[1]!.abort();
    assert.equal(await wait(calls[1]!), undefined);
    // The server may observe the socket close after the client observes its abort.
    let recovered: Promise<number | undefined> | undefined;
    for (let i = 0; i < 50 && !recovered; i++) {
      const candidate = snapshot();
      calls.push(candidate);
      if (await wait(Promise.race([reclaimed.promise.then(() => true), candidate.then(() => false)]))) recovered = candidate;
      else assert.equal(await candidate, 503);
    }
    assert.ok(recovered, "a canceled queued snapshot frees admission before the barrier releases");
    assert.equal(queries, 1, "no queued native work dispatched early");
    for (const controller of controllers) controller.abort();
    gate.resolve();
    assert.equal(await wait(recovered), 200);
  } finally {
    timer.abort();
    for (const controller of controllers) controller.abort();
    gate.resolve();
    GraphStore.prototype.snapshot = original;
    await Promise.allSettled(calls);
    await service?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
