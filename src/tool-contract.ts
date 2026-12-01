import { Ajv } from "ajv";
import { ACTIONS, EDGE_TYPES, ENTITY_TYPES, ONTOLOGY, type GraphInput } from "./ontology.js";
import { columns, type Attribute } from "./config.js";

const attributeSchema = (a: Attribute) => ({type: a.type, ...(a.enum ? {enum: a.enum} : {}), ...(a.maxLength ? {maxLength: a.maxLength} : {}), ...(a.description ? {description: a.description} : {})});
const entityColumns = columns(ONTOLOGY);
const allColumns = { ...entityColumns, ...columns(ONTOLOGY, true) };
const attributes = (entries: Record<string, Attribute>) => ({
  type: "object" as const,
  properties: Object.fromEntries(Object.entries(entries).map(([key, attribute]) => [key, attributeSchema(attribute)])),
  additionalProperties: false,
});
const stringEnum = (values: readonly string[]) => values.length
  ? { type: "string" as const, enum: [...values] }
  : { type: "string" as const, not: {} };
const string = (maxLength: number, description?: string) => ({ type: "string" as const, maxLength, ...(description ? { description } : {}) });

export const toolDescription = `Persistent LadybugDB graph, shared by concurrent Pi, OpenCode and MCP clients. User-wide by default; explicit database and YAML ontology paths are supported.
Configured entities: ${Object.keys(ONTOLOGY.entities).join(", ")}. Relationships: ${Object.keys(ONTOLOGY.relationships).join(", ")}.
Call schema for attribute applicability, required fields, enums and directed endpoint constraints. Graph writes change facts, not ontology configuration. Ontology YAML is maintained manually. If the owner is not running, ask the user to run knowledge-graph service start; clients do not start or stop it. Use attributes for entity/edge writes, filters for exact entity attribute search. Legacy top-level attributes remain accepted on writes when configured; search and semantic_search also accept kind and stage. Do not send fields the action does not use.
upsert_entity requires id, entity_type, name and all configured required attributes on creation. upsert_edge/delete_edge require from, to, edge_type. get/delete_entity/neighbors require id.
IDs are globally unique; types and configured immutable attributes cannot change. Omitted attributes are preserved; empty strings clear optional non-enum text. Relationships are directed and unique per (from, type, to); both endpoints must exist. Entity deletion removes incident edges.
Search is case-insensitive substring matching. Use semantic_search with a non-blank natural-language query to rank entities by cosine similarity; it is enabled by default and does not search relationships. Search/semantic_search/neighbors limit defaults to 20, maximum 100. Text output is capped at 40KB/1500 lines; narrow queries if truncated. Writes persist across sessions and are NOT undone by /tree or /fork.`;
const legacyWrites = ["kind", "stage", "localPath", "gitlabUrl", "description", "source"] as const;
const edgeIdentity = ["from", "to", "edge_type"] as const;
const actions = {
  schema: { required: [], optional: [] },
  get: { required: ["id"], optional: [] },
  search: { required: [], optional: ["query", "limit", "entity_type", "kind", "stage", "filters"] },
  semantic_search: { required: ["query"], optional: ["limit", "entity_type", "kind", "stage", "filters"] },
  neighbors: { required: ["id"], optional: ["edge_type", "limit", "direction"] },
  upsert_entity: { required: ["id", "entity_type", "name"], optional: ["attributes", ...legacyWrites] },
  upsert_edge: { required: edgeIdentity, optional: ["attributes", ...legacyWrites] },
  delete_entity: { required: ["id"], optional: [] },
  delete_edge: { required: edgeIdentity, optional: [] },
} satisfies Record<GraphInput["action"], { required: readonly (keyof GraphInput)[]; optional: readonly (keyof GraphInput)[] }>;

export const toolParameters = {
  type: "object" as const,
  properties: {
    action: stringEnum(ACTIONS),
    attributes: attributes(allColumns),
    filters: attributes(entityColumns),
    id: string(512, "Stable entity ID; required for entity upsert/get/delete/neighbors"),
    entity_type: stringEnum(ENTITY_TYPES),
    name: string(512),
    ...Object.fromEntries(Object.entries(allColumns).filter(([key]) => ["kind", "stage", "localPath", "gitlabUrl", "description", "source"].includes(key)).map(([key, attribute]) => [key, attributeSchema(attribute)])),
    from: string(512),
    to: string(512),
    edge_type: stringEnum(EDGE_TYPES),
    query: string(512, "Substring for search (omit to list), natural language for semantic_search"),
    limit: { type: "integer" as const, minimum: 1, maximum: 100 },
    direction: stringEnum(["in", "out", "both"]),
  },
  required: ["action"],
  additionalProperties: false,
};

const validShape = new Ajv({ ownProperties: true }).compile<GraphInput>(toolParameters);
// Keep the advertised schema portable across hosts. Enforce action-specific
// requirements at every entry point, even when a host doesn't validate JSON Schema.
export function validToolInput(input: unknown): input is GraphInput {
  return toolInputError(input) === undefined;
}

export function toolInputError(input: unknown): string | undefined {
  const prefix = "Invalid knowledge_graph input";
  if (input === null || typeof input !== "object" || Array.isArray(input)) return `${prefix}: expected an object with an action`;
  const fields = input as Record<string, unknown>;
  const action = Object.hasOwn(fields, "action") ? fields.action : undefined;
  if (typeof action !== "string") return `${prefix}: action must be a string`;
  if (!Object.hasOwn(actions, action)) return `${prefix}: unknown action ${JSON.stringify(action)}`;
  const { required, optional } = actions[action as GraphInput["action"]];
  const allowed = new Set<string>(["action", ...required, ...optional]);
  const unexpected = Object.keys(fields).find(key => !allowed.has(key));
  if (unexpected !== undefined) return `${prefix}: unexpected field ${JSON.stringify(unexpected)} for action ${action}`;
  for (const key of required) {
    const value = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (typeof value !== "string" || !value.trim()) return `${prefix}: action ${action} requires a non-blank ${key}`;
  }
  if (!validShape(fields)) {
    const error = validShape.errors?.[0];
    return `${prefix}: does not match tool JSON schema for action ${action}${error?.instancePath ? ` field ${error.instancePath}` : ""}${error?.message ? `: ${error.message}` : ""}`;
  }
}
