import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { ONTOLOGY, edgeRules, endpointTypes, renderedSchema } from "./ontology.js";
import { assertCompatible, columns, loadOntology, legacyOntologyPath, sqlType, validateValue, validateOntology, deepFreeze, type Ontology, type Attribute } from "./config.js";
import { isDeepStrictEqual } from "node:util";
import { dirname, resolve } from "node:path";
import { loadLadybug, type Connection, type Database, type LbugValue } from "./ladybug.js";
import type { Embed } from "./embeddings.js";
import { MAX_CANDIDATES, VectorCache, rankEntities } from "./semantic-search.js";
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
export interface GraphSnapshot {
  database: string;
  nodes: Entity[];
  edges: GraphEdge[];
  totalNodes: number;
  totalEdges: number;
  truncated: boolean;
  schema: typeof GRAPH_SCHEMA;
}

const snapshotLimits = { nodes: 1000, edges: 4000 };
const explorerLimits = { nodes: 20_000, edges: 20_000 };

const baseColumns: Record<string, Attribute> = { id: {type: "string"}, name: {type: "string"}, created_at: {type: "string"}, updated_at: {type: "string"}, kind: {type: "string"}, stage: {type: "string"}, localPath: {type: "string"}, gitlabUrl: {type: "string"} };
const ident = (name: string) => `\`${name.replaceAll("`", "``")}\``;
const entityColumns = (alias: string, config: Ontology) => `label(${alias}) AS entity_type, ` + Object.keys({...baseColumns, ...columns(config)}).map(k => `${alias}.${ident(k)} AS ${ident(k)}`).join(", ");

/** One queued native connection in the shared owner. Handles open on the first operation. */
export class GraphStore {
  readonly path: string;
  private db?: Database;
  private conn?: Connection;
  private readonly waiting = new Set<() => Promise<void>>();
  private running = false;
  private closed = false;

