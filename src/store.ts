import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { ONTOLOGY, edgeRules, endpointTypes, renderedSchema } from "./ontology.js";
import { assertCompatible, columns, loadOntology, legacyOntologyPath, sqlType, validateValue, validateOntology, deepFreeze, type Ontology, type Attribute } from "./config.js";
import { isDeepStrictEqual } from "node:util";
import { dirname, resolve } from "node:path";
import lbug, { type LbugValue } from "@ladybugdb/core";
import {
  ACTIONS, GRAPH_SCHEMA,
  optionalText, text, type EntityType, type GraphInput, type RepoKind, type EnvironmentStage,
} from "./ontology.js";

export interface Entity {
  [attribute: string]: unknown;
  id: string;
  entity_type: EntityType;
  name: string;
  kind: RepoKind | null;
  stage: EnvironmentStage | null;
  localPath: string | null;
  gitlabUrl: string | null;
  description: string;
  source: string;
  created_at: string;
  updated_at: string;
}
export interface GraphEdge {
  [attribute: string]: unknown;
  from: string;
  to: string;
  edge_type: string;
  description: string;
  source: string;
  created_at: string;
  updated_at: string;
}
export type GraphState = Entity | GraphEdge | null;
export interface ConditionalResult { applied: boolean; state: GraphState; reason?: string }
export interface GraphSnapshot {
  database: string;
  nodes: Entity[];
  edges: GraphEdge[];
  totalNodes: number;
  totalEdges: number;
  truncated: boolean;
  schema: typeof GRAPH_SCHEMA;
}

const baseColumns: Record<string, Attribute> = { id: {type: "string"}, name: {type: "string"}, created_at: {type: "string"}, updated_at: {type: "string"}, kind: {type: "string"}, stage: {type: "string"}, localPath: {type: "string"}, gitlabUrl: {type: "string"} };
const entityColumns = (alias: string, config: Ontology) => `label(${alias}) AS entity_type, ` + Object.keys({...baseColumns, ...columns(config)}).map(k => `${alias}.${k} AS ${k}`).join(", ");

/** One queued native connection in the shared owner. Handles open on the first operation. */
export class GraphStore {
  readonly path: string;
  private db?: InstanceType<typeof lbug.Database>;
  private conn?: InstanceType<typeof lbug.Connection>;
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;

  readonly ontology: Ontology;
  constructor(path: string, ontology: Ontology = ONTOLOGY) { this.path = resolve(path); this.ontology = deepFreeze(validateOntology(structuredClone(ontology))); }

  private assertType(type: unknown) { if (typeof type !== "string" || !Object.hasOwn(this.ontology.entities, type)) throw new Error(`Unknown entity type: ${type}`); }
  private assertEdge(type: unknown) { if (typeof type !== "string" || !Object.hasOwn(this.ontology.relationships, type)) throw new Error(`Unknown edge type: ${type}`); }
  private endpoints(edge: string, from: Entity, to: Entity, constraints = false) {
    const rel = this.ontology.relationships[edge];
    if (!endpointTypes(rel.from).includes(from.entity_type) || !endpointTypes(rel.to).includes(to.entity_type)) throw new Error(`${edge} does not allow ${from.entity_type} -> ${to.entity_type}`);
    if (constraints) for (const [ep, node] of [[rel.from, from], [rel.to, to]] as const) for (const [key, value] of Object.entries(ep)) if (key !== "entity_type" && (node as any)[key] !== value) throw new Error(`${edge} requires ${String(rel.from.kind ?? JSON.stringify(rel.from))} -> ${String(rel.to.kind ?? JSON.stringify(rel.to))}`);
  }
  private values(p: GraphInput, defs: Record<string, Attribute>, existing?: Record<string, unknown>) {
    const values: Record<string, string | number | boolean> = {...p.attributes};
    for (const key of ["kind", "stage", "localPath", "gitlabUrl", "description", "source"] as const) if (p[key] !== undefined) {
      if (Object.hasOwn(values, key)) throw new Error(`Duplicate attribute ${key}`);
      values[key] = p[key]!;
    }
    for (const [key, value] of Object.entries(values)) {
      if (!Object.hasOwn(defs, key)) throw new Error(`${key} is not allowed here${["kind", "localPath", "gitlabUrl"].includes(key) ? "; Repo-only attributes" : key === "stage" ? "; Environment-only attribute" : ""}`);
      if (key === "kind" && defs[key].enum && !defs[key].enum.includes(value as string)) throw new Error(`Unknown repo kind: ${value}`);
      if (key === "stage" && defs[key].enum && !defs[key].enum.includes(value as string)) throw new Error(`Unknown environment stage: ${value}`);
      validateValue(value, key, defs[key]);
      if (existing && defs[key].immutable && existing[key] !== value) throw new Error(`${key} cannot change`);
    }
    for (const [key, a] of Object.entries(defs)) if (a.required && values[key] === undefined && existing?.[key] == null) throw new Error(key === "kind" ? "Unknown repo kind: required on creation" : `${key} required on creation`);
    return values;
  }

