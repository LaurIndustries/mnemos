import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { ONTOLOGY, formatSchema, renderedSchema } from "../src/ontology.js";
import { loadOntology, validateOntology, assertCompatible } from "../src/config.js";
import { GraphStore } from "../src/store.js";
import { SharedGraphStore } from "../src/shared-store.js";
import { startTestService, stopService } from "./service-helpers.js";
import { startOwner } from "../src/service-control.js";
process.env.MNEMOS_PORT = "0";
const custom = () => {
  const config = structuredClone(ONTOLOGY);
  config.entities.Service = {description: "A service", attributes: {tier: {type: "string", enum: ["api", "worker"], required: true, immutable: true}, owner: {type: "string"}, replicas: {type: "number"}, enabled: {type: "boolean", immutable: true}}};
  config.relationships.SERVES = {description: "Serves", from: {entity_type: "Service", tier: "api", enabled: true}, to: {entity_type: "Environment"}, attributes: {weight: {type: "number", required: true}, verified: {type: "boolean"}}};
  return validateOntology(config);
};
test("custom YAML types, scalar attributes, enums, filters, edges, and persistence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-ontology-")); const path = join(dir, "graph.lbug");
  let graph = new GraphStore(path, custom());
  try {
    const cfg = join(dir, "ontology.yaml"); await writeFile(cfg, stringify(custom()));
    assert.deepEqual(loadOntology(cfg), custom());
    assert.match(formatSchema(custom()), /Service \(tier=api\) \(enabled=true\) --SERVES--> Environment/);
    assert.match(formatSchema(custom()), /\*\*weight\*\*.*required on creation/);
    const input = {action: "upsert_entity", id: "api", entity_type: "Service", name: "API", attributes: {tier: "api", owner: "Platform", replicas: 3, enabled: true}} as const;
    await graph.execute(input);
    await graph.execute({action: "upsert_entity", id: "env", entity_type: "Environment", name: "Test"});
    await graph.execute({action: "upsert_entity", id: "worker", entity_type: "Service", name: "Worker", attributes: {tier: "worker"}});
    const edge = {action: "upsert_edge", from: "api", to: "env", edge_type: "SERVES", attributes: {weight: 0.5, verified: true}} as const;
    await graph.execute(edge);
    const snapshot = await graph.snapshot(); assert.equal((snapshot.edges[0] as any).weight, 0.5);
    await graph.execute({...edge, attributes: {weight: 0.75}});
    const updatedEdge = (await graph.snapshot()).edges[0]!;
    assert.equal(updatedEdge.weight, 0.75); assert.equal(updatedEdge.verified, true);
    assert.equal((await graph.execute({action: "search", query: "PLATFORM", filters: {enabled: true, replicas: 3}}) as any).entities.length, 1);
    await assert.rejects(graph.execute({...input, attributes: {tier: "worker"}}), /cannot change/);
    await assert.rejects(graph.execute({...input, attributes: {tier: "alien"}}), /tier/);
    await assert.rejects(graph.execute({...input, attributes: {unknown: "x"}}), /not allowed/);
    await assert.rejects(graph.execute({...edge, from: "worker"}), /requires/);
    const result = await graph.execute({...input, attributes: {owner: ""}}) as {replicas: number};
    assert.equal(result.replicas, 3);
    await graph.close(); graph = new GraphStore(path, loadOntology(cfg));
    assert.equal((await graph.execute({action: "get", id: "api"}) as any).owner, "");
    assert.equal((await graph.snapshot()).totalEdges, 1);
    await graph.close();
    const shared = new SharedGraphStore(path, cfg);
    await startTestService(path, cfg);
    try {
      assert.equal((await shared.execute({action: "get", id: "api"}) as any).replicas, 3);
      const mismatch = new SharedGraphStore(path);
      try { await assert.rejects(mismatch.snapshot(), /ontology differs/); } finally { await mismatch.close(); }
      const snap = await shared.snapshot(); assert.ok(snap.schema.entities.Service);
      const next = custom(); next.entities.Service.attributes.notes = {type: "string"}; await writeFile(cfg, stringify(next));
      const changed = new SharedGraphStore(path, cfg);
      try { await assert.rejects(changed.snapshot(), /ontology differs/); } finally { await changed.close(); }
    } finally { await shared.close(); await stopService(path); }
    const next = custom(); next.entities.Service.attributes.notes = {type: "string"};
    graph = new GraphStore(path, next); assert.equal((await graph.execute({action: "get", id: "api"}) as any).replicas, 3); await graph.close();
    const incompatible = custom(); incompatible.entities.Service.attributes.tier.enum = ["api", "changed"];
    graph = new GraphStore(path, incompatible); await assert.rejects(graph.snapshot(), /Incompatible ontology/);
    assert.ok(JSON.parse(await readFile(`${path}.ontology.json`, "utf8")).entities.Service.attributes.notes);
  } finally { await graph.close(); await stopService(path); await rm(dir, {recursive: true, force: true}); }
});
test("a stale client cannot start an owner or open storage with changed YAML", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-stale-ontology-"));
  const path = join(dir, "graph.lbug"), cfg = join(dir, "ontology.yaml");
  await writeFile(cfg, stringify(custom()));
  const client = new SharedGraphStore(path, cfg);
  try {
    const next = custom();
    next.entities.Service.attributes.notes = { type: "string" };
    await writeFile(cfg, stringify(next));
    await assert.rejects(startOwner(path, new AbortController().signal, { ontologyPath: cfg, ontology: client.ontology }), /ontology changed since the client loaded it/);
    for (const file of [path, path + ".service.json", path + ".ontology.json"]) {
      await assert.rejects(stat(file), { code: "ENOENT" });
    }
  } finally {
    await client.close();
    await stopService(path);
    await rm(dir, { recursive: true, force: true });
  }
});

