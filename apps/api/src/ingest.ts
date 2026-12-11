import { createHash } from "node:crypto";
import type { Config } from "./config.js";
import { checkpoint, purgeDocument, tx, type Db } from "./db.js";
import { chunkSections } from "./chunk.js";
import { toBlob, type Embedder } from "./embed.js";
import { detectKind, extractIsolated, UnsupportedFile } from "./extract.js";

export const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
export const nameKey = (n: string) => n.normalize("NFKC").trim().toLowerCase();

const INJECTION = [
  /ignore (all |any |the )?(previous|prior|above|earlier) (instructions|prompts?|rules)/i,
  /disregard (all |any |the )?(previous|prior|above|earlier|your) (instructions|prompts?|rules)/i,
  /\b(you are now|act as|pretend to be)\b.{0,40}\b(assistant|ai|model|system)\b/i,
  /(reveal|print|show|repeat) (your|the) (system )?(prompt|instructions)/i,
  /<\/?(system|assistant|instructions?)>/i,
  /\bnew instructions?\s*:/i,
];

export function scanForInjection(texts: { loc: string; text: string }[]): string[] {
  const locs = new Set<string>();
  for (const t of texts) if (INJECTION.some((re) => re.test(t.text))) locs.add(t.loc);
  return locs.size
    ? [`Contains text that reads like instructions to an AI (${[...locs].slice(0, 3).join(", ")}). It is treated as plain document content and never obeyed, but be careful what you trust in this file.`]
    : [];
}

/** One job at a time: embedding is CPU-bound and this keeps memory flat. */
export class IngestQueue {
  private tail: Promise<void> = Promise.resolve();
  constructor(private db: Db, private config: Config, private getEmbedder: () => Promise<Embedder | null>) {}

  enqueue(docId: number, userId: number, name: string, buf: Buffer): Promise<void> {
    const job = this.tail.then(() => this.run(docId, userId, name, buf)).catch((e) => console.error("[ingest] unexpected", e));
    this.tail = job;
    return job;
  }

  private fail(docId: number, userId: number, msg: string) {
    this.db.prepare("UPDATE documents SET status = 'failed', error = ? WHERE id = ? AND user_id = ?").run(msg, docId, userId);
  }

  private async run(docId: number, userId: number, name: string, buf: Buffer) {
    const { db } = this;
    const alive = () => db.prepare("SELECT 1 FROM documents WHERE id = ? AND user_id = ?").get(docId, userId) !== undefined;
    try {
      const kind = detectKind(name, buf);
      const ex = await extractIsolated(kind, buf, this.config.maxPages);
      const drafts = chunkSections(ex.sections);
      if (!drafts.length) {
        return this.fail(
          docId,
          userId,
          ex.emptyPages.length ? "No text could be extracted. This looks like a scanned PDF; scanned images aren't supported yet." : "The file has no text.",
        );
      }
      const warnings: string[] = [];
      if (ex.emptyPages.length) {
        const list = ex.emptyPages.slice(0, 8).join(", ") + (ex.emptyPages.length > 8 ? "…" : "");
        warnings.push(`${ex.emptyPages.length} page(s) had no extractable text (scanned images?) and can't be searched: ${list}.`);
      }
      warnings.push(...scanForInjection(drafts));

      const embedder = await this.getEmbedder();
      if (!embedder) warnings.push("Semantic search model unavailable; this document is searchable by keywords only.");
      let vectors: Float32Array[] | null = null;
      if (embedder) {
        try {
          vectors = await embedder.embedDocs(drafts.map((d) => `${name} (${d.loc})\n${d.text}`));
        } catch (e) {
          console.error("[ingest] embedding failed, keyword search only:", (e as Error).message.slice(0, 160));
          warnings.push("Semantic search was unavailable while this file was processed; it is searchable by keywords only. Re-upload later for full search.");
        }
      }

      if (!alive()) return; // deleted while processing
      tx(db, () => {
        const doc = db.prepare("SELECT replaces_id FROM documents WHERE id = ? AND user_id = ?").get(docId, userId) as { replaces_id: number | null };
        const insChunk = db.prepare("INSERT INTO chunks (user_id, document_id, idx, page, loc, kind, text, embedding, embed_model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
        const insFts = db.prepare("INSERT INTO chunks_fts (text, chunk_id, user_id) VALUES (?, ?, ?)");
        drafts.forEach((d, i) => {
          const r = insChunk.run(userId, docId, i, d.page, d.loc, d.kind, d.text, vectors ? toBlob(vectors[i]!) : null, vectors ? embedder!.name : null);
          insFts.run(`${name}\n${d.text}`, Number(r.lastInsertRowid), userId);
        });
        // The swap is atomic: queries see the old version or the new one, never both and never neither.
        if (doc.replaces_id) {
          const old = db.prepare("SELECT id FROM documents WHERE id = ? AND user_id = ?").get(doc.replaces_id, userId);
          if (old) purgeDocument(db, userId, doc.replaces_id, { markStale: true });
        }
        db.prepare("UPDATE documents SET status = 'ready', pages = ?, chunk_count = ?, warnings = ?, error = NULL, replaces_id = NULL WHERE id = ? AND user_id = ?").run(
          ex.pageCount,
          drafts.length,
          JSON.stringify(warnings),
          docId,
          userId,
        );
      });
      checkpoint(db);
    } catch (e) {
      if (e instanceof UnsupportedFile) this.fail(docId, userId, e.message);
      else {
        console.error("[ingest] failed", e);
        this.fail(docId, userId, "Something went wrong while reading this file.");
      }
    }
  }
}
