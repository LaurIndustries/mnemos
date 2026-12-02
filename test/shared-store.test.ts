import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { SharedGraphStore } from "../src/shared-store.js";
import { GraphStore } from "../src/store.js";
import { DEFAULT_SERVICE_PORT, descriptorPath, processAlive, readEndpoint, SERVICE_VERSION, servicePort, serviceRequest, startupLock, type ServiceEndpoint } from "../src/service-protocol.js";
import { startService } from "../src/service.js";
import { deferred } from "./async-helpers.js";
import { startTestService, stopService } from "./service-helpers.js";
import { startOwner } from "../src/service-control.js";

// Keep parallel test files and child processes isolated from the user's standard port.
process.env.MNEMOS_PORT = "0";
process.env.MNEMOS_EXPLORER = "0";

const project = (id: string) => ({ action: "upsert_entity", id, entity_type: "Project", name: id } as const);

function processClient(path: string, id: string): Promise<number> {
  const bootstrap = fileURLToPath(new URL("../src/service-bootstrap.mjs", import.meta.url));
  const modulePath = fileURLToPath(new URL("../src/shared-store.ts", import.meta.url));
  const script = `import { createRequire } from 'node:module';
    const require = createRequire(${JSON.stringify(bootstrap)});
    const { createJiti } = require('jiti');
    const jiti = createJiti(${JSON.stringify(bootstrap)});
    const { SharedGraphStore } = await jiti.import(${JSON.stringify(modulePath)});
    const { readEndpoint } = await jiti.import(${JSON.stringify(fileURLToPath(new URL("../src/service-protocol.ts", import.meta.url)))});
    const { startOwner } = await jiti.import(${JSON.stringify(fileURLToPath(new URL("../src/service-control.ts", import.meta.url)))});
    const store = new SharedGraphStore(${JSON.stringify(path)});
    await startOwner(store.path, new AbortController().signal);
    for (let i=0; i<5; i++) await store.execute({action:'upsert_entity', id:${JSON.stringify(id)}+i, entity_type:'Project',name:'Project'});
    console.log((await readEndpoint(${JSON.stringify(path)})).pid);
    await store.close();`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve(Number(stdout.trim())) : reject(new Error(stderr)));
  });
}

test("port defaults to 7450 and rejects malformed overrides", () => {
  const previous = process.env.MNEMOS_PORT;
  try {
    delete process.env.MNEMOS_PORT;
    assert.equal(servicePort(), 7450);
    assert.equal(DEFAULT_SERVICE_PORT, 7450);
    assert.equal(servicePort("8123"), 8123);
    assert.equal(servicePort("0"), 0);
    assert.equal(servicePort("65535"), 65535);
    for (const value of ["", "-1", "65536", "1.5", "abc", " 7450", "7e3"]) {
      assert.throws(() => servicePort(value), /MNEMOS_PORT/);
    }
  } finally { process.env.MNEMOS_PORT = previous; }
});

test("owner discovery rejects malformed descriptors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-bad-descriptor-"));
  const path = join(dir, "graph.lbug");
  const valid = { database: path, version: SERVICE_VERSION, pid: process.pid, port: 7450, token: "a".repeat(48) };
  const client = new SharedGraphStore(path);
  try {
    for (const bad of [null, { ...valid, version: "6" }, { ...valid, token: [valid.token] }, { ...valid, pid: 2 ** 32 }]) {
      await writeFile(descriptorPath(path), JSON.stringify(bad));
      await assert.rejects(client.snapshot(), /Invalid knowledge graph service descriptor/);
    }
    await assert.rejects(stat(path), { code: "ENOENT" });
  } finally { await client.close(); await rm(dir, { recursive: true, force: true }); }
});

