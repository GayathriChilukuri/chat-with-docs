import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import multer from "multer";
import { z } from "zod";
import type { Config } from "./config.js";
import { checkpoint, purgeDocument, tx, type Db } from "./db.js";
import { COOKIE, createSession, destroySession, hashPassword, originGuard, rateLimiter, requireAuth, sessionMiddleware, verifyPassword } from "./auth.js";
import { IngestQueue, nameKey, sha256 } from "./ingest.js";
import type { Embedder } from "./embed.js";
import { LlmBusy, type Llm } from "./llm.js";
import { answerQuestion } from "./answer.js";

export interface Deps {
  db: Db;
  config: Config;
  getEmbedder: () => Promise<Embedder | null>;
  llm: Llm;
}

const Creds = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(8).max(200) });
const Ask = z.object({ question: z.string().trim().min(1) });

const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch(next);

export function createApp(deps: Deps) {
  const { db, config } = deps;
  const queue = new IngestQueue(db, config, deps.getEmbedder);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "50kb" }));
  app.use(cookieParser());
  app.use(originGuard(config));
  app.use(sessionMiddleware(db));
  app.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });
  const limiter = (max: number, ms: number) => (config.rateLimits ? rateLimiter(max, ms) : () => true);
  const loginLimit = limiter(10, 15 * 60_000);
  const askLimit = limiter(30, 10 * 60_000);

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, llm: deps.llm.name, generative: deps.llm.generative });
  });

  /* ------------------------------ auth ------------------------------ */
  const setCookie = (res: Response, token: string, maxAgeMs: number) =>
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: config.secureCookies, maxAge: maxAgeMs, path: "/" });

  app.post("/api/auth/signup", wrap(async (req, res) => {
    const p = Creds.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: "Enter a valid email and a password of at least 8 characters." });
    if (!loginLimit(`signup:${req.ip}`)) return res.status(429).json({ error: "Too many attempts. Try again later." });
    const { email, password } = p.data;
    if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) return res.status(409).json({ error: "That email is already registered." });
    const r = db.prepare("INSERT INTO users (email, pw_hash) VALUES (?, ?)").run(email, await hashPassword(password));
    const id = Number(r.lastInsertRowid);
    const s = createSession(db, id);
    setCookie(res, s.token, s.maxAgeMs);
    res.status(201).json({ user: { id, email } });
  }));

  app.post("/api/auth/login", wrap(async (req, res) => {
    const p = Creds.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: "Enter your email and password." });
    const { email, password } = p.data;
    if (!loginLimit(`login:${req.ip}:${email}`)) return res.status(429).json({ error: "Too many attempts. Try again later." });
    const u = db.prepare("SELECT id, pw_hash FROM users WHERE email = ?").get(email) as { id: number; pw_hash: string } | undefined;
    // Always run a hash comparison so response time doesn't reveal whether the email exists.
    const ok = await verifyPassword(password, u?.pw_hash ?? "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(86) + "==");
    if (!u || !ok) return res.status(401).json({ error: "Wrong email or password." });
    const s = createSession(db, u.id);
    setCookie(res, s.token, s.maxAgeMs);
    res.json({ user: { id: u.id, email } });
  }));

  app.post("/api/auth/logout", (req, res) => {
    const t = req.cookies?.[COOKIE];
    if (typeof t === "string") destroySession(db, t);
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
  });

  app.get("/api/auth/me", (req, res) => res.json({ user: req.user ?? null }));

  app.delete("/api/account", requireAuth, (req, res) => {
    const uid = req.user!.id;
    tx(db, () => {
      db.prepare("DELETE FROM chunks_fts WHERE user_id = ?").run(uid);
      db.prepare("DELETE FROM message_sources WHERE message_id IN (SELECT id FROM messages WHERE user_id = ?)").run(uid);
      db.prepare("DELETE FROM users WHERE id = ?").run(uid); // cascades to everything else
    });
    checkpoint(db);
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
  });

  /* ---------------------------- documents ---------------------------- */
  const docRow = (d: any) => ({
    id: d.id,
    name: d.name,
    version: d.version,
    status: d.status,
    error: d.error,
    warnings: JSON.parse(d.warnings),
    pages: d.pages,
    chunks: d.chunk_count,
    bytes: d.bytes,
    replacing: d.replaces_id != null,
    createdAt: d.created_at,
  });

  app.get("/api/documents", requireAuth, (req, res) => {
    const rows = db.prepare("SELECT * FROM documents WHERE user_id = ? ORDER BY created_at DESC, id DESC").all(req.user!.id);
    res.json({ documents: rows.map(docRow) });
  });

  app.post("/api/documents", requireAuth, (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        return res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: err.code === "LIMIT_FILE_SIZE" ? `File is larger than ${Math.round(config.maxUploadBytes / 1048576)} MB.` : "Upload failed." });
      }
      if (err) return next(err);
      const uid = req.user!.id;
      const file = req.file;
      if (!file) return res.status(400).json({ error: "Choose a file to upload." });
      // multer decodes names as latin1; restore UTF-8 and strip any path.
      const name = Buffer.from(file.originalname, "latin1").toString("utf8").split(/[\\/]/).pop()!.trim().slice(0, 200) || "untitled";
      const hash = sha256(file.buffer);

      const count = (db.prepare("SELECT count(*) n FROM documents WHERE user_id = ?").get(uid) as { n: number }).n;
      if (count >= config.maxDocsPerUser) return res.status(409).json({ error: `Document limit reached (${config.maxDocsPerUser}). Delete something first.` });

      const same = db.prepare("SELECT id, name FROM documents WHERE user_id = ? AND sha256 = ? AND status != 'failed'").get(uid, hash) as { id: number; name: string } | undefined;
      if (same) return res.status(409).json({ error: `This exact file is already uploaded as “${same.name}”.` });

      // Which document does this supersede? Explicit choice wins, otherwise same file name.
      let target: { id: number; version: number } | undefined;
      const wanted = Number(req.body?.replaces);
      if (req.body?.replaces) {
        target = db.prepare("SELECT id, version FROM documents WHERE id = ? AND user_id = ?").get(wanted, uid) as typeof target;
        if (!target) return res.status(404).json({ error: "The document you're replacing doesn't exist." });
      } else {
        target = db
          .prepare("SELECT id, version FROM documents WHERE user_id = ? AND name_key = ? AND status = 'ready' ORDER BY version DESC LIMIT 1")
          .get(uid, nameKey(name)) as typeof target;
      }
      const version = target ? target.version + 1 : 1;
      const r = db
        .prepare("INSERT INTO documents (user_id, name, name_key, version, replaces_id, sha256, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(uid, name, nameKey(name), version, target?.id ?? null, hash, file.size);
      const id = Number(r.lastInsertRowid);
      void queue.enqueue(id, uid, name, file.buffer);
      res.status(202).json({ document: docRow(db.prepare("SELECT * FROM documents WHERE id = ?").get(id)) });
    });
  });

  app.delete("/api/documents/:id", requireAuth, (req, res) => {
    const id = Number(req.params.id);
    const uid = req.user!.id;
    if (!db.prepare("SELECT 1 FROM documents WHERE id = ? AND user_id = ?").get(id, uid)) return res.status(404).json({ error: "Not found." });
    tx(db, () => purgeDocument(db, uid, id, { markStale: false }));
    checkpoint(db);
    res.json({ ok: true });
  });

  /* --------------------------- conversations --------------------------- */
  const ownConv = (req: Request) =>
    db.prepare("SELECT * FROM conversations WHERE id = ? AND user_id = ?").get(Number(req.params.id), req.user!.id) as { id: number; title: string } | undefined;

  app.get("/api/conversations", requireAuth, (req, res) => {
    res.json({ conversations: db.prepare("SELECT id, title, created_at AS createdAt FROM conversations WHERE user_id = ? ORDER BY id DESC").all(req.user!.id) });
  });

  app.post("/api/conversations", requireAuth, (req, res) => {
    const r = db.prepare("INSERT INTO conversations (user_id, title) VALUES (?, 'New chat')").run(req.user!.id);
    res.status(201).json({ conversation: { id: Number(r.lastInsertRowid), title: "New chat" } });
  });

  app.get("/api/conversations/:id", requireAuth, (req, res) => {
    const c = ownConv(req);
    if (!c) return res.status(404).json({ error: "Not found." });
    const rows = db.prepare("SELECT id, role, content, answerable, citations, stale FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY id").all(c.id, req.user!.id) as any[];
    res.json({ conversation: c, messages: rows.map((m) => ({ ...m, citations: JSON.parse(m.citations), stale: !!m.stale })) });
  });

  app.delete("/api/conversations/:id", requireAuth, (req, res) => {
    const c = ownConv(req);
    if (!c) return res.status(404).json({ error: "Not found." });
    tx(db, () => {
      db.prepare("DELETE FROM message_sources WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = ?)").run(c.id);
      db.prepare("DELETE FROM conversations WHERE id = ? AND user_id = ?").run(c.id, req.user!.id);
    });
    checkpoint(db);
    res.json({ ok: true });
  });

  app.post("/api/conversations/:id/messages", requireAuth, wrap(async (req, res) => {
    const uid = req.user!.id;
    const c = ownConv(req);
    if (!c) return res.status(404).json({ error: "Not found." });
    const p = Ask.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: "Type a question." });
    if (p.data.question.length > config.maxQuestionChars) return res.status(400).json({ error: `Questions are limited to ${config.maxQuestionChars} characters.` });
    if (!askLimit(`ask:${uid}`)) return res.status(429).json({ error: "You're asking too fast. Wait a few minutes." });

    const prior = (db.prepare("SELECT content FROM messages WHERE conversation_id = ? AND user_id = ? AND role = 'user' ORDER BY id DESC LIMIT 3").all(c.id, uid) as { content: string }[]).map((m) => m.content).reverse();
    let ans;
    try {
      ans = await answerQuestion(db, { embedder: await deps.getEmbedder(), llm: deps.llm }, uid, p.data.question, prior);
    } catch (e) {
      console.error("[answer] failed", (e as Error).message.slice(0, 300));
      if (e instanceof LlmBusy) return res.status(503).json({ error: "The AI service is busy (free-tier rate limit). Wait a minute and ask again." });
      return res.status(502).json({ error: "The answer service failed. Your question wasn't saved; try again." });
    }
    const full = ans.note && !ans.answerable ? `${ans.text} ${ans.note}` : ans.text;
    const out = tx(db, () => {
      const q = db.prepare("INSERT INTO messages (conversation_id, user_id, role, content) VALUES (?, ?, 'user', ?)").run(c.id, uid, p.data.question);
      const a = db
        .prepare("INSERT INTO messages (conversation_id, user_id, role, content, answerable, citations) VALUES (?, ?, 'assistant', ?, ?, ?)")
        .run(c.id, uid, full, ans.answerable ? 1 : 0, JSON.stringify(ans.citations));
      const aid = Number(a.lastInsertRowid);
      for (const d of new Set(ans.citations.map((x) => x.documentId))) db.prepare("INSERT INTO message_sources (message_id, document_id) VALUES (?, ?)").run(aid, d);
      if (c.title === "New chat") db.prepare("UPDATE conversations SET title = ? WHERE id = ?").run(p.data.question.slice(0, 60), c.id);
      return { qid: Number(q.lastInsertRowid), aid };
    });
    res.json({
      question: { id: out.qid, role: "user", content: p.data.question, citations: [], stale: false },
      answer: { id: out.aid, role: "assistant", content: full, answerable: ans.answerable ? 1 : 0, citations: ans.citations, stale: false },
    });
  }));

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === "entity.too.large") return res.status(413).json({ error: "Request too large." });
    if (err instanceof SyntaxError) return res.status(400).json({ error: "Invalid JSON." });
    console.error("[error]", err);
    res.status(500).json({ error: "Something went wrong." });
  });

  return { app, queue };
}
