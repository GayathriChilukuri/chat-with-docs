// Runs one extraction in its own process: memory is returned to the OS when it exits,
// and a hostile or broken file can only crash this child, never the API server.
import { extract, UnsupportedFile, type FileKind } from "./extract.js";

const { kind, maxPages } = JSON.parse(process.argv[2]!) as { kind: FileKind; maxPages: number };
const parts: Buffer[] = [];
for await (const c of process.stdin) parts.push(c as Buffer);
try {
  const ex = await extract(kind, Buffer.concat(parts), maxPages);
  process.stdout.write(JSON.stringify({ ok: true, ex }));
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, unsupported: e instanceof UnsupportedFile, message: (e as Error).message }));
}