test("fixed port binds exactly, rejects collisions and mismatches, and retains authentication", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-port-"));
  const path = join(dir, "graph.lbug");
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const port = (blocker.address() as AddressInfo).port;
  let service: Awaited<ReturnType<typeof startService>> | undefined;
  const client = new SharedGraphStore(path);
  const previous = process.env.MNEMOS_PORT;
  try {
    await assert.rejects(startService(path, 60_000, port), /already in use.*MNEMOS_PORT/);
    await assert.rejects(stat(descriptorPath(path)), { code: "ENOENT" });
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    service = await startService(path, 60_000, port);
    assert.equal(service.endpoint.port, port);
    assert.equal((await readEndpoint(path))!.port, port);
    const url = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${url}/health`)).status, 403);
    process.env.MNEMOS_PORT = String(port === 65535 ? port - 1 : port + 1);
    await assert.rejects(startTestService(path), /service is running on port.*service restart/);
    // Client requests do not need the lock used by lifecycle operations.
    const release = await startupLock(path);
    try { assert.equal((await client.snapshot()).totalNodes, 0); }
    finally { await release(); }
    await client.execute(project("fixed"));
    assert.equal((await client.snapshot()).totalNodes, 1);
    assert.equal((await serviceRequest(service.endpoint, "/health") as any).database, path);
    await assert.rejects(serviceRequest(service.endpoint, "/refresh", { input: project("removed"), expected: null }), /Not found/);
    assert.equal((await client.snapshot()).totalNodes, 1);
  } finally {
    process.env.MNEMOS_PORT = previous;
    blocker.close();
    await client.close(); await service?.close(); await rm(dir, { recursive: true, force: true });
  }
});

test("separate processes race startup, share one owner, and preserve each other's writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-shared-"));
  const path = join(dir, "graph.lbug");
  const a = new SharedGraphStore(path), b = new SharedGraphStore(path);
  try {
    const pids = await Promise.all([processClient(path, "a"), processClient(path, "b"), processClient(path, "c")]);
    assert.equal(new Set(pids).size, 1);
    assert.equal(pids[0], (await readEndpoint(path))!.pid);
    assert.notEqual(pids[0], process.pid);
    assert.equal((await a.snapshot()).totalNodes, 15);
    await Promise.all(Array.from({ length: 15 }, (_, i) => (i % 2 ? a : b).execute(project(`p${i}`))));
    assert.equal((await b.snapshot()).totalNodes, 30);
    await a.close();
    await assert.rejects(a.execute({ action: "get", id: "p1" }), /closed/);
    assert.equal((await b.execute({ action: "get", id: "p1" }) as any).name, "p1");
    await assert.rejects(b.execute({ action: "upsert_entity", id: "p1", entity_type: "Repo", name: "Wrong", kind: "generic" }), /cannot change/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(async () => b.execute(project("cancelled"), controller.signal), /abort/i);
    await assert.rejects(b.execute({ action: "get", id: "cancelled" }), /not found/);
    await stopService(path);
    // The same client rediscovers an explicitly restarted owner.
    await assert.rejects(b.snapshot(), /No running Mnemos service/);
    await startTestService(path);
    assert.equal((await b.snapshot()).totalNodes, 30);
    assert.notEqual((await readEndpoint(path))!.pid, pids[0]);
  } finally { await a.close(); await b.close(); await stopService(path); await rm(dir, { recursive: true, force: true }); }
});

test("schema stays lazy; symlink aliases share an owner; private API rejects unauthorized and browser writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-private-"));
  const path = join(dir, "graph.lbug");
  const graph = new SharedGraphStore(path);
  const alias = join(dir, "alias");
  let aliased: SharedGraphStore | undefined;
  try {
    assert.equal((await graph.execute({ action: "schema" }) as any).version, 5);
    await assert.rejects(stat(path), { code: "ENOENT" });
    await assert.rejects(stat(descriptorPath(path)), { code: "ENOENT" });
    await assert.rejects(graph.snapshot(), /No running Mnemos service/);
    await startTestService(path);
    await graph.execute(project("p"));
    await symlink(dir, alias, "dir");
    aliased = new SharedGraphStore(join(alias, "graph.lbug"));
    assert.equal((await aliased.execute({ action: "get", id: "p" }) as any).name, "p");
    const endpoint = (await readEndpoint(path))!;
    assert.equal((await stat(descriptorPath(path))).mode & 0o777, 0o600);
    const url = `http://127.0.0.1:${endpoint.port}`;
    assert.equal((await fetch(`${url}/snapshot`)).status, 403);
    for (const route of ["/", "/index.html", "/app.js", "/style.css", "/sigma.js", "/graphology.js", "/graph-view.js", "/api/graph", "/mnemos-logo.svg", "/mnemos-icon.svg", "/mnemos-icon-32.png"]) {
      assert.equal((await fetch(url + route)).status, 404);
    }
    await assert.rejects(graph.url(), /explorer is disabled/i);
    const headers = { Authorization: `Bearer ${endpoint.token}`, "Content-Type": "application/json" };
    assert.equal((await fetch(`${url}/execute`, { method: "POST", headers: { ...headers, Origin: url }, body: JSON.stringify(project("evil")) })).status, 403);
    assert.equal((await fetch(`${url}/query`, { method: "POST", headers, body: '{}' })).status, 404);
    await assert.rejects(serviceRequest(endpoint, "/execute", { action: "query", query: "MATCH (n) DELETE n" }), /\/execute HTTP 400: .*unknown action "query"/);
    assert.equal((await graph.snapshot()).totalNodes, 1);
  } finally { await graph.close(); await aliased?.close(); await stopService(path); await rm(dir, { recursive: true, force: true }); }
});

