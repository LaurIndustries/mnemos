import assert from "node:assert/strict";
import { chmod, link, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { stringify } from "yaml";
import extension from "../src/index.js";
import { defaultOntologyPath, parseOntology } from "../src/config.js";
import { executeOntologyEdit, ontologyEditTool } from "../src/ontology-editor.js";

test("shared ontology editor changes only the configured YAML, without a UI", async t => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-edit-"));
  const path = join(dir, "ontology.yaml");
  const priorEnv = process.env.PI_KNOWLEDGE_GRAPH_ONTOLOGY;
  const priorDb = process.env.PI_KNOWLEDGE_GRAPH_DB;
  const base = await readFile(defaultOntologyPath, "utf8");
  const change = base.replace("A logical project that groups repositories.", "A project that groups repositories and services.");
  assert.notEqual(base, change);
  type Output = Awaited<ReturnType<typeof executeOntologyEdit>>;
  const data = (result: Output) => JSON.parse(result.content[0]!.text);
  const inspect = async () => data(await executeOntologyEdit({ action: "inspect" })) as { path: string; base_sha256: string; yaml: string };
  const apply = (digest: string, yaml = change, signal?: AbortSignal) => executeOntologyEdit({ action: "apply", base_sha256: digest, yaml }, signal);
  try {
    process.env.PI_KNOWLEDGE_GRAPH_ONTOLOGY = path;
    process.env.PI_KNOWLEDGE_GRAPH_DB = join(dir, "never-open.lbug");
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
      delete process.env.PI_KNOWLEDGE_GRAPH_ONTOLOGY;
      await assert.rejects(inspect(), /absolute path/);
      process.env.PI_KNOWLEDGE_GRAPH_ONTOLOGY = defaultOntologyPath;
      await assert.rejects(inspect(), /read-only/);
      const linked = join(dir, "linked.yaml");
      await symlink(path, linked);
      process.env.PI_KNOWLEDGE_GRAPH_ONTOLOGY = linked;
      await assert.rejects(inspect(), /not a symlink or hard link/);
      await rm(linked);
      await link(path, linked);
      process.env.PI_KNOWLEDGE_GRAPH_ONTOLOGY = path;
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
    if (priorEnv === undefined) delete process.env.PI_KNOWLEDGE_GRAPH_ONTOLOGY;
    else process.env.PI_KNOWLEDGE_GRAPH_ONTOLOGY = priorEnv;
    if (priorDb === undefined) delete process.env.PI_KNOWLEDGE_GRAPH_DB;
    else process.env.PI_KNOWLEDGE_GRAPH_DB = priorDb;
    await rm(dir, { recursive: true, force: true });
  }
});
