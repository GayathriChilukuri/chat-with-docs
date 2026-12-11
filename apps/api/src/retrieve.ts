import type { Db } from "./db.js";
import { dot, fromBlob, type Embedder } from "./embed.js";

export interface Hit {
  chunkId: number;
  documentId: number;
  docName: string;
  version: number;
  loc: string;
  page: number | null;
  kind: string;
  text: string;
  score: number;
}

export const STOP = new Set("a an and are as at be by can do does for from has have how i if in is it its me my of on or that the this to was we what when where which who why will with you your about into than then there their they them these those not no any all".split(" "));

export function ftsQuery(q: string): string | null {
  const toks = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1 && !STOP.has(t));
  const uniq = [...new Set(toks)].slice(0, 24);
  return uniq.length ? uniq.map((t) => `"${t}"`).join(" OR ") : null;
}

/**
 * Hybrid search over ONE user's chunks. user_id is bound in every query: there is no code path
 * here that can see another user's data.
 */
export async function search(db: Db, embedder: Embedder | null, userId: number, query: string, k = 8): Promise<Hit[]> {
  const pool = 30;
  const ranks = new Map<number, number>(); // chunkId -> RRF score

  const q = ftsQuery(query);
  if (q) {
    const rows = db
      .prepare("SELECT chunk_id FROM chunks_fts WHERE chunks_fts MATCH ? AND user_id = ? ORDER BY bm25(chunks_fts) LIMIT ?")
      .all(q, userId, pool) as { chunk_id: number }[];
    rows.forEach((r, i) => ranks.set(r.chunk_id, (ranks.get(r.chunk_id) ?? 0) + 1 / (60 + i)));
  }

  let qv: Float32Array | null = null;
  if (embedder) {
    try {
      qv = await embedder.embedQuery(query);
    } catch (e) {
      // A hosted embedding API being down or rate-limited degrades to keyword search; it never blocks answers.
      console.error("[search] query embedding failed, keyword only:", (e as Error).message.slice(0, 160));
    }
  }
  if (embedder && qv) {
    const rows = db.prepare("SELECT id, embedding FROM chunks WHERE user_id = ? AND embedding IS NOT NULL AND embed_model = ?").all(userId, embedder.name) as { id: number; embedding: Uint8Array }[];
    const scored = rows.map((r) => ({ id: r.id, s: dot(qv, fromBlob(r.embedding)) })).sort((a, b) => b.s - a.s).slice(0, pool);
    scored.forEach((r, i) => ranks.set(r.id, (ranks.get(r.id) ?? 0) + 1 / (60 + i)));
  }

  const top = [...ranks.entries()].sort((a, b) => b[1] - a[1]).slice(0, k);
  const get = db.prepare(
    `SELECT c.id, c.document_id, c.loc, c.page, c.kind, c.text, d.name, d.version
       FROM chunks c JOIN documents d ON d.id = c.document_id
      WHERE c.id = ? AND c.user_id = ? AND d.status = 'ready'`,
  );
  const hits: Hit[] = [];
  for (const [id, score] of top) {
    const r = get.get(id, userId) as any;
    if (r) hits.push({ chunkId: r.id, documentId: r.document_id, docName: r.name, version: r.version, loc: r.loc, page: r.page, kind: r.kind, text: r.text, score });
  }
  return hits;
}