  private queue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private async rows(query: string, params?: Record<string, LbugValue>) {
    const conn = this.conn!;
    const statement = params ? await conn.prepare(query) : undefined;
    if (statement && !statement.isSuccess()) throw new Error(statement.getErrorMessage());
    const result = statement ? await conn.execute(statement, params) : await conn.query(query);
    const results = Array.isArray(result) ? result : [result];
    try { return await results[0]!.getAll(); }
    finally { for (const item of results) item.close(); }
  }

  private async open() {
    if (this.conn) return;
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    // Bound memory and CPU use inside the Pi process.
    this.db = new lbug.Database(this.path, 256 * 1024 * 1024);
    try {
      await this.db.init();
      this.conn = new lbug.Connection(this.db, 2);
      await this.conn.init();
      this.conn.setQueryTimeout(5_000);
      const tables = await this.rows("CALL show_tables() RETURN name");
      const allowedNames = new Set([...Object.keys(this.ontology.entities), ...Object.keys(this.ontology.relationships)]);
      if (tables.some(t => !allowedNames.has(String(t.name)))) throw new Error("Incompatible knowledge graph schema: unknown tables");
      const types = Object.keys(this.ontology.entities);
      const rules = edgeRules(this.ontology);
      const allowedTables: readonly string[] = [...types, ...Object.keys(rules)];
      let prior: Ontology;
      let manifested = true;
      try { prior = JSON.parse(await readFile(`${this.path}.ontology.json`, "utf8")); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; prior = loadOntology(legacyOntologyPath); manifested = false; }
      // Old manifests included non-executable prose; discard it for compatibility.
      delete (prior as Ontology & { rules?: unknown }).rules;
      validateOntology(prior);
      if (tables.length) assertCompatible(prior, this.ontology);
      const nodeCols = {...baseColumns, ...columns(this.ontology)};
      const edgeCols: Record<string, Attribute> = {created_at: {type: "string"} as Attribute, updated_at: {type: "string"} as Attribute, ...columns(this.ontology, true)};
      // Validate every existing column before any DDL. Unmanifested custom schemas are not adopted.
      for (const table of tables) {
        const name = String(table.name);
        const expected = manifested ? (Object.hasOwn(this.ontology.entities, name) ? nodeCols : edgeCols) : (Object.hasOwn(prior.entities, name) ? {...baseColumns, ...columns(prior)} : {created_at: {type: "string"} as Attribute, updated_at: {type: "string"} as Attribute, ...columns(prior, true)});
        const info = await this.rows(`CALL table_info('${name}') RETURN *`);
        for (const col of info) if (!expected[String(col.name)] || sqlType(expected[String(col.name)]) !== col.type) throw new Error(`Incompatible knowledge graph schema: column ${name}.${col.name}`);
        if (Object.hasOwn(this.ontology.entities, name)) {
          if (!["id", "name", "description", "source", "created_at", "updated_at"].every(k => info.some(c => c.name === k))) throw new Error(`Incompatible knowledge graph schema: missing core columns ${name}`);
          if (!info.some(c => c.name === 'id' && c['primary key'] === true)) throw new Error(`Incompatible knowledge graph schema: primary key ${name}`);
        } else {
          const actual = (await this.rows(`CALL show_connection('${name}') RETURN *`)).map(c => `${c['source table name']}->${c['destination table name']}`).sort();
          const expectedPairs = rules[name]?.map(([a,b]) => `${a}->${b}`).sort();
          if (!isDeepStrictEqual(actual, expectedPairs)) throw new Error(`Incompatible knowledge graph schema: endpoints ${name}`);
        }
      }
      if (tables.some((table) => !allowedTables.includes(String(table.name)))) {
        throw new Error("Incompatible knowledge graph schema. Keep the existing database as a backup and select a fresh path with PI_KNOWLEDGE_GRAPH_DB; only additive migration of the repo-level schema is supported.");
      }
      await this.rows("BEGIN TRANSACTION");
      try {
        for (const type of types) {
          await this.rows(`CREATE NODE TABLE IF NOT EXISTS ${type}(${Object.entries(nodeCols).map(([k,a]) => `${k} ${sqlType(a)}`).join(", ")}, PRIMARY KEY(id))`);
          const existing = await this.rows(`CALL table_info('${type}') RETURN name`);
          for (const [key, a] of Object.entries(nodeCols)) if (!existing.some(c => c.name === key)) await this.rows(`ALTER TABLE ${type} ADD ${key} ${sqlType(a)}`);
        }
        for (const [edge, pairs] of Object.entries(rules)) {
          await this.rows(`CREATE REL TABLE GROUP IF NOT EXISTS ${edge}(${pairs.map(([from,to]) => `FROM ${from} TO ${to}`).join(", ")}, ${Object.entries(edgeCols).map(([k,a]) => `${k} ${sqlType(a)}`).join(", ")})`);
          const existing = await this.rows(`CALL table_info('${edge}') RETURN name`);
          for (const [key, a] of Object.entries(edgeCols)) if (!existing.some(c => c.name === key)) await this.rows(`ALTER TABLE ${edge} ADD ${key} ${sqlType(a)}`);
        }
        await this.rows("COMMIT");
        const manifest = `${this.path}.ontology.json`;
        await writeFile(`${manifest}.tmp`, JSON.stringify(this.ontology), {mode: 0o600});
        await rename(`${manifest}.tmp`, manifest);
      } catch (error) {
        await this.rows("ROLLBACK").catch(() => undefined);
        throw error;
      }
    } catch (error) {
      await this.release();
      throw new Error(`Cannot open LadybugDB at ${this.path}. Another process may hold its writer lock; reload old Pi sessions or close external database clients. ${error instanceof Error ? error.message : error}`);
    }
  }

