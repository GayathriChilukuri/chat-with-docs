import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import mammoth from "mammoth";

export interface Block {
  kind: "text" | "table";
  text: string; // tables: rows separated by \n, cells by " | "
}
export interface Section {
  loc: string; // human-readable location shown in citations
  page: number | null;
  blocks: Block[];
}
export interface Extracted {
  sections: Section[];
  pageCount: number | null;
  emptyPages: number[];
}

export class UnsupportedFile extends Error {}

export type FileKind = "pdf" | "docx" | "txt" | "md";

export function detectKind(name: string, buf: Buffer): FileKind {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const head = buf.subarray(0, 5).toString("latin1");
  if (ext === "pdf") {
    if (!head.startsWith("%PDF-")) throw new UnsupportedFile("This file isn't a valid PDF.");
    return "pdf";
  }
  if (ext === "docx") {
    if (!head.startsWith("PK")) throw new UnsupportedFile("This file isn't a valid .docx.");
    return "docx";
  }
  if (ext === "txt" || ext === "md" || ext === "markdown") {
    if (buf.includes(0)) throw new UnsupportedFile("This looks like a binary file, not text.");
    return ext === "txt" ? "txt" : "md";
  }
  throw new UnsupportedFile("Supported files: PDF, DOCX, TXT, MD.");
}

export async function extract(kind: FileKind, buf: Buffer, maxPages: number): Promise<Extracted> {
  if (kind === "pdf") return extractPdf(buf, maxPages);
  if (kind === "docx") return extractDocx(buf);
  return extractPlain(buf.toString("utf8"), kind === "md");
}

