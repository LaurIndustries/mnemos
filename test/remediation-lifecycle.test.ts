import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";
import { fingerprint } from "../src/config.js";
import { ONTOLOGY } from "../src/ontology.js";
import { SERVICE_VERSION, descriptorPath, serviceRequest, startupLock } from "../src/service-protocol.js";
import { SharedGraphStore } from "../src/shared-store.js";
import { deferred } from "./async-helpers.js";

async function listener(handle: RequestListener) {
  const server = createServer(handle);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as AddressInfo).port;
  const close = () => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  return { port, close };
}

const endpointAt = (port: number, database = "unused") => ({ version: SERVICE_VERSION, database, pid: process.pid, port, token: "0".repeat(48) });

test("the startup lock budget allows retries across the full stale window", { timeout: 5000 }, async ({ mock }) => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-lock-expiry-"));
  const path = join(dir, "graph.lbug"), lock = `${path}.service-start.lock`;
  let elapsed = 0, attempts = 0;
  mock.method(performance, "now", () => elapsed);
  const acquire = lockfile.lock;
  mock.method(lockfile, "lock", async (file: string, options: lockfile.LockOptions) => {
    if (++attempts === 1) {
      // Keep a real lock directory, but fast-forward the wait to its stale
      // boundary. A 30s (or shorter) budget would stop at this failed attempt.
      const expired = new Date(Date.now() - 30_001);
      await utimes(lock, expired, expired);
      elapsed = 30_000;
      throw Object.assign(new Error("lock held until stale"), { code: "ELOCKED" });
    }
    return acquire(file, options);
  });
  try {
    await mkdir(lock);
    const release = await startupLock(path);
    await release();
    assert.equal(attempts, 2);
    await assert.rejects(stat(lock), { code: "ENOENT" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("pre-aborted promise APIs reject with the original reason instead of throwing", async () => {
  const reason = new Error("test cancellation"), signal = AbortSignal.abort(reason);
  const graph = new SharedGraphStore(join(tmpdir(), "unused-pre-aborted.lbug"));
  try {
    await assert.rejects(graph.execute({ action: "schema" }, signal), error => error === reason);
    await assert.rejects(serviceRequest(endpointAt(1), "/health", undefined, signal), error => error === reason);
  } finally { await graph.close(); }
});

test("transport diagnostics keep route and available status; only writes warn about ambiguity", { timeout: 5000 }, async () => {
  const server = await listener((req, res) => {
    req.resume();
    if (req.url === "/health") res.writeHead(502).end("not JSON");
    // The other routes never reply, simulating a timeout without mutations.
  });
  const endpoint = endpointAt(server.port);
  try {
    await assert.rejects(serviceRequest(endpoint, "/health"), /\/health HTTP 502:/);
    for (const [route, input] of [["/snapshot", undefined], ["/execute", { action: "search" }]] as const) {
      await assert.rejects(serviceRequest(endpoint, route, input, undefined, 50), (error: Error) => {
        assert.ok(error.message.includes(route));
        assert.match(error.message, /timed out/);
        assert.doesNotMatch(error.message, /mutation outcome/);
        return true;
      });
    }
    await assert.rejects(serviceRequest(endpoint, "/execute", { action: "upsert_entity" }, undefined, 50), /\/execute: request timed out; mutation outcome may be unknown/);
  } finally { await server.close(); }
});

test("MCP stdin EOF cancels a graph operation gated before dispatch", { timeout: 10_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-mcp-eof-"));
  const database = join(dir, "graph.lbug");
  const waiting = deferred<void>(), disconnected = deferred<void>();
  const routes: (string | undefined)[] = [];
  let release!: () => void;
  const server = await listener((req, res) => {
    routes.push(req.url);
    if (req.url === "/health") {
      res.once("close", () => disconnected.resolve());
      release = () => res.end(JSON.stringify({ ontology: fingerprint(ONTOLOGY), explorer: false }));
      waiting.resolve();
    } else {
      req.resume();
      res.end("null");
    }
  });
  const endpoint = endpointAt(server.port, database);
  await writeFile(descriptorPath(database), JSON.stringify(endpoint));
  const child = spawn(process.execPath, [fileURLToPath(new URL("../scripts/mcp.mjs", import.meta.url))], {
    env: { ...process.env, MNEMOS_DB: database, MNEMOS_PORT: "0", MNEMOS_EXPLORER: "0" }, stdio: "pipe",
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  child.stdout.resume(); child.stderr.resume();
  const timer = new AbortController();
  const deadline = delay(7000, undefined, { signal: timer.signal }).then(() => { throw new Error("MCP EOF test deadline"); });
  const done = <T>(work: Promise<T>) => Promise.race([work, deadline]);
  try {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "knowledge_graph", arguments: { action: "upsert_entity", id: "queued", entity_type: "Project", name: "Queued" },
    } }) + "\n");
    await done(waiting.promise);
    child.stdin.end();
    await done(disconnected.promise);
    release();
    assert.equal(await done(closed), 0);
    assert.deepEqual(routes, ["/health"]);
  } finally {
    timer.abort();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