test("shared service serves the plain browser URL and snapshot without auth, but rejects browser writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-browser-root-"));
  const graph = new SharedGraphStore(join(dir, "graph.lbug"));
  delete process.env.MNEMOS_EXPLORER;
  try {
    await startTestService(graph.path);
    await graph.execute(project("visible"));
    const endpoint = (await readEndpoint(graph.path))!;
    const url = `http://127.0.0.1:${endpoint.port}/`;
    const index = await fetch(url);
    assert.equal(index.status, 200);
    assert.match(await index.text(), /sigma\.js/);
    for (const asset of ["app.js", "style.css", "sigma.js", "graphology.js", "graph-view.js", "mnemos-logo.svg", "mnemos-icon.svg", "mnemos-icon-32.png"]) {
      assert.equal((await fetch(new URL(asset, url))).status, 200);
    }
    const snapshot = await fetch(new URL("api/graph", url), { headers: { Origin: new URL(url).origin } });
    assert.equal(snapshot.status, 200);
    assert.equal((await snapshot.json() as any).nodes[0].id, "visible");
    assert.equal((await fetch(new URL("api/graph", url), { headers: { Origin: "https://evil.example" } })).status, 403);
    assert.equal((await fetch(new URL("api/graph", url), { method: "POST" })).status, 405);
    assert.equal((await fetch(new URL("execute", url), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(project("evil")) })).status, 403);
    process.env.MNEMOS_EXPLORER = "0";
    assert.equal((await graph.snapshot()).totalNodes, 1);
    assert.equal(await graph.url(), url);
    await graph.close();
    assert.equal((await fetch(url)).status, 200); // Changing a client cannot disable an opted-in owner.
    await stopService(graph.path);
    const privateClient = new SharedGraphStore(graph.path);
    try {
      await startTestService(graph.path);
      assert.equal((await privateClient.snapshot()).totalNodes, 1);
      const privateOwner = (await readEndpoint(graph.path))!;
      assert.equal((await fetch(`http://127.0.0.1:${privateOwner.port}/api/graph`)).status, 404);
    } finally { await privateClient.close(); }
  } finally {
    process.env.MNEMOS_EXPLORER = "0";
    await graph.close(); await stopService(graph.path); await rm(dir, { recursive: true, force: true });
  }
});

test("stale descriptors recover; a live external writer is never bypassed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-stale-"));
  const path = join(dir, "graph.lbug");
  const graph = new SharedGraphStore(path);
  const direct = new GraphStore(path);
  try {
    await direct.execute(project("existing"));
    await assert.rejects(startTestService(path), /writer lock|lock/i);
    await direct.close();
    await writeFile(descriptorPath(path), JSON.stringify({ version: 1, database: path, pid: 2147483647, port: 1, token: 'a'.repeat(48) }));
    await assert.rejects(graph.snapshot(), /No running Mnemos service/);
    await startTestService(path);
    assert.equal((await graph.snapshot()).totalNodes, 1);
    const endpoint = (await readEndpoint(path))!;
    // Simulate a daemon crash, leaving discovery metadata behind.
    process.kill(endpoint.pid, "SIGKILL");
    await delay(100);
    await assert.rejects(graph.snapshot(), /No running Mnemos service/);
    await startTestService(path);
    assert.equal((await graph.snapshot()).totalNodes, 1);
    assert.notEqual((await readEndpoint(path))!.pid, endpoint.pid);
  } finally { await direct.close(); await graph.close(); await stopService(path); await rm(dir, { recursive: true, force: true }); }
});

test("idle service closes its native handles and discovery metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-idle-"));
  const path = join(dir, "graph.lbug");
  const service = await startService(path, 100);
  try {
    for (let i = 0; i < 100 && await readEndpoint(path); i++) await delay(20);
    assert.equal(await readEndpoint(path), undefined);
    const graph = new GraphStore(path);
    try { assert.equal((await graph.snapshot()).totalNodes, 0); } finally { await graph.close(); }
  } finally { await service.close(); await rm(dir, { recursive: true, force: true }); }
});

