import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { setTimeout as delay } from "node:timers/promises";
import { ONTOLOGY } from "../src/ontology.js";
import { readEndpoint } from "../src/service-protocol.js";
import { stopService } from "./service-helpers.js";
const script = fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url));
function run(args: string[], stdin = "", env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, MNEMOS_PORT: "0", ...env }, stdio: "pipe" });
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
    const h = await run(["--help"], "", { MNEMOS_ONTOLOGY: "/does-not-exist", MNEMOS_DB: db, MNEMOS_PORT: "invalid" });
    assert.equal(h.code, 0); assert.match(h.stdout, /Usage:/);
    assert.ok((await ok(["schema"])).entities.Repo);
    await assert.rejects(stat(join(dir, "absent")), { code: "ENOENT" });
    for (const args of [[], ["unknown"], ["get"], ["get", "x", "--id", "y"], ["search", "--limit", "bad"], ["search", "--filters", "{"], ["schema", "--wat"], ["request", "--input", "null"], ["get", "x", "--input", "{}"], ["request", "--input", '{"action":"get","id":"x","extra":true}']]) {
      const r = await call(args); assert.equal(r.code, 2, JSON.stringify(args)); assert.equal(r.stdout, ""); assert.ok(JSON.parse(r.stderr).error);
    }
    await assert.rejects(stat(join(dir, "absent")), { code: "ENOENT" });
    const offline = await call(["search"]);
    assert.equal(offline.code, 1);
    assert.match(offline.stderr, /knowledge-graph service start/);
    await assert.rejects(stat(join(dir, "absent")), { code: "ENOENT" });
    await ok(["service", "start"]);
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

test("CLI seeds an editable ontology beside the canonical database and reuses it on restart", { skip: process.platform !== "linux", timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-cli-sidecar-"));
  const db = join(dir, "database", "graph.lbug");
  const yaml = `${db}.ontology.yaml`;
  const bad = join(dir, "malformed.lbug");
  const env = { MNEMOS_ONTOLOGY: undefined, MNEMOS_EXPLORER: "0" };
  const call = (path: string, ...args: string[]) => run(["--db", path, ...args], "", env);
  const ok = async (path: string, ...args: string[]) => {
    const result = await call(path, ...args);
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    assert.ok((await ok(db, "schema")).entities.Project);
    await assert.rejects(stat(join(dir, "database")), { code: "ENOENT" });
    const started = await ok(db, "service", "start");
    assert.equal(started.state, "running");
    const base = await readFile(new URL("../src/ontology.yaml", import.meta.url), "utf8");
    assert.equal(await readFile(yaml, "utf8"), base);
    assert.equal((await stat(yaml)).mode & 0o777, 0o600);
    const alias = join(dir, "alias.lbug");
    await symlink(db, alias);
    const custom = structuredClone(ONTOLOGY);
    custom.entities.Team = { description: "Custom team type", attributes: {} };
    const changed = stringify(custom);
    await writeFile(yaml, changed);
    assert.equal((await ok(alias, "schema")).entities.Team.description, "Custom team type");
    assert.match((await call(alias, "search")).stderr, /ontology differs/);
    assert.notEqual((await ok(alias, "service", "restart")).pid, started.pid);
    const team = await ok(alias, "upsert-entity", "team:example", "--entity-type", "Team", "--name", "Example");
    assert.equal(team.entity_type, "Team");
    assert.equal(await readFile(yaml, "utf8"), changed);
    await assert.rejects(stat(`${alias}.ontology.yaml`), { code: "ENOENT" });

    const packaged = fileURLToPath(new URL("../src/ontology.yaml", import.meta.url));
    assert.equal((await ok(alias, "--ontology", packaged, "schema")).entities.Team, undefined);
    await writeFile(`${bad}.ontology.yaml`, "version: [");
    const invalid = await call(bad, "service", "start");
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /Invalid ontology/);
    assert.equal(await readFile(`${bad}.ontology.yaml`, "utf8"), "version: [");
    await assert.rejects(stat(bad), { code: "ENOENT" });
  } finally { await stopService(db); await stopService(bad); await rm(dir, { recursive: true, force: true }); }
});

