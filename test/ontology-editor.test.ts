import assert from "node:assert/strict";
import { chmod, link, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { stringify } from "yaml";
import extension from "../src/index.js";
import { defaultOntologyPath, parseOntology } from "../src/config.js";
import { SharedGraphStore } from "../src/shared-store.js";
import { stopService } from "./service-helpers.js";
import { executeOntologyEdit, ontologyEditTool } from "../src/ontology-editor.js";

test("shared ontology editor changes only the configured YAML, without a UI", async t => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-edit-"));
  const path = join(dir, "ontology.yaml");
  const priorEnv = process.env.MNEMOS_ONTOLOGY;
  const priorDb = process.env.MNEMOS_DB;
  const base = await readFile(defaultOntologyPath, "utf8");
  const change = base.replace("A logical project that groups repositories.", "A project that groups repositories and services.");
  assert.notEqual(base, change);
  type Output = Awaited<ReturnType<typeof executeOntologyEdit>>;
  const data = (result: Output) => JSON.parse(result.content[0]!.text);
  const inspect = async () => data(await executeOntologyEdit({ action: "inspect" })) as { path: string; base_sha256: string; yaml: string };
  const apply = (digest: string, yaml = change, signal?: AbortSignal) => executeOntologyEdit({ action: "apply", base_sha256: digest, yaml }, signal);
  try {
    process.env.MNEMOS_ONTOLOGY = path;
    process.env.MNEMOS_DB = join(dir, "never-open.lbug");
    await writeFile(path, base, { mode: 0o640 });

    await t.test("Pi registers the shared schema and prompt and does not require a UI or arming", async () => {
      let editor: any;
      extension({ registerTool(tool: any) { if (tool.name === ontologyEditTool.name) editor = tool; }, registerCommand() {}, on() {} } as unknown as ExtensionAPI);
      assert.deepEqual(editor.parameters, ontologyEditTool.inputSchema);
      assert.equal(editor.description, ontologyEditTool.description);
      assert.match(editor.description, /only when the user explicitly asks to edit/);
      const snapshot = data(await editor.execute("id", { action: "inspect" }, undefined, undefined, { mode: "rpc" }));
      assert.equal(snapshot.yaml, base);
      const result = await editor.execute("id", { action: "apply", base_sha256: snapshot.base_sha256, yaml: change }, undefined, undefined, { mode: "rpc" });
      assert.equal(data(result).applied, true);
      assert.equal(await readFile(path, "utf8"), change);
      await writeFile(path, base);
    });

    await t.test("requires a user-owned config, not the default, a symlink, or a hard link", async () => {
      delete process.env.MNEMOS_ONTOLOGY;
      await assert.rejects(inspect(), /absolute path/);
      process.env.MNEMOS_ONTOLOGY = defaultOntologyPath;
      await assert.rejects(inspect(), /read-only/);
      const linked = join(dir, "linked.yaml");
      await symlink(path, linked);
      process.env.MNEMOS_ONTOLOGY = linked;
      await assert.rejects(inspect(), /not a symlink or hard link/);
      await rm(linked);
      await link(path, linked);
      process.env.MNEMOS_ONTOLOGY = path;
      await assert.rejects(inspect(), /not a symlink or hard link/);
      await rm(linked);
    });

    await t.test("rejects stale, incompatible, invalid, and aborted inputs", async () => {
      const snapshot = await inspect();
      assert.equal(snapshot.yaml, base);
      assert.equal(snapshot.path, path);
      await assert.rejects(executeOntologyEdit({ action: "apply", yaml: change }), /requires base_sha256/);
      await assert.rejects(apply("0".repeat(64)), /not based on the current ontology/);
      const incompatible = structuredClone(parseOntology(base));
      delete incompatible.entities.K8sContext;
      delete incompatible.relationships.IN_ENVIRONMENT;
      await assert.rejects(apply(snapshot.base_sha256, stringify(incompatible)), /Incompatible ontology/);
      await assert.rejects(apply(snapshot.base_sha256, "version: ["), /Invalid ontology/);
      for (const invalid of [false, 0, "", null]) {
        const candidate = structuredClone(parseOntology(base));
        (candidate.entities.Repo.attributes.kind as any).enum = invalid;
        await assert.rejects(apply(snapshot.base_sha256, stringify(candidate)), /Invalid ontology: invalid enum kind/);
      }
      for (const [section, name] of [["entities", "Project"], ["relationships", "HAS_REPO"]] as const) {
        const candidate = structuredClone(parseOntology(base));
        (candidate[section] as any)[name] = null;
        await assert.rejects(apply(snapshot.base_sha256, stringify(candidate)), new RegExp(`Invalid ontology: ${name}: expected mapping`));
      }
      const nested = structuredClone(parseOntology(base));
      await assert.rejects(apply(snapshot.base_sha256, stringify({
        ...nested, relationships: { ...nested.relationships, HAS_REPO: { ...nested.relationships.HAS_REPO, from: { entity_type: [["Project"]] } } },
      })), /unknown\/duplicate endpoint type/);
      assert.equal(await readFile(path, "utf8"), base);
      await assert.rejects(apply(snapshot.base_sha256, change, AbortSignal.abort()), /abort/i);
      assert.equal(data(await apply(snapshot.base_sha256, base)).applied, false);
      assert.equal(await readFile(path, "utf8"), base);
    });

    await t.test("concurrent edits do not overwrite each other, and writes never open storage", async () => {
      await chmod(path, 0o640);
      const snapshot = await inspect();
      const candidates = [change, base + "# Comment change\n"];
      const results = await Promise.allSettled(candidates.map(yaml => apply(snapshot.base_sha256, yaml)));
      assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
      const winner = results.findIndex(r => r.status === "fulfilled");
      assert.equal(await readFile(path, "utf8"), candidates[winner]);
      await assert.rejects(apply(snapshot.base_sha256), /not based on the current ontology/);
      if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o640);
      assert.deepEqual(await readdir(dir), ["ontology.yaml"]);
    });
  } finally {
    if (priorEnv === undefined) delete process.env.MNEMOS_ONTOLOGY;
    else process.env.MNEMOS_ONTOLOGY = priorEnv;
    if (priorDb === undefined) delete process.env.MNEMOS_DB;
    else process.env.MNEMOS_DB = priorDb;
    await rm(dir, { recursive: true, force: true });
  }
});