/** Extract in a child process (see extract-child.ts). 2-minute limit per file. */
export function extractIsolated(kind: FileKind, buf: Buffer, maxPages: number): Promise<Extracted> {
  const script = fileURLToPath(new URL("./extract-child.ts", import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${process.env.EXTRACT_HEAP_MB ?? 256}`, "--import", "tsx", script, JSON.stringify({ kind, maxPages })], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    const out: Buffer[] = [];
    child.stdout.on("data", (d) => out.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(Buffer.concat(out).toString("utf8"));
        if (r.ok) return resolve(r.ex);
        return reject(r.unsupported ? new UnsupportedFile(r.message) : new Error(r.message));
      } catch {
        reject(new UnsupportedFile(code === null ? "This file took too long to read." : "This file couldn't be read (it may be corrupted or too complex)."));
      }
    });
    child.stdin.end(buf);
  });
}

/* ------------------------------ PDF ------------------------------ */

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Cell {
  x: number;
  text: string;
}
interface Line {
  y: number;
  h: number;
  cells: Cell[];
}

function groupLines(items: Item[]): Line[] {
  const sorted = items.filter((i) => i.str.trim() !== "").sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Item[][] = [];
  for (const it of sorted) {
    const row = rows.at(-1);
    const tol = Math.max(2, it.h * 0.45);
    if (row && Math.abs(row[0]!.y - it.y) <= tol) row.push(it);
    else rows.push([it]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const h = Math.max(...row.map((r) => r.h), 1);
    const cells: Cell[] = [];
    let cur: Cell | null = null;
    let prevEnd = 0;
    for (const it of row) {
      const gap = it.x - prevEnd;
      // A gap wider than ~1.5 em separates columns; smaller gaps are word spaces.
      if (cur && gap < h * 1.5) {
        cur.text += (gap > h * 0.15 && !cur.text.endsWith(" ") && !it.str.startsWith(" ") ? " " : "") + it.str;
      } else {
        cur = { x: it.x, text: it.str };
        cells.push(cur);
      }
      prevEnd = it.x + it.w;
    }
    for (const c of cells) c.text = c.text.replace(/(\s?\.){4,}/g, " ").replace(/\s+/g, " ").trim(); // drop dot leaders
    return { y: row[0]!.y, h, cells: cells.filter((c) => c.text) };
  });
}

/** Turn positioned lines into paragraph and table blocks. */
function linesToBlocks(lines: Line[]): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: Cell[][] = [];
  let lastY: number | null = null;
  let lastH = 10;

  const flushPara = () => {
    if (para.length) blocks.push({ kind: "text", text: para.join(" ") });
    para = [];
  };
  const flushTable = () => {
    if (table.length >= 2) blocks.push({ kind: "table", text: table.map((r) => r.map((c) => c.text).join(" | ")).join("\n") });
    else if (table.length === 1) para.push(table[0]!.map((c) => c.text).join("  "));
    table = [];
  };

  for (const line of lines) {
    if (!line.cells.length) continue;
    const gapY = lastY === null ? 0 : lastY - line.y;
    const tabular = line.cells.length >= 2;
    const prevRow = table.at(-1);

    if (tabular) {
      flushPara();
      table.push(line.cells.map((c) => ({ ...c })));
    } else if (prevRow && gapY < lastH * 2.2) {
      // Single cell directly under a table row: wrapped cell text if it lines up with a column.
      const c = line.cells[0]!;
      const col = prevRow.reduce((best, cell) => (Math.abs(cell.x - c.x) < Math.abs(best.x - c.x) ? cell : best), prevRow[0]!);
      if (Math.abs(col.x - c.x) <= 6) col.text += " " + c.text;
      else {
        flushTable();
        para.push(c.text);
      }
    } else {
      flushTable();
      // New paragraph on a clear vertical gap or a font-size change (heading to body).
      if (para.length && (gapY > lastH * 1.7 || Math.abs(line.h - lastH) > lastH * 0.12)) flushPara();
      para.push(line.cells[0]!.text);
    }
    lastY = line.y;
    lastH = line.h;
  }
  flushTable();
  flushPara();
  return blocks;
}


/**
 * Multi-column prose (newspapers, forms, papers) looks like a table to a line-based reader: every
 * line splits into two long "cells". If many lines split at the same x with long left text, we have
 * a gutter; read the left column top to bottom, then the right one.
 */
function findGutter(items: Item[]): number | null {
  const buckets = new Map<number, number>();
  for (const l of groupLines(items)) {
    if (l.cells.length >= 2 && l.cells[0]!.text.length > 40) {
      const b = Math.round(l.cells[1]!.x / 6);
      buckets.set(b, (buckets.get(b) ?? 0) + 1);
    }
  }
  let best: [number, number] | null = null;
  for (const [b, n] of buckets) if (!best || n > best[1]) best = [b, n];
  return best && best[1] >= 6 ? best[0] * 6 - 5 : null;
}

function pageBlocks(items: Item[]): Block[] {
  const gutter = findGutter(items);
  if (gutter == null) return linesToBlocks(groupLines(items));
  const left = items.filter((i) => i.x < gutter);
  const right = items.filter((i) => i.x >= gutter);
  return [...linesToBlocks(groupLines(left)), ...linesToBlocks(groupLines(right))];
}

async function extractPdf(buf: Buffer, maxPages: number): Promise<Extracted> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(import.meta.url);
  const standardFontDataUrl = require.resolve("pdfjs-dist/package.json").replace("package.json", "standard_fonts/");
  let doc;
  const task = pdfjs.getDocument({
      data: new Uint8Array(buf),
      useSystemFonts: true,
      disableFontFace: true,
      standardFontDataUrl,
      verbosity: 0,
    });
  try {
    doc = await task.promise;
  } catch (e: any) {
    if (e?.name === "PasswordException") throw new UnsupportedFile("This PDF is password-protected.");
    throw new UnsupportedFile("This PDF couldn't be read (it may be corrupted).");
  }
  if (doc.numPages > maxPages) {
    await task.destroy();
    throw new UnsupportedFile(`This PDF has ${doc.numPages} pages; the limit is ${maxPages}.`);
  }
  const sections: Section[] = [];
  const emptyPages: number[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items: Item[] = [];
    for (const it of tc.items as any[]) {
      if (typeof it.str !== "string") continue;
      items.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.abs(it.height) || Math.abs(it.transform[3]) || 10 });
    }
    const blocks = pageBlocks(items);
    if (!blocks.length) emptyPages.push(p);
    else sections.push({ loc: `p. ${p}`, page: p, blocks });
    page.cleanup();
  }
  const pageCount = doc.numPages;
  await task.destroy();
  return { sections, pageCount, emptyPages };
}

/* ------------------------- DOCX / text / md ------------------------- */

function htmlToBlocks(html: string): { heading: string | null; block: Block }[] {
  const out: { heading: string | null; block: Block }[] = [];
  const decode = (s: string) =>
    s.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  const re = /<table[\s\S]*?<\/table>|<h([1-6])[^>]*>([\s\S]*?)<\/h\1>|<(p|li)[^>]*>([\s\S]*?)<\/\3>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[0].startsWith("<table")) {
      const rows = [...m[0].matchAll(/<tr[\s\S]*?<\/tr>/g)].map((r) =>
        [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => decode(c[1]!)).join(" | "),
      );
      if (rows.length) out.push({ heading: null, block: { kind: "table", text: rows.join("\n") } });
    } else if (m[1]) {
      const t = decode(m[2]!);
      if (t) out.push({ heading: t, block: { kind: "text", text: t } });
    } else {
      const t = decode(m[4]!);
      if (t) out.push({ heading: null, block: { kind: "text", text: t } });
    }
  }
  return out;
}

function groupByHeading(items: { heading: string | null; block: Block }[]): Section[] {
  const sections: Section[] = [];
  let cur: Section = { loc: "start", page: null, blocks: [] };
  for (const it of items) {
    if (it.heading) {
      if (cur.blocks.length) sections.push(cur);
      cur = { loc: it.heading.slice(0, 80), page: null, blocks: [] };
    }
    cur.blocks.push(it.block);
  }
  if (cur.blocks.length) sections.push(cur);
  return sections;
}

async function extractDocx(buf: Buffer): Promise<Extracted> {
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: buf })).value;
  } catch {
    throw new UnsupportedFile("This .docx couldn't be read.");
  }
  return { sections: groupByHeading(htmlToBlocks(html)), pageCount: null, emptyPages: [] };
}

function extractPlain(text: string, markdown: boolean): Extracted {
  const items: { heading: string | null; block: Block }[] = [];
  const paras = text.replace(/\r\n/g, "\n").split(/\n{2,}/);
  for (const p of paras) {
    const t = p.trim();
    if (!t) continue;
    const h = markdown ? /^#{1,6}\s+(.*)$/.exec(t.split("\n")[0]!) : null;
    if (h) {
      items.push({ heading: h[1]!.trim(), block: { kind: "text", text: h[1]!.trim() } });
      const rest = t.split("\n").slice(1).join("\n").trim();
      if (rest) items.push({ heading: null, block: { kind: "text", text: rest.replace(/\s*\n\s*/g, " ") } });
      continue;
    }
    const isMdTable = markdown && /^\s*\|.*\|\s*$/m.test(t) && /^\s*\|?[\s:-]+\|[\s|:-]*$/m.test(t);
    if (isMdTable) {
      const rows = t.split("\n").filter((r) => !/^\s*\|?[\s:-]+\|[\s|:-]*$/.test(r)).map((r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).join(" | "));
      items.push({ heading: null, block: { kind: "table", text: rows.join("\n") } });
    } else items.push({ heading: null, block: { kind: "text", text: t.replace(/\s*\n\s*/g, " ") } });
  }
  let sections = groupByHeading(items);
  if (!markdown) {
    // No headings in plain text: label by running part number so citations still point somewhere.
    let n = 0;
    let size = 0;
    sections = [];
    let cur: Section = { loc: "part 1", page: null, blocks: [] };
    for (const it of items) {
      if (size > 3500) {
        sections.push(cur);
        cur = { loc: `part ${++n + 1}`, page: null, blocks: [] };
        size = 0;
      }
      cur.blocks.push(it.block);
      size += it.block.text.length;
    }
    if (cur.blocks.length) sections.push(cur);
  }
  return { sections, pageCount: null, emptyPages: [] };
}
