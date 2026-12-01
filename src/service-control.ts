import { fork } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { fingerprint, loadDatabaseOntology, type Ontology } from "./config.js";
import { mnemosEnv } from "./env.js";
import { canonicalDatabasePath } from "./paths.js";
import { descriptorPath, explorerEnabled, processAlive, readEndpoint, readServiceHealth, requireServiceVersion, semanticEnabled, SEMANTIC_TIMEOUT_MS, servicePort, startupLock, type ServiceEndpoint } from "./service-protocol.js";

export const serviceCommands = ["start", "status", "stop", "restart"] as const;

async function launch(path: string, ontologyPath: string | undefined, expectedOntology: string, explorer: boolean, signal: AbortSignal): Promise<ServiceEndpoint> {
  signal.throwIfAborted();
  const child = fork(fileURLToPath(new URL("./service-bootstrap.mjs", import.meta.url)), [path, expectedOntology], {
    detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: [],
    // Bun hosts must never load Ladybug's Node native binding in-process.
    execPath: mnemosEnv("NODE") ?? ((process.versions as Record<string, string>).bun ? "node" : process.execPath),
    env: {...process.env, MNEMOS_DB: path, MNEMOS_ONTOLOGY: ontologyPath, MNEMOS_EXPLORER: explorer ? "1" : "0"},
  });
  const exited = new Promise<void>(resolve => child.once("close", () => resolve()));
  try {
    return await new Promise<ServiceEndpoint>((resolve, reject) => {
      let started = false;
      const abort = () => {
        if (!started) finish(signal.reason); // The bootstrap can't open storage yet.
        else if (child.connected) child.send({ startup: "cancel" }, () => {});
      };
      const timer = setTimeout(() => finish(signal.aborted ? signal.reason : new Error("Knowledge graph service startup timed out")), 20_000);
      const fail = (error: Error) => finish(signal.aborted ? signal.reason : error);
      const exit = (code: number | null, sig: NodeJS.Signals | null) => fail(new Error(`Knowledge graph service exited during startup (${sig ?? code})`));
      const ready = (message: { startup?: string; error?: string; endpoint?: ServiceEndpoint }) => {
        if (!started && message?.startup === "booted") {
          if (signal.aborted) { abort(); return; }
          started = true;
          child.send({ startup: "open" }, error => { if (error) fail(error); });
        } else if (started && message?.endpoint?.pid === child.pid && message.endpoint?.database === path) finish(undefined, message.endpoint);
        else fail(new Error(message?.error ?? "Invalid knowledge graph service startup response"));
      };
      const finish = (error?: unknown, endpoint?: ServiceEndpoint) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        child.off("exit", exit);
        child.off("message", ready);
        if (endpoint) resolve(endpoint); else reject(error);
      };
      child.on("error", fail);
      child.once("exit", exit);
      child.on("message", ready);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  } catch (error) {
    // Still under the startup lock. Graceful shutdown would try to take this
    // same lock, so terminate only our unready child and wait for it to exit.
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    if (child.pid) {
      const descriptor = descriptorPath(path);
      await rm(`${descriptor}.${child.pid}.tmp`, { force: true });
      if ((await readEndpoint(path))?.pid === child.pid) await rm(descriptor, { force: true });
    }
    throw error;
  } finally {
    if (child.connected) child.disconnect();
    child.unref();
  }
}

/** Only lifecycle commands use this path; regular clients do not take the startup lock. */
export async function startOwner(path: string, signal: AbortSignal, options: { restart?: boolean; ontologyPath?: string; ontology?: Ontology } = {}) {
  signal.throwIfAborted();
  const port = servicePort();
  const explorer = explorerEnabled();
  const configured = options.ontologyPath ?? mnemosEnv("ONTOLOGY");
  const ontologyPath = configured !== undefined ? resolve(configured) : undefined;
  const ontology = fingerprint(options.ontology ?? loadDatabaseOntology(path, ontologyPath));
  // Validate launch configuration before stopping a healthy owner.
  const selected = canonicalDatabasePath(path);
  if (options.restart) await stopOwner(selected, signal);
  await mkdir(dirname(selected), { recursive: true, mode: 0o700 });
  const database = canonicalDatabasePath(selected);
  const release = await startupLock(database, signal);
  try {
    signal.throwIfAborted();
    const existing = await readEndpoint(database);
    if (!existing || !processAlive(existing.pid)) return await launch(database, ontologyPath, ontology, explorer, signal);
    requireServiceVersion(existing);
    if (port !== 0 && existing.port !== port) throw new Error(`The service is running on port ${existing.port}, not ${port}; use service restart to change it`);
    const health = await readServiceHealth(existing, signal);
    if (health.ontology !== ontology) throw new Error("Knowledge graph ontology differs from shared daemon; restart the owner and reload clients with matching configuration");
    if (health.semantic !== semanticEnabled()) throw new Error("The running owner does not match MNEMOS_SEMANTIC; use service restart to apply it");
    if (health.explorer !== explorer) throw new Error("The running owner does not match MNEMOS_EXPLORER; use service restart to apply it");
    return existing;
  } finally { await release(); }
}

function sameOwner(current: ServiceEndpoint | undefined, expected: ServiceEndpoint) {
  return current?.token === expected.token && current.pid === expected.pid && current.port === expected.port && current.version === expected.version;
}

async function inspect(path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const database = canonicalDatabasePath(path);
  const endpoint = await readEndpoint(database);
  if (!endpoint) return { info: { state: "stopped", database } } as const;
  if (!processAlive(endpoint.pid)) return { info: { state: "stale", database } } as const;
  const { pid, port, version } = endpoint;
  const unverified = { endpoint: undefined, info: { state: "unverified", database, pid, port, version } } as const;
  try {
    const health = await readServiceHealth(endpoint, signal);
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
