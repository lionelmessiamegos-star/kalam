import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  SCHEMA_VERSION,
  checkDatabase,
  closeDatabase,
  getDatabase,
  migrate,
  openDatabase,
  resolveDatabasePath,
  transaction,
  type KalamDatabase,
} from "../src/server/db/database";

const opened: KalamDatabase[] = [];
const dirs: string[] = [];

function memoryDb(): KalamDatabase {
  const db = openDatabase({ path: ":memory:" });
  opened.push(db);
  return db;
}

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "kalam-db-"));
  dirs.push(dir);
  return join(dir, "nested", "kalam.db");
}

afterEach(() => {
  closeDatabase();
  for (const db of opened.splice(0)) {
    try {
      db.close();
    } catch {
      /* اتقفلت أصلًا */
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function insertUser(db: KalamDatabase, id = "u1", email = "a@example.com"): void {
  db.prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)").run(
    id,
    email,
    "hash",
  );
}

describe("database: الفتح والترحيل", () => {
  it("بينشئ الجداول العشرة وبيسجّل إصدار المخطط", () => {
    const db = memoryDb();
    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((r) => r.name);
    expect(tables).toEqual([
      "learning_events",
      "preference_counters",
      "ratings",
      "sessions",
      "usage_events",
      "user_ai_settings",
      "user_learning_settings",
      "users",
      "work_versions",
      "works",
    ]);
    const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
    expect(row.user_version).toBe(SCHEMA_VERSION);
    expect(checkDatabase(db)).toBe(true);
  });

  it("الترحيل idempotent: تشغيله تاني ما بيغيّرش حاجة", () => {
    const db = memoryDb();
    insertUser(db);
    expect(migrate(db)).toBe(SCHEMA_VERSION);
    expect(db.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
  });

  it("بيرفض قاعدة أحدث من الكود", () => {
    const db = memoryDb();
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    expect(() => migrate(db)).toThrow(/أحدث|يعرف لحد/);
  });

  it("بيفتح ملف في مجلد مش موجود وبيحتفظ بالبيانات بعد إعادة الفتح", () => {
    const path = tempPath();
    const first = openDatabase({ path });
    opened.push(first);
    insertUser(first);
    first.close();
    opened.splice(opened.indexOf(first), 1);

    const second = openDatabase({ path });
    opened.push(second);
    expect(second.prepare("SELECT email FROM users").get()).toEqual({
      email: "a@example.com",
    });
    const journal = second.prepare("PRAGMA journal_mode").get() as {
      journal_mode: string;
    };
    expect(journal.journal_mode).toBe("wal");
  });

  it("المسار الافتراضي data/kalam.db وDATABASE_PATH بيغلبه", () => {
    const old = process.env.DATABASE_PATH;
    try {
      delete process.env.DATABASE_PATH;
      expect(resolveDatabasePath()).toBe(join(process.cwd(), "data", "kalam.db"));
      process.env.DATABASE_PATH = ":memory:";
      expect(resolveDatabasePath()).toBe(":memory:");
      expect(resolveDatabasePath("x.db")).toBe(join(process.cwd(), "x.db"));
    } finally {
      if (old === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = old;
    }
  });

  it("data/ متجاهلة في git", () => {
    const gitignore = readFileSync(join(process.cwd(), ".gitignore"), "utf8");
    expect(gitignore).toMatch(/^data\/$/m);
  });
});

describe("database: القيود والعلاقات", () => {
  it("الإيميل فريد من غير حساسية لحالة الحروف", () => {
    const db = memoryDb();
    insertUser(db, "u1", "A@Example.com");
    expect(() => insertUser(db, "u2", "a@example.com")).toThrow(/UNIQUE/i);
  });

  it("المفاتيح الخارجية شغالة وحذف المستخدم بيمسح أعماله وجلساته", () => {
    const db = memoryDb();
    insertUser(db);
    db.prepare(
      "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('s1', 'u1', 'h', '2999-01-01T00:00:00Z')",
    ).run();
    db.prepare(
      "INSERT INTO works (id, user_id, request_text) VALUES ('w1', 'u1', 'طلب')",
    ).run();
    db.prepare(
      "INSERT INTO work_versions (id, work_id, rank, text) VALUES ('v1', 'w1', 1, 'نص')",
    ).run();
    expect(() =>
      db
        .prepare("INSERT INTO works (id, user_id, request_text) VALUES ('w2', 'nope', 'طلب')")
        .run(),
    ).toThrow(/FOREIGN KEY/i);

    db.prepare("DELETE FROM users WHERE id = 'u1'").run();
    for (const table of ["sessions", "works", "work_versions"]) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });

  it("القيم الافتراضية والتواريخ بتتولد، والقيود بترفض قيم غلط", () => {
    const db = memoryDb();
    insertUser(db);
    const user = db
      .prepare("SELECT role, plan, created_at FROM users WHERE id = 'u1'")
      .get() as { role: string; plan: string; created_at: string };
    expect(user.role).toBe("user");
    expect(user.plan).toBe("free");
    expect(user.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(() =>
      db
        .prepare("INSERT INTO users (id, email, password_hash, role) VALUES ('u2', 'b@x.com', 'h', 'boss')")
        .run(),
    ).toThrow(/CHECK/i);
  });

  it("تقييم واحد لكل مستخدم وعمل ونسخة", () => {
    const db = memoryDb();
    insertUser(db);
    db.prepare("INSERT INTO works (id, user_id, request_text) VALUES ('w1', 'u1', 'طلب')").run();
    db.prepare(
      "INSERT INTO ratings (id, user_id, work_id, score) VALUES ('r1', 'u1', 'w1', 5)",
    ).run();
    expect(() =>
      db
        .prepare("INSERT INTO ratings (id, user_id, work_id, score) VALUES ('r2', 'u1', 'w1', 4)")
        .run(),
    ).toThrow(/UNIQUE/i);
    expect(() =>
      db
        .prepare("INSERT INTO ratings (id, user_id, work_id, score) VALUES ('r3', 'u1', 'w1', 9)")
        .run(),
    ).toThrow(/CHECK/i);
  });
});

describe("database: المعاملات والنسخة المشتركة", () => {
  it("المعاملة الناجحة بتثبت، والفاشلة بترجع كل حاجة", () => {
    const db = memoryDb();
    transaction(db, () => insertUser(db, "u1"));
    expect(() =>
      transaction(db, () => {
        insertUser(db, "u2", "b@example.com");
        throw new Error("بوّظ");
      }),
    ).toThrow("بوّظ");
    expect(db.prepare("SELECT id FROM users").all()).toEqual([{ id: "u1" }]);
  });

  it("المعاملة المتداخلة الفاشلة بترجع جزئيًا بس", () => {
    const db = memoryDb();
    transaction(db, () => {
      insertUser(db, "u1");
      expect(() =>
        transaction(db, () => {
          insertUser(db, "u2", "b@example.com");
          throw new Error("داخلي");
        }),
      ).toThrow("داخلي");
      insertUser(db, "u3", "c@example.com");
    });
    const ids = (db.prepare("SELECT id FROM users ORDER BY id").all() as { id: string }[]).map(
      (r) => r.id,
    );
    expect(ids).toEqual(["u1", "u3"]);
  });

  it("getDatabase بيرجع نفس النسخة وبيرفض مسار مختلف وهي مفتوحة", () => {
    const a = getDatabase({ path: ":memory:" });
    const b = getDatabase({ path: ":memory:" });
    expect(b).toBe(a);
    expect(() => getDatabase({ path: tempPath() })).toThrow(/مفتوحة أصلًا/);
    closeDatabase();
    const c = getDatabase({ path: ":memory:" });
    expect(checkDatabase(c)).toBe(true);
  });
});
