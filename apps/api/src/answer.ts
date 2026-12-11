import type { Db } from "./db.js";
import type { Embedder } from "./embed.js";
import { sanitizeForPrompt, type Llm, type PromptSource } from "./llm.js";
import { search, type Hit } from "./retrieve.js";

export interface Citation {
  n: number;
  documentId: number;
  docName: string;
  version: number;
  loc: string;
  quote: string;
}
export interface Answer {
  answerable: boolean;
  text: string;
  citations: Citation[];
  note?: string;
}

export const NO_ANSWER = "I couldn't find an answer to that in your documents.";

const norm = (s: string) =>
  s.normalize("NFKC").replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();

/** "S2", "[S2]", "s 2", "2" -> "S2". */
export function sourceKey(s: string): string | null {
  const m = /S?\s*(\d+)/i.exec(s.trim());
  return m ? `S${m[1]}` : null;
}

/** Strip wrapping quotation marks and leading/trailing ellipses a model may add around a verbatim quote. */
export function cleanQuote(q: string): string {
  return q.trim().replace(/^["'“”‘’«»\s]+|["'“”‘’«»\s]+$/g, "").replace(/^(\.\.\.|…)\s*|\s*(\.\.\.|…)$/g, "").trim();
}

/**
 * Verbatim check. A quote with an internal ellipsis is accepted only if every piece (8+ chars) appears
 * in the source in order; anything paraphrased fails.
 */
export function quoteInText(quote: string, text: string): boolean {
  const hay = [norm(sanitizeForPrompt(text)), norm(text)];
  const pieces = norm(quote).split(/\s*(?:\.\.\.|…)\s*/).filter(Boolean);
  if (!pieces.length || (pieces.length === 1 ? pieces[0]!.length < 6 : pieces.some((p) => p.length < 8))) return false;
  return hay.some((h) => {
    let from = 0;
    for (const p of pieces) {
      const at = h.indexOf(p, from);
      if (at < 0) return false;
      from = at + p.length;
    }
    return true;
  });
}

/**
 * Retrieve, ask the model, then CHECK its work: a citation survives only if its quote really
 * appears in the chunk it points at. Claims whose citations fail are dropped; if nothing
 * verifiable is left we refuse rather than show an unbacked answer.
 */
export async function answerQuestion(
  db: Db,
  deps: { embedder: Embedder | null; llm: Llm },
  userId: number,
  question: string,
  priorQuestions: string[],
): Promise<Answer> {
  // Short follow-ups ("and for managers?") need the previous question to retrieve well.
  const retrievalQuery = question.split(/\s+/).length < 8 && priorQuestions.length ? `${priorQuestions.at(-1)} ${question}` : question;
  const hits = await search(db, deps.embedder, userId, retrievalQuery);
  if (!hits.length) return { answerable: false, text: NO_ANSWER, citations: [], note: "No documents matched. Upload a document first, or rephrase." };

  const byId = new Map<string, Hit>();
  const sources: PromptSource[] = hits.map((h, i) => {
    const id = `S${i + 1}`;
    byId.set(id, h);
    return { id, document: h.docName, version: h.version, location: h.loc, text: h.text };
  });

  const raw = await deps.llm.answer({ question, priorQuestions: priorQuestions.slice(-3), sources });
  if (!raw.answerable) return { answerable: false, text: NO_ANSWER, citations: [], note: raw.answer.trim() || undefined };

  const verified = new Map<string, string>(); // source id -> first verified quote
  for (const c of raw.citations) {
    const key = sourceKey(c.source);
    const hit = key ? byId.get(key) : undefined;
    const quote = cleanQuote(c.quote);
    const ok = !!hit && quoteInText(quote, hit.text);
    // Log the shape of a rejected citation (never its text) so format drift between models is visible.
    if (!ok) console.warn(`[verify] rejected source=${JSON.stringify(c.source).slice(0, 20)} found=${!!hit} quoteLen=${quote.length}`);
    if (ok && !verified.has(key!)) verified.set(key!, quote);
  }

  // Renumber markers by first appearance and drop any marker that has no verified quote.
  // Accepts [S1], [S1, S2], [S1; S2] and [s1].
  const order: string[] = [];
  const num = (key: string) => {
    if (!order.includes(key)) order.push(key);
    return order.indexOf(key) + 1;
  };
  let text = raw.answer.replace(/\s*\[((?:\s*S\s*\d+\s*[,;]?)+)\]/gi, (_m, ids: string) => {
    const keys = [...new Set([...ids.matchAll(/S\s*(\d+)/gi)].map((m) => `S${m[1]}`))].filter((k) => verified.has(k));
    return keys.length ? " " + keys.map((k) => `[${num(k)}]`).join("") : "";
  });
  text = text.replace(/[ \t]+\n/g, "\n").trim();
  // Model gave verified quotes but forgot inline markers: attach them at the end rather than discard real evidence.
  if (!order.length && verified.size) text = `${text} ${[...verified.keys()].map((k) => `[${num(k)}]`).join("")}`;

  if (!order.length) {
    return { answerable: false, text: NO_ANSWER, citations: [], note: "I found related passages but couldn't verify a quote that supports an answer, so I'm not going to guess." };
  }
  const citations: Citation[] = order.map((key, i) => {
    const h = byId.get(key)!;
    return { n: i + 1, documentId: h.documentId, docName: h.docName, version: h.version, loc: h.loc, quote: verified.get(key)! };
  });
  return { answerable: true, text, citations };
}
