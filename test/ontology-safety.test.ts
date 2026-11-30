import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { stringify } from "yaml";
import lbug, {type QueryResult} from "@ladybugdb/core";
import { GraphStore } from "../src/store.js";
import { ONTOLOGY } from "../src/ontology.js";
import { assertCompatible, validateOntology } from "../src/config.js";
import { collectInventory } from "../src/refresh/inventory.js";
const replacement = () => validateOntology({version: 1, entities: {Animal: {description: "Animal", attributes: {species: {type: "string", enum: ["cat", "dog"], immutable: true, required: true}}}}, relationships: {FRIEND: {description: "Friend", from: {entity_type: "Animal"}, to: {entity_type: "Animal"}, attributes: {strength: {type: "number"}}}}, shared_attributes: {description: {type: "string"}, source: {type: "string"}, verified: {type: "boolean"}}});
test("replacement ontology without any default labels works and generates the Pi tool schema", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-replacement-")); const path = join(dir, "graph.lbug");
  let graph = new GraphStore(path, replacement());
  try {
    await graph.execute({action: "upsert_entity", id: "a", entity_type: "Animal", name: "Cat", attributes: {species: "cat", verified: true}});
    await graph.execute({action: "upsert_entity", id: "b", entity_type: "Animal", name: "Dog", attributes: {species: "dog"}});
    await graph.execute({action: "upsert_edge", from: "a", to: "b", edge_type: "FRIEND", attributes: {strength: 2, verified: true}});
    assert.equal((await graph.execute({action: "neighbors", id: "a"}) as any).edges[0].neighbor_species, "dog");
    assert.equal((await graph.snapshot()).edges[0].strength, 2);
    await graph.close(); graph = new GraphStore(path, replacement()); assert.equal((await graph.snapshot()).totalNodes, 2);
    await assert.rejects(collectInventory({repoRoots: [], kubeconfigDirectories: [], contextEnvironments: {}, azureSubscriptions: false}, await graph.snapshot(), "/none"), /Incompatible ontology/);
    const configPath = join(dir, "ontology.yaml"); await writeFile(configPath, stringify(replacement()));
    const bootstrap = fileURLToPath(new URL("../src/service-bootstrap.mjs", import.meta.url));
    const index = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const script = `import {createJiti} from ${JSON.stringify(fileURLToPath(new URL("../node_modules/jiti/lib/jiti.mjs", import.meta.url)))};
      const {default: extension} = await createJiti(${JSON.stringify(bootstrap)}).import(${JSON.stringify(index)});
      extension({registerTool: t => { if (t.name === "knowledge_graph") console.log(JSON.stringify(t.parameters)); }, registerCommand() {}, on() {}});`;
    const {stdout} = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], {env: {...process.env, PI_KNOWLEDGE_GRAPH_ONTOLOGY: configPath}, timeout: 10000});
    const schema = JSON.parse(stdout); assert.deepEqual(schema.properties.entity_type.enum, ["Animal"]); assert.deepEqual(schema.properties.edge_type.enum, ["FRIEND"]);
    assert.deepEqual(schema.properties.attributes.properties.species.enum, ["cat", "dog"]);
    assert.equal(schema.properties.attributes.properties.strength.type, "number");
    assert.equal(schema.properties.kind, undefined); assert.equal(schema.properties.filters.properties.verified.type, "boolean");
  } finally { await graph.close(); await rm(dir, {recursive: true, force: true}); }
});
test("incompatible physical endpoint tables are rejected before DDL, preserving facts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-physical-schema-")); const path = join(dir, "graph.lbug");
  const db = new lbug.Database(path, 64 * 1024 * 1024); const conn = new lbug.Connection(db);
  try {
    for (const type of ["Project", "Repo"]) (await conn.query(`CREATE NODE TABLE ${type}(id STRING, name STRING, description STRING, source STRING, kind STRING, localPath STRING, gitlabUrl STRING, created_at STRING, updated_at STRING, PRIMARY KEY(id))`) as QueryResult).close();
    (await conn.query("CREATE REL TABLE GROUP HAS_REPO(FROM Repo TO Project, description STRING, source STRING, created_at STRING, updated_at STRING)") as QueryResult).close();
    (await conn.query("CREATE (:Project {id: 'keep', name: 'Original'})") as QueryResult).close();
  } finally { await conn.close(); await db.close(); }
  const graph = new GraphStore(path);
  try { await assert.rejects(graph.snapshot(), /Incompatible knowledge graph schema: endpoints/); await assert.rejects(stat(`${path}.ontology.json`), {code: "ENOENT"}); }
  finally { await graph.close(); }
  const check = new lbug.Database(path, 64 * 1024 * 1024); const c = new lbug.Connection(check);
  try {
    const r = await c.query("MATCH (n:Project) RETURN n.name AS name") as QueryResult; assert.deepEqual(await r.getAll(), [{name: "Original"}]); r.close();
    const cols = await c.query("CALL table_info('Repo') RETURN name") as QueryResult; assert.ok(!(await cols.getAll()).some(x => x.name === "stage")); cols.close();
  } finally { await c.close(); await check.close(); await rm(dir, {recursive: true, force: true}); }
});
test("compatibility rejects deletion, enum/bounds changes, endpoint changes and required additions", () => {
  for (const mutate of [
    (c: any) => delete c.entities.Project,
    (c: any) => delete c.entities.Repo.attributes.kind,
    (c: any) => c.entities.Repo.attributes.kind.enum.push("new"),
    (c: any) => c.entities.Repo.attributes.localPath.maxLength = 5000,
    (c: any) => c.relationships.CALLS.to.kind = "generic",
    (c: any) => c.entities.Project.attributes.foo = {type: "string", required: true},
    (c: any) => c.shared_attributes.foo = {type: "number", required: true},
  ]) { const c = structuredClone(ONTOLOGY); mutate(c); assert.throws(() => assertCompatible(ONTOLOGY, c), /Incompatible ontology/); }
});
