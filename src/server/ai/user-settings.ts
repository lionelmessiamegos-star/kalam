// إعدادات BYOK لكل مستخدم: مفتاح Gemini الخاص بيه، مشفّر على السيرفر.
//
// - التشفير AES-256-GCM بمفتاح سيرفر من BYOK_ENCRYPTION_KEY
//   (32 بايت base64 أو hex). من غيره الحفظ بيرفض بدل ما يخزّن مكشوف.
// - المفتاح الخام ما بيطلعش للعميل أبدًا بعد الحفظ؛ اللي بيطلع
//   حالة + موديل + آخر 4 حروف بس.
// - فك التشفير بيحصل على السيرفر لحظة بناء خط الكتابة للمستخدم.

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";

import type { KalamDatabase } from "../db/database";
import { GEMINI_DEFAULT_MODEL, GEMINI_MODELS } from "./providers/gemini";

export const BYOK_PROVIDER = "gemini";
export { GEMINI_DEFAULT_MODEL, GEMINI_MODELS };

export class UserAiSettingsError extends Error {
  readonly code: string;
  readonly userMessage: string;
  constructor(code: string, userMessage: string) {
    super(userMessage);
    this.name = "UserAiSettingsError";
    this.code = code;
    this.userMessage = userMessage;
  }
}

export interface UserAiSettingsView {
  configured: boolean;
  provider: string;
  model: string;
  models: readonly { id: string; label: string }[];
  keyHint: string | null;
  updatedAt: string | null;
  /** هل السيرفر مجهّز بمفتاح تشفير أصلًا؟ */
  encryptionReady: boolean;
}

export interface UserAiSecret {
  provider: string;
  model: string;
  apiKey: string;
  updatedAt: string;
}

const FORMAT = "v1";

export function parseEncryptionKey(
  raw: string | undefined,
): Buffer | null {
  const value = raw?.trim();
  if (!value) return null;
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) key = Buffer.from(value, "hex");
  else {
    try {
      const decoded = Buffer.from(value, "base64");
      if (decoded.length === 32) key = decoded;
    } catch {
      key = null;
    }
  }
  return key && key.length === 32 ? key : null;
}

export function encryptionKeyFromEnv(
  env: Record<string, string | undefined> = process.env,
): Buffer | null {
  return parseEncryptionKey(env.BYOK_ENCRYPTION_KEY);
}

function requireKey(key: Buffer | null): Buffer {
  if (!key) {
    throw new UserAiSettingsError(
      "byok_not_configured",
      "حفظ المفاتيح لسه مش مجهّز على السيرفر. كلّم صاحب المشروع.",
    );
  }
  return key;
}

export function encryptApiKey(apiKey: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(apiKey, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    FORMAT,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptApiKey(stored: string, key: Buffer): string {
  const parts = stored.split(".");
  if (parts.length !== 4 || parts[0] !== FORMAT) {
    throw new UserAiSettingsError(
      "byok_decrypt_failed",
      "مفتاحك المحفوظ مش قابل للقراءة. امسحه وحطه تاني.",
    );
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(parts[1]!, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(parts[2]!, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(parts[3]!, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new UserAiSettingsError(
      "byok_decrypt_failed",
      "مفتاحك المحفوظ مش قابل للقراءة. امسحه وحطه تاني.",
    );
  }
}

export function validateGeminiApiKey(value: unknown): string {
  if (typeof value !== "string") {
    throw new UserAiSettingsError("invalid_api_key", "مفتاح Gemini مطلوب.");
  }
  const key = value.trim();
  if (key.length < 20 || key.length > 200 || /\s/.test(key)) {
    throw new UserAiSettingsError(
      "invalid_api_key",
      "شكل مفتاح Gemini مش صالح. انسخه كامل من Google AI Studio.",
    );
  }
  return key;
}

export function validateGeminiModel(value: unknown): string {
  if (value === undefined || value === null || value === "") {
    return GEMINI_DEFAULT_MODEL;
  }
  if (
    typeof value !== "string" ||
    !GEMINI_MODELS.some((model) => model.id === value)
  ) {
    throw new UserAiSettingsError("invalid_model", "الموديل ده مش متاح.");
  }
  return value;
}

interface SettingsRow {
  provider: string;
  model: string;
  encrypted_key: string;
  key_hint: string;
  updated_at: string;
}

function readRow(db: KalamDatabase, userId: string): SettingsRow | null {
  const row = db
    .prepare(
      `SELECT provider, model, encrypted_key, key_hint, updated_at
       FROM user_ai_settings WHERE user_id = ?`,
    )
    .get(userId) as SettingsRow | undefined;
  return row ?? null;
}

export function getUserAiSettingsView(
  db: KalamDatabase,
  userId: string,
  encryptionKey: Buffer | null,
): UserAiSettingsView {
  const row = readRow(db, userId);
  return {
    configured: row !== null,
    provider: BYOK_PROVIDER,
    model: row?.model ?? GEMINI_DEFAULT_MODEL,
    models: GEMINI_MODELS,
    keyHint: row?.key_hint ?? null,
    updatedAt: row?.updated_at ?? null,
    encryptionReady: encryptionKey !== null,
  };
}

export function saveUserAiSettings(
  db: KalamDatabase,
  userId: string,
  input: { apiKey: unknown; model?: unknown },
  encryptionKey: Buffer | null,
  options: { now?: () => Date } = {},
): UserAiSettingsView {
  const key = requireKey(encryptionKey);
  const apiKey = validateGeminiApiKey(input.apiKey);
  const model = validateGeminiModel(input.model);
  const now = (options.now ?? (() => new Date()))().toISOString();
  db.prepare(
    `INSERT INTO user_ai_settings
       (user_id, provider, model, encrypted_key, key_hint, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       provider = excluded.provider,
       model = excluded.model,
       encrypted_key = excluded.encrypted_key,
       key_hint = excluded.key_hint,
       updated_at = excluded.updated_at`,
  ).run(
    userId,
    BYOK_PROVIDER,
    model,
    encryptApiKey(apiKey, key),
    apiKey.slice(-4),
    now,
    now,
  );
  return getUserAiSettingsView(db, userId, encryptionKey);
}

export function deleteUserAiSettings(
  db: KalamDatabase,
  userId: string,
): boolean {
  const result = db
    .prepare("DELETE FROM user_ai_settings WHERE user_id = ?")
    .run(userId);
  return Number(result.changes) > 0;
}

/** السر المفكوك لبناء خط المستخدم، أو null لو ما حطّش مفتاح. */
export function getUserAiSecret(
  db: KalamDatabase,
  userId: string,
  encryptionKey: Buffer | null,
): UserAiSecret | null {
  const row = readRow(db, userId);
  if (!row) return null;
  const key = requireKey(encryptionKey);
  return {
    provider: row.provider,
    model: row.model,
    apiKey: decryptApiKey(row.encrypted_key, key),
    updatedAt: row.updated_at,
  };
}
