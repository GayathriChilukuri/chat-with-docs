import { randomBytes, scrypt as _scrypt, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";
import type { NextFunction, Request, Response } from "express";
import type { Db } from "./db.js";
import type { Config } from "./config.js";

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const SESSION_DAYS = 14;
export const COOKIE = "sid";

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, s, k] = stored.split("$");
  if (alg !== "scrypt" || !s || !k) return false;
  const expected = Buffer.from(k, "base64");
  const actual = await scrypt(pw, Buffer.from(s, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export function createSession(db: Db, userId: number): { token: string; maxAgeMs: number } {
  const token = randomBytes(32).toString("base64url");
  const maxAgeMs = SESSION_DAYS * 86400_000;
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    sha(token),
    userId,
    Math.floor((Date.now() + maxAgeMs) / 1000),
  );
  return { token, maxAgeMs };
}

export function destroySession(db: Db, token: string) {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));
}

export interface AuthedUser {
  id: number;
  email: string;
}
declare module "express-serve-static-core" {
  interface Request {
    user?: AuthedUser;
  }
}

export function sessionMiddleware(db: Db) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const token = req.cookies?.[COOKIE];
    if (typeof token === "string" && token) {
      const row = db
        .prepare(
          "SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > unixepoch()",
        )
        .get(sha(token)) as AuthedUser | undefined;
      if (row) req.user = { id: row.id, email: row.email };
    }
    next();
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return void res.status(401).json({ error: "Please sign in." });
  next();
}

/** Cookie is SameSite=Lax; on top of that, reject cross-site browser writes by Origin. */
export function originGuard(config: Config) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const origin = req.headers.origin;
    // Same-origin is always fine: the Next proxy forwards the host the browser used.
    const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0]!.trim();
    let sameHost = false;
    try {
      sameHost = !!origin && new URL(origin).host === host;
    } catch {
      /* malformed Origin: treat as foreign */
    }
    if (origin && !sameHost && !config.webOrigins.includes(origin)) {
      return void res.status(403).json({ error: "Cross-origin request blocked." });
    }
    next();
  };
}

/** Tiny fixed-window limiter. In-memory: fine for one process, replace with Redis when scaling out. */
export function rateLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) {
      hits.set(key, { n: 1, reset: now + windowMs });
      return true;
    }
    h.n += 1;
    return h.n <= max;
  };
}
