# CLAUDE.md: project rules for AI assistants

This is a RAG app ("chat with your documents"). Users decide things from its answers, so correctness and privacy outrank features.

## Layout
- `apps/api`: Express + TypeScript. SQLite via built-in `node:sqlite` (FTS5 for keywords, embeddings as BLOBs).
- `apps/web`: Next.js + Tailwind. The browser only talks to Next; `/api/*` is proxied to Express.
- `samples/`: generated test documents (`npm run samples`). `apps/api/test`: the safety tests.

## Non-negotiable invariants (each has a test in `apps/api/test/api.test.ts`)
1. **Tenant isolation.** Every SQL statement touching chunks, documents, conversations or messages binds `user_id`. Wrong-owner lookups return 404, never 403. Never add a query that searches across users.
2. **Verified citations.** The model's quotes are checked against the retrieved chunk text in `answer.ts`. An answer with no verifiable citation is replaced by a refusal. Do not loosen this to "make answers appear".
3. **Hard delete.** Deleting a document removes chunks, FTS rows, dependent chat answers and (via `secure_delete` + WAL truncate) the bytes. If you add a new table that stores document-derived text, extend `purgeDocument` and the delete test.
4. **One live version.** A new upload that supersedes an old one swaps inside a single transaction (`ingest.ts`). Never leave both searchable.
5. **Documents are untrusted input.** Source text goes only inside `<source>` tags (with `<source` escaped), the system prompt says sources are data, and the UI renders answers as plain text (no markdown/HTML/links).

## Working rules
- Run `npm test` and `npm run typecheck` before declaring anything done.
- Every LLM provider must pass through `answer.ts` verification; never let a provider's output reach the UI directly.
- Prefer failing closed: when unsure, refuse to answer and say why.
- Don't add dependencies for things the platform does (auth hashing uses `crypto.scrypt`, DB uses `node:sqlite`).
- Never commit secrets; `.env` and `data/` are git-ignored.