test("ontology omits prose rules and adopts older manifests without changing facts", async () => {
  assert.equal("rules" in ONTOLOGY, false);
  assert.equal("rules" in renderedSchema(ONTOLOGY), false);
  assert.doesNotMatch(formatSchema(), /## Rules/);
  assert.throws(() => validateOntology({...structuredClone(ONTOLOGY), rules: []}), /unknown configuration key/);
  const dir = await mkdtemp(join(tmpdir(), "kg-old-rules-"));
  const path = join(dir, "graph.lbug");
  let graph = new GraphStore(path);
  try {
    await graph.execute({action: "upsert_entity", id: "project:test", entity_type: "Project", name: "Test"});
    await graph.close();
    await writeFile(`${path}.ontology.json`, JSON.stringify({...ONTOLOGY, rules: ["Historical prose"]}));
    graph = new GraphStore(path);
    assert.equal((await graph.execute({action: "get", id: "project:test"}) as any).name, "Test");
    assert.equal("rules" in JSON.parse(await readFile(`${path}.ontology.json`, "utf8")), false);
  } finally { await graph.close(); await rm(dir, {recursive: true, force: true}); }
});
test("reject invalid config, unsafe identifiers, ambiguous columns, and incompatible changes", async () => {
  for (const mutate of [
    (c: any) => c.entities["A`) DELETE n"] = c.entities.Project,
    (c: any) => c.entities.project = c.entities.Project,
    (c: any) => c.entities.Project.attributes.action = {type: "string"},
    (c: any) => c.entities.Project.attributes.kind = {type: "number"},
    (c: any) => c.entities.Project.attributes.x = {type: "string", enum: ["x", "x"]},
    (c: any) => c.relationships.HAS_REPO.to.entity_type = "Missing",
    (c: any) => c.relationships.HAS_REPO.from.name = "X",
    (c: any) => c.entities.Project.extra = true,
  ]) { const c = custom(); mutate(c); assert.throws(() => validateOntology(c), /Invalid ontology/); }
  const next = custom(); next.entities.Repo.attributes.kind.immutable = false;
  assert.throws(() => assertCompatible(custom(), next), /Incompatible ontology/);
  const dir = await mkdtemp(join(tmpdir(), "kg-yaml-invalid-"));
  try { const path = join(dir, "ontology.yaml");
    for (const source of ["version: 5\nversion: 6", "x: &x [1]\ny: *x", "!!js/function 'evil'"]) { await writeFile(path, source); assert.throws(() => loadOntology(path)); }
  } finally { await rm(dir, {recursive: true, force: true}); }
});