  private async release() {
    const conn = this.conn;
    const db = this.db;
    this.conn = undefined;
    this.db = undefined;
    try { await conn?.close(); } finally { await db?.close(); }
  }

  close(): Promise<void> {
    this.closed = true;
    return this.queue(() => this.release());
  }

  /** Read-only, bounded browser snapshot. Uses the same queue/connection as model tools. */
  snapshot(): Promise<GraphSnapshot> {
    if (this.closed) return Promise.reject(new Error("Knowledge graph is closed"));
    return this.queue(async () => {
      await this.open();
      const totalNodes = Number((await this.rows("MATCH (n) RETURN count(*) AS count"))[0]!.count);
      const totalEdges = Number((await this.rows("MATCH ()-[r]->() RETURN count(*) AS count"))[0]!.count);
      const nodes = await this.rows(`MATCH (n) RETURN ${entityColumns("n", this.ontology)} ORDER BY id LIMIT 1000`) as unknown as Entity[];
      const edges = nodes.length ? await this.rows(`MATCH (a)-[r]->(b)
        WHERE a.id IN $ids AND b.id IN $ids
        RETURN a.id AS from, b.id AS to, label(r) AS edge_type,
          ${this.edgeColumns()}
        ORDER BY from, edge_type, to LIMIT 4000`, { ids: nodes.map((node) => node.id) }) as unknown as GraphEdge[] : [];
      return { database: this.path, nodes, edges, totalNodes, totalEdges,
        truncated: nodes.length < totalNodes || edges.length < totalEdges, schema: renderedSchema(this.ontology) };
    });
  }

