import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite, digest, DIMENSIONS, embeddingVersion, type Embed } from "./embeddings.js";
import type { Entity } from "./store.js";

export const MAX_CANDIDATES = 1000;
const BATCH_SIZE = 8;
const HEADER_BYTES = 32;
const CACHE_BYTES = HEADER_BYTES + DIMENSIONS * Float32Array.BYTES_PER_ELEMENT;
const notFound = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

function embeddingText(entity: Entity) {
  // Put human-readable context first, ahead of opaque IDs and metadata.
  const fields = [entity.name, entity.description, entity.entity_type];
  const excluded = new Set(["name", "description", "entity_type", "source", "created_at", "updated_at", "id"]);
  for (const key of Object.keys(entity).sort()) {
    const value = entity[key];
    if (!excluded.has(key) && typeof value === "string" && value.trim()) fields.push(`${key}: ${value}`);
  }
  fields.push(entity.id);
  return fields.filter(Boolean).join("\n").slice(0, 2048).replace(/[\uD800-\uDBFF]$/u, "");
}

function validVector(vector: Float32Array | undefined): vector is Float32Array {
  return vector instanceof Float32Array && vector.length === DIMENSIONS && Math.abs(Math.hypot(...vector) - 1) < 0.001;
}

export class VectorCache {
  readonly directory: string;
  constructor(graphPath: string) { this.directory = `${graphPath}.embeddings`; }
  private path(id: string) { return join(this.directory, digest(id)); }
  async invalidate(id: string) { await rm(this.path(id), { force: true }); }

  async read(id: string, key: Buffer): Promise<Float32Array | undefined> {
    const path = this.path(id);
    try {
      if ((await stat(path)).size !== CACHE_BYTES) return;
      const bytes = await readFile(path);
      if (bytes.length !== CACHE_BYTES || !bytes.subarray(0, HEADER_BYTES).equals(key)) return;
      const vector = Float32Array.from({ length: DIMENSIONS }, (_, i) => bytes.readFloatLE(HEADER_BYTES + i * 4));
      if (validVector(vector)) return vector;
    } catch (error) { if (!notFound(error)) throw error; }
  }

  async persist(entries: { id: string; key: Buffer; vector: Float32Array }[], signal?: AbortSignal) {
    if (!entries.length) return;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (let i = 0; i < entries.length; i += BATCH_SIZE) {
      signal?.throwIfAborted();
      // Settle all writes before releasing the graph's queue, even on failure.
      const batch = await Promise.allSettled(entries.slice(i, i + BATCH_SIZE).map(async ({ id, key, vector }) => {
        const bytes = Buffer.alloc(CACHE_BYTES);
        key.copy(bytes);
        vector.forEach((value, j) => bytes.writeFloatLE(value, HEADER_BYTES + j * 4));
        await atomicWrite(this.path(id), bytes);
      }));
      const failure = batch.find(result => result.status === "rejected");
      if (failure) throw failure.reason;
    }
  }
}

export async function rankEntities(entities: Entity[], query: string, limit: number, cache: VectorCache, embed: Embed, signal?: AbortSignal) {
  const pending: { id: string; key: Buffer; vector: Float32Array }[] = [];
  if (!entities.length) return { matches: [], pending };
  const [queryVector] = await embed([query], signal);
  if (!validVector(queryVector)) throw new Error("Invalid search query embedding");
  const ranked: { entity: Entity; score: number }[] = [];
  for (let i = 0; i < entities.length; i += BATCH_SIZE) {
    signal?.throwIfAborted();
    const batch = await Promise.all(entities.slice(i, i + BATCH_SIZE).map(async entity => {
      const text = embeddingText(entity);
      const key = Buffer.from(digest(`${embeddingVersion}\0${text}`), "hex");
      return { entity, text, key, vector: await cache.read(entity.id, key) };
    }));
    const missing = batch.filter(entry => !entry.vector);
    if (missing.length) {
      const computed = await embed(missing.map(entry => entry.text), signal);
      if (computed.length !== missing.length) throw new Error("Unexpected number of entity embeddings");
      missing.forEach((entry, j) => {
        const vector = computed[j];
        if (!validVector(vector)) throw new Error("Invalid entity embedding");
        entry.vector = vector;
        pending.push({ id: entry.entity.id, key: entry.key, vector });
      });
    }
    for (const { entity, vector } of batch) {
      let score = 0;
      for (let j = 0; j < DIMENSIONS; j++) score += queryVector[j]! * vector![j]!;
      ranked.push({ entity, score: Math.max(-1, Math.min(1, score)) });
    }
  }
  // Input is already ordered by ID; stable sort preserves that order for ties.
  ranked.sort((a, b) => b.score - a.score);
  return { matches: ranked.slice(0, limit), pending };
}
