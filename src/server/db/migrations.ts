// ترحيلات قاعدة بيانات «كلام» (المرحلة 5).
//
// الملف ده هو المصدر الوحيد للمخطط؛ database.ts بيفتح القاعدة وبيشغّل
// الترحيلات من هنا. قاعدة مهمة: ترحيل اتنفّذ على أي جهاز عمره ما يتعدّل،
// أي تغيير بعد كده = ترحيل جديد برقم أكبر.
//
// التوفيق مع تصميم Sonnet (من برا): جداول users/sessions/usage_events
// بنفس الأفكار (hash التوكن بس، حذف متسلسل، فهرس استخدام بالوقت)،
// ومدموجة مع المخطط المحلي الأوسع (works/work_versions/ratings/
// preference_counters) اللي المراحل الجاية محتاجاه. الإيميل فريد من
// غير حساسية لحالة الحروف (COLLATE NOCASE) بدل CHECK lowercase، عشان
// طبقة auth هي اللي هتطبّع الإيميل قبل الحفظ.

import type { DatabaseSync } from "node:sqlite";

export interface Migration {
  /** رقم صحيح موجب بيزيد مع كل ترحيل. عمره ما يتغيّر بعد ما يتنفّذ. */
  id: number;
  name: string;
  sql: string;
}

export class MigrationError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = "MigrationError";
  }
}

/* ------------------------------------------------------------------ */
/* المخطط (إصدار 1)                                                    */
/* ------------------------------------------------------------------ */

// ملاحظات تصميم:
// - المعرّفات TEXT (UUID من الكود) عشان ما نرتبطش بتسلسل SQLite.
// - التواريخ نص ISO-8601 UTC؛ الافتراضي من SQLite، والطبقات الأعلى
//   تقدر تمرّر وقتها صراحة (مفيد في الاختبارات وحساب الحدود اليومية).
// - JSON محفوظ كنص في أعمدة *_json؛ التحقق من شكله مسؤولية طبقة أعلى.
// - حذف مستخدم يمسح جلساته وأعماله وتقييماته واستخدامه (CASCADE).
// - الجلسات بتخزّن hash التوكن بس، فتسريب القاعدة ما يسرّبش جلسات شغالة.
// - usage_events بيفرّق بين ok/question/error وبين full/fast، عشان
//   طبقة الحدود تقرر «سؤال الموديل» يتحسب من الحد ولا لأ.
const SCHEMA_V1 = `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(email) BETWEEN 3 AND 254),
  password_hash TEXT NOT NULL,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  plan TEXT NOT NULL DEFAULT 'free',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_login_at TEXT,
  disabled_at TEXT
) STRICT;

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE works (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_text TEXT NOT NULL,
  format TEXT,
  dialect TEXT,
  mood TEXT,
  length TEXT,
  audience TEXT,
  mode TEXT NOT NULL DEFAULT 'full' CHECK (mode IN ('full', 'fast')),
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('question', 'done', 'error')),
  brief_json TEXT,
  result_json TEXT,
  cost_usd REAL NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  is_mock INTEGER NOT NULL DEFAULT 1 CHECK (is_mock IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  saved_at TEXT
) STRICT;
CREATE INDEX idx_works_user_created ON works(user_id, created_at DESC);

CREATE TABLE work_versions (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL CHECK (rank >= 1),
  title TEXT,
  text TEXT NOT NULL,
  note TEXT,
  from_draft_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (work_id, rank)
) STRICT;

CREATE TABLE ratings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  version_id TEXT REFERENCES work_versions(id) ON DELETE CASCADE,
  score INTEGER CHECK (score BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE UNIQUE INDEX idx_ratings_unique
  ON ratings(user_id, work_id, IFNULL(version_id, ''));

CREATE TABLE usage_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_id TEXT REFERENCES works(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('write', 'line_alternatives', 'revise')),
  mode TEXT NOT NULL DEFAULT 'full' CHECK (mode IN ('full', 'fast')),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'question', 'error')),
  units REAL NOT NULL DEFAULT 1 CHECK (units >= 0),
  cost_usd REAL NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  estimated INTEGER NOT NULL DEFAULT 1 CHECK (estimated IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE INDEX idx_usage_user_created ON usage_events(user_id, created_at DESC);

CREATE TABLE preference_counters (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (user_id, key)
) STRICT;
`;

/* ------------------------------------------------------------------ */
/* الحفظ والتقييم (إصدار 2، م10)                                       */
/* ------------------------------------------------------------------ */

// عنوان العمل للعرض في السجل، وزاوية كل نسخة ومصدرها (مولّدة من الخط
// أو لقطة محفوظة بعد تعديل المستخدم)، وعلامة حفظ على النسخة نفسها
// بجانب saved_at على العمل كله.
const SCHEMA_V2 = `
ALTER TABLE works ADD COLUMN title TEXT;
ALTER TABLE work_versions ADD COLUMN angle_title TEXT;
ALTER TABLE work_versions ADD COLUMN source TEXT NOT NULL DEFAULT 'generated'
  CHECK (source IN ('generated', 'saved'));
ALTER TABLE work_versions ADD COLUMN is_saved INTEGER NOT NULL DEFAULT 0
  CHECK (is_saved IN (0, 1));
CREATE INDEX idx_works_user_saved_created
  ON works(user_id, saved_at, created_at DESC);
CREATE INDEX idx_work_versions_work_created
  ON work_versions(work_id, created_at, rank);
`;

