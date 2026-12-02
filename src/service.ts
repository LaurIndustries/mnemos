import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { link, lstat, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GraphStore } from "./store.js";
import { embedLocally } from "./embeddings.js";
import { ONTOLOGY, type GraphInput } from "./ontology.js";
import { toolInputError } from "./tool-contract.js";
import { defaultOntologyPath, fingerprint, loadDatabaseOntology } from "./config.js";
import { mnemosEnv } from "./env.js";
import { adjacentOntologyPath } from "./paths.js";
import { createExplorerHandler, explorerPaths } from "./explorer.js";
import { descriptorPath, explorerEnabled, IDLE_MS, readEndpoint, semanticEnabled, SEMANTIC_TIMEOUT_MS, SERVICE_VERSION, servicePort, startupLock, type ServiceEndpoint } from "./service-protocol.js";

async function seedOntology(database: string) {
  const target = adjacentOntologyPath(database);
  try { await lstat(target); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const temporary = await mkdtemp(join(dirname(database), ".mnemos-ontology-"));
  try {
    const yaml = join(temporary, "ontology.yaml");
    await writeFile(yaml, await readFile(defaultOntologyPath), { mode: 0o600, flag: "wx" });
    // Publish the complete file without replacing a user's concurrent creation.
    try { await link(yaml, target); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

/** Shared read-only browser UI plus token-protected fixed-action API, all loopback-only. */
export async function startService(path: string, idleMs = IDLE_MS, port = servicePort(), startupSignal?: AbortSignal, seedDefault = false) {
  startupSignal?.throwIfAborted();
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid knowledge graph service port");
  const semantic = semanticEnabled();
  const graph = new GraphStore(path, ONTOLOGY, semantic ? embedLocally : undefined);
  const token = randomBytes(24).toString("hex");
  let active = 0;
  let lastUse = Date.now();
  let stopping = false;
  let shutdown: Promise<void> | undefined;
  const browser = explorerEnabled() ? await createExplorerHandler(signal => graph.explorerSnapshot(signal), "/", () => `http://127.0.0.1:${endpoint.port}`) : undefined;
  const server = createServer(async (req, res) => {
    const reply = (status: number, data: unknown) => {
      if (res.destroyed || res.headersSent) return;
      const body = JSON.stringify(data, (_key, value) => typeof value === "bigint" ? Number(value) : value);
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(body);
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
      lastUse = Date.now(); reply(200, { version: SERVICE_VERSION, database: path, pid: process.pid, explorer: !!browser, semantic, ontology: fingerprint(graph.ontology) }); return;
    }
    if (!((req.url === "/execute" && req.method === "POST") || (req.url === "/snapshot" && req.method === "GET"))) {
      reply(404, { error: "Not found" }); return;
    }
    if (active >= 128) { reply(503, { error: "Knowledge graph service queue is full" }); return; }
    active++;
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on("close", onClose);
    try {
      let input: GraphInput | undefined;
      if (req.method === "POST") {
        if (req.headers["content-type"] !== "application/json") { reply(415, { error: "Expected JSON" }); return; }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 128 * 1024) { reply(413, { error: "Request exceeds 128 KiB" }); return; }
          chunks.push(chunk);
        }
        input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const inputError = toolInputError(input);
        if (inputError) throw new Error(inputError);
      }
      if (input?.action === "semantic_search") res.setTimeout(SEMANTIC_TIMEOUT_MS);
      controller.signal.throwIfAborted();
      const data = input ? await graph.execute(input, controller.signal) : await graph.snapshot(controller.signal);
      reply(200, data);
    } catch (error) { reply(400, { error: error instanceof Error ? error.message : String(error) }); }
    finally { active--; lastUse = Date.now(); res.removeListener("close", onClose); }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.timeout = 30_000;
  const endpoint: ServiceEndpoint = { version: SERVICE_VERSION, database: path, pid: process.pid, port: 0, token };
  const temporary = `${descriptorPath(path)}.${process.pid}.tmp`;
  let published = false;
  try {
    // Open and validate before announcing readiness. Keep LadybugDB's native writer lock intact.
    startupSignal?.throwIfAborted();
    // Finish open/DDL and its manifest together even if startup is interrupted.
    await graph.execute({ action: "search", limit: 1 });
    startupSignal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => reject(error.code === "EADDRINUSE"
        ? new Error(`Knowledge graph HTTP port ${port} is already in use. Set MNEMOS_PORT to a different port for this database; no random-port fallback is performed.`)
        : error);
      server.once("error", onError);
      server.listen(port, "127.0.0.1", () => { server.removeListener("error", onError); resolve(); });
    });
    endpoint.port = (server.address() as import("node:net").AddressInfo).port;
    startupSignal?.throwIfAborted();
    if (seedDefault) {
      await seedOntology(path);
      if (fingerprint(loadDatabaseOntology(path)) !== fingerprint(graph.ontology)) {
        throw new Error("Knowledge graph ontology changed during startup; reload before starting the service");
      }
      startupSignal?.throwIfAborted();
    }
    await writeFile(temporary, JSON.stringify(endpoint), { mode: 0o600, flag: "wx" });
    startupSignal?.throwIfAborted();
    await rename(temporary, descriptorPath(path));
    published = true;
    startupSignal?.throwIfAborted();
  } catch (error) {
    server.close();
    await graph.close();
    await rm(temporary, { force: true });
    if (published && (await readEndpoint(path))?.token === token) await rm(descriptorPath(path), { force: true });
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

export async function runService(path: string, expectedOntology: string | undefined, startupSignal?: AbortSignal) {
  process.umask(0o077);
  try {
    // Validate the daemon's loaded configuration before GraphStore can open storage or run DDL.
    if (fingerprint(ONTOLOGY) !== expectedOntology) {
      throw new Error("Knowledge graph ontology changed since the client loaded it; reload before starting the service");
    }
    const service = await startService(path, IDLE_MS, servicePort(), startupSignal, mnemosEnv("ONTOLOGY") === undefined);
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
