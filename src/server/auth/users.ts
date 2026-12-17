import { randomUUID } from "node:crypto";

import { transaction, type KalamDatabase } from "../db/database";
import {
  burnPasswordCheck,
  hashPassword,
  needsRehash,
  validatePassword,
  verifyPassword,
  type PasswordParams,
} from "./password";

/**
 * المستخدمين: إنشاء، بحث، تحقق من تسجيل الدخول، إيقاف الحساب.
 * كل الدوال بتاخد القاعدة كمعامل (مفيش حالة عامة)، فالاختبار بقاعدة في الذاكرة.
 * الأوقات نصوص ISO بتوقيت UTC بتتكتب من التطبيق.
 */

export type UserRole = "user" | "admin";

export interface User {
  id: string;
  email: string;
  displayName: string | null;
  role: UserRole;
  createdAt: string;
  disabledAt: string | null;
}

export type UserErrorCode =
  | "invalid_email"
  | "invalid_name"
  | "invalid_role"
  | "email_taken";

export class UserError extends Error {
  readonly code: UserErrorCode;
  constructor(code: UserErrorCode, message: string) {
    super(message);
    this.name = "UserError";
    this.code = code;
  }
}

export interface UserOptions {
  /** مصدر الوقت (للاختبارات). */
  now?: () => Date;
  /** معاملات التشفير (الاختبارات بتستخدم قيم أصغر). الافتراضي الإنتاجي. */
  hashParams?: PasswordParams;
}

export interface CreateUserInput {
  email: string;
  password: string;
  displayName?: string | null;
  role?: UserRole;
}

/* ------------------------------------------------------------------ */
/* التحقق من المدخلات                                                  */
/* ------------------------------------------------------------------ */

const EMAIL_MAX = 254;
const EMAIL_LOCAL_MAX = 64;
const EMAIL_MIN = 3;
const DISPLAY_NAME_MAX = 60;

const LOCAL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
const INVALID_EMAIL = "الإيميل مش صالح.";

/** بيقص ويحوّل lowercase ويتأكد من الشكل. بيرمي UserError(invalid_email). */
export function normalizeEmail(email: unknown): string {
  if (typeof email !== "string") throw new UserError("invalid_email", INVALID_EMAIL);
  const value = email.trim().toLowerCase();
  if (value.length < EMAIL_MIN || value.length > EMAIL_MAX) {
    throw new UserError("invalid_email", INVALID_EMAIL);
  }
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) {
    throw new UserError("invalid_email", INVALID_EMAIL);
  }
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const badLocal =
    local.length > EMAIL_LOCAL_MAX ||
    !LOCAL_PATTERN.test(local) ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..");
  if (badLocal || !DOMAIN_PATTERN.test(domain)) {
    throw new UserError("invalid_email", INVALID_EMAIL);
  }
  return value;
}

