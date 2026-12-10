import type { Section } from "./extract.js";

export interface ChunkDraft {
  loc: string;
  page: number | null;
  kind: "text" | "table";
  text: string;
}

const TARGET = 1100;
const MAX = 1700;

function splitLong(text: string): string[] {
  if (text.length <= MAX) return [text];
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > TARGET) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
    while (cur.length > MAX) {
      out.push(cur.slice(0, MAX).trim());
      cur = cur.slice(MAX);
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Split a table by rows; every piece keeps the header row so a number is never separated from its column name. */
export function splitTable(text: string): string[] {
  if (text.length <= MAX) return [text];
  const [header, ...rows] = text.split("\n");
  const out: string[] = [];
  let cur: string[] = [];
  let len = header!.length;
  for (const r of rows) {
    if (cur.length && len + r.length > TARGET) {
      out.push([header, ...cur].join("\n"));
      cur = [];
      len = header!.length;
    }
    cur.push(r);
    len += r.length + 1;
  }
  if (cur.length) out.push([header, ...cur].join("\n"));
  return out;
}

export function chunkSections(sections: Section[]): ChunkDraft[] {
  const out: ChunkDraft[] = [];
  for (const sec of sections) {
    let buf: string[] = [];
    let fresh = 0; // paragraphs added since the last flush (excludes the carried-over overlap)
    const len = () => buf.reduce((n, p) => n + p.length, 0);
    const emit = () => {
      if (fresh > 0) out.push({ loc: sec.loc, page: sec.page, kind: "text", text: buf.join("\n\n") });
    };
    const flush = () => {
      emit();
      // Carry the last short paragraph into the next chunk so facts split across a boundary stay retrievable.
      const tail = buf.at(-1);
      buf = fresh > 0 && tail && tail.length < 400 ? [tail] : [];
      fresh = 0;
    };
    for (const b of sec.blocks) {
      if (b.kind === "table") {
        emit();
        buf = [];
        fresh = 0;
        for (const piece of splitTable(b.text)) out.push({ loc: sec.loc, page: sec.page, kind: "table", text: piece });
        continue;
      }
      for (const piece of splitLong(b.text)) {
        if (buf.length && len() + piece.length > TARGET) flush();
        buf.push(piece);
        fresh++;
      }
    }
    emit();
  }
  return out;
}
