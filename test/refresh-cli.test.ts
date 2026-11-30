import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import lockfile from "proper-lockfile";
import { SharedGraphStore } from "../src/shared-store.js";
import { stopService } from "./service-helpers.js";

process.env.PI_KNOWLEDGE_GRAPH_PORT = "0";
const exec = promisify(execFile);

test("CLI dry-run changes no facts/ownership, apply is idempotent, and stale pruning preserves manual facts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-refresh-cli-"));
  const database = join(dir, "graph.lbug"), state = join(dir, "state.json"), config = join(dir, "config.json"), repo = join(dir, "repo");
  const graph = new SharedGraphStore(database);
  const script = fileURLToPath(new URL("../scripts/refresh.mjs", import.meta.url));
  const run = async (apply = false) => {
    const result = await exec(process.execPath, [script, "--config", config, "--db", database, "--state", state, ...(apply ? ["--apply"] : [])],
      { env: { ...process.env, KUBECONFIG: "", PI_KNOWLEDGE_GRAPH_PORT: "0" }, timeout: 30_000 });
    return JSON.parse(result.stdout);
  };
  try {
    await mkdir(join(repo, ".git"), { recursive: true });
    await writeFile(join(repo, "main.tf"), 'resource "null_resource" "example" {}');
    await writeFile(config, JSON.stringify({ repoRoots: [repo], kubeconfigDirectories: [], azureSubscriptions: false, contextEnvironments: {} }));
    const manual = await graph.execute({ action: "upsert_entity", id: "manual-env", entity_type: "Environment", name: "Manual", description: "Keep", source: "operator" });
    const preview = await run();
    assert.equal(preview.mode, "dry-run");
    assert.equal(preview.plannedUpserts, 1);
    assert.equal((await graph.snapshot()).totalNodes, 1);
    await assert.rejects(stat(state), { code: "ENOENT" });
    const first = await run(true);
    assert.equal(first.applied, 1);
    assert.equal((await graph.snapshot()).totalNodes, 2);
    assert.equal((await stat(state)).mode & 0o777, 0o600);
    const manifest = JSON.parse(await readFile(state, "utf8"));
    assert.equal(Object.keys(manifest.nodes).length, 1);
    assert.equal(manifest.nodes["manual-env"], undefined);
    const second = await run(true);
    assert.equal(second.plannedUpserts, 0);
    assert.equal(second.applied, 0);
    const release = await lockfile.lock(state, { realpath: false });
    try { await assert.rejects(run(true)); } finally { await release(); }
    await rm(join(repo, ".git"), { recursive: true });
    await rm(join(repo, "main.tf"));
    const previewPrune = await run();
    assert.equal(previewPrune.plannedPrunes, 1);
    assert.equal((await graph.snapshot()).totalNodes, 2);
    const prune = await run(true);
    assert.equal(prune.applied, 1);
    assert.equal((await graph.snapshot()).totalNodes, 1);
    assert.deepEqual(await graph.execute({ action: "get", id: "manual-env" }), manual);
  } finally { await graph.close(); await stopService(database); await rm(dir, { recursive: true, force: true }); }
});

test("uncertain interrupted operations lose ownership without deleting their surviving facts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-refresh-recover-"));
  const database = join(dir, "graph.lbug"), state = join(dir, "state.json"), config = join(dir, "config.json"), root = join(dir, "repos");
  const graph = new SharedGraphStore(database);
  try {
    await mkdir(root);
    await writeFile(config, JSON.stringify({ repoRoots: [root], kubeconfigDirectories: [], azureSubscriptions: false, contextEnvironments: {} }));
    const input = { action: "upsert_entity", id: "repo:uncertain", entity_type: "Repo", name: "Uncertain", kind: "generic" } as const;
    const node = await graph.execute(input);
    await writeFile(state, JSON.stringify({ version: 1, database, nodes: { [input.id]: { state: node, domains: ["repos"] } }, edges: {} }));
    await writeFile(`${state}.pending.json`, JSON.stringify({ input, expected: null, own: true, domains: ["repos"] }));
    const script = fileURLToPath(new URL("../scripts/refresh.mjs", import.meta.url));
    await exec(process.execPath, [script, "--config", config, "--db", database, "--state", state, "--apply"], { env: { ...process.env, KUBECONFIG: "", PI_KNOWLEDGE_GRAPH_PORT: "0" }, timeout: 30_000 });
    assert.equal((await graph.snapshot()).totalNodes, 1);
    assert.deepEqual(await graph.execute({ action: "get", id: input.id }), node);
    assert.equal(Object.keys(JSON.parse(await readFile(state, "utf8")).nodes).length, 0);
    await assert.rejects(stat(`${state}.pending.json`), { code: "ENOENT" });
  } finally { await graph.close(); await stopService(database); await rm(dir, { recursive: true, force: true }); }
});
