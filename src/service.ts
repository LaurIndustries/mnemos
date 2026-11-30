import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { GraphStore, type GraphState } from "./store.js";
import { ACTIONS, ONTOLOGY, type GraphInput } from "./ontology.js";
import { fingerprint } from "./config.js";
import { createExplorerHandler, explorerPaths } from "./explorer.js";
import { descriptorPath, explorerEnabled, IDLE_MS, readEndpoint, SERVICE_VERSION, servicePort, startupLock, type ServiceEndpoint } from "./service-protocol.js";

/** Shared read-only browser UI plus token-protected fixed-action API, all loopback-only. */
export async function startService(path: string, idleMs = IDLE_MS, port = servicePort()) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid knowledge graph service port");
  const graph = new GraphStore(path);
  const token = randomBytes(24).toString("hex");
  let active = 0;
  let lastUse = Date.now();
  let stopping = false;
  let shutdown: Promise<void> | undefined;
  const browser = explorerEnabled() ? await createExplorerHandler(() => graph.snapshot(), "/", () => `http://127.0.0.1:${endpoint.port}`) : undefined;
  const server = createServer(async (req, res) => {
    const reply = (status: number, data: unknown) => {
      if (res.destroyed) return;
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data, (_key, value) => typeof value === "bigint" ? Number(value) : value));
    };
    if (stopping) { reply(503, { error: "Knowledge graph service is stopping" }); return; }
    if (explorerPaths.has((req.url ?? "/").split("?")[0]!)) {
      if (!browser) { reply(404, { error: "Not found" }); return; }
      if (active >= 128) { reply(503, { error: "Knowledge graph service queue is full" }); return; }
      active++;
      try { await browser(req, res); }
      finally { active--; lastUse = Date.now(); }
      return;
    }
    if (req.headers.host !== `127.0.0.1:${endpoint.port}` || req.headers.origin ||
        req.headers.authorization !== `Bearer ${token}`) { reply(403, { error: "Forbidden" }); return; }
    if (req.url === "/health" && req.method === "GET") {
      lastUse = Date.now(); reply(200, { version: SERVICE_VERSION, database: path, pid: process.pid, capabilities: ["conditional-refresh"], explorer: !!browser, ontology: fingerprint(graph.ontology) }); return;
    }
    if (!((["/execute", "/refresh"].includes(req.url ?? "") && req.method === "POST") || (req.url === "/snapshot" && req.method === "GET"))) {
      reply(404, { error: "Not found" }); return;
    }
    if (active >= 128) { reply(503, { error: "Knowledge graph service queue is full" }); return; }
    active++;
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on("close", onClose);
    try {
      let input: GraphInput | undefined;
      let expected: GraphState | undefined;
      if (req.method === "POST") {
        if (req.headers["content-type"] !== "application/json") { reply(415, { error: "Expected JSON" }); return; }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 128 * 1024) { reply(413, { error: "Request exceeds 128 KiB" }); return; }
          chunks.push(chunk);
        }
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        input = req.url === "/refresh" ? payload?.input : payload;
        expected = req.url === "/refresh" ? payload?.expected : undefined;
        if (!input || typeof input !== "object" || !ACTIONS.includes(input.action)) throw new Error("Invalid graph action");
      }
      controller.signal.throwIfAborted();
      const data = req.url === "/refresh"
        ? await graph.executeConditional(input!, expected!, controller.signal)
        : input ? await graph.execute(input, controller.signal) : await graph.snapshot();
      reply(200, data);
    } catch (error) { reply(400, { error: error instanceof Error ? error.message : String(error) }); }
    finally { active--; lastUse = Date.now(); res.removeListener("close", onClose); }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.timeout = 30_000;
  const endpoint: ServiceEndpoint = { version: SERVICE_VERSION, database: path, pid: process.pid, port: 0, token };
  const temporary = `${descriptorPath(path)}.${process.pid}.tmp`;
  try {
    // Open and validate before announcing readiness. Keep LadybugDB's native writer lock intact.
    await graph.execute({ action: "search", limit: 1 });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => reject(error.code === "EADDRINUSE"
        ? new Error(`Knowledge graph HTTP port ${port} is already in use. Set PI_KNOWLEDGE_GRAPH_PORT to a different port for this database; no random-port fallback is performed.`)
        : error);
      server.once("error", onError);
      server.listen(port, "127.0.0.1", () => { server.removeListener("error", onError); resolve(); });
    });
    endpoint.port = (server.address() as import("node:net").AddressInfo).port;
    await writeFile(temporary, JSON.stringify(endpoint), { mode: 0o600, flag: "wx" });
    await rename(temporary, descriptorPath(path));
  } catch (error) {
    server.close();
    await graph.close();
    await rm(temporary, { force: true });
    throw error;
  }

  const stop = (idleOnly = false): Promise<void> => {
    if (shutdown) return shutdown;
    shutdown = (async () => {
      const release = await startupLock(path);
      try {
        if (idleOnly && (active || Date.now() - lastUse < idleMs)) { shutdown = undefined; return; }
        stopping = true;
        clearInterval(timer);
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        await graph.close();
        if ((await readEndpoint(path))?.token === token) await rm(descriptorPath(path), { force: true });
      } finally { await release(); }
    })();
    return shutdown;
  };
  // Production stays available for direct browser visits even when Pi sessions are idle/closed.
  const timer = idleMs > 0 ? setInterval(() => {
    if (!active && Date.now() - lastUse >= idleMs) void stop(true).catch(() => process.exit(1));
  }, Math.min(idleMs, 5_000)) : undefined;
  return { endpoint, close: () => stop() };
}

export async function runService(path: string, expectedOntology: string | undefined) {
  process.umask(0o077);
  try {
    // Validate the daemon's loaded configuration before GraphStore can open storage or run DDL.
    if (fingerprint(ONTOLOGY) !== expectedOntology) {
      throw new Error("Knowledge graph ontology changed since the client loaded it; reload before starting the service");
    }
    const service = await startService(path);
    const stop = () => { void service.close().then(() => process.exit(0), () => process.exit(1)); };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    process.send?.({ endpoint: service.endpoint });
    process.disconnect?.();
  } catch (error) {
    process.send?.({ error: error instanceof Error ? error.message : String(error) });
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  }
}
