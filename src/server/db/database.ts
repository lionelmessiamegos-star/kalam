// قاعدة بيانات «كلام» المحلية (المرحلة 5).
//
// SQLite مدمجة في Node نفسه عبر node:sqlite، فمفيش مكتبة خارجية.
// الملف ده مسؤول عن فتح القاعدة بس؛ المخطط والترحيلات في migrations.ts،
// ومنطق الحسابات والحدود والحفظ هيعيش في ملفات تانية فوق الطبقة دي.
//
// المسار الافتراضي: data/kalam.db جوه مجلد المشروع (ومتجاهل في git).
// يتغيّر بمتغير البيئة DATABASE_PATH، أو بتمرير path صراحة (للاختبارات).

import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  MigrationError,
  SCHEMA_VERSION,
  readSchemaVersion,
  runMigrations,
} from "./migrations";

export type KalamDatabase = DatabaseSync;

/** أحدث إصدار مخطط يعرفه الكود (من migrations.ts). */
export { SCHEMA_VERSION };

export class DatabaseError extends Error {
  readonly userMessage = "في مشكلة في قاعدة البيانات. جرّب تاني بعد شوية.";

  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = "DatabaseError";
  }
}

export interface OpenDatabaseOptions {
  /** مسار ملف القاعدة، أو ":memory:" للاختبارات. الافتراضي DATABASE_PATH أو data/kalam.db. */
  path?: string;
  /** للقراءة فقط (تقارير/فحص). الافتراضي false. */
  readOnly?: boolean;
}

export function resolveDatabasePath(path?: string): string {
  const raw = (path ?? process.env.DATABASE_PATH ?? "").trim();
  if (raw === ":memory:") return raw;
  if (raw) return resolve(raw);
  // على Vercel مجلد المشروع للقراءة بس؛ القاعدة التجريبية تروح /tmp
  // (بتتصفر مع كل نسخة جديدة — للتجربة بس، مش إنتاج).
  if (process.env.VERCEL) return "/tmp/kalam.db";
  return join(process.cwd(), "data", "kalam.db");
}

/** يطبّق الترحيلات الناقصة (migrations.ts) وبيرجّع إصدار المخطط الحالي. */
export function migrate(db: KalamDatabase): number {
  try {
    runMigrations(db);
  } catch (error) {
    if (error instanceof MigrationError) {
      throw new DatabaseError(error.message, { cause: error.cause ?? error });
    }
    throw error;
  }
  return readSchemaVersion(db);
}

function applyPragmas(db: KalamDatabase, readOnly: boolean): void {
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  if (!readOnly) {
    // WAL: قراءة وكتابة متوازية أريح لخادم ويب، وNORMAL توازن أمان/سرعة معقول.
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
  }
}

/** يفتح قاعدة (وينشئ مجلدها لو ناقص) ويطبّق الترحيلات. */
export function openDatabase(options: OpenDatabaseOptions = {}): KalamDatabase {
  const path = resolveDatabasePath(options.path);
  const readOnly = options.readOnly ?? false;
  try {
    if (path !== ":memory:" && !readOnly) {
      mkdirSync(dirname(path), { recursive: true });
    }
    const db = new DatabaseSync(path, {
      readOnly,
      enableForeignKeyConstraints: true,
      timeout: 5000,
    });
    try {
      applyPragmas(db, readOnly);
      if (!readOnly) migrate(db);
      else if (readSchemaVersion(db) > SCHEMA_VERSION) {
        throw new DatabaseError("قاعدة البيانات أحدث من الكود");
      }
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  } catch (error) {
    if (error instanceof DatabaseError) throw error;
    throw new DatabaseError(`مش قادر أفتح قاعدة البيانات: ${path}`, {
      cause: error,
    });
  }
}

/* ------------------------------------------------------------------ */
/* النسخة المشتركة (singleton) لخادم الويب                             */
/* ------------------------------------------------------------------ */

let shared: KalamDatabase | undefined;
let sharedPath: string | undefined;

/**
 * قاعدة مشتركة واحدة للعملية كلها (Next.js بيستدعي الكود مرات كتير).
 * تمرير path مختلف عن المفتوح بيرمي خطأ بدل ما يفتح قاعدة تانية بصمت.
 */
export function getDatabase(options: OpenDatabaseOptions = {}): KalamDatabase {
  const path = resolveDatabasePath(options.path);
  if (shared) {
    if (sharedPath !== path) {
      throw new DatabaseError(
        `قاعدة البيانات مفتوحة أصلًا على ${sharedPath}، ومطلوب ${path}. اقفلها الأول بـcloseDatabase().`,
      );
    }
    return shared;
  }
  shared = openDatabase({ ...options, path });
  sharedPath = path;
  return shared;
}

export function closeDatabase(): void {
  shared?.close();
  shared = undefined;
  sharedPath = undefined;
}

/* ------------------------------------------------------------------ */
/* معاملات                                                             */
/* ------------------------------------------------------------------ */

let savepointSeq = 0;

/**
 * ينفّذ fn في معاملة: نجاح = COMMIT، أي خطأ = ROLLBACK وإعادة رميه.
 * الاستدعاء المتداخل بيستخدم SAVEPOINT، ففشل جزء داخلي ما يبوّظش الكل
 * لو الخطأ اتمسك برّه.
 */
export function transaction<T>(db: KalamDatabase, fn: (db: KalamDatabase) => T): T {
  if (!db.isTransaction) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* متجاهَل: الخطأ الأصلي أهم */
      }
      throw error;
    }
  }
  const name = `kalam_sp_${++savepointSeq}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn(db);
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
    } catch {
      /* متجاهَل: الخطأ الأصلي أهم */
    }
    throw error;
  }
}

/** فحص سلامة سريع (للتشخيص): بيرجع true لو القاعدة سليمة. */
export function checkDatabase(db: KalamDatabase): boolean {
  const row = db.prepare("PRAGMA quick_check").get() as
    | { quick_check?: unknown }
    | undefined;
  return row?.quick_check === "ok";
}
