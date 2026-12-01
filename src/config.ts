import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
import { mnemosEnv } from "./env.js";
import { adjacentOntologyPath, canonicalDatabasePath, databasePath } from "./paths.js";

export interface Attribute { type: "string" | "number" | "boolean"; enum?: string[]; maxLength?: number; required?: boolean; immutable?: boolean; description?: string }
export interface Endpoint { entity_type: string | string[]; [attribute: string]: unknown }
export interface Ontology {
  version: number;
  entities: Record<string, { description: string; attributes: Record<string, Attribute> }>;
  relationships: Record<string, { description: string; from: Endpoint; to: Endpoint; attributes: Record<string, Attribute> }>;
  shared_attributes: Record<string, Attribute>;
}
const identifier = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const cypherKeywords = new Set(["match", "create", "return", "where", "set", "delete", "merge", "from", "to", "table", "node", "rel", "group", "primary", "key", "call", "with", "as", "order", "by", "limit", "union", "alter", "drop", "and", "or", "not", "null", "true", "false"]);
const reserved = new Set(["action", "id", "name", "entity_type", "edge_type", "from", "to", "query", "limit", "direction", "attributes", "filters", "created_at", "updated_at", "KGSchema"]);
const legacyNodeColumnNames = ["kind", "stage", "localPath", "gitlabUrl"];
const legacyByFoldedName = new Map(legacyNodeColumnNames.map(name => [name.toLowerCase(), name]));
const fail = (message: string): never => { throw new Error(`Invalid ontology: ${message}`); };
function object(value: any, keys?: string[], context = "configuration") {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${context}: expected mapping`);
  if (keys && Object.keys(value).some((key) => !keys.includes(key))) fail(`${context}: unknown configuration key`);
}
export function validateOntology(value: any): Ontology {
  object(value, ["version", "entities", "relationships", "shared_attributes"]);
  if (!Number.isInteger(value.version) || value.version < 1) fail("version must be a positive integer");
  object(value.entities); object(value.relationships); object(value.shared_attributes);
  if (!Object.keys(value.entities).length) fail("entities required");
  const labels = new Set<string>(); const columns = new Map<string, string>();
  const attributes = (attrs: any, context: string) => {
    object(attrs, undefined, `${context} attributes`);
    for (const [key, a] of Object.entries(attrs) as [string, Attribute][]) {
      if (!identifier.test(key) || reserved.has(key) || reserved.has(key.toLowerCase()) || cypherKeywords.has(key.toLowerCase())) fail(`unsafe/reserved attribute ${key}`);
      object(a, ["type", "enum", "maxLength", "required", "immutable", "description"], `${context}.${key}`);
      const legacy = legacyByFoldedName.get(key.toLowerCase());
      if (legacy && legacy !== key) fail(`conflicting column ${key}; use ${legacy}`);
      if (legacy && a.type !== "string") fail(`${context}.${key} is a legacy string column`);
      if (!["string", "number", "boolean"].includes(a.type)) fail(`unsupported type for ${key}`);
      if (a.enum !== undefined && (a.type !== "string" || !Array.isArray(a.enum) || !a.enum.length || a.enum.some(v => typeof v !== "string" || !v || !wellFormed(v)) || new Set(a.enum).size !== a.enum.length)) fail(`invalid enum ${key}`);
      if (a.maxLength !== undefined && (a.type !== "string" || !Number.isInteger(a.maxLength) || a.maxLength < 1 || a.maxLength > 8000)) fail(`invalid maxLength ${key}`);
      if (a.enum?.some(v => characterCount(v) > (a.maxLength ?? 8000))) fail(`enum exceeds maxLength ${key}`);
      for (const flag of ["required", "immutable"] as const) if (a[flag] !== undefined && typeof a[flag] !== "boolean") fail(`invalid ${flag}`);
      if (a.description !== undefined && typeof a.description !== "string") fail("description must be text");
      const folded = key.toLowerCase(); const signature = JSON.stringify([key, a.type, a.enum ?? null, a.maxLength ?? null]);
      if (columns.has(folded) && columns.get(folded) !== signature) fail(`conflicting column ${key}`);
      columns.set(folded, signature);
    }
  };
  attributes(value.shared_attributes, "shared_attributes");
  for (const key of ["description", "source"]) if (value.shared_attributes[key]?.type !== "string") fail(`${key} must be a shared string attribute`);
  for (const section of [value.entities, value.relationships]) for (const [name, def] of Object.entries(section) as [string, any][]) {
    if (!identifier.test(name) || name.toLowerCase() === "kgschema" || cypherKeywords.has(name.toLowerCase()) || labels.has(name.toLowerCase())) fail(`unsafe/duplicate label ${name}`);
    labels.add(name.toLowerCase());
    object(def, section === value.entities ? ["description", "attributes"] : ["description", "attributes", "from", "to"], name);
    if (typeof def.description !== "string") fail(`description required for ${name}`);
    attributes(def.attributes, name);
    if (Object.keys(def.attributes).some(k => Object.hasOwn(value.shared_attributes, k))) fail("shared attribute redefined");
  }
  for (const rel of Object.values(value.relationships) as any[]) for (const ep of [rel.from, rel.to]) {
    object(ep);
    const types: unknown[] = Array.isArray(ep.entity_type) ? ep.entity_type : [ep.entity_type];
    if (!types.length || new Set(types).size !== types.length || types.some(t => typeof t !== "string" || !Object.hasOwn(value.entities, t))) fail("unknown/duplicate endpoint type");
    for (const [key, val] of Object.entries(ep)) if (key !== "entity_type") for (const type of types) {
      const attr = value.entities[type as string].attributes[key] ?? value.shared_attributes[key];
      if (!attr || !attr.immutable) fail(`endpoint constraint ${key} must reference an immutable attribute`);
      validateValue(val, key, attr);
    }
  }
  return value;
}
// With the Unicode flag, matched surrogate code units are unpaired.
export const wellFormed = (value: string) => !/[\uD800-\uDFFF]/u.test(value);
export const characterCount = (value: string) => [...value].length;
export function validateValue(value: unknown, key: string, attr: Attribute) {
  if (typeof value !== attr.type || (typeof value === "number" && !Number.isFinite(value))) throw new Error(`${key} must be ${attr.type}`);
  if (typeof value === "string" && (!wellFormed(value) || characterCount(value) > (attr.maxLength ?? 8000) || attr.required && !value.trim())) throw new Error(`Invalid ${key}`);
  if (attr.enum && !attr.enum.includes(value as string)) throw new Error(`Invalid ${key}; expected ${attr.enum.join(" or ")}`);
}
export const legacyOntologyPath = fileURLToPath(new URL("./legacy-v5.json", import.meta.url));
export const defaultOntologyPath = fileURLToPath(new URL("./ontology.yaml", import.meta.url));
export const ONTOLOGY_MAX_BYTES = 128 * 1024;
function parseSource(source: string) {
  if (Buffer.byteLength(source) > ONTOLOGY_MAX_BYTES) fail("configuration exceeds 128 KiB");
  const doc = parseDocument(source, { uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length) fail([...doc.errors, ...doc.warnings].map(e => e.message).join("; "));
  return doc.toJS({ maxAliasCount: 0 });
}
export function parseOntology(source: string): Ontology {
  return deepFreeze(validateOntology(parseSource(source)));
}
export function loadOntology(path?: string): Ontology {
  const configured = mnemosEnv("ONTOLOGY");
  if (path === undefined && configured === undefined) return loadDatabaseOntology(databasePath(process.cwd()));
  const target = resolve(path ?? configured!);
  const source = readFileSync(target, "utf8");
  if (target !== legacyOntologyPath) return parseOntology(source);
  // Keep the immutable historical baseline readable, without exposing its old prose field.
  const value = parseSource(source);
  delete value.rules;
  return deepFreeze(validateOntology(value));
}
/** Missing sidecars use the bundled schema until the owner creates an editable copy. */
export function loadDatabaseOntology(database: string, configured = mnemosEnv("ONTOLOGY")): Ontology {
  if (configured !== undefined) return loadOntology(configured);
  const target = adjacentOntologyPath(canonicalDatabasePath(database));
  let fd: number;
  try { fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return loadOntology(defaultOntologyPath);
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error(`Expected a regular ontology file: ${target}`);
    if (info.size > ONTOLOGY_MAX_BYTES) fail("configuration exceeds 128 KiB");
    const bytes = Buffer.alloc(ONTOLOGY_MAX_BYTES + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > ONTOLOGY_MAX_BYTES) fail("configuration exceeds 128 KiB");
    return parseOntology(bytes.toString("utf8", 0, size));
  } finally { closeSync(fd); }
}
export function deepFreeze<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(deepFreeze); Object.freeze(value); } return value; }
function canonical(value: any): any { return Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value; }
export const fingerprint = (value: Ontology) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
/** Only additive types/optional attributes; no reinterpretation of any existing definition. */
export function assertCompatible(old: Ontology, next: Ontology) {
  for (const section of ["entities", "relationships", "shared_attributes"] as const) {
    for (const [name, def] of Object.entries(old[section])) {
      const candidate: any = next[section][name];
      if (!candidate) throw new Error(`Incompatible ontology: removed ${name}`);
      const before: any = structuredClone(def); const after: any = structuredClone(candidate);
      delete before.description; delete after.description;
      if (before.attributes) {
        for (const [key, attr] of Object.entries(before.attributes)) {
          const oldAttr: any = structuredClone(attr); const nextAttr: any = structuredClone(after.attributes[key]);
          delete oldAttr.description; if (nextAttr) delete nextAttr.description;
          if (JSON.stringify(canonical(oldAttr)) !== JSON.stringify(canonical(nextAttr))) throw new Error(`Incompatible ontology: changed ${name}.${key}`);
          delete after.attributes[key];
        }
        if (Object.values(after.attributes).some((a: any) => a.required)) throw new Error(`Incompatible ontology: new required attribute on ${name}`);
        delete before.attributes; delete after.attributes;
      }
      if (JSON.stringify(canonical(before)) !== JSON.stringify(canonical(after))) throw new Error(`Incompatible ontology: changed ${name}`);
    }
  }
  for (const [key, attr] of Object.entries(next.shared_attributes)) if (!(key in old.shared_attributes) && attr.required) throw new Error(`Incompatible ontology: new required ${key}`);
}
export function columns(config: Ontology, edges = false): Record<string, Attribute> {
  return Object.assign({}, config.shared_attributes, ...Object.values(edges ? config.relationships : config.entities).map(d => d.attributes));
}
export const sqlType = (a: Attribute) => ({ string: "STRING", number: "DOUBLE", boolean: "BOOL" })[a.type];
