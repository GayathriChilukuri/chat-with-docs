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
    const hit = byId.get(c.source.trim().toUpperCase());
    const q = norm(c.quote);
    if (!hit || q.length < 8) continue;
    if (norm(sanitizeForPrompt(hit.text)).includes(q) || norm(hit.text).includes(q)) {
      if (!verified.has(c.source.trim().toUpperCase())) verified.set(c.source.trim().toUpperCase(), c.quote.trim());
    }
  }

  // Renumber markers by first appearance and drop any marker that has no verified quote.
  const order: string[] = [];
  let text = raw.answer.replace(/\s*\[(S\d+)\]/gi, (_m, id: string) => {
    const key = id.toUpperCase();
    if (!verified.has(key)) return "";
    if (!order.includes(key)) order.push(key);
    return ` [${order.indexOf(key) + 1}]`;
  });
  text = text.replace(/[ \t]+\n/g, "\n").trim();

  if (!order.length) {
    return { answerable: false, text: NO_ANSWER, citations: [], note: "I found related passages but couldn't verify a quote that supports an answer, so I'm not going to guess." };
  }
  const citations: Citation[] = order.map((key, i) => {
    const h = byId.get(key)!;
    return { n: i + 1, documentId: h.documentId, docName: h.docName, version: h.version, loc: h.loc, quote: verified.get(key)! };
  });
  return { answerable: true, text, citations };
}