  private async entity(id: string): Promise<Entity> {
    const rows = await this.rows(`MATCH (n) WHERE n.id = $id RETURN ${entityColumns("n", this.ontology)} LIMIT 2`, { id });
    if (rows.length === 0) throw new Error(`Entity not found: ${id}`);
    if (rows.length !== 1) throw new Error(`Duplicate entity ID in database: ${id}`);
    return rows[0] as unknown as Entity;
  }

  execute(input: GraphInput, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("Knowledge graph is closed"));
    return this.queue(async () => {
      signal?.throwIfAborted();
      if (!ACTIONS.includes(input.action)) throw new Error(`Unknown action: ${input.action}`);
      if (input.action === "schema") return renderedSchema(this.ontology);
      await this.open();
      signal?.throwIfAborted();
      const writes = ["upsert_entity", "upsert_edge", "delete_entity", "delete_edge"].includes(input.action);
      if (writes) await this.rows("BEGIN TRANSACTION");
      try {
        const result = await this.dispatch(input);
        // Cancellation before commit rolls back mutations; native queries also have a 5s timeout.
        signal?.throwIfAborted();
        if (writes) await this.rows("COMMIT");
        return result;
      } catch (error) {
        if (writes) await this.rows("ROLLBACK").catch(() => undefined);
        throw error;
      }
    });
  }

  /** Refresh-only compare-and-write: checks and mutation share one queue entry/transaction. */
  executeConditional(input: GraphInput, expected: GraphState, signal?: AbortSignal): Promise<ConditionalResult> {
    if (this.closed) return Promise.reject(new Error("Knowledge graph is closed"));
    return this.queue(async () => {
      signal?.throwIfAborted();
      if (!["upsert_entity", "upsert_edge", "delete_entity", "delete_edge"].includes(input.action)) throw new Error("Refresh supports mutations only");
      if (expected !== null && (!expected || typeof expected !== "object" || Array.isArray(expected))) throw new Error("Refresh requires an explicit expected state or null");
      await this.open();
      await this.rows("BEGIN TRANSACTION");
      try {
        const state = await this.mutationState(input);
        if (!isDeepStrictEqual(state, expected)) {
          await this.rows("ROLLBACK");
          return { applied: false, state, reason: "Fact changed since inventory" };
        }
        if (input.action === "delete_entity") {
          const edges = await this.rows("MATCH (n)-[r]-() WHERE n.id = $id RETURN count(r) AS count", { id: text(input.id, "id") });
          if (Number(edges[0]!.count) > 0) {
            await this.rows("ROLLBACK");
            return { applied: false, state, reason: "Entity still has relationships; refusing detach deletion" };
          }
        }
        await this.dispatch(input);
        const updated = await this.mutationState(input);
        signal?.throwIfAborted();
        await this.rows("COMMIT");
        return { applied: true, state: updated };
      } catch (error) {
        await this.rows("ROLLBACK").catch(() => undefined);
        throw error;
      }
    });
  }

  private async mutationState(input: GraphInput): Promise<GraphState> {
    if (input.action.endsWith("entity")) {
      const rows = await this.rows(`MATCH (n) WHERE n.id = $id RETURN ${entityColumns("n", this.ontology)} LIMIT 2`, { id: text(input.id, "id") });
      if (rows.length > 1) throw new Error("Duplicate entity ID");
      return (rows[0] as unknown as Entity) ?? null;
    }
    this.assertEdge(input.edge_type);
    const from = await this.entity(text(input.from, "from"));
    const to = await this.entity(text(input.to, "to"));
    this.endpoints(input.edge_type!, from, to);
    const rows = await this.rows(`MATCH (a:${from.entity_type})-[r:${input.edge_type}]->(b:${to.entity_type})
      WHERE a.id = $from AND b.id = $to RETURN a.id AS from, b.id AS to, label(r) AS edge_type,
        ${this.edgeColumns()} LIMIT 2`, { from: from.id, to: to.id });
    if (rows.length > 1) throw new Error("Duplicate relationship");
    return (rows[0] as unknown as GraphEdge) ?? null;
  }

  private edgeColumns() { return Object.keys({...columns(this.ontology, true), created_at: {}, updated_at: {}}).map(k => `r.${k} AS ${k}`).join(", "); }

  private async edgeState(edge: string, from: Entity, to: Entity) {
    return (await this.rows(`MATCH (a:${from.entity_type})-[r:${edge}]->(b:${to.entity_type}) WHERE a.id = $from AND b.id = $to RETURN ${this.edgeColumns()} LIMIT 2`, {from: from.id, to: to.id}))[0] ?? null;
  }

  private async dispatch(p: GraphInput): Promise<unknown> {
    if (Object.keys(p).some(k => !["action", "id", "entity_type", "name", "kind", "stage", "localPath", "gitlabUrl", "description", "source", "from", "to", "edge_type", "query", "limit", "direction", "attributes", "filters"].includes(k))) throw new Error("Unknown graph input field; use attributes/filters for custom fields");
    for (const v of [p.attributes, p.filters]) if (v !== undefined && (!v || typeof v !== "object" || Array.isArray(v))) throw new Error("attributes/filters must be mappings");
    const limit = p.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("limit must be an integer from 1 to 100");
    switch (p.action) {
      case "upsert_entity": {
        const id = text(p.id, "id");
        this.assertType(p.entity_type);
        const name = text(p.name, "name");
        const existing = await this.rows(`MATCH (n) WHERE n.id = $id RETURN ${entityColumns("n", this.ontology)}`, {id});
        if (existing.length > 1 || existing.some(n => n.entity_type !== p.entity_type)) throw new Error("Entity IDs are globally unique; entity_type cannot change");
        const defs = {...this.ontology.shared_attributes, ...this.ontology.entities[p.entity_type!].attributes};
        const values = this.values(p, defs, existing[0]);
        const defaults = Object.entries(defs).filter(([,a]) => a.type === "string" && !a.enum && !a.required).map(([k]) => `n.${k} = ''`);
        await this.rows(`MERGE (n:${p.entity_type} {id: $id}) ON CREATE SET n.created_at = $now${defaults.length ? ", " + defaults.join(", ") : ""}
          SET n.name = $name, n.updated_at = $now${Object.keys(values).map(k => `, n.${k} = $v_${k}`).join("")}`,
          {id, name, now: new Date().toISOString(), ...Object.fromEntries(Object.entries(values).map(([k,v]) => [`v_${k}`,v]))});
        return this.entity(id);
      }
      case "get": return this.entity(text(p.id, "id"));
      case "search": {
        if (p.entity_type !== undefined) this.assertType(p.entity_type);
        const defs = columns(this.ontology);
        const selected = {...p.filters, ...(p.kind !== undefined ? {kind: p.kind} : {}), ...(p.stage !== undefined ? {stage: p.stage} : {})};
        for (const [key,value] of Object.entries(selected)) {
          if (!Object.hasOwn(defs, key)) throw new Error(`Unknown filter ${key}`);
          if (key === "kind" && defs[key].enum && !defs[key].enum.includes(value as string)) throw new Error(`Unknown repo kind: ${value}`);
          if (key === "stage" && defs[key].enum && !defs[key].enum.includes(value as string)) throw new Error(`Unknown environment stage: ${value}`);
          validateValue(value, key, defs[key]);
        }
        const query = optionalText(p.query, "query", 512) ?? "";
        const filters: string[] = [];
        const params: Record<string, LbugValue> = {};
        if (query) {
          filters.push("(" + Object.entries({...baseColumns, ...defs}).filter(([,a]) => a.type === "string").map(([k]) => `lower(n.${k}) CONTAINS $query`).join(" OR ") + ")");
          params.query = query.toLowerCase();
        }
        for (const [key,value] of Object.entries(selected)) { filters.push(`n.${key} = $f_${key}`); params[`f_${key}`] = value; }
        return { entities: await this.rows(`MATCH (n${p.entity_type ? `:${p.entity_type}` : ""})
          ${filters.length ? `WHERE ${filters.join(" AND ")}` : ""}
          RETURN ${entityColumns("n", this.ontology)} ORDER BY id LIMIT ${limit}`,
        filters.length ? params : undefined), limit };
      }
      case "neighbors": {
        const node = await this.entity(text(p.id, "id"));
        const direction = p.direction ?? "both";
        if (!["in", "out", "both"].includes(direction)) throw new Error("direction must be in, out, or both");
        if (p.edge_type !== undefined) this.assertEdge(p.edge_type);
        const rel = `[r${p.edge_type ? `:${p.edge_type}` : ""}]`;
        const where = direction === "in" ? "b.id = $id" : direction === "out" ? "a.id = $id" : "a.id = $id OR b.id = $id";
        const edges = await this.rows(`MATCH (a)-${rel}->(b) WHERE ${where}
          RETURN CASE WHEN a.id = $id THEN b.id ELSE a.id END AS neighbor_id,
            CASE WHEN a.id = $id THEN label(b) ELSE label(a) END AS neighbor_type,
            CASE WHEN a.id = $id THEN b.name ELSE a.name END AS neighbor_name,
            CASE WHEN a.id = $id THEN b.kind ELSE a.kind END AS neighbor_kind,
            CASE WHEN a.id = $id THEN b.stage ELSE a.stage END AS neighbor_stage,
            CASE WHEN a.id = $id THEN b.localPath ELSE a.localPath END AS neighbor_localPath,
            CASE WHEN a.id = $id THEN b.gitlabUrl ELSE a.gitlabUrl END AS neighbor_gitlabUrl,
            label(r) AS edge_type, a.id AS from_id, b.id AS to_id,
            ${Object.keys(columns(this.ontology, true)).map(k => `r.${k} AS ${k}`).join(", ")}${Object.keys(columns(this.ontology)).filter(k => !["kind", "stage", "localPath", "gitlabUrl"].includes(k)).map(k => `, CASE WHEN a.id = $id THEN b.${k} ELSE a.${k} END AS neighbor_${k}`).join("")}
          ORDER BY edge_type, from_id, to_id LIMIT ${limit}`, { id: node.id });
        return { entity: node, edges, limit };
      }
      case "upsert_edge":
      case "delete_edge": {
        this.assertEdge(p.edge_type);
        const from = await this.entity(text(p.from, "from"));
        const to = await this.entity(text(p.to, "to"));
        this.endpoints(p.edge_type!, from, to, p.action === "upsert_edge");
        const match = `MATCH (a:${from.entity_type} {id: $from}), (b:${to.entity_type} {id: $to})`;
        const params = { from: from.id, to: to.id };
        if (p.action === "delete_edge") {
          const rows = await this.rows(`${match} MATCH (a)-[r:${p.edge_type}]->(b) RETURN count(r) AS count`, params);
          await this.rows(`${match} MATCH (a)-[r:${p.edge_type}]->(b) DELETE r`, params);
          return { deleted: Number(rows[0]!.count) };
        }
        const defs = {...this.ontology.shared_attributes, ...this.ontology.relationships[p.edge_type!].attributes};
        const old = await this.edgeState(p.edge_type!, from, to);
        const values = this.values(p, defs, old ?? undefined);
        const defaults = Object.entries(defs).filter(([,a]) => a.type === "string" && !a.enum && !a.required).map(([k]) => `r.${k} = ''`);
        await this.rows(`${match} MERGE (a)-[r:${p.edge_type}]->(b)
          ON CREATE SET r.created_at = $now${defaults.length ? ", " + defaults.join(", ") : ""}
          SET r.updated_at = $now${Object.keys(values).map(k => `, r.${k} = $v_${k}`).join("")}`,
          {...params, now: new Date().toISOString(), ...Object.fromEntries(Object.entries(values).map(([k,v]) => [`v_${k}`,v]))});
        return { from: from.id, to: to.id, edge_type: p.edge_type };
      }
      case "delete_entity": {
        const node = await this.entity(text(p.id, "id"));
        await this.rows(`MATCH (n:${node.entity_type} {id: $id}) DETACH DELETE n`, { id: node.id });
        return { deleted: node.id, incident_edges_deleted: true };
      }
      default: throw new Error(`Unsupported action: ${p.action}`);
    }
  }
}