test("CLI explorer attaches only to running explorer-enabled owners", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-cli-explorer-"));
  const db = join(dir, "graph.lbug"), privateDb = join(dir, "private.lbug");
  const launched = join(dir, "launched.txt");
  const canStubOpener = process.platform === "linux" || process.platform === "darwin";
  const opener = join(dir, process.platform === "darwin" ? "open" : "xdg-open");
  const env = { MNEMOS_EXPLORER: "0", PATH: dir + delimiter + process.env.PATH, MNEMOS_TEST_OPEN_LOG: launched };
  try {
    if (canStubOpener) await writeFile(opener, "#!/bin/sh\nprintf '%s\\n' \"$1\" > \"$MNEMOS_TEST_OPEN_LOG\"\n", { mode: 0o700 });
    for (const args of [["search", "--url"], ["explorer", "extra"], ["explorer", "--input", "-"], ["explorer", "--human"], ["explorer", "--limit", "1"]]) {
      const result = await run(["--db", db, ...args], "", env);
      assert.equal(result.code, 2, result.stderr);
      assert.equal(result.stdout, "");
    }
    assert.equal(await readEndpoint(db), undefined);

    const ontology = fileURLToPath(new URL("../examples/ontology.extended.yaml", import.meta.url));
    const publicArgs = ["--db", db, "--ontology", ontology];
    const offline = await run([...publicArgs, "explorer", "--url"], "", env);
    assert.equal(offline.code, 1);
    assert.match(offline.stderr, /knowledge-graph service start/);
    assert.equal(await readEndpoint(db), undefined);
    const started = await run([...publicArgs, "service", "start"], "", { ...env, MNEMOS_EXPLORER: undefined });
    assert.equal(started.code, 0, started.stderr);
    const openedUrl = await run([...publicArgs, "explorer", "--url"], "", env);
    assert.equal(openedUrl.code, 0, openedUrl.stderr);
    assert.equal(openedUrl.stderr, "");
    const url = openedUrl.stdout.trim();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal((await fetch(url)).status, 200);
    const graph = await (await fetch(new URL("api/graph", url))).json() as any;
    assert.ok(graph.schema.entities.Service.attribute_definitions.owner);
    await assert.rejects(stat(launched), { code: "ENOENT" });
    const owner = (await readEndpoint(db))!;
    const otherOntology = await run(["--db", db, "explorer", "--url"], "", env);
    assert.equal(otherOntology.code, 1);
    assert.match(otherOntology.stderr, /ontology differs/);
    const matching = await run([...publicArgs, "search"], "", { ...env, MNEMOS_PORT: "invalid" });
    assert.equal(matching.code, 0, matching.stderr);
    assert.equal((await readEndpoint(db))?.pid, owner.pid);

    if (canStubOpener) {
      const opened = await run([...publicArgs, "explorer"], "", env);
      assert.equal(opened.code, 0, opened.stderr);
      assert.equal(opened.stderr, "");
      assert.deepEqual(JSON.parse(opened.stdout), { url, opened: true });
      assert.equal(await readFile(launched, "utf8"), `${url}\n`);
      assert.equal((await readEndpoint(db))?.pid, owner.pid);

      await writeFile(opener, "#!/bin/sh\nexit 1\n");
      const headless = await run([...publicArgs, "explorer"], "", env);
      assert.equal(headless.code, 0, headless.stderr);
      assert.deepEqual(JSON.parse(headless.stdout), { url, opened: false });
      assert.match(JSON.parse(headless.stderr).warning, /Open the explorer URL manually/);
      assert.equal((await fetch(url)).status, 200);

      await writeFile(opener, "#!/bin/sh\nprintf '%s\\n' \"$1\" > \"$MNEMOS_TEST_OPEN_LOG\"\nexec sleep 30\n");
      for (const [signal, exitCode] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
        await rm(launched, { force: true });
        const child = spawn(process.execPath, [script, ...publicArgs, "explorer"], {
          env: { ...process.env, ...env, MNEMOS_PORT: "0" }, stdio: "pipe",
        });
        let stdout = "", stderr = "";
        const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code, signal) => resolve({ code, signal }));
        });
        child.stdout.on("data", chunk => stdout += chunk);
        child.stderr.on("data", chunk => stderr += chunk);
        try {
          const deadline = Date.now() + 4_000;
          while (!(await stat(launched).catch(() => undefined))) {
            assert.ok(Date.now() < deadline, `opener did not start: ${stderr}`);
            await delay(20);
          }
          assert.ok(child.kill(signal));
          assert.deepEqual(await closed, { code: exitCode, signal: null }, stderr || stdout);
          assert.deepEqual(JSON.parse(stdout), { url, opened: false });
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill();
          await closed;
        }
      }
    }

    const normal = await run(["--db", privateDb, "service", "start"], "", env);
    assert.equal(normal.code, 0, normal.stderr);
    const privateOwner = (await readEndpoint(privateDb))!;
    const refused = await run(["--db", privateDb, "explorer", "--url"], "", env);
    assert.equal(refused.code, 1, refused.stderr);
    assert.equal(refused.stdout, "");
    assert.match(JSON.parse(refused.stderr).error, /explorer is disabled.*MNEMOS_EXPLORER/);
    assert.equal((await readEndpoint(privateDb))?.pid, privateOwner.pid);
    assert.equal((await fetch(`http://127.0.0.1:${privateOwner.port}/`)).status, 404);
  } finally {
    await Promise.all([stopService(db), stopService(privateDb)]);
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI manages the selected owner and applies new settings on restart", { skip: process.platform !== "linux", timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-cli-service-"));
  const parent = join(dir, "missing");
  const db = join(parent, "graph.lbug");
  const env = { MNEMOS_EXPLORER: "0", MNEMOS_SEMANTIC: "0" };
  const call = (args: string[], extra: NodeJS.ProcessEnv = {}) => run(["--db", db, ...args], "", { ...env, ...extra });
  const ok = async (args: string[], extra?: NodeJS.ProcessEnv) => {
    const result = await call(args, extra);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    return JSON.parse(result.stdout);
  };
  try {
    for (const args of [["service"], ["service", "kill"], ["service", "status", "extra"], ["service", "start", "--limit", "1"], ["service", "stop", "--input", "{}"]]) {
      assert.equal((await call(args)).code, 2);
    }
    const invalidConfig = { MNEMOS_ONTOLOGY: join(dir, "absent.yaml"), MNEMOS_PORT: "invalid" };
    assert.deepEqual(await ok(["service", "status"], invalidConfig), { state: "stopped", database: db });
    assert.deepEqual(await ok(["service", "stop"], invalidConfig), { state: "stopped", database: db, stopped: false });
    await assert.rejects(stat(parent), { code: "ENOENT" });

    const started = await ok(["service", "start"]);
    assert.equal(started.state, "running");
    assert.equal(started.semantic, false);
    assert.equal(started.explorer, false);
    assert.equal(started.database, db);
    assert.ok(started.port > 0);
    assert.equal(started.token, undefined);
    assert.deepEqual(await ok(["service", "start"]), started);
    assert.deepEqual(await ok(["service", "status"], invalidConfig), started);
    const alias = join(dir, "alias.lbug");
    await symlink(db, alias);
    const aliased = await run(["service", "status", "--db", alias], "", invalidConfig);
    assert.equal(aliased.code, 0, aliased.stderr);
    assert.deepEqual(JSON.parse(aliased.stdout), started);

    await ok(["upsert-entity", "project:cli", "--entity-type", "Project", "--name", "Lifecycle"]);
    const mismatch = await call(["service", "start"], { MNEMOS_SEMANTIC: "1" });
    assert.equal(mismatch.code, 1);
    assert.match(mismatch.stderr, /service restart/);
    assert.equal((await call(["service", "restart"], invalidConfig)).code, 1);
    assert.equal((await call(["service", "restart"], { MNEMOS_ONTOLOGY: invalidConfig.MNEMOS_ONTOLOGY })).code, 1);
    assert.equal((await readEndpoint(db))?.pid, started.pid);
    const newEnv = { MNEMOS_SEMANTIC: undefined, MNEMOS_EXPLORER: undefined };
    const restarted = await ok(["service", "restart"], newEnv);
    assert.notEqual(restarted.pid, started.pid);
    assert.equal(restarted.semantic, true);
    assert.equal(restarted.explorer, true);
    assert.equal((await ok(["get", "project:cli"], newEnv)).name, "Lifecycle");
    assert.deepEqual(await ok(["service", "stop"], invalidConfig), { state: "stopped", database: db, stopped: true });
    assert.equal(await readEndpoint(db), undefined);
  } finally { await stopService(db); await rm(dir, { recursive: true, force: true }); }
});