function normalizeDisplayName(name: unknown): string | null {
  if (name === undefined || name === null) return null;
  if (typeof name !== "string") {
    throw new UserError("invalid_name", "الاسم مش صالح.");
  }
  const value = name.trim();
  if (!value) return null;
  if (CONTROL_CHARS.test(value)) {
    throw new UserError("invalid_name", "الاسم فيه رموز غير مسموحة.");
  }
  if (Array.from(value).length > DISPLAY_NAME_MAX) {
    throw new UserError(
      "invalid_name",
      `الاسم لازم ما يزيدش عن ${DISPLAY_NAME_MAX} حرف.`,
    );
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* تحويل الصفوف                                                        */
/* ------------------------------------------------------------------ */

const USER_COLUMNS = "id, email, display_name, role, created_at, disabled_at";

type UserRow = Record<string, unknown>;

function toUser(row: UserRow): User {
  const role = row.role === "admin" ? "admin" : "user";
  return {
    id: String(row.id),
    email: String(row.email),
    displayName: row.display_name == null ? null : String(row.display_name),
    role,
    createdAt: String(row.created_at),
    disabledAt: row.disabled_at == null ? null : String(row.disabled_at),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

/* ------------------------------------------------------------------ */
/* الإنشاء والبحث                                                      */
/* ------------------------------------------------------------------ */

export function findUserByEmail(db: KalamDatabase, email: string): User | null {
  let normalized: string;
  try {
    normalized = normalizeEmail(email);
  } catch {
    return null;
  }
  const row = db
    .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE email = ?`)
    .get(normalized) as UserRow | undefined;
  return row ? toUser(row) : null;
}

export function getUserById(db: KalamDatabase, id: string): User | null {
  const row = db
    .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`)
    .get(id) as UserRow | undefined;
  return row ? toUser(row) : null;
}

export function countUsers(db: KalamDatabase): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM users").get() as
    | { n?: unknown }
    | undefined;
  return Number(row?.n ?? 0);
}

/**
 * بينشئ مستخدم. أخطاء الإيميل والاسم والتكرار UserError،
 * وأخطاء كلمة السر PasswordError (من password.ts).
 */
export async function createUser(
  db: KalamDatabase,
  input: CreateUserInput,
  options: UserOptions = {},
): Promise<User> {
  const email = normalizeEmail(input.email);
  const displayName = normalizeDisplayName(input.displayName);
  const role = input.role ?? "user";
  if (role !== "user" && role !== "admin") {
    throw new UserError("invalid_role", "الدور مش صالح.");
  }
  validatePassword(input.password);
  // فحص مبكر قبل الهاش الغالي. الفحص النهائي هو قيد UNIQUE في القاعدة.
  if (findUserByEmail(db, email)) {
    throw new UserError("email_taken", "الإيميل ده مسجّل قبل كده.");
  }
  const passwordHash = await hashPassword(input.password, options.hashParams);
  const now = (options.now ?? (() => new Date()))().toISOString();
  const id = randomUUID();
  try {
    transaction(db, () => {
      db.prepare(
        `INSERT INTO users (id, email, password_hash, display_name, role, created_at, updated_at, disabled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      ).run(id, email, passwordHash, displayName, role, now, now);
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw new UserError("email_taken", "الإيميل ده مسجّل قبل كده.");
    }
    throw e;
  }
  return { id, email, displayName, role, createdAt: now, disabledAt: null };
}

/* ------------------------------------------------------------------ */
/* تسجيل الدخول                                                        */
/* ------------------------------------------------------------------ */

/**
 * بيتحقق من الإيميل وكلمة السر. بيرجّع User أو null.
 * null معناه: إيميل مش موجود أو كلمة سر غلط أو حساب موقوف (من غير تفريق).
 * لو الإيميل مش موجود بننفّذ هاش وهمي بنفس التكلفة عشان التوقيت ما يكشفش.
 */
export async function authenticateUser(
  db: KalamDatabase,
  email: string,
  password: string,
  options: UserOptions = {},
): Promise<User | null> {
  let normalized: string;
  try {
    normalized = normalizeEmail(email);
  } catch {
    await burnPasswordCheck(password);
    return null;
  }
  const row = db
    .prepare(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = ?`)
    .get(normalized) as UserRow | undefined;
  if (!row) {
    await burnPasswordCheck(password);
    return null;
  }
  const stored = String(row.password_hash);
  const correct = await verifyPassword(password, stored);
  if (!correct || row.disabled_at != null) return null;
  // لو الهاش أضعف من المطلوب نعيد تشفيره دلوقتي (عندنا كلمة السر الصح).
  // فشل الإعادة ما يفشّلش تسجيل الدخول.
  if (needsRehash(stored, options.hashParams)) {
    try {
      const fresh = await hashPassword(password, options.hashParams);
      db.prepare(
        "UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?",
      ).run(fresh, String(row.id), stored);
    } catch {
      /* متجاهَل عن قصد */
    }
  }
  return toUser(row);
}

/* ------------------------------------------------------------------ */
/* إيقاف الحساب                                                        */
/* ------------------------------------------------------------------ */

/**
 * بيوقف الحساب أو بيرجّعه. بيرجّع true لو المستخدم موجود.
 * ملحوظة: إلغاء الجلسات الحالية بيتم في sessions.ts (بيرفض جلسة صاحبها موقوف).
 */
export function setUserDisabled(
  db: KalamDatabase,
  id: string,
  disabled: boolean,
  options: Pick<UserOptions, "now"> = {},
): boolean {
  const at = disabled
    ? (options.now ?? (() => new Date()))().toISOString()
    : null;
  const result = db
    .prepare("UPDATE users SET disabled_at = ? WHERE id = ?")
    .run(at, id);
  return Number(result.changes) > 0;
}
