import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export const DIMENSIONS = 384;
const revision = "751bff37182d3f1213fa05d7196b954e230abad9";
const model = "Xenova/all-MiniLM-L6-v2";
const modelURL = `https://huggingface.co/${model}/resolve/${revision}/`;
const modelFiles = [
  ["tokenizer.json", 711661, "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"],
  ["tokenizer_config.json", 366, "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3"],
  ["onnx/model_quantized.onnx", 22972370, "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1"],
] as const;
export const embeddingVersion = `${model}@${revision}:q8-mean-256-v1`;
export const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export type Embed = (texts: string[], signal?: AbortSignal) => Promise<Float32Array[]>;

export async function atomicWrite(path: string, value: Buffer) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, value, { mode: 0o600, flag: "wx" });
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}

async function getModelFile(dir: string, [file, size, hash]: typeof modelFiles[number]) {
  const path = join(dir, basename(file));
  try {
    if ((await stat(path)).size === size) {
      const cached = await readFile(path);
      if (digest(cached) === hash) return cached;
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  // Only pinned model artifacts are fetched. Graph text is never used in a request.
  const response = await fetch(new URL(file, modelURL), { signal: AbortSignal.timeout(90_000) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Could not download ${file} (HTTP ${response.status})`);
  }
  const bytes = Buffer.alloc(size);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw new Error(`Unexpected size for ${file}`);
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally { await reader.cancel(); }
  if (offset !== size || digest(bytes) !== hash) throw new Error(`Model integrity check failed for ${file}`);
  await atomicWrite(path, bytes);
  return bytes;
}

async function loadModel(): Promise<Embed> {
  const [ort, { Tokenizer }] = await Promise.all([import("onnxruntime-web/wasm"), import("@huggingface/tokenizers")])
    .catch(error => { throw new Error("Local embedding runtime unavailable; reinstall Mnemos with optional dependencies enabled", { cause: error }); });
  const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "mnemos", "models", revision);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const [tokenizer, config, weights] = await Promise.all(modelFiles.map(file => getModelFile(dir, file)));
  const encoder = new Tokenizer(JSON.parse(tokenizer!.toString()), JSON.parse(config!.toString()));
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(weights!, { executionProviders: ["wasm"] });
  return async (texts, signal) => {
    signal?.throwIfAborted();
    // MiniLM was trained for up to 256 tokens. Preserve the final [SEP].
    const ids = texts.map(text => {
      const tokens: number[] = encoder.encode(text, { add_special_tokens: true }).ids;
      return tokens.length <= 256 ? tokens : [...tokens.slice(0, 255), tokens.at(-1)!];
    });
    const width = Math.max(...ids.map(row => row.length));
    const input = new BigInt64Array(texts.length * width);
    const mask = new BigInt64Array(input.length);
    ids.forEach((row, i) => row.forEach((id, j) => { input[i * width + j] = BigInt(id); mask[i * width + j] = 1n; }));
    const shape = [texts.length, width];
    const { last_hidden_state: hidden } = await session.run({
      input_ids: new ort.Tensor("int64", input, shape),
      attention_mask: new ort.Tensor("int64", mask, shape),
      token_type_ids: new ort.Tensor("int64", new BigInt64Array(input.length), shape),
    });
    signal?.throwIfAborted();
    if (!hidden || hidden.type !== "float32" || hidden.dims.join() !== [...shape, DIMENSIONS].join()) throw new Error("Unexpected MiniLM output shape");
    const output = hidden.data as Float32Array;
    return ids.map((row, i) => {
      const pooled = new Float32Array(DIMENSIONS);
      for (let j = 0; j < row.length; j++) {
        const offset = (i * width + j) * DIMENSIONS;
        for (let k = 0; k < DIMENSIONS; k++) pooled[k] = pooled[k]! + output[offset + k]!;
      }
      // Normalizing a sum is equivalent to normalizing the masked mean.
      const norm = Math.hypot(...pooled);
      if (!Number.isFinite(norm) || norm === 0) throw new Error("Invalid MiniLM embedding");
      return pooled.map(x => x / norm);
    });
  };
}

let loading: Promise<Embed> | undefined;
export const embedLocally: Embed = async (texts, signal) => {
  signal?.throwIfAborted();
  const embed = await (loading ??= loadModel().catch(error => {
    loading = undefined;
    throw new Error(`Unable to initialize local semantic search: ${error instanceof Error ? error.message : error}`, { cause: error });
  }));
  return embed(texts, signal);
};