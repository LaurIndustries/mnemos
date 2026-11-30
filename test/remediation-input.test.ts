import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stringify } from "yaml";
import { parseOntology, validateOntology } from "../src/config.js";
import { ONTOLOGY } from "../src/ontology.js";
import { GraphStore } from "../src/store.js";

const project = (id: string, name = id) => ({ action: "upsert_entity", entity_type: "Project", id, name } as const);

async function withGraph(run: (graph: GraphStore) => Promise<void>, config = ONTOLOGY) {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-input-"));
  const graph = new GraphStore(join(dir, "graph.lbug"), config);
  try { await run(graph); }
  finally { await graph.close(); await rm(dir, { recursive: true, force: true }); }
}

test("malformed Unicode cannot alias replacement-character IDs; astral strings round-trip", async () => {
  const config = structuredClone(ONTOLOGY);
  config.entities.Project.attributes.marker = { type: "string", enum: ["\uD800"] };
  assert.throws(() => validateOntology(config), /invalid enum marker/);
  config.entities.Project.attributes.marker.enum = ["🚀"];
  await withGraph(async graph => {
    await graph.execute(project("\uFFFD", "Original"));
    for (const malformed of ["\uD800", "\uDC00"]) {
      await assert.rejects(graph.execute(project(malformed, "Wrong record")), /id must be/);
      await assert.rejects(graph.execute({ ...project("\uFFFD", "Wrong record"), attributes: { description: malformed } }), /Invalid description/);
      await assert.rejects(graph.execute({ action: "search", query: malformed }), /query must be/);
    }
    assert.equal((await graph.execute({ action: "get", id: "\uFFFD" }) as any).name, "Original");
    await graph.execute({ ...project("🚀", "Astral 🚀"), attributes: { marker: "🚀", description: "🌌" } });
    const stored = (await graph.snapshot()).nodes.find(node => node.id === "🚀");
    assert.deepEqual([stored?.name, stored?.marker, stored?.description], ["Astral 🚀", "🚀", "🌌"]);
  }, config);
});

test("legacy columns reject folded aliases and preserve canonical localPath", async () => {
  const config = structuredClone(ONTOLOGY);
  delete config.entities.Repo.attributes.localPath;
  config.entities.Repo.attributes.LocalPath = { type: "string" };
  assert.throws(() => parseOntology(stringify(config)), /conflicting column LocalPath; use localPath/);
  await withGraph(async graph => {
    const stored = await graph.execute({ action: "upsert_entity", entity_type: "Repo", id: "repo", name: "Repo", kind: "generic", localPath: "/repo" });
    assert.equal((stored as any).localPath, "/repo");
  });
});

test("inherited constructor does not satisfy required entity or relationship attributes", async () => {
  const config = structuredClone(ONTOLOGY);
  const required = { type: "string", required: true } as const;
  config.entities.Project.attributes["constructor"] = required;
  config.relationships.HAS_REPO.attributes["constructor"] = required;
  await withGraph(async graph => {
    await assert.rejects(graph.execute(project("missing")), /constructor required on creation/);
    assert.equal((await graph.snapshot()).totalNodes, 0);
    await graph.execute({ ...project("present"), attributes: { constructor: "supplied" } });
    await graph.execute({ action: "upsert_entity", entity_type: "Repo", id: "repo", name: "Repo", kind: "generic" });
    const edge = { action: "upsert_edge", edge_type: "HAS_REPO", from: "present", to: "repo" } as const;
    await assert.rejects(graph.execute(edge), /constructor required on creation/);
    assert.equal((await graph.snapshot()).totalEdges, 0);
    await graph.execute({ ...edge, attributes: { constructor: "supplied" } });
    assert.equal((await graph.snapshot()).totalEdges, 1);
  }, config);
});

test("exact filters ignore per-type write requirements in either YAML declaration order", async () => {
  const config = structuredClone(ONTOLOGY);
  config.entities.Project.attributes.marker = { type: "string" };
  config.entities.Repo.attributes.marker = { type: "string", required: true };
  for (const entries of [Object.entries(config.entities), Object.entries(config.entities).reverse()]) {
    const reordered = parseOntology(stringify({ ...config, entities: Object.fromEntries(entries) }));
    await withGraph(async graph => {
      await graph.execute(project("blank"));
      await assert.rejects(graph.execute({ action: "upsert_entity", entity_type: "Repo", id: "required", name: "Repo", kind: "generic", attributes: { marker: "" } }), /Invalid marker/);
      const found = await graph.execute({ action: "search", filters: { marker: "" } }) as { entities: { id: string }[] };
      assert.deepEqual(found.entities.map(node => node.id), ["blank"]);
    }, reordered);
  }
});
