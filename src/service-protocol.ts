import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import lockfile from "proper-lockfile";
import { mnemosEnv } from "./env.js";

export const SERVICE_VERSION = 6;
export const SEMANTIC_TIMEOUT_MS = 180_000;
export const explorerEnabled = (value = mnemosEnv("EXPLORER")) => value === undefined || value === "1";
export const semanticEnabled = (value = process.env.MNEMOS_SEMANTIC) => value === undefined || value === "1";
// Keep the shared browser URL available; explicit positive values are used by idle tests.
export const IDLE_MS = 0;
// 7432 is reserved for pi-extensible-workflows' trajectory server.
export const DEFAULT_SERVICE_PORT = 7450;

/** Zero explicitly requests an ephemeral port (useful for isolated tests/services). */
export function servicePort(value = mnemosEnv("PORT")): number {
  if (value === undefined) return DEFAULT_SERVICE_PORT;
  if (!/^\d+$/.test(value) || !Number.isInteger(Number(value)) || Number(value) > 65535) {
    throw new Error("MNEMOS_PORT must be an integer from 0 to 65535 (default 7450)");
  }
  return Number(value);
}
export interface ServiceEndpoint { version: number; database: string; pid: number; port: number; token: string }
export const descriptorPath = (path: string) => `${path}.service.json`;

export async function readEndpoint(path: string): Promise<ServiceEndpoint | undefined> {
  try {
    const value = JSON.parse(await readFile(descriptorPath(path), "utf8")) as ServiceEndpoint | null;
    if (!value || value.database !== path || !Number.isSafeInteger(value.version) || value.version < 1 ||
        !Number.isInteger(value.pid) || value.pid < 1 || value.pid > 2_147_483_647 ||
        !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
        typeof value.token !== "string" || !/^[a-f0-9]{48}$/.test(value.token)) {
      throw new Error("Invalid knowledge graph service descriptor");
    }
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function requireServiceVersion(endpoint: ServiceEndpoint) {
  if (endpoint.version !== SERVICE_VERSION) throw new Error("Knowledge graph service version changed; run knowledge-graph service restart");
}

export async function readServiceHealth(endpoint: ServiceEndpoint, signal?: AbortSignal) {
  const health = await serviceRequest(endpoint, "/health", undefined, signal, 2_000) as {
    pid?: unknown; database?: unknown; version?: unknown; ontology?: unknown; explorer?: unknown; semantic?: unknown;
  } | null;
  if (!health || health.pid !== endpoint.pid || health.database !== endpoint.database || health.version !== endpoint.version) {
    throw new Error("Could not verify the Mnemos owner via its health endpoint");
  }
  return health;
}

export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** Atomic mkdir lock with heartbeat/stale recovery; shared by startup and idle shutdown. */
export async function startupLock(path: string, signal?: AbortSignal): Promise<() => Promise<void>> {
  const stale = 30_000;
  const deadline = performance.now() + stale + 1_000;
  for (;;) {
    signal?.throwIfAborted();
    let release: () => Promise<void>;
    try {
      release = await lockfile.lock(`${path}.service-start`, { realpath: false, stale, update: 10_000, retries: 0 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || performance.now() >= deadline) throw error;
      await delay(100 + Math.random() * 100, undefined, { signal });
      continue;
    }
    if (signal?.aborted) { await release(); signal.throwIfAborted(); }
    return release;
  }
}

/** No automatic retries: a lost response may already represent a committed mutation. */
export async function serviceRequest(endpoint: ServiceEndpoint, route: string, input?: unknown, signal?: AbortSignal, timeout = 30_000): Promise<unknown> {
  signal?.throwIfAborted();
  const action = (input as { action?: unknown } | undefined)?.action;
  const writes = route === "/execute" && ["upsert_entity", "upsert_edge", "delete_entity", "delete_edge"].some(value => value === action);
  return new Promise((resolve, reject) => {
    let status: number | undefined;
    const transportFailure = (error: Error) => {
      const wrapped = new Error(
        `Knowledge graph service ${route}${status === undefined ? "" : ` HTTP ${status}`}: ${error.message}${writes ? "; mutation outcome may be unknown" : ""}`, { cause: error },
      );
      wrapped.name = error.name;
      if ("code" in error) Object.assign(wrapped, { code: error.code });
      reject(wrapped);
    };
    const body = input === undefined ? undefined : JSON.stringify(input);
    const req = request({
      hostname: "127.0.0.1", port: endpoint.port, path: route,
      method: body === undefined ? "GET" : "POST", signal,
      headers: { Authorization: `Bearer ${endpoint.token}`, Connection: "close",
        ...(body === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }) },
    }, (res) => {
      status = res.statusCode;
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 64 * 1024 * 1024) { res.destroy(new Error("Knowledge graph service response exceeds 64 MiB")); return; }
        chunks.push(chunk);
      });
      res.on("error", transportFailure);
      res.on("end", () => {
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (res.statusCode !== 200) reject(new Error(`Knowledge graph service ${route} HTTP ${res.statusCode}: ${value?.error ?? "Unexpected response"}`));
          else resolve(value);
        } catch (error) { transportFailure(error as Error); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error("request timed out")), timeout);
    req.on("close", () => clearTimeout(timer));
    req.on("error", transportFailure);
    req.end(body);
  });
}
