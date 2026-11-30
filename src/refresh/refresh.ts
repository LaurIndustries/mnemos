import { isDeepStrictEqual } from "node:util";
import type { ConditionalResult, Entity, GraphEdge, GraphSnapshot, GraphState } from "../store.js";
import type { GraphInput } from "../ontology.js";
import { edgeKey, type Domain, type Inventory } from "./inventory.js";

export interface Owned<T> { state: T; domains: Domain[] }
export interface Manifest {
  version: 1;
  database: string;
  nodes: Record<string, Owned<Entity>>;
  edges: Record<string, Owned<GraphEdge>>;
}
export interface Operation { input: GraphInput; expected: GraphState; own: boolean; domains: Domain[] }
export interface RefreshPlan {
  operations: Operation[];
  manifest: Manifest;
  issues: string[];
  missingUnmanagedNodes: string[];
  missingUnmanagedEdges: string[];
}
export interface RefreshClient { executeConditional(input: GraphInput, expected: GraphState, signal?: AbortSignal): Promise<ConditionalResult> }
export const emptyManifest = (database: string): Manifest => ({ version: 1, database, nodes: {}, edges: {} });
const same = (current: GraphState, owned?: Owned<GraphState>) => !!owned && isDeepStrictEqual(current, owned.state);
const changedFields = (input: GraphInput, current: Entity) => Object.entries(input).some(([key, value]) => key !== "action" && value !== undefined && !isDeepStrictEqual(value, current[key as keyof Entity]));

/** Legacy/manual facts are never adopted. Edited owned facts lose ownership rather than being clobbered. */
export function buildPlan(snapshot: GraphSnapshot, inventory: Inventory, prior: Manifest): RefreshPlan {
  if (snapshot.truncated) throw new Error("Refresh requires a complete snapshot; graph exceeds the 1000-node/4000-edge API cap. No pruning or writes were attempted.");
  if (prior.version !== 1 || prior.database !== snapshot.database) throw new Error("Ownership manifest belongs to a different database/version");
  const manifest: Manifest = structuredClone(prior);
  const operations: Operation[] = [];
  const issues = [...inventory.issues];
  const nodes = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const edges = new Map(snapshot.edges.map((e) => [edgeKey(e.from, e.edge_type, e.to), e]));
  for (const [id, owned] of Object.entries(manifest.nodes)) {
    const current = nodes.get(id);
    if (current && !same(current, owned)) { delete manifest.nodes[id]; issues.push(`Released ownership of edited entity: ${id}`); }
  }
  for (const [key, owned] of Object.entries(manifest.edges)) {
    const current = edges.get(key);
    if (current && !same(current, owned)) { delete manifest.edges[key]; issues.push(`Released ownership of edited relationship: ${key}`); }
  }
  const domains = (fresh: Domain[], old?: Owned<GraphState>) => [...new Set([...fresh, ...(old?.domains.filter((d) => !inventory.complete[d]) ?? [])])];
  for (const [id, fact] of inventory.nodes) {
    const current = nodes.get(id) ?? null;
    if (current && current.entity_type !== fact.input.entity_type) { issues.push(`Entity ID/type conflict: ${id}`); continue; }
    const owned = manifest.nodes[id];
    const input = { ...fact.input };
    if (current && !owned) {
      // Preserve manual labels, descriptions, evidence, stage, and immutable kinds.
      input.name = current.name;
      delete input.description; delete input.source; delete input.stage;
      if (input.entity_type === "Repo") input.kind = current.kind!;
    }
    const scope = domains(fact.domains, owned);
    if (owned) owned.domains = scope;
    if (!current || changedFields(input, current)) operations.push({ input, expected: current, own: !current || !!owned, domains: scope });
  }
  for (const [key, fact] of inventory.edges) {
    const current = edges.get(key) ?? null;
    const owned = manifest.edges[key];
    if (current && !owned) continue; // Preserve all manual edge evidence/labels.
    const scope = domains(fact.domains, owned);
    if (owned) owned.domains = scope;
    if (!current || current.description !== fact.input.description || current.source !== fact.input.source) {
      operations.push({ input: fact.input, expected: current, own: true, domains: scope });
    }
  }
  // Remove owned relationships first. Entity CAS refuses deletion if ANY relationship remains.
  for (const [key, owned] of Object.entries(manifest.edges)) {
    if (inventory.edges.has(key) || inventory.protectedEdgesFrom.has(owned.state.from) || owned.domains.some((d) => !inventory.complete[d])) continue;
    const state = edges.get(key);
    if (!state) { delete manifest.edges[key]; continue; }
    operations.push({ input: { action: "delete_edge", from: state.from, to: state.to, edge_type: state.edge_type as GraphInput["edge_type"] }, expected: state, own: true, domains: owned.domains });
  }
  for (const [id, owned] of Object.entries(manifest.nodes)) {
    if (inventory.nodes.has(id) || owned.domains.some((d) => !inventory.complete[d])) continue;
    const state = nodes.get(id);
    if (!state) { delete manifest.nodes[id]; continue; }
    operations.push({ input: { action: "delete_entity", id }, expected: state, own: true, domains: owned.domains });
  }
  return { operations, manifest, issues,
    missingUnmanagedNodes: snapshot.nodes.filter((n) => !inventory.nodes.has(n.id) && !prior.nodes[n.id]).map((n) => n.id),
    missingUnmanagedEdges: snapshot.edges.filter((e) => { const key = edgeKey(e.from, e.edge_type, e.to); return !inventory.edges.has(key) && !prior.edges[key]; }).map((e) => edgeKey(e.from, e.edge_type, e.to)) };
}

export async function applyPlan(client: RefreshClient, plan: RefreshPlan, persist: (manifest: Manifest, pending?: Operation) => Promise<void>, signal?: AbortSignal) {
  let applied = 0;
  const conflicts: { input: GraphInput; reason: string }[] = [];
  await persist(plan.manifest);
  for (const op of plan.operations) {
    signal?.throwIfAborted();
    await persist(plan.manifest, op); // Durable pending marker before the request (no blind retries).
    const result = await client.executeConditional(op.input, op.expected, signal);
    const entity = op.input.action.endsWith("entity");
    const key = entity ? op.input.id! : edgeKey(op.input.from!, op.input.edge_type!, op.input.to!);
    const collection = entity ? plan.manifest.nodes : plan.manifest.edges;
    if (!result.applied) {
      conflicts.push({ input: op.input, reason: result.reason ?? "Concurrent change" });
      if (result.reason !== "Entity still has relationships; refusing detach deletion") delete collection[key];
    } else {
      applied++;
      if (op.input.action.startsWith("delete")) delete collection[key];
      else if (op.own && result.state) {
        if (entity) plan.manifest.nodes[key] = { state: result.state as Entity, domains: op.domains };
        else plan.manifest.edges[key] = { state: result.state as GraphEdge, domains: op.domains };
      }
    }
    await persist(plan.manifest); // Clears pending only after ownership is durable.
  }
  return { applied, conflicts };
}
