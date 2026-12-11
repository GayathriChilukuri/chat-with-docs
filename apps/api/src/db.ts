import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = DatabaseSync;

const SCHEMA = `
create table if not exists users (
  id integer primary key,
  email text not null unique,
  pw_hash text not null,
  created_at integer not null default (unixepoch())
);
create table if not exists sessions (
  token_hash text primary key,
  user_id integer not null references users(id) on delete cascade,
  expires_at integer not null
);
create table if not exists documents (
  id integer primary key,
  user_id integer not null references users(id) on delete cascade,
  name text not null,
  name_key text not null,
  version integer not null default 1,
  status text not null default 'processing',      -- processing | ready | failed
  error text,
  warnings text not null default '[]',            -- json array of strings
  replaces_id integer,                            -- document this upload will supersede when ready
  sha256 text not null,
  bytes integer not null,
  pages integer,
  chunk_count integer not null default 0,
  created_at integer not null default (unixepoch())
);
create index if not exists documents_user on documents(user_id);
create table if not exists chunks (
  id integer primary key,
  user_id integer not null references users(id) on delete cascade,
  document_id integer not null references documents(id) on delete cascade,
  idx integer not null,
  page integer,
  loc text not null,
  kind text not null,                             -- text | table
  text text not null,
  embedding blob,
  embed_model text                               -- vectors from different models are not comparable
);
create index if not exists chunks_user on chunks(user_id);
create index if not exists chunks_doc on chunks(document_id);
create virtual table if not exists chunks_fts using fts5(
  text, chunk_id unindexed, user_id unindexed, tokenize = 'porter unicode61'
);
create table if not exists conversations (
  id integer primary key,
  user_id integer not null references users(id) on delete cascade,
  title text not null,
  created_at integer not null default (unixepoch())
);
create table if not exists messages (
  id integer primary key,
  conversation_id integer not null references conversations(id) on delete cascade,
  user_id integer not null references users(id) on delete cascade,
  role text not null,                             -- user | assistant
  content text not null,
  answerable integer,
  citations text not null default '[]',           -- json snapshot shown in the UI
  stale integer not null default 0,               -- 1 = cited a document version that was since replaced
  created_at integer not null default (unixepoch())
);
create index if not exists messages_conv on messages(conversation_id);
create table if not exists message_sources (
  message_id integer not null references messages(id) on delete cascade,
  document_id integer not null
);
create index if not exists message_sources_doc on message_sources(document_id);
`;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  // Deleted content is overwritten with zeros instead of lingering in free pages.
  db.exec("PRAGMA secure_delete = ON");
  db.exec(SCHEMA);
  // Migration for databases created before embed_model existed.
  const cols = db.prepare("PRAGMA table_info(chunks)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "embed_model")) db.exec("ALTER TABLE chunks ADD COLUMN embed_model text");
  try {
    db.exec("INSERT INTO chunks_fts(chunks_fts, rank) VALUES('secure-delete', 1)");
  } catch {
    /* older SQLite builds: ignore */
  }
  return db;
}

export function tx<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function checkpoint(db: Db) {
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    /* in-memory */
  }
}

/** Hard-delete a document and everything derived from it. Caller owns the transaction. */
export function purgeDocument(db: Db, userId: number, documentId: number, opts: { markStale: boolean }) {
  db.prepare(
    "DELETE FROM chunks_fts WHERE chunk_id IN (SELECT id FROM chunks WHERE document_id = ? AND user_id = ?)",
  ).run(documentId, userId);
  const cited = db
    .prepare("SELECT DISTINCT message_id FROM message_sources WHERE document_id = ?")
    .all(documentId) as { message_id: number }[];
  for (const { message_id } of cited) {
    if (opts.markStale) {
      db.prepare("UPDATE messages SET stale = 1 WHERE id = ? AND user_id = ?").run(message_id, userId);
    } else {
      // The answer quotes the deleted file, so the answer and the question that produced it go too.
      const msg = db
        .prepare("SELECT conversation_id, id FROM messages WHERE id = ? AND user_id = ?")
        .get(message_id, userId) as { conversation_id: number; id: number } | undefined;
      if (!msg) continue;
      const q = db
        .prepare(
          "SELECT id FROM messages WHERE conversation_id = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 1",
        )
        .get(msg.conversation_id, msg.id) as { id: number } | undefined;
      db.prepare("DELETE FROM messages WHERE id = ?").run(msg.id);
      if (q) db.prepare("DELETE FROM messages WHERE id = ?").run(q.id);
    }
  }
  if (!opts.markStale) db.prepare("DELETE FROM message_sources WHERE document_id = ?").run(documentId);
  db.prepare("DELETE FROM chunks WHERE document_id = ? AND user_id = ?").run(documentId, userId);
  db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?").run(documentId, userId);
}
