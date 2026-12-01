import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DIMENSIONS, digest, type Embed } from "../src/embeddings.js";
import { GraphStore, type Entity } from "../src/store.js";
import { toolInputError } from "../src/tool-contract.js";
import { deferred } from "./async-helpers.js";

const input = { action: "semantic_search", query: "pay at checkout" } as const;
const upsert = (id: string, name: string) => ({ action: "upsert_entity", entity_type: "Project", id, name, source: "private source marker" } as const);
const vector = (topic: number) => Float32Array.from({ length: DIMENSIONS }, (_, i) => Number(i === topic));
const search = (graph: GraphStore, extra: Partial<typeof input> & { entity_type?: string; filters?: Record<string, string>; limit?: number } = {}) =>
  graph.execute({ ...input, ...extra }) as Promise<{ matches: { entity: Entity; score: number }[]; limit: number }>;

async function fixture(fn: (path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-semantic-"));
  try { await fn(join(dir, "graph.lbug")); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

test("semantic input is explicit and requires a query; disabled graphs do not initialize storage", async () => {
  assert.equal(toolInputError(input), undefined);
  assert.match(toolInputError({ ...input, query: "  " })!, /requires a non-blank query/);
  assert.match(toolInputError({ ...input, id: "foo" })!, /unexpected field/);
  await fixture(async path => {
    const graph = new GraphStore(path);
    try {
      await assert.rejects(search(graph), /Semantic search is disabled/);
      await assert.rejects(stat(path), { code: "ENOENT" });
    } finally { await graph.close(); }
  });
});

test("semantic ranking is filtered and cached across reopen; updates and deletes invalidate vectors", async () => {
  await fixture(async path => {
    const calls: string[][] = [];
    const embed: Embed = async texts => {
      calls.push(texts);
      return texts.map(text => vector(/pay at checkout|card settlement/i.test(text) ? 0 : 1));
    };
    let graph = new GraphStore(path, undefined, embed);
    try {
      assert.deepEqual(await search(graph), { matches: [], limit: 20 });
      assert.equal(calls.length, 0);
      await graph.execute(upsert("project:a", "Grow flowers"));
      await graph.execute(upsert("project:b", "Card settlement"));
      await graph.execute({ action: "upsert_entity", entity_type: "Repo", id: "repo:1", name: "Garden", kind: "generic" });
      assert.deepEqual(await graph.execute({ action: "search", query: input.query }), { entities: [], limit: 20 });
      const first = await search(graph, { entity_type: "Project", limit: 1 });
      assert.deepEqual(first.matches.map(hit => [hit.entity.id, hit.score]), [["project:b", 1]]);
      assert.equal(first.limit, 1);
      assert.deepEqual(calls.map(batch => batch.length), [1, 2]);
      assert.ok(calls.flat().every(text => !text.includes("private source marker")));
      assert.equal((await readdir(`${path}.embeddings`)).length, 2);

      await graph.close();
      graph = new GraphStore(path, undefined, embed);
      calls.length = 0;
      assert.equal((await search(graph, { filters: { source: "private source marker" } })).matches.length, 2);
      assert.deepEqual(calls, [[input.query]]);
      await graph.execute(upsert("project:b", "Garden planning"));
      const vectorPath = join(`${path}.embeddings`, digest("project:b"));
      await assert.rejects(stat(vectorPath), { code: "ENOENT" });
      const updated = await search(graph, { entity_type: "Project" });
      assert.deepEqual(updated.matches.map(hit => [hit.entity.id, hit.score]), [["project:a", 0], ["project:b", 0]]);
      await graph.execute({ action: "delete_entity", id: "project:b" });
      await assert.rejects(stat(vectorPath), { code: "ENOENT" });
      assert.deepEqual((await search(graph, { entity_type: "Project" })).matches.map(hit => hit.entity.id), ["project:a"]);
    } finally { await graph.close(); }
  });
});

test("inference does not block graph writes or republish a vector for a concurrently deleted entity", async () => {
  await fixture(async path => {
    const embedding = deferred<void>();
    const resume = deferred<void>();
    const embed: Embed = async texts => {
      embedding.resolve();
      await resume.promise;
      return texts.map(() => vector(0));
    };
    const graph = new GraphStore(path, undefined, embed);
    try {
      await graph.execute(upsert("project:a", "Card settlement"));
      const pending = search(graph);
      try {
        await embedding.promise;
        await assert.rejects(search(graph), /Another semantic search/);
        await graph.execute({ action: "delete_entity", id: "project:a" });
      } finally { resume.resolve(); await pending; }
      await assert.rejects(stat(`${path}.embeddings`), { code: "ENOENT" });
      assert.deepEqual(await search(graph), { matches: [], limit: 20 });
    } finally { await graph.close(); }
  });
});