  readonly ontology: Ontology;
  private readonly vectors: VectorCache;
  private semanticBusy = false;
  private entityRevision = 0;
  constructor(path: string, ontology: Ontology = ONTOLOGY, private readonly embed?: Embed) {
    this.path = resolve(path);
    this.ontology = deepFreeze(validateOntology(structuredClone(ontology)));
    this.vectors = new VectorCache(this.path);
  }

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
    for (const [key, a] of Object.entries(defs)) if (a.required &&
        !(Object.hasOwn(values, key) && values[key] !== undefined) &&
        !(existing && Object.hasOwn(existing, key) && existing[key] != null)) throw new Error(key === "kind" ? "Unknown repo kind: required on creation" : `${key} required on creation`);
    return values;
  }

  private queue<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
      const run = async () => {
        signal?.removeEventListener("abort", abort);
        try {
          signal?.throwIfAborted();
          resolve(await fn());
        } catch (error) { reject(error); }
      };
      const abort = () => {
        this.waiting.delete(run);
        reject(signal?.reason);
      };
      this.waiting.add(run);
      signal?.addEventListener("abort", abort, { once: true });
      if (!this.running) {
        this.running = true;
        void this.drain();
      }
    });
  }

  private async drain() {
    // Defer dispatch so an immediate abort can still remove the first job.
    await Promise.resolve();
    while (this.waiting.size) {
      const run = this.waiting.values().next().value!;
      this.waiting.delete(run);
      // Dispatched native work retains its slot until it settles.
      await run();
    }
    this.running = false;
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
    const native = loadLadybug();
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    // Bound memory and CPU use inside the Pi process.
    this.db = new native.Database(this.path, 256 * 1024 * 1024);
    try {
      await this.db.init();
      this.conn = new native.Connection(this.db, 2);
      await this.conn.init();
      this.conn.setQueryTimeout(5_000);
      const tables = await this.rows("CALL show_tables() RETURN name, type");
      const types = Object.keys(this.ontology.entities);
      const rules = edgeRules(this.ontology);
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
      const existingModel = manifested ? this.ontology : prior;
      const existingRules = edgeRules(existingModel);
      // A missing manifest authorizes only tables from the historical baseline.
      for (const table of tables) {
        const name = String(table.name);
        const isNode = Object.hasOwn(existingModel.entities, name);
        if (!isNode && !Object.hasOwn(existingRules, name)) throw new Error(`Incompatible knowledge graph schema: unknown table ${name}`);
        if (table.type !== (isNode ? "NODE" : "REL")) throw new Error(`Incompatible knowledge graph schema: table kind ${name}`);
        const expected: Record<string, Attribute> = isNode ? { ...baseColumns, ...columns(existingModel) }
          : { created_at: {type: "string"} as Attribute, updated_at: {type: "string"} as Attribute, ...columns(existingModel, true) };
        const info = await this.rows(`CALL table_info('${name}') RETURN *`);
        for (const col of info) if (!expected[String(col.name)] || sqlType(expected[String(col.name)]) !== col.type) throw new Error(`Incompatible knowledge graph schema: column ${name}.${col.name}`);
        if (isNode) {
          if (!["id", "name", "description", "source", "created_at", "updated_at"].every(k => info.some(c => c.name === k))) throw new Error(`Incompatible knowledge graph schema: missing core columns ${name}`);
          if (!info.some(c => c.name === 'id' && c['primary key'] === true)) throw new Error(`Incompatible knowledge graph schema: primary key ${name}`);
        } else {
          const actual = (await this.rows(`CALL show_connection('${name}') RETURN *`)).map(c => `${c['source table name']}->${c['destination table name']}`).sort();
          const expectedPairs = existingRules[name]?.map(([a,b]) => `${a}->${b}`).sort();
          if (!isDeepStrictEqual(actual, expectedPairs)) throw new Error(`Incompatible knowledge graph schema: endpoints ${name}`);
        }
      }
      await this.rows("BEGIN TRANSACTION");
      try {
        for (const type of types) {
          await this.rows(`CREATE NODE TABLE IF NOT EXISTS ${ident(type)}(${Object.entries(nodeCols).map(([k,a]) => `${ident(k)} ${sqlType(a)}`).join(", ")}, PRIMARY KEY(id))`);
          const existing = await this.rows(`CALL table_info('${type}') RETURN name`);
          for (const [key, a] of Object.entries(nodeCols)) if (!existing.some(c => c.name === key)) await this.rows(`ALTER TABLE ${ident(type)} ADD ${ident(key)} ${sqlType(a)}`);
        }
        for (const [edge, pairs] of Object.entries(rules)) {
          await this.rows(`CREATE REL TABLE GROUP IF NOT EXISTS ${ident(edge)}(${pairs.map(([from,to]) => `FROM ${ident(from)} TO ${ident(to)}`).join(", ")}, ${Object.entries(edgeCols).map(([k,a]) => `${ident(k)} ${sqlType(a)}`).join(", ")})`);
          const existing = await this.rows(`CALL table_info('${edge}') RETURN name`);
          for (const [key, a] of Object.entries(edgeCols)) if (!existing.some(c => c.name === key)) await this.rows(`ALTER TABLE ${ident(edge)} ADD ${ident(key)} ${sqlType(a)}`);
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

  snapshot(signal?: AbortSignal): Promise<GraphSnapshot> {
    return this.readSnapshot(snapshotLimits, signal);
  }

  /** Keep the larger browser allowance separate from the authenticated client snapshot. */
  explorerSnapshot(signal?: AbortSignal): Promise<GraphSnapshot> {
    return this.readSnapshot(explorerLimits, signal);
  }

  /** Read-only snapshot on the same queue/connection as model tools. */
  private readSnapshot(limits: typeof snapshotLimits, signal?: AbortSignal): Promise<GraphSnapshot> {
    if (this.closed) return Promise.reject(new Error("Knowledge graph is closed"));
    return this.queue(async () => {
      signal?.throwIfAborted();
      await this.open();
      signal?.throwIfAborted();
      const hasEdges = Object.keys(this.ontology.relationships).length > 0;
      const totalNodes = Number((await this.rows("MATCH (n) RETURN count(*) AS count"))[0]!.count);
      signal?.throwIfAborted();
      const totalEdges = hasEdges ? Number((await this.rows("MATCH ()-[r]->() RETURN count(*) AS count"))[0]!.count) : 0;
      signal?.throwIfAborted();
      const nodes = await this.rows(`MATCH (n) RETURN ${entityColumns("n", this.ontology)} ORDER BY id LIMIT $limit`, { limit: limits.nodes }) as unknown as Entity[];
      signal?.throwIfAborted();
      // IDs are globally unique. A cutoff in the same sort order identifies the
      // exact node prefix without passing (or scanning) a list of thousands of IDs.
      const lastId = nodes.length < totalNodes ? nodes.at(-1)?.id : undefined;
      const edges = hasEdges && nodes.length ? await this.rows(`MATCH (a)-[r]->(b)
        ${lastId === undefined ? "" : "WHERE a.id <= $lastId AND b.id <= $lastId"}
        RETURN a.id AS from, b.id AS to, label(r) AS edge_type,
          ${this.edgeColumns()}
        ORDER BY from, edge_type, to LIMIT $limit`, {
          limit: limits.edges, ...(lastId === undefined ? {} : { lastId }),
        }) as unknown as GraphEdge[] : [];
      signal?.throwIfAborted();
      return { database: this.path, nodes, edges, totalNodes, totalEdges,
        truncated: nodes.length < totalNodes || edges.length < totalEdges, schema: renderedSchema(this.ontology) };
    }, signal);
  }

  private async entity(id: string): Promise<Entity> {
    const rows = await this.rows(`MATCH (n) WHERE n.id = $id RETURN ${entityColumns("n", this.ontology)} LIMIT 2`, { id });
    if (rows.length === 0) throw new Error(`Entity not found: ${id}`);
    if (rows.length !== 1) throw new Error(`Duplicate entity ID in database: ${id}`);
    return rows[0] as unknown as Entity;
  }

  execute(input: GraphInput, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("Knowledge graph is closed"));
    if (input.action === "semantic_search") return this.semanticSearch(input, signal);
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
        if (writes) {
          await this.rows("COMMIT");
          if (input.action === "upsert_entity" || input.action === "delete_entity") this.entityRevision++;
        }
        return result;
      } catch (error) {
        if (writes) await this.rows("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }, signal);
  }

  private async semanticSearch(p: GraphInput, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!this.embed) throw new Error("Semantic search is disabled. Restart the graph owner with MNEMOS_SEMANTIC unset or set to 1.");
    const query = text(p.query, "query").trim();
    const limit = this.inputLimit(p);
    if (this.semanticBusy) throw new Error("Another semantic search is running; retry when it finishes");
    this.semanticBusy = true;
    try {
      const { candidates, revision } = await this.queue(async () => {
        await this.open();
        signal?.throwIfAborted();
        return { candidates: await this.searchRows(p, "", MAX_CANDIDATES + 1), revision: this.entityRevision };
      }, signal);
      if (candidates.length > MAX_CANDIDATES) throw new Error(`Semantic search matches more than ${MAX_CANDIDATES} candidates; narrow with entity_type or filters`);
      // Inference never occupies the native connection queue.
      const { matches, pending } = await rankEntities(candidates, query, limit, this.vectors, this.embed, signal);
      signal?.throwIfAborted();
      if (this.closed) throw new Error("Knowledge graph is closed");
      if (pending.length) await this.queue(async () => {
        // Do not republish embeddings invalidated by an update/delete during inference.
        if (revision === this.entityRevision) await this.vectors.persist(pending, signal);
      }, signal);
      signal?.throwIfAborted();
      return { matches, limit };
    } finally { this.semanticBusy = false; }
  }

  private edgeColumns() { return Object.keys({...columns(this.ontology, true), created_at: {}, updated_at: {}}).map(k => `r.${ident(k)} AS ${ident(k)}`).join(", "); }

  private async edgeState(edge: string, from: Entity, to: Entity) {
    return (await this.rows(`MATCH (a:${ident(from.entity_type)})-[r:${ident(edge)}]->(b:${ident(to.entity_type)}) WHERE a.id = $from AND b.id = $to RETURN ${this.edgeColumns()} LIMIT 2`, {from: from.id, to: to.id}))[0] ?? null;
  }

  private inputLimit(p: GraphInput) {
    if (Object.keys(p).some(k => !["action", "id", "entity_type", "name", "kind", "stage", "localPath", "gitlabUrl", "description", "source", "from", "to", "edge_type", "query", "limit", "direction", "attributes", "filters"].includes(k))) throw new Error("Unknown graph input field; use attributes/filters for custom fields");
    for (const v of [p.attributes, p.filters]) if (v !== undefined && (!v || typeof v !== "object" || Array.isArray(v))) throw new Error("attributes/filters must be mappings");
    const limit = p.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("limit must be an integer from 1 to 100");
    return limit;
  }

  private async searchRows(p: GraphInput, query: string, limit: number): Promise<Entity[]> {
    if (p.entity_type !== undefined) this.assertType(p.entity_type);
    const defs = columns(this.ontology);
    const selected = {...p.filters, ...(p.kind !== undefined ? {kind: p.kind} : {}), ...(p.stage !== undefined ? {stage: p.stage} : {})};
    const filters: string[] = [];
    const params: Record<string, LbugValue> = {};
    for (const [key, value] of Object.entries(selected)) {
      if (!Object.hasOwn(defs, key)) throw new Error(`Unknown filter ${key}`);
      if (key === "kind" && defs[key].enum && !defs[key].enum.includes(value as string)) throw new Error(`Unknown repo kind: ${value}`);
      if (key === "stage" && defs[key].enum && !defs[key].enum.includes(value as string)) throw new Error(`Unknown environment stage: ${value}`);
      // Required is a per-type write rule, not a constraint on exact-match queries.
      validateValue(value, key, { ...defs[key], required: false });
      filters.push(`n.${ident(key)} = $f_${key}`);
      params[`f_${key}`] = value;
    }
    if (query) {
      filters.push("(" + Object.entries({...baseColumns, ...defs}).filter(([,a]) => a.type === "string").map(([k]) => `lower(n.${ident(k)}) CONTAINS $query`).join(" OR ") + ")");
      params.query = query.toLowerCase();
    }
    return await this.rows(`MATCH (n${p.entity_type ? `:${ident(p.entity_type!)}` : ""})
      ${filters.length ? `WHERE ${filters.join(" AND ")}` : ""}
      RETURN ${entityColumns("n", this.ontology)} ORDER BY id LIMIT ${limit}`,
    filters.length ? params : undefined) as unknown as Entity[];
  }

  private async dispatch(p: GraphInput): Promise<unknown> {
    const limit = this.inputLimit(p);
    switch (p.action) {
      case "upsert_entity": {
        const id = text(p.id, "id");
        this.assertType(p.entity_type);
        const name = text(p.name, "name");
        const existing = await this.rows(`MATCH (n) WHERE n.id = $id RETURN ${entityColumns("n", this.ontology)}`, {id});
        if (existing.length > 1 || existing.some(n => n.entity_type !== p.entity_type)) throw new Error("Entity IDs are globally unique; entity_type cannot change");
        const defs = {...this.ontology.shared_attributes, ...this.ontology.entities[p.entity_type!].attributes};
        const values = this.values(p, defs, existing[0]);
        const defaults = Object.entries(defs).filter(([,a]) => a.type === "string" && !a.enum && !a.required).map(([k]) => `n.${ident(k)} = ''`);
        await this.rows(`MERGE (n:${ident(p.entity_type!)} {id: $id}) ON CREATE SET n.created_at = $now${defaults.length ? ", " + defaults.join(", ") : ""}
          SET n.name = $name, n.updated_at = $now${Object.keys(values).map(k => `, n.${ident(k)} = $v_${k}`).join("")}`,
          {id, name, now: new Date().toISOString(), ...Object.fromEntries(Object.entries(values).map(([k,v]) => [`v_${k}`,v]))});
        await this.vectors.invalidate(id);
        return this.entity(id);
      }
      case "get": return this.entity(text(p.id, "id"));
      case "search": return { entities: await this.searchRows(p, optionalText(p.query, "query", 512) ?? "", limit), limit };
      case "neighbors": {
        const node = await this.entity(text(p.id, "id"));
        const direction = p.direction ?? "both";
        if (!["in", "out", "both"].includes(direction)) throw new Error("direction must be in, out, or both");
        if (p.edge_type !== undefined) this.assertEdge(p.edge_type);
        if (!Object.keys(this.ontology.relationships).length) return { entity: node, edges: [], limit };
        const rel = `[r${p.edge_type ? `:${ident(p.edge_type)}` : ""}]`;
        const where = direction === "in" ? "b.id = $id" : direction === "out" ? "a.id = $id" : "a.id = $id OR b.id = $id";
        const neighborKeys = [...new Set(["id", "name", "kind", "stage", "localPath", "gitlabUrl", ...Object.keys(columns(this.ontology))])];
        const edgeKeys = Object.keys(columns(this.ontology, true));
        const edgeAlias = (i: number) => `edge_value_${i}`;
        const rows = await this.rows(`MATCH (a)-${rel}->(b) WHERE ${where}
          RETURN CASE WHEN a.id = $id THEN label(b) ELSE label(a) END AS neighbor_type,
            label(r) AS edge_type, a.id AS from_id, b.id AS to_id,
            ${neighborKeys.map(k => `CASE WHEN a.id = $id THEN b.${ident(k)} ELSE a.${ident(k)} END AS ${ident("neighbor_" + k)}`).join(", ")},
            ${edgeKeys.map((k, i) => `r.${ident(k)} AS ${ident(edgeAlias(i))}`).join(", ")}
          ORDER BY edge_type, from_id, to_id LIMIT ${limit}`, { id: node.id });
        const edges = rows.map(row => {
          const values = edgeKeys.map((_, i) => { const key = edgeAlias(i); const value = row[key]; delete row[key]; return value; });
          const metadata = new Set(Object.keys(row).map(k => k.toLowerCase()));
          const hasCollision = edgeKeys.some(k => metadata.has(k.toLowerCase()));
          const custom: Record<string, LbugValue> = {};
          for (const [i, k] of edgeKeys.entries()) {
            if (metadata.has(k.toLowerCase()) || hasCollision && k.toLowerCase() === "edge_attributes") custom[k] = values[i];
            else row[k] = values[i];
          }
          return hasCollision ? { ...row, edge_attributes: custom } : row;
        });
        return { entity: node, edges, limit };
      }
      case "upsert_edge":
      case "delete_edge": {
        this.assertEdge(p.edge_type);
        const from = await this.entity(text(p.from, "from"));
        const to = await this.entity(text(p.to, "to"));
        this.endpoints(p.edge_type!, from, to, p.action === "upsert_edge");
        const match = `MATCH (a:${ident(from.entity_type)} {id: $from}), (b:${ident(to.entity_type)} {id: $to})`;
        const params = { from: from.id, to: to.id };
        if (p.action === "delete_edge") {
          const rows = await this.rows(`${match} MATCH (a)-[r:${ident(p.edge_type!)}]->(b) RETURN count(r) AS count`, params);
          await this.rows(`${match} MATCH (a)-[r:${ident(p.edge_type!)}]->(b) DELETE r`, params);
          return { deleted: Number(rows[0]!.count) };
        }
        const defs = {...this.ontology.shared_attributes, ...this.ontology.relationships[p.edge_type!].attributes};
        const old = await this.edgeState(p.edge_type!, from, to);
        const values = this.values(p, defs, old ?? undefined);
        const defaults = Object.entries(defs).filter(([,a]) => a.type === "string" && !a.enum && !a.required).map(([k]) => `r.${ident(k)} = ''`);
        await this.rows(`${match} MERGE (a)-[r:${ident(p.edge_type!)}]->(b)
          ON CREATE SET r.created_at = $now${defaults.length ? ", " + defaults.join(", ") : ""}
          SET r.updated_at = $now${Object.keys(values).map(k => `, r.${ident(k)} = $v_${k}`).join("")}`,
          {...params, now: new Date().toISOString(), ...Object.fromEntries(Object.entries(values).map(([k,v]) => [`v_${k}`,v]))});
        return { from: from.id, to: to.id, edge_type: p.edge_type };
      }
      case "delete_entity": {
        const node = await this.entity(text(p.id, "id"));
        await this.rows(`MATCH (n:${ident(node.entity_type)} {id: $id}) DETACH DELETE n`, { id: node.id });
        await this.vectors.invalidate(node.id);
        return { deleted: node.id, incident_edges_deleted: true };
      }
      default: throw new Error(`Unsupported action: ${p.action}`);
    }
  }
}