test("dangling database alias is rejected without artifacts; canonicalization failures can be retried", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-canonical-"));
  const target = join(dir, "target.lbug"), alias = join(dir, "alias.lbug");
  const parent = join(dir, "blocked"), path = join(parent, "graph.lbug");
  const client = new SharedGraphStore(path), aliased = new SharedGraphStore(alias);
  try {
    await symlink(target, alias);
    await assert.rejects(aliased.snapshot(), /dangling symlink/);
    assert.deepEqual(await readdir(dir), ["alias.lbug"]);
    await writeFile(parent, "");
    await assert.rejects(client.snapshot(), /EEXIST|ENOTDIR/);
    await rm(parent);
    await mkdir(parent);
    await startTestService(path);
    assert.equal((await client.snapshot()).totalNodes, 0);
  } finally {
    await client.close(); await aliased.close(); await stopService(path);
    await rm(dir, { recursive: true, force: true });
  }
});

test("abort under startup lock contention settles before release and cannot launch later", { timeout: 15_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-contended-"));
  const path = join(dir, "graph.lbug");
  let release: (() => Promise<void>) | undefined = await startupLock(path);
  try {
    const controller = new AbortController();
    const opening = startOwner(path, controller.signal);
    await delay(20);
    controller.abort();
    await assert.rejects(opening, { name: "AbortError" }); // Release only after it settles.
    assert.deepEqual(await readdir(dir), ["graph.lbug.service-start.lock"]);
    await release(); release = undefined;
    const held = await startupLock(path);
    try { assert.equal(await readEndpoint(path), undefined); }
    finally { await held(); }
    await startTestService(path);
    assert.ok(await readEndpoint(path));
  } finally {
    await release?.(); await stopService(path); await rm(dir, { recursive: true, force: true });
  }
});

test("abort a gated unready child, then retry on the same client", { timeout: 15_000, skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-unready-"));
  const path = join(dir, "graph.lbug"), launcher = join(dir, "gated.mjs");
  const client = new SharedGraphStore(path);
  const oldNode = process.env.MNEMOS_NODE;

  let started = deferred<number>();
  const server = createServer((req, res) => { res.end(); started.resolve(Number(req.url!.slice(1))); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    for (const cooperative of [false, true]) {
      started = deferred<number>();
      const notify = `await fetch(${JSON.stringify(base)} + process.pid)`;
      const program = cooperative
        ? `process.on("message", async message => {
            if (message.startup === "open") { ${notify}; }
            if (message.startup === "cancel") process.send({error:"aborted"}, () => process.disconnect());
          }); process.send({ startup: "booted" });`
        : `${notify}; setInterval(() => {}, 1000);`;
      await writeFile(launcher, `#!${process.execPath}\n${program}\n`, { mode: 0o700 });
      process.env.MNEMOS_NODE = launcher;
      const signal = new AbortController();
      const opening = startOwner(path, signal.signal);
      const pid = await Promise.race([started.promise, opening.then(() => { throw new Error("Unexpected owner readiness"); })]);
      signal.abort();
      await assert.rejects(opening, { name: "AbortError" });
      assert.equal(processAlive(pid), false);
      assert.deepEqual(await readdir(dir), ["gated.mjs"]);
    }
    process.env.MNEMOS_NODE = process.execPath;
    await startTestService(path);
    assert.equal((await client.snapshot()).totalNodes, 0);
  } finally {
    if (oldNode === undefined) delete process.env.MNEMOS_NODE; else process.env.MNEMOS_NODE = oldNode;
    await client.close(); await stopService(path);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("cancelling a connection leaves owner metadata alone and a later connection can succeed", { timeout: 15_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-join-"));
  const path = join(dir, "graph.lbug");
  const probing = deferred<void>();
  const server = createServer((_req, _res) => { probing.resolve(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const client = new SharedGraphStore(path);
  const endpoint = { version: SERVICE_VERSION, database: path, pid: process.pid, port, token: "a".repeat(48) };
  try {
    await writeFile(descriptorPath(path), JSON.stringify(endpoint));
    const controller = new AbortController();
    const opening = client.url({ signal: controller.signal });
    await probing.promise;
    controller.abort();
    await assert.rejects(opening, /abort/i);
    assert.deepEqual(await readEndpoint(path), endpoint);
    await rm(descriptorPath(path));
    await startTestService(path);
    assert.equal((await client.snapshot()).totalNodes, 0);
  } finally {
    await client.close();
    if ((await readEndpoint(path))?.pid === process.pid) await rm(descriptorPath(path));
    await stopService(path);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
