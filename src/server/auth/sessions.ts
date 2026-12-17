import { createHash, randomBytes, randomUUID } from "node:crypto";

import { transaction, type KalamDatabase } from "../db/database";
import { getUserById, type User } from "./users";

/**
 * الجلسات: توكن عشوائي بيتبعت للمتصفح مرة واحدة، والقاعدة بتخزّن SHA-256 بتاعه بس.
 * كل الدوال بتاخد القاعدة كمعامل، والوقت قابل للتحكم (للاختبارات).
 *
 * تكييف محلي: جدول sessions فيه id (UUID) وlast_seen_at زيادة عن تصميم Sonnet،
 * فبنولّد id مع كل جلسة وبنحدّث last_seen_at مع كل تحقق ناجح.
 */

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_SESSIONS_PER_USER = 10;

const TOKEN_BYTES = 32;
/** 32 بايت بصيغة base64url من غير padding = 43 حرف. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type SessionErrorCode = "user_not_found" | "user_disabled" | "invalid_ttl";

export class SessionError extends Error {
  readonly code: SessionErrorCode;
  constructor(code: SessionErrorCode, message: string) {
    super(message);
    this.name = "SessionError";
    this.code = code;
  }
}

export interface SessionOptions {
  /** مصدر الوقت (للاختبارات). */
  now?: () => Date;
  /** مدة الجلسة بالميلي ثانية. الافتراضي 30 يوم. */
  ttlMs?: number;
}

export interface CreatedSession {
  /** التوكن الخام: بيتبعت للمتصفح (cookie) مرة واحدة ومش بيتخزّن في أي مكان. */
  token: string;
  createdAt: string;
  expiresAt: string;
}

export interface ValidSession {
  user: User;
  expiresAt: string;
  /** true لو المدة اتجددت دلوقتي (حدّث الـcookie). */
  renewed: boolean;
}

/* ------------------------------------------------------------------ */
/* أدوات                                                               */
/* ------------------------------------------------------------------ */

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function currentTime(options: SessionOptions): Date {
  return (options.now ?? (() => new Date()))();
}

function resolveTtl(options: SessionOptions): number {
  const ttl = options.ttlMs ?? SESSION_TTL_MS;
  if (!Number.isFinite(ttl) || ttl <= 0) {
    throw new SessionError("invalid_ttl", "مدة الجلسة لازم تكون رقم موجب.");
  }
  return ttl;
}

function isWellFormed(token: unknown): token is string {
  return typeof token === "string" && TOKEN_PATTERN.test(token);
}

/* ------------------------------------------------------------------ */
/* الإنشاء                                                             */
/* ------------------------------------------------------------------ */

/**
 * بينشئ جلسة جديدة للمستخدم. بيرمي SessionError لو المستخدم مش موجود أو موقوف.
 * لو عدد جلساته عدّى MAX_SESSIONS_PER_USER بيمسح الأقدم.
 */
export function createSession(
  db: KalamDatabase,
  userId: string,
  options: SessionOptions = {},
): CreatedSession {
  const ttl = resolveTtl(options);
  const user = getUserById(db, userId);
  if (!user) {
    throw new SessionError("user_not_found", "المستخدم مش موجود.");
  }
  if (user.disabledAt !== null) {
    throw new SessionError("user_disabled", "الحساب موقوف.");
  }
  const now = currentTime(options);
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttl).toISOString();
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  transaction(db, () => {
    db.prepare(
      "INSERT INTO sessions (id, user_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(randomUUID(), userId, hashToken(token), createdAt, createdAt, expiresAt);
    db.prepare(
      `DELETE FROM sessions
       WHERE user_id = ?
         AND id NOT IN (
           SELECT id FROM sessions
           WHERE user_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?
         )`,
    ).run(userId, userId, MAX_SESSIONS_PER_USER);
  });
  return { token, createdAt, expiresAt };
}

/* ------------------------------------------------------------------ */
/* التحقق                                                              */
/* ------------------------------------------------------------------ */

/**
 * بيرجّع المستخدم والجلسة لو التوكن سليم وسارٍ وصاحبه مش موقوف، وإلا null.
 * بيجدد المدة لو فاضل أقل من نصها (التجديد بيطوّل بس، عمره ما بيقصّر).
 */
export function validateSession(
  db: KalamDatabase,
  token: unknown,
  options: SessionOptions = {},
): ValidSession | null {
  if (!isWellFormed(token)) return null;
  const ttl = resolveTtl(options);
  const hash = hashToken(token);
  const row = db
    .prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?")
    .get(hash) as { user_id?: unknown; expires_at?: unknown } | undefined;
  if (!row) return null;
  const now = currentTime(options);
  const nowIso = now.toISOString();
  let expiresAt = String(row.expires_at);
  if (expiresAt <= nowIso) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash);
    return null;
  }
  const user = getUserById(db, String(row.user_id));
  if (!user || user.disabledAt !== null) return null;
  let renewed = false;
  const remaining = Date.parse(expiresAt) - now.getTime();
  if (remaining < ttl / 2) {
    const next = new Date(now.getTime() + ttl).toISOString();
    if (next > expiresAt) {
      expiresAt = next;
      renewed = true;
    }
  }
  db.prepare(
    "UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ?",
  ).run(expiresAt, nowIso, hash);
  return { user, expiresAt, renewed };
}

/* ------------------------------------------------------------------ */
/* الإلغاء والتنضيف                                                    */
/* ------------------------------------------------------------------ */

/** بيلغي جلسة واحدة (تسجيل خروج). true لو كانت موجودة. */
export function revokeSession(db: KalamDatabase, token: unknown): boolean {
  if (!isWellFormed(token)) return false;
  const result = db
    .prepare("DELETE FROM sessions WHERE token_hash = ?")
    .run(hashToken(token));
  return Number(result.changes) > 0;
}

/** بيلغي كل جلسات مستخدم (تغيير كلمة السر مثلًا). بيرجّع عددها. */
export function revokeAllUserSessions(db: KalamDatabase, userId: string): number {
  const result = db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  return Number(result.changes);
}

/** بيمسح كل الجلسات المنتهية. بيرجّع عددها. */
export function purgeExpiredSessions(
  db: KalamDatabase,
  options: Pick<SessionOptions, "now"> = {},
): number {
  const result = db
    .prepare("DELETE FROM sessions WHERE expires_at <= ?")
    .run(currentTime(options).toISOString());
  return Number(result.changes);
}

export function countUserSessions(db: KalamDatabase, userId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?")
    .get(userId) as { n?: unknown } | undefined;
  return Number(row?.n ?? 0);
}
