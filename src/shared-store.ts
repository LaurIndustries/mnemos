import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { renderedSchema, type GraphInput } from "./ontology.js";
import { defaultOntologyPath, fingerprint, loadOntology } from "./config.js";
import type { ConditionalResult, GraphSnapshot, GraphState } from "./store.js";
import { canonicalDatabase, explorerEnabled, processAlive, readEndpoint, SERVICE_VERSION, servicePort, serviceRequest, startupLock, type ServiceEndpoint } from "./service-protocol.js";

async function launch(path: string, ontologyPath: string, expectedOntology: string): Promise<ServiceEndpoint> {
  const child = fork(fileURLToPath(new URL("./service-bootstrap.mjs", import.meta.url)), [path, expectedOntology], {
    detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: [],
    // Bun hosts must never load Ladybug's Node native binding in-process.
    execPath: process.env.PI_KNOWLEDGE_GRAPH_NODE ?? ((process.versions as Record<string, string>).bun ? "node" : process.execPath),
    env: {...process.env, PI_KNOWLEDGE_GRAPH_ONTOLOGY: ontologyPath},
  });
  try {
    return await new Promise<ServiceEndpoint>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("Knowledge graph service startup timed out"));
      }, 20_000);
      const finish = (error?: Error, endpoint?: ServiceEndpoint) => {
        clearTimeout(timer);
        child.removeAllListeners();
        if (error) reject(error); else resolve(endpoint!);
      };
      child.once("error", (error) => finish(error));
      child.once("exit", (code, signal) => finish(new Error(`Knowledge graph service exited during startup (${signal ?? code})`)));
      child.once("message", (message: any) => {
        if (message.error) finish(new Error(message.error));
        else finish(undefined, message.endpoint);
      });
    });
  } finally {
    if (child.connected) child.disconnect();
    child.unref();
  }
}

/** Lazy client. The service, not a Pi session, owns the native database connection. */
export class SharedGraphStore {
  readonly path: string;
  private closed = false;
  private canonical?: Promise<string>;
  private controllers = new Set<AbortController>();

  readonly ontology;
  readonly ontologyPath: string;
  constructor(path: string, ontologyPath = process.env.PI_KNOWLEDGE_GRAPH_ONTOLOGY ?? defaultOntologyPath) {
    this.path = resolve(path); this.ontologyPath = resolve(ontologyPath); this.ontology = loadOntology(this.ontologyPath);
  }

  private async endpoint(signal: AbortSignal, requireRefresh = false): Promise<ServiceEndpoint> {
    const port = servicePort();
    const path = await (this.canonical ??= canonicalDatabase(this.path));
    signal.throwIfAborted();
    const release = await startupLock(path);
    try {
      signal.throwIfAborted();
      const existing = await readEndpoint(path);
      if (existing && processAlive(existing.pid)) {
        if (existing.version !== SERVICE_VERSION) throw new Error("Knowledge graph service version changed; stop the old service before restarting");
        if (port !== 0 && existing.port !== port) throw new Error(`Knowledge graph service is running on port ${existing.port}, but port ${port} is configured. Stop the old service before restarting, or set PI_KNOWLEDGE_GRAPH_PORT=${existing.port}.`);
        // Never replace a live but unresponsive process or bypass its database writer lock.
        const health = await serviceRequest(existing, "/health", undefined, signal, 2_000) as { capabilities?: string[]; ontology?: string; explorer?: boolean };
        if (Boolean(health.explorer) !== explorerEnabled()) {
          throw new Error("Knowledge graph explorer setting differs from the running owner; stop it and restart all clients with matching PI_KNOWLEDGE_GRAPH_EXPLORER settings");
        }
        if (requireRefresh && !health.capabilities?.includes("conditional-refresh")) throw new Error("Shared owner predates conditional refresh; stop the old owner and restart it before applying updates");
        if (health.ontology !== fingerprint(this.ontology)) throw new Error("Knowledge graph ontology differs from shared daemon; stop the owner and reload all clients with matching configuration");
        return existing;
      }
      const endpoint = await launch(path, this.ontologyPath, fingerprint(this.ontology));
      const health = await serviceRequest(endpoint, "/health", undefined, signal) as {ontology?: string};
      if (health.ontology !== fingerprint(this.ontology)) throw new Error("Knowledge graph ontology changed during daemon startup; reload");
      return endpoint;
    } finally { await release(); }
  }

  private async request(route: string, input?: GraphInput | { input: GraphInput; expected: GraphState }, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) throw new Error("Knowledge graph is closed");
    const controller = new AbortController();
    this.controllers.add(controller);
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      combined.throwIfAborted();
      const endpoint = await this.endpoint(combined, route === "/refresh");
      combined.throwIfAborted();
      return await serviceRequest(endpoint, route, input, combined);
    } finally { this.controllers.delete(controller); }
  }

  execute(input: GraphInput, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("Knowledge graph is closed"));
    signal?.throwIfAborted();
    // Schema inspection does not create directories or start a process.
    if (input.action === "schema") return Promise.resolve(renderedSchema(this.ontology));
    return this.request("/execute", input, signal);
  }

  executeConditional(input: GraphInput, expected: GraphState, signal?: AbortSignal): Promise<ConditionalResult> {
    return this.request("/refresh", { input, expected }, signal) as Promise<ConditionalResult>;
  }

  snapshot(): Promise<GraphSnapshot> { return this.request("/snapshot") as Promise<GraphSnapshot>; }

  /** Ensure the service is running and return its plain shared browser URL. */
  async url(): Promise<string> {
    if (this.closed) throw new Error("Knowledge graph is closed");
    if (!explorerEnabled()) throw new Error("Graph explorer is disabled. Set PI_KNOWLEDGE_GRAPH_EXPLORER=1 before starting the graph owner.");
    const controller = new AbortController();
    this.controllers.add(controller);
    try {
      const endpoint = await this.endpoint(controller.signal);
      controller.signal.throwIfAborted();
      return `http://127.0.0.1:${endpoint.port}/`;
    } finally { this.controllers.delete(controller); }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
    // Do not terminate the shared service: other sessions may be using it.
  }
}