test("CLI refuses to signal an unverified PID even if its health metadata matches", { skip: process.platform !== "linux", timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-cli-fake-owner-"));
  const db = join(dir, "graph.lbug");
  const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  const exited = new Promise(resolve => unrelated.once("exit", resolve));
  const descriptor = { database: db, pid: unrelated.pid, version: 5, port: 0, token: "a".repeat(48) };
  let fakeHealth = false;
  const server = createServer((_req, res) => {
    res.end(JSON.stringify(fakeHealth ? { database: db, pid: unrelated.pid, version: 5 } : {}));
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    descriptor.port = (server.address() as import("node:net").AddressInfo).port;
    await writeFile(`${db}.service.json`, JSON.stringify(descriptor));
    const call = (action: string) => run(["service", action, "--db", db]);
    const status = await call("status");
    assert.equal(status.code, 0, status.stderr);
    assert.equal(JSON.parse(status.stdout).state, "unverified");
    assert.ok(!status.stdout.includes(descriptor.token));
    const rejected = await call("stop");
    assert.equal(rejected.code, 1);
    assert.match(rejected.stderr, /no signal sent/);
    fakeHealth = true;
    const wrongProcess = await call("stop");
    assert.equal(wrongProcess.code, 1);
    assert.match(wrongProcess.stderr, /Could not verify the Mnemos owner process; no signal sent/);
    assert.equal(unrelated.exitCode, null);
    assert.equal(unrelated.signalCode, null);
    unrelated.kill();
    await exited;
    assert.deepEqual(JSON.parse((await call("status")).stdout), { state: "stale", database: db });
    assert.equal(JSON.parse((await call("stop")).stdout).stopped, false);
  } finally {
    unrelated.kill();
    await exited;
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test("explicitly empty database settings never touch the default graph", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-empty-db-"));
  try {
    const env = { MNEMOS_DB: "", PI_CODING_AGENT_DIR: dir };
    for (const args of [["search"], ["search", "--db", ""], ["explorer", "--url"]]) {
      const result = await run(args, "", env);
      assert.equal(result.code, 2, result.stderr);
      assert.match(result.stderr, /(?:MNEMOS_DB|--db) cannot be empty/);
      assert.equal(result.stdout, "");
    }
    await assert.rejects(stat(join(dir, "knowledge-graph")), { code: "ENOENT" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("spawned CLI ontology override wins before imports; custom scalar attributes", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-command-custom-")); const db = join(dir, "graph.lbug"), ontology = join(dir, "custom.yaml");
  const config = structuredClone(ONTOLOGY);
  config.entities.Service = { description: "Service", attributes: { replicas: { type: "number" }, enabled: { type: "boolean" } } };
  config.relationships.SERVES = { description: "Serves", from: { entity_type: "Service" }, to: { entity_type: "Environment" }, attributes: { weight: { type: "number" } } };
  await writeFile(ontology, stringify(config));
  const call = async (args: string[]) => { const r = await run(["--db", db, "--ontology", ontology, ...args], "", { MNEMOS_ONTOLOGY: "/invalid" }); assert.equal(r.code, 0, r.stderr); return JSON.parse(r.stdout); };
  try {
    assert.ok((await call(["schema"])).entities.Service); await assert.rejects(stat(db), { code: "ENOENT" });
    const human = await run(["schema", "--human", "--ontology", ontology, "--db", db]); assert.equal(human.code, 0); assert.match(human.stdout, /Service --SERVES--> Environment/);
    await call(["service", "start"]);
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