/* ------------------------------------------------------------------ */
/* التعلّم (إصدار 3، م11)                                              */
/* ------------------------------------------------------------------ */

// أحداث التعلّم اللي ما بتتستنتجش من الأعمال الحالية (زر تعديل اتداس،
// طلب تعديل حر فيه شكوى)، وإعداد تشغيل/إيقاف التعلّم لكل مستخدم.
// العدّادات نفسها في preference_counters من إصدار 1 وبتتعاد حساباتها
// من التقييمات والحفظ والأحداث، فتحديث تقييم أو حذف عمل ما يسيبش
// عدّاد قديم وراه.
const SCHEMA_V3 = `
CREATE TABLE learning_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('revision_preset', 'revision_free', 'line_alternatives')),
  key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 80),
  weight INTEGER NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 5),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE INDEX idx_learning_events_user_created
  ON learning_events(user_id, created_at DESC);

CREATE TABLE user_learning_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
`;

/* ------------------------------------------------------------------ */
/* مفاتيح BYOK (إصدار 4)                                               */
/* ------------------------------------------------------------------ */

// مفتاح Gemini الخاص بكل مستخدم، مشفّر AES-256-GCM على السيرفر.
// key_hint آخر 4 حروف للعرض بس؛ المفتاح الخام ما بيتخزّنش مكشوف.
const SCHEMA_V4 = `
CREATE TABLE user_ai_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'gemini' CHECK (provider IN ('gemini')),
  model TEXT NOT NULL,
  encrypted_key TEXT NOT NULL,
  key_hint TEXT NOT NULL CHECK (length(key_hint) = 4),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
`;

export const MIGRATIONS: readonly Migration[] = [
  { id: 1, name: "users-sessions-works-usage", sql: SCHEMA_V1 },
  { id: 2, name: "works-save-rate", sql: SCHEMA_V2 },
  { id: 3, name: "learning-events-settings", sql: SCHEMA_V3 },
  { id: 4, name: "user-ai-settings-byok", sql: SCHEMA_V4 },
];

/** أحدث إصدار مخطط يعرفه الكود. أي قاعدة أحدث من كده بنرفض نفتحها. */
export const SCHEMA_VERSION: number = MIGRATIONS[MIGRATIONS.length - 1]?.id ?? 0;

/* ------------------------------------------------------------------ */
/* التنفيذ                                                             */
/* ------------------------------------------------------------------ */

function validateMigrations(migrations: readonly Migration[]): void {
  let previous = 0;
  for (const m of migrations) {
    if (!Number.isInteger(m.id) || m.id <= 0) {
      throw new MigrationError(`رقم ترحيل غير صالح: ${String(m.id)}`);
    }
    if (m.id <= previous) {
      throw new MigrationError(
        `الترحيلات لازم تكون بترتيب تصاعدي من غير تكرار (المشكلة عند ${m.id}).`,
      );
    }
    if (!m.name.trim() || !m.sql.trim()) {
      throw new MigrationError(`الترحيل ${m.id} اسمه أو SQL بتاعه فاضي.`);
    }
    previous = m.id;
  }
}

/** إصدار المخطط المسجل في القاعدة (PRAGMA user_version). */
export function readSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as
    | { user_version?: unknown }
    | undefined;
  const version = Number(row?.user_version ?? 0);
  if (!Number.isInteger(version) || version < 0) {
    throw new MigrationError(`إصدار مخطط غير مفهوم: ${String(row?.user_version)}`);
  }
  return version;
}

/**
 * بيطبّق الترحيلات الناقصة بالترتيب، كل ترحيل في معاملة واحدة،
 * وبيسجّل التقدم في PRAGMA user_version.
 * بيرجّع أرقام الترحيلات اللي اتنفّذت دلوقتي (فاضية لو القاعدة محدّثة).
 * قاعدة أحدث من الكود = خطأ، مش محاولة تخمين.
 */
export function runMigrations(
  db: DatabaseSync,
  migrations: readonly Migration[] = MIGRATIONS,
): number[] {
  validateMigrations(migrations);
  const latest = migrations[migrations.length - 1]?.id ?? 0;
  const current = readSchemaVersion(db);
  if (current > latest) {
    throw new MigrationError(
      `قاعدة البيانات بإصدار مخطط ${current}، والكود يعرف لحد ${latest} بس. حدّث الكود الأول.`,
    );
  }
  const done: number[] = [];
  for (const m of migrations) {
    if (m.id <= current) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(m.sql);
      // PRAGMA ما بيقبلش معاملات مربوطة؛ الرقم متحقق منه فوق.
      db.exec(`PRAGMA user_version = ${m.id}`);
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* المعاملة ممكن تكون اتقفلت أصلًا */
      }
      throw new MigrationError(`فشل ترحيل قاعدة البيانات للإصدار ${m.id} (${m.name})`, {
        cause: error,
      });
    }
    done.push(m.id);
  }
  return done;
}
