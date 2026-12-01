import { fork } from "node:child_process";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { renderedSchema, type GraphInput } from "./ontology.js";
import { fingerprint, loadDatabaseOntology } from "./config.js";
import { mnemosEnv } from "./env.js";
import type { GraphSnapshot } from "./store.js";
import { canonicalDatabase, descriptorPath, explorerEnabled, processAlive, readEndpoint, SEMANTIC_TIMEOUT_MS, SERVICE_VERSION, servicePort, serviceRequest, startupLock, type ServiceEndpoint } from "./service-protocol.js";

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

/** Lazy client. The service, not a Pi session, owns the native database connection. */
export class SharedGraphStore {
  readonly path: string;
  private closed = false;
  private explorerOptedIn = false;
  private canonical?: Promise<string>;
  private controllers = new Set<AbortController>();

  readonly ontology;
  readonly ontologyPath?: string;
  constructor(path: string, ontologyPath = mnemosEnv("ONTOLOGY")) {
    this.path = resolve(path);
    if (ontologyPath !== undefined) this.ontologyPath = resolve(ontologyPath);
    this.ontology = loadDatabaseOntology(this.path, this.ontologyPath);
  }

  private async endpoint(signal: AbortSignal, { optIn = false } = {}): Promise<ServiceEndpoint> {
    const port = servicePort();
    const canonical = this.canonical ??= canonicalDatabase(this.path);
    let path: string;
    try { path = await canonical; }
    catch (error) {
      if (this.canonical === canonical) this.canonical = undefined;
      throw error;
    }
    signal.throwIfAborted();
    const release = await startupLock(path, signal);
    try {
      signal.throwIfAborted();
      const explorer = optIn || this.explorerOptedIn || explorerEnabled();
      const existing = await readEndpoint(path);
      signal.throwIfAborted();
      const running = existing && processAlive(existing.pid) ? existing : undefined;
      if (running) {
        if (running.version !== SERVICE_VERSION) throw new Error("Knowledge graph service version changed; stop the old service before restarting");
        if (port !== 0 && running.port !== port) throw new Error(`Knowledge graph service is running on port ${running.port}, but port ${port} is configured. Stop the old service before restarting, or set MNEMOS_PORT=${running.port}.`);
      }
      // Never replace a live but unresponsive process or bypass its database writer lock.
      const ontology = fingerprint(this.ontology);
      if (!running) {
        const endpoint = await launch(path, this.ontologyPath, ontology, explorer, signal);
        // The bootstrap validates the ontology and sends readiness only after
        // binding and publishing the descriptor. Cancellation is now too late.
        if (optIn) this.explorerOptedIn = true;
        return endpoint;
      }
      const health = await serviceRequest(running, "/health", undefined, signal, 2_000) as {
        ontology?: string; explorer?: boolean;
      };
      if (Boolean(health.explorer) !== explorer) {
        throw new Error(explorer
          ? "Knowledge graph explorer setting differs: the running owner is private. Stop the owner before enabling the explorer."
          : "Knowledge graph explorer setting differs: the running owner stays opted in until stopped. Set MNEMOS_EXPLORER=1 to attach, or stop it and restart with the explorer off.");
      }
      if (health.ontology !== ontology) throw new Error("Knowledge graph ontology differs from shared daemon; stop the owner and reload all clients with matching configuration");
      // Retain an explicit opt-in only after it successfully reaches a matching owner.
      if (optIn) this.explorerOptedIn = true;
      return running;
    } finally { await release(); }
  }

  private async request(route: string, input?: GraphInput, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) throw new Error("Knowledge graph is closed");
    const controller = new AbortController();
    this.controllers.add(controller);
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      combined.throwIfAborted();
      const endpoint = await this.endpoint(combined);
      combined.throwIfAborted();
      return await serviceRequest(endpoint, route, input, combined, input?.action === "semantic_search" ? SEMANTIC_TIMEOUT_MS : undefined);
    } finally { this.controllers.delete(controller); }
  }

  async execute(input: GraphInput, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) throw new Error("Knowledge graph is closed");
    signal?.throwIfAborted();
    // Schema inspection does not create directories or start a process.
    if (input.action === "schema") return renderedSchema(this.ontology);
    return this.request("/execute", input, signal);
  }

  /** Explicit CLI startup uses the same locking and checks as on-demand startup. */
  async start(signal: AbortSignal): Promise<void> {
    if (this.closed) throw new Error("Knowledge graph is closed");
    await this.endpoint(signal);
  }

  snapshot(): Promise<GraphSnapshot> { return this.request("/snapshot") as Promise<GraphSnapshot>; }

  /** Return the explorer URL. An explicit command can opt this client into the explorer. */
  async url({ signal, optIn = false }: { signal?: AbortSignal; optIn?: boolean } = {}): Promise<string> {
    if (this.closed) throw new Error("Knowledge graph is closed");
    if (!optIn && !this.explorerOptedIn && !explorerEnabled()) throw new Error("Graph explorer is disabled. Set MNEMOS_EXPLORER=1 before starting the graph owner.");
    const controller = new AbortController();
    this.controllers.add(controller);
    try {
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      combined.throwIfAborted();
      const endpoint = await this.endpoint(combined, { optIn });
      return `http://127.0.0.1:${endpoint.port}/`;
    } finally { this.controllers.delete(controller); }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
    // Do not terminate the shared service: other sessions may be using it.
  }
}
