import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { ONTOLOGY } from "../src/ontology.js";
import { stopService } from "./service-helpers.js";
const script = fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url));
function run(args: string[], stdin = "", env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, PI_KNOWLEDGE_GRAPH_PORT: "0", ...env }, stdio: "pipe" });
    let stdout = "", stderr = "";
    child.stdout.on("data", x => stdout += x); child.stderr.on("data", x => stderr += x);
    child.on("error", reject); child.on("close", code => resolve({ code, stdout, stderr })); child.stdin.end(stdin);
  });
}
test("spawned CLI lazy help/schema, input errors, CRUD, raw stdin and complete JSON", { timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-command-cli-"));
  const db = join(dir, "absent", "graph.lbug");
  const call = (args: string[], stdin = "") => run(["--db", db, ...args], stdin);
  const ok = async (args: string[], stdin = "") => { const r = await call(args, stdin); assert.equal(r.code, 0, r.stderr); assert.equal(r.stderr, ""); return JSON.parse(r.stdout); };
  try {
    const h = await run(["--help"], "", { PI_KNOWLEDGE_GRAPH_ONTOLOGY: "/does-not-exist", PI_KNOWLEDGE_GRAPH_DB: db, PI_KNOWLEDGE_GRAPH_PORT: "invalid" });
    assert.equal(h.code, 0); assert.match(h.stdout, /Usage:/);
    assert.ok((await ok(["schema"])).entities.Repo);
    await assert.rejects(stat(join(dir, "absent")), { code: "ENOENT" });
    for (const args of [[], ["unknown"], ["get"], ["get", "x", "--id", "y"], ["search", "--limit", "bad"], ["search", "--filters", "{"], ["schema", "--wat"], ["request", "--input", "null"], ["get", "x", "--input", "{}"], ["request", "--input", '{"action":"get","id":"x","extra":true}']]) {
      const r = await call(args); assert.equal(r.code, 2, JSON.stringify(args)); assert.equal(r.stdout, ""); assert.ok(JSON.parse(r.stderr).error);
    }
    await assert.rejects(stat(join(dir, "absent")), { code: "ENOENT" });
    await ok(["upsert-entity", "p", "--entity-type", "Project", "--name", "Project"]);
    await ok(["upsert-entity", "r", "--entity-type", "Repo", "--name", "Repo", "--kind", "generic", "--local-path", "/tmp/repo", "--gitlab-url", "https://example.org/repo"]);
    assert.equal((await ok(["get", "r"])).localPath, "/tmp/repo");
    await ok(["upsert-edge", "--from", "p", "--to", "r", "--edge-type", "HAS_REPO"]);
    assert.equal((await ok(["neighbors", "p"])).edges.length, 1);
    assert.equal((await ok(["search", "--query", "repo", "--filters", '{"kind":"generic"}'])).entities.length, 1);
    await ok(["request"], '{"action":"upsert_entity","id":"p","entity_type":"Project","name":"Updated"}');
    assert.equal((await ok(["--input", '{"action":"get","id":"p"}'])).name, "Updated");
    assert.equal((await ok(["get", "--input", "-"], '{"action":"get","id":"p"}')).name, "Updated");
    const bad = await call(["upsert-entity", "r", "--entity-type", "Project", "--name", "No"]);
    assert.equal(bad.code, 1); assert.ok(JSON.parse(bad.stderr).error); assert.equal(bad.stdout, "");
    // Larger than the adapter text cap: machine JSON is complete, not clipped.
    for (let i = 0; i < 9; i++) await ok(["upsert-entity", `large${i}`, "--entity-type", "Project", "--name", "Large", "--description", "x".repeat(8000)]);
    const large = await call(["search", "--limit", "100"]); assert.equal(large.code, 0); assert.ok(large.stdout.length > 40 * 1024); assert.equal(JSON.parse(large.stdout).entities.length, 11);
    await ok(["delete-edge", "--from", "p", "--to", "r", "--edge-type", "HAS_REPO"]);
    assert.equal((await ok(["neighbors", "p"])).edges.length, 0);
    await ok(["delete-entity", "r"]);
    const missing = await call(["get", "r"]); assert.equal(missing.code, 1); assert.match(JSON.parse(missing.stderr).error, /Entity not found/);
  } finally { await stopService(db); await rm(dir, { recursive: true, force: true }); }
});
test("spawned CLI ontology override wins before imports; custom scalar attributes", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-command-custom-")); const db = join(dir, "graph.lbug"), ontology = join(dir, "custom.yaml");
  const config = structuredClone(ONTOLOGY);
  config.entities.Service = { description: "Service", attributes: { replicas: { type: "number" }, enabled: { type: "boolean" } } };
  config.relationships.SERVES = { description: "Serves", from: { entity_type: "Service" }, to: { entity_type: "Environment" }, attributes: { weight: { type: "number" } } };
  await writeFile(ontology, stringify(config));
  const call = async (args: string[]) => { const r = await run(["--db", db, "--ontology", ontology, ...args], "", { PI_KNOWLEDGE_GRAPH_ONTOLOGY: "/invalid" }); assert.equal(r.code, 0, r.stderr); return JSON.parse(r.stdout); };
  try {
    assert.ok((await call(["schema"])).entities.Service); await assert.rejects(stat(db), { code: "ENOENT" });
    const human = await run(["schema", "--human", "--ontology", ontology, "--db", db]); assert.equal(human.code, 0); assert.match(human.stdout, /Service --SERVES--> Environment/);
    await call(["upsert-entity", "s", "--entity-type", "Service", "--name", "Svc", "--attributes", '{"replicas":3,"enabled":true}']);
    await call(["upsert-entity", "e", "--entity-type", "Environment", "--name", "Env"]);
    await call(["upsert-edge", "--from", "s", "--to", "e", "--edge-type", "SERVES", "--attributes", '{"weight":0.5}']);
    assert.equal((await call(["search", "--filters", '{"replicas":3,"enabled":true}'])).entities.length, 1);
    assert.equal((await call(["get", "s"])).replicas, 3);
    assert.equal((await call(["neighbors", "s"])).edges[0].weight, 0.5);
    const bad = await run(["schema", "--db", db, "--ontology", "/invalid"]); assert.equal(bad.code, 1); assert.ok(JSON.parse(bad.stderr).error); assert.equal(bad.stdout, "");
    await call(["delete-entity", "s"]); assert.equal((await call(["neighbors", "e"])).edges.length, 0);
  } finally { await stopService(db); await rm(dir, { recursive: true, force: true }); }
});
