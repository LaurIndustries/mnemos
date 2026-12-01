import { characterCount, wellFormed, loadOntology, type Ontology } from "./config.js";
export const ONTOLOGY = loadOntology();
export const ENTITY_TYPES = Object.keys(ONTOLOGY.entities);
export type EntityType = string;
export type EdgeType = string;
export type RepoKind = string;
export type EnvironmentStage = string;
export const endpointTypes = (ep: { entity_type: string | string[] }) => Array.isArray(ep.entity_type) ? ep.entity_type : [ep.entity_type];
export function edgeRules(config: Ontology) {
  return Object.fromEntries(Object.entries(config.relationships).map(([name, rel]) => [name, endpointTypes(rel.from).flatMap(from => endpointTypes(rel.to).map(to => [from, to] as const))]));
}
export const EDGE_RULES = edgeRules(ONTOLOGY);
export const EDGE_TYPES = Object.keys(EDGE_RULES);
const humanAttributes = (values: Ontology["shared_attributes"]) => Object.fromEntries(Object.entries(values).map(([name, a]) => [name, `${a.description ?? (a.required ? "Required on creation." : "Optional.")} (${a.type}${a.enum ? `; one of ${a.enum.join(", ")}` : ""}${a.maxLength ? `; maxLength=${a.maxLength}` : ""}${a.required ? "; required on creation" : ""}${a.immutable ? "; immutable" : ""})`]));
export function renderedSchema(config: Ontology) {
  return { version: config.version,
    entities: Object.fromEntries(Object.entries(config.entities).map(([name, e]) => [name, { description: e.description, attribute_definitions: e.attributes, attributes: { id: "Required. Stable globally unique ID; type cannot change.", name: "Required. Human-readable name.", ...humanAttributes(e.attributes) } }])),
    relationships: config.relationships,
    shared_attributes: { ...humanAttributes(config.shared_attributes), created_at: "Automatic. Creation timestamp.", updated_at: "Automatic. Update timestamp." }, shared_attribute_definitions: config.shared_attributes };
}
export const GRAPH_SCHEMA = renderedSchema(ONTOLOGY);
export function formatSchema(config = ONTOLOGY): string {
  const schema = renderedSchema(config);
  const endpoint = (ep: { entity_type: string | string[]; [key: string]: unknown }) => endpointTypes(ep).join(" / ") + Object.entries(ep).filter(([k]) => k !== "entity_type").map(([k, v]) => ` (${k}=${v})`).join("");
  const lines = [`# Knowledge graph · schema v${schema.version}`, "", "## Relationships", "", "```text"];
  for (const [name, rel] of Object.entries(schema.relationships)) lines.push(`${endpoint(rel.from)} --${name}--> ${endpoint(rel.to)}`);
  lines.push("```", "");
  for (const [name, rel] of Object.entries(schema.relationships)) {
    lines.push(`- **${name}**: ${rel.description}`);
    for (const [key, value] of Object.entries(humanAttributes(rel.attributes))) lines.push(`  - **${key}** — ${value}`);
  }
  lines.push("", "## Entities");
  for (const [name, e] of Object.entries(schema.entities)) { lines.push("", `### ${name}`, e.description, ""); for (const [k, v] of Object.entries(e.attributes)) lines.push(`- **${k}** — ${v}`); }
  lines.push("", "## Shared attributes", "");
  for (const [k, v] of Object.entries(schema.shared_attributes)) lines.push(`- **${k}** — ${v}`);
  return lines.join("\n");
}
export const ACTIONS = ["schema", "upsert_entity", "upsert_edge", "get", "search", "semantic_search", "neighbors", "delete_entity", "delete_edge"] as const;
export interface GraphInput {
  action: (typeof ACTIONS)[number]; id?: string; entity_type?: string; name?: string;
  kind?: RepoKind; stage?: EnvironmentStage; localPath?: string; gitlabUrl?: string; description?: string; source?: string;
  from?: string; to?: string; edge_type?: string; query?: string; limit?: number; direction?: "in" | "out" | "both";
  attributes?: Record<string, string | number | boolean>; filters?: Record<string, string | number | boolean>;
}
export function text(value: unknown, field: string, max = 512): string {
  if (typeof value !== "string" || !value.trim() || characterCount(value) > max) throw new Error(`${field} must be a non-blank string of at most ${max} characters`);
  if (!wellFormed(value)) throw new Error(`${field} must be well-formed Unicode`);
  return value;
}
export function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || characterCount(value) > max) throw new Error(`${field} must be a string of at most ${max} characters`);
  if (!wellFormed(value)) throw new Error(`${field} must be well-formed Unicode`);
  return value;
}