test("the editor uses the adjacent ontology by default and never creates storage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-default-editor-"));
  const previous = { ontology: process.env.MNEMOS_ONTOLOGY, db: process.env.MNEMOS_DB };
  try {
    delete process.env.MNEMOS_ONTOLOGY;
    process.env.MNEMOS_DB = "graph.lbug";
    const target = join(dir, "graph.lbug.ontology.yaml");
    const inspect = () => executeOntologyEdit({ action: "inspect" }, undefined, dir);
    await assert.rejects(inspect(), /Start the graph owner to create it/);
    assert.deepEqual(await readdir(dir), []);
    const yaml = await readFile(defaultOntologyPath, "utf8");
    await writeFile(target, yaml, { mode: 0o600 });
    const snapshot = JSON.parse((await inspect()).content[0]!.text);
    assert.equal(snapshot.path, target);
    const next = yaml + "\n# Edited adjacent ontology\n";
    const saved = await executeOntologyEdit({ action: "apply", base_sha256: snapshot.base_sha256, yaml: next }, undefined, dir);
    assert.equal(JSON.parse(saved.content[0]!.text).applied, true);
    assert.equal(await readFile(target, "utf8"), next);
    assert.deepEqual(await readdir(dir), ["graph.lbug.ontology.yaml"]);
  } finally {
    for (const [env, value] of [["MNEMOS_ONTOLOGY", previous.ontology], ["MNEMOS_DB", previous.db]] as const) {
      if (value === undefined) delete process.env[env]; else process.env[env] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("editor can apply keyword-like identifiers that a fresh native owner can use", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-editor-native-"));
  const path = join(dir, "ontology.yaml"), db = join(dir, "graph.lbug");
  const previous = { ontology: process.env.MNEMOS_ONTOLOGY, db: process.env.MNEMOS_DB, port: process.env.MNEMOS_PORT };
  let graph: SharedGraphStore | undefined;
  try {
    process.env.MNEMOS_ONTOLOGY = path; process.env.MNEMOS_DB = db; process.env.MNEMOS_PORT = "0";
    const base = await readFile(defaultOntologyPath, "utf8");
    await writeFile(path, base);
    const inspect = await executeOntologyEdit({ action: "inspect" });
    const config = structuredClone(parseOntology(base));
    config.entities.Case = { description: "A case", attributes: { Then: { type: "string" } } };
    config.relationships.When = { description: "A connection", from: { entity_type: "Case" }, to: { entity_type: "Case" }, attributes: { Else: { type: "string" } } };
    const applied = await executeOntologyEdit({ action: "apply", yaml: stringify(config), base_sha256: JSON.parse(inspect.content[0]!.text).base_sha256 });
    assert.equal(JSON.parse(applied.content[0]!.text).applied, true);
    graph = new SharedGraphStore(db, path);
    await graph.execute({ action: "upsert_entity", entity_type: "Case", id: "from", name: "From", attributes: { Then: "first" } });
    await graph.execute({ action: "upsert_entity", entity_type: "Case", id: "to", name: "To", attributes: { Then: "second" } });
    await graph.execute({ action: "upsert_edge", edge_type: "When", from: "from", to: "to", attributes: { Else: "evidence" } });
    const result = await graph.execute({ action: "search", entity_type: "Case", filters: { Then: "second" } }) as any;
    assert.equal(result.entities[0].id, "to");
    const neighbors = await graph.execute({ action: "neighbors", id: "from", edge_type: "When" }) as any;
    assert.equal(neighbors.edges[0].neighbor_Then, "second");
    assert.equal(neighbors.edges[0].Else, "evidence");
    await graph.execute({ action: "delete_edge", edge_type: "When", from: "from", to: "to" });
    assert.deepEqual((await graph.snapshot()).edges, []);
    await graph.execute({ action: "delete_entity", id: "from" });
    await assert.rejects(graph.execute({ action: "get", id: "from" }), /not found/);
  } finally {
    for (const [env, value] of [["MNEMOS_ONTOLOGY", previous.ontology], ["MNEMOS_DB", previous.db], ["MNEMOS_PORT", previous.port]] as const) {
      if (value === undefined) delete process.env[env]; else process.env[env] = value;
    }
    await graph?.close(); await stopService(db); await rm(dir, { recursive: true, force: true });
  }
});
