import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { canonicalDatabase, processAlive, readEndpoint, SEMANTIC_TIMEOUT_MS, serviceRequest, type ServiceEndpoint } from "./service-protocol.js";

export const serviceCommands = ["start", "status", "stop", "restart"] as const;

function sameOwner(current: ServiceEndpoint | undefined, expected: ServiceEndpoint) {
  return current?.token === expected.token && current.pid === expected.pid && current.port === expected.port && current.version === expected.version;
}

async function inspect(path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const database = await canonicalDatabase(path, { createParent: false });
  const endpoint = await readEndpoint(database);
  if (!endpoint) return { info: { state: "stopped", database } } as const;
  if (!processAlive(endpoint.pid)) return { info: { state: "stale", database } } as const;
  const { pid, port, version } = endpoint;
  const unverified = { endpoint: undefined, info: { state: "unverified", database, pid, port, version } } as const;
  try {
    const health = await serviceRequest(endpoint, "/health", undefined, signal, 2_000) as {
      pid?: unknown; database?: unknown; version?: unknown; explorer?: unknown; semantic?: unknown;
    } | null;
    if (!health || health.pid !== pid || health.database !== database || health.version !== version) return unverified;
    if (!sameOwner(await readEndpoint(database), endpoint)) return unverified;
    return { endpoint, info: {
      state: "running", database, pid, port, version,
      ...(typeof health.explorer === "boolean" ? { explorer: health.explorer } : {}),
      ...(typeof health.semantic === "boolean" ? { semantic: health.semantic } : {}),
    } } as const;
  } catch {
    signal.throwIfAborted();
    return unverified;
  }
}

export async function serviceStatus(path: string, signal: AbortSignal) {
  return (await inspect(path, signal)).info;
}

async function verifyProcess(endpoint: ServiceEndpoint) {
  // SIGTERM is graceful on supported Linux owners. Require OS evidence in
  // addition to HTTP identity: a stale descriptor could contain a reused PID.
  if (process.platform !== "linux") throw new Error("Verified service shutdown is supported on Linux only");
  const args = (await readFile(`/proc/${endpoint.pid}/cmdline`, "utf8")).split("\0");
  if (basename(args[1] ?? "") !== "service-bootstrap.mjs" || args[2] !== endpoint.database) {
    throw new Error("Could not verify the Mnemos owner process; no signal sent");
  }
}

export async function stopOwner(path: string, signal: AbortSignal) {
  const inspection = await inspect(path, signal);
  const { state, database } = inspection.info;
  if (state === "unverified") throw new Error("Could not verify the Mnemos owner via its health endpoint; no signal sent");
  const { endpoint } = inspection;
  if (!endpoint) return { state: "stopped", database, stopped: false } as const;
  await verifyProcess(endpoint);
  if (!sameOwner(await readEndpoint(database), endpoint)) throw new Error("Mnemos owner changed before shutdown; no signal sent");
  signal.throwIfAborted();
  process.kill(endpoint.pid, "SIGTERM");
  // Don't hold the startup lock: the owner needs it to finish shutdown.
  // The descriptor is removed only after closing the server and database.
  const deadline = performance.now() + SEMANTIC_TIMEOUT_MS + 5_000;
  for (;;) {
    signal.throwIfAborted();
    const current = await readEndpoint(database);
    if (!current) return { state: "stopped", database, stopped: true } as const;
    if (!sameOwner(current, endpoint)) throw new Error("Another Mnemos owner started during shutdown; run service status");
    if (!processAlive(endpoint.pid)) throw new Error("Mnemos owner exited without completing graceful shutdown");
    if (performance.now() >= deadline) throw new Error("Timed out waiting for the Mnemos owner to shut down; no forced kill attempted");
    await delay(50, undefined, { signal });
  }
}
