import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

test("legacy environment names fail with a migration error before storage opens", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "mnemos-env-"));
  const database = join(scratch, "new", "graph.lbug");
  const legacy = {
    PI_KNOWLEDGE_GRAPH_DB: join(scratch, "old", "graph.lbug"),
    PI_KNOWLEDGE_GRAPH_ONTOLOGY: "",
    PI_KNOWLEDGE_GRAPH_PORT: "0",
    PI_KNOWLEDGE_GRAPH_EXPLORER: "1",
    PI_KNOWLEDGE_GRAPH_NODE: process.execPath,
  };
  const env = { ...process.env, ...legacy, PI_CODING_AGENT_DIR: join(scratch, "default"), MNEMOS_DB: database };
  const run = (...args: string[]) => spawnSync(process.execPath, args, {
    cwd: root, env, encoding: "utf8", timeout: 10_000,
  });
  try {
    for (const args of [
      ["scripts/cli.mjs", "--db", database, "search"],
      ["scripts/refresh.mjs", "--db", database],
      ["scripts/mcp.mjs"],
      ["--input-type=module", "-e", "await import('./src/opencode-bootstrap.mjs')"],
      ["--import", "tsx", "--input-type=module", "-e", "await import('./src/index.ts')"],
    ]) {
      const result = run(...args);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /Legacy Mnemos environment variables are no longer supported/);
      for (const key of Object.keys(legacy)) {
        assert.ok(result.stderr.includes(`${key} → ${key.replace("PI_KNOWLEDGE_GRAPH_", "MNEMOS_")}`), result.stderr);
      }
    }
    const help = run("scripts/cli.mjs", "--help");
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /MNEMOS_DB/);
    assert.deepEqual(await readdir(scratch), []);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
