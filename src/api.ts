import { toolInputError, validToolInput } from "./tool-contract.js";
import { SharedGraphStore } from "./shared-store.js";
import { databasePath } from "./paths.js";
import { ONTOLOGY } from "./ontology.js";
import { fingerprint } from "./config.js";
export function boundedText(text: string, action?: string) {
  const lines = text.split("\n").slice(0, 1499).join("\n");
  const clipped = Buffer.from(lines).subarray(0, 39 * 1024).toString("utf8");
  return clipped === text ? text : clipped + (action === "schema"
    ? "\n[Output truncated; run knowledge-graph schema with matching ontology settings for complete JSON.]"
    : "\n[Output truncated; narrow query or lower limit.]");
}
export class GraphClient {
  private store?: SharedGraphStore;
  getStore(cwd: string) {
    const path = databasePath(cwd);
    if (this.store && this.store.path !== path) throw new Error("Knowledge graph path changed; reload before using another database");
    if (!this.store) {
      const candidate = new SharedGraphStore(path);
      if (fingerprint(candidate.ontology) !== fingerprint(ONTOLOGY)) throw new Error("Ontology changed since tool registration; reload");
      this.store = candidate;
    }
    return this.store;
  }
  /** Unbounded structured result for machine adapters; shares validation and ownership. */
  async executeData(input: unknown, cwd: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!validToolInput(input)) throw new Error(toolInputError(input));
    return this.getStore(cwd).execute(input, signal);
  }
  async execute(input: unknown, cwd: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!validToolInput(input)) throw new Error(toolInputError(input));
    const store = this.getStore(cwd);
    const data = await store.execute(input, signal);
    const serialized = JSON.stringify(data, (_key, value) => typeof value === "bigint" ? Number(value) : value, 2);
    const text = boundedText(serialized, input.action);
    return { content: [{ type: "text" as const, text }], details: { database: store.path, truncated: text !== serialized } };
  }
  async close() { const store = this.store; this.store = undefined; await store?.close(); }
}
