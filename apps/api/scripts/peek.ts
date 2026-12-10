import { readFileSync } from "node:fs";
import { extract, detectKind } from "../src/extract.js";
import { chunkSections } from "../src/chunk.js";
const f = process.argv[2]!;
const buf = readFileSync(f);
const ex = await extract(detectKind(f, buf), buf, 400);
const ch = chunkSections(ex.sections);
console.log("pages", ex.pageCount, "empty", ex.emptyPages, "chunks", ch.length);
for (const c of ch.slice(0, 4)) console.log(`--- [${c.kind}] ${c.loc}\n${c.text.slice(0, 700)}`);
