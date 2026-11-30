import { mkdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { request } from "node:http";
import lockfile from "proper-lockfile";

// v5 requires an explicit opt-in before serving the unauthenticated explorer.
export const SERVICE_VERSION = 5;
export const explorerEnabled = () => process.env.PI_KNOWLEDGE_GRAPH_EXPLORER === "1";
// Keep the shared browser URL available; explicit positive values are used by idle tests.
export const IDLE_MS = 0;
// 7432 is reserved for pi-extensible-workflows' trajectory server.
export const DEFAULT_SERVICE_PORT = 7450;

/** Zero explicitly requests an ephemeral port (useful for isolated tests/services). */
export function servicePort(value = process.env.PI_KNOWLEDGE_GRAPH_PORT): number {
  if (value === undefined) return DEFAULT_SERVICE_PORT;
  if (!/^\d+$/.test(value) || !Number.isInteger(Number(value)) || Number(value) > 65535) {
    throw new Error("PI_KNOWLEDGE_GRAPH_PORT must be an integer from 0 to 65535 (default 7450)");
  }
  return Number(value);
}
export interface ServiceEndpoint { version: number; database: string; pid: number; port: number; token: string }
export const descriptorPath = (path: string) => `${path}.service.json`;

/** Resolve aliases before choosing the service identity, including new databases. */
export async function canonicalDatabase(path: string): Promise<string> {
  path = resolve(path);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try { return await realpath(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return join(await realpath(dirname(path)), basename(path));
  }
}

export async function readEndpoint(path: string): Promise<ServiceEndpoint | undefined> {
  try {
    const value = JSON.parse(await readFile(descriptorPath(path), "utf8")) as ServiceEndpoint;
    if (value.database !== path || !Number.isInteger(value.pid) || value.pid < 1 ||
        !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
        !/^[a-f0-9]{48}$/.test(value.token)) throw new Error("Invalid knowledge graph service descriptor");
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** Atomic mkdir lock with heartbeat/stale recovery; shared by startup and idle shutdown. */
export function startupLock(path: string): Promise<() => Promise<void>> {
  return lockfile.lock(`${path}.service-start`, {
    realpath: false, stale: 30_000, update: 10_000,
    retries: { retries: 150, minTimeout: 100, maxTimeout: 200, randomize: true },
  });
}

/** No automatic retries: a lost response may already represent a committed mutation. */
export function serviceRequest(endpoint: ServiceEndpoint, route: string, input?: unknown, signal?: AbortSignal, timeout = 30_000): Promise<unknown> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const body = input === undefined ? undefined : JSON.stringify(input);
    const req = request({
      hostname: "127.0.0.1", port: endpoint.port, path: route,
      method: body === undefined ? "GET" : "POST", signal,
      headers: { Authorization: `Bearer ${endpoint.token}`, Connection: "close",
        ...(body === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }) },
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 64 * 1024 * 1024) { res.destroy(new Error("Knowledge graph service response exceeds 64 MiB")); return; }
        chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => {
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (res.statusCode !== 200) reject(new Error(value.error ?? `Knowledge graph service HTTP ${res.statusCode}`));
          else resolve(value);
        } catch (error) { reject(error); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error("Knowledge graph service request timed out; mutation outcome may be unknown")), timeout);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
    req.end(body);
  });
}
