import { resolve } from "node:path";
import { renderedSchema, type GraphInput } from "./ontology.js";
import { fingerprint, loadDatabaseOntology } from "./config.js";
import { mnemosEnv } from "./env.js";
import { canonicalDatabasePath } from "./paths.js";
import type { GraphSnapshot } from "./store.js";
import { processAlive, readEndpoint, readServiceHealth, requireServiceVersion, SEMANTIC_TIMEOUT_MS, serviceRequest, type ServiceEndpoint } from "./service-protocol.js";

/** Connects to an existing owner. Lifecycle management lives in the CLI. */
export class SharedGraphStore {
  readonly path: string;
  readonly ontology;
  private readonly ontologyFingerprint: string;
  private closed = false;
  private canonical?: string;
  private readonly controllers = new Set<AbortController>();

  constructor(path: string, ontologyPath = mnemosEnv("ONTOLOGY")) {
    this.path = resolve(path);
    this.ontology = loadDatabaseOntology(this.path, ontologyPath);
    this.ontologyFingerprint = fingerprint(this.ontology);
  }

  private async withOwner<T>(
    signal: AbortSignal | undefined,
    run: (endpoint: ServiceEndpoint, signal: AbortSignal, health: Awaited<ReturnType<typeof readServiceHealth>>) => Promise<T> | T,
  ): Promise<T> {
    if (this.closed) throw new Error("Knowledge graph is closed");
    const controller = new AbortController();
    this.controllers.add(controller);
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      combined.throwIfAborted();
      const path = this.canonical ?? canonicalDatabasePath(this.path);
      const endpoint = await readEndpoint(path);
      combined.throwIfAborted();
      if (!endpoint || !processAlive(endpoint.pid)) {
        throw new Error(`No running Mnemos service for ${path}. Run knowledge-graph service start with the same database and ontology settings.`);
      }
      requireServiceVersion(endpoint);
      const health = await readServiceHealth(endpoint, combined);
      if (health.ontology !== this.ontologyFingerprint) {
        throw new Error("Knowledge graph ontology differs from shared daemon. Check that the client and owner use the same ontology, then reload the client. If the YAML changed, restart the owner too.");
      }
      combined.throwIfAborted();
      this.canonical = path;
      return await run(endpoint, combined, health);
    } finally { this.controllers.delete(controller); }
  }

  async execute(input: GraphInput, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) throw new Error("Knowledge graph is closed");
    signal?.throwIfAborted();
    if (input.action === "schema") return renderedSchema(this.ontology);
    return this.withOwner(signal, (endpoint, combined) =>
      serviceRequest(endpoint, "/execute", input, combined, input.action === "semantic_search" ? SEMANTIC_TIMEOUT_MS : undefined),
    );
  }

  snapshot(): Promise<GraphSnapshot> {
    return this.withOwner(undefined, (endpoint, signal) => serviceRequest(endpoint, "/snapshot", undefined, signal) as Promise<GraphSnapshot>);
  }

  /** Return the URL only if the existing owner already serves the explorer. */
  url({ signal }: { signal?: AbortSignal } = {}): Promise<string> {
    return this.withOwner(signal, (endpoint, _combined, health) => {
      if (health.explorer !== true) throw new Error("Graph explorer is disabled. Restart the owner with MNEMOS_EXPLORER unset or set to 1.");
      return `http://127.0.0.1:${endpoint.port}/`;
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
  }
}
