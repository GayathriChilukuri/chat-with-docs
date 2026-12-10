import type { Config } from "./config.js";

export interface Embedder {
  name: string;
  embedDocs(texts: string[]): Promise<Float32Array[]>;
  embedQuery(text: string): Promise<Float32Array>;
}

const BGE_QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

/** Local ONNX model via transformers.js: no API key, and document text never leaves the machine for embedding. */
async function localEmbedder(dataDir: string): Promise<Embedder> {
  const { pipeline, env } = await import("@huggingface/transformers");
  env.cacheDir = `${dataDir}/models`;
  const extractor: any = await pipeline("feature-extraction", "Xenova/bge-small-en-v1.5", { dtype: "q8" });
  const run = async (texts: string[]) => {
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 16) {
      const t = await extractor(texts.slice(i, i + 16), { pooling: "cls", normalize: true });
      const dim = t.dims[1] as number;
      for (let j = 0; j < t.dims[0]; j++) out.push(Float32Array.from((t.data as Float32Array).subarray(j * dim, (j + 1) * dim)));
    }
    return out;
  };
  return {
    name: "bge-small-en-v1.5 (local)",
    embedDocs: run,
    embedQuery: async (q) => (await run([BGE_QUERY_PREFIX + q]))[0]!,
  };
}

/** Deterministic hashed bag-of-words. Used by tests and as an emergency fallback; not semantic. */
export function fakeEmbedder(): Embedder {
  const DIM = 256;
  const embed = (text: string) => {
    const v = new Float32Array(DIM);
    for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      let h = 2166136261;
      for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
      v[(h >>> 0) % DIM]! += 1;
    }
    const n = Math.hypot(...v) || 1;
    return v.map((x) => x / n);
  };
  return { name: "hashed-bow (test)", embedDocs: async (t) => t.map(embed), embedQuery: async (q) => embed(q) };
}

/** Lazy, memoised. If the model can't load we return null and search falls back to keyword-only. */
export function lazyEmbedder(config: Config): () => Promise<Embedder | null> {
  let p: Promise<Embedder | null> | null = null;
  return () =>
    (p ??= (async () => {
      if (config.embeddings === "fake") return fakeEmbedder();
      try {
        return await localEmbedder(config.dataDir);
      } catch (e) {
        console.error("[embeddings] local model unavailable, using keyword search only:", (e as Error).message);
        return null;
      }
    })());
}

export const toBlob = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
export const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
export const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
};
