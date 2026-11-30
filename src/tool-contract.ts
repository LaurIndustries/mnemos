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
Call schema for attribute applicability, required fields, enums and directed endpoint constraints. Graph writes change facts, not ontology configuration. This tool cannot edit ontology YAML; use mnemos_edit_ontology only when the user explicitly requests an ontology edit. Use attributes for entity/edge writes, filters for exact entity attribute search. Legacy top-level attributes remain accepted when configured.
upsert_entity requires id, entity_type, name and all configured required attributes on creation. upsert_edge/delete_edge require from, to, edge_type. get/delete_entity/neighbors require id.
IDs are globally unique; types and configured immutable attributes cannot change. Omitted attributes are preserved; empty strings clear optional non-enum text. Relationships are directed and unique per (from, type, to); both endpoints must exist. Entity deletion removes incident edges.
Search is case-insensitive substring matching across string attributes, not semantic search. Search/neighbors limit defaults to 20, maximum 100. Text output is capped at 40KB/1500 lines; narrow queries if truncated. Writes persist across sessions and are NOT undone by /tree or /fork.`;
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
    query: string(512, "Search substring; omit to list entities"),
    limit: { type: "integer" as const, minimum: 1, maximum: 100 },
    direction: stringEnum(["in", "out", "both"]),
  },
  required: ["action"],
  additionalProperties: false,
};

export const validToolInput = new Ajv({ ownProperties: true }).compile<GraphInput>(toolParameters);
