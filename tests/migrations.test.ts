import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type KalamDatabase } from "../src/server/db/database";
import {
  MIGRATIONS,
  SCHEMA_VERSION,
  readSchemaVersion,
  runMigrations,
  type Migration,
} from "../src/server/db/migrations";

const opened: { close(): void }[] = [];

function rawDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  opened.push(db);
  return db;
}

function memoryDb(): KalamDatabase {
  const db = openDatabase({ path: ":memory:" });
  opened.push(db);
  return db;
}

afterEach(() => {
  for (const db of opened.splice(0)) {
    try {
      db.close();
    } catch {
      /* اتقفلت أصلًا */
    }
  }
});

describe("migrations: القائمة والتنفيذ", () => {
  it("الترحيلات مرقمة تصاعديًا وSCHEMA_VERSION هو آخر رقم", () => {
    const ids = MIGRATIONS.map((m) => m.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(ids.length);
    expect(SCHEMA_VERSION).toBe(ids[ids.length - 1]);
    for (const m of MIGRATIONS) {
      expect(m.name.trim()).not.toBe("");
      expect(m.sql.trim()).not.toBe("");
    }
  });

  it("على قاعدة خام: أول تشغيل بيطبّق، والتاني ما بيعملش حاجة", () => {
    const db = rawDb();
    expect(readSchemaVersion(db)).toBe(0);
    expect(runMigrations(db)).toEqual(MIGRATIONS.map((m) => m.id));
    expect(readSchemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(runMigrations(db)).toEqual([]);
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
  });

  it("بيرفض قاعدة أحدث من الكود وقوائم ترحيل بايظة", () => {
    const db = rawDb();
    runMigrations(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    expect(() => runMigrations(db)).toThrow(/يعرف لحد/);

    const bad: Migration[][] = [
      [{ id: 0, name: "x", sql: "SELECT 1" }],
      [
        { id: 2, name: "x", sql: "SELECT 1" },
        { id: 2, name: "y", sql: "SELECT 1" },
      ],
      [{ id: 1, name: " ", sql: "SELECT 1" }],
      [{ id: 1, name: "x", sql: " " }],
    ];
    for (const list of bad) {
      expect(() => runMigrations(rawDb(), list)).toThrow();
    }
  });

  it("ترحيل فاشل بيترجع بالكامل وما بيسجّلش إصدار", () => {
    const db = rawDb();
    const broken: Migration[] = [
      { id: 1, name: "broken", sql: "CREATE TABLE t (x); INSERT INTO nope VALUES (1);" },
    ];
    expect(() => runMigrations(db, broken)).toThrow(/فشل ترحيل/);
    expect(readSchemaVersion(db)).toBe(0);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 't'").get(),
    ).toBeUndefined();
  });
});

describe("migrations: قيود المخطط المدموجة من تصميم Sonnet", () => {
  it("users فيها disabled_at وطول الإيميل محكوم", () => {
    const db = memoryDb();
    db.prepare(
      "INSERT INTO users (id, email, password_hash, disabled_at) VALUES ('u1', 'a@x.com', 'h', '2026-12-17T00:00:00Z')",
    ).run();
    expect(db.prepare("SELECT disabled_at FROM users WHERE id = 'u1'").get()).toEqual({
      disabled_at: "2026-12-17T00:00:00Z",
    });
    expect(() =>
      db
        .prepare("INSERT INTO users (id, email, password_hash) VALUES ('u2', 'ab', 'h')")
        .run(),
    ).toThrow(/CHECK/i);
  });

  it("usage_events: kind/mode/status/estimated محكومة والقيم السالبة مرفوضة", () => {
    const db = memoryDb();
    db.prepare("INSERT INTO users (id, email, password_hash) VALUES ('u1', 'a@x.com', 'h')").run();
    db.prepare(
      "INSERT INTO usage_events (id, user_id, kind, status) VALUES ('e1', 'u1', 'write', 'question')",
    ).run();
    const row = db
      .prepare("SELECT mode, status, estimated FROM usage_events WHERE id = 'e1'")
      .get();
    expect(row).toEqual({ mode: "full", status: "question", estimated: 1 });

    const badInserts = [
      "INSERT INTO usage_events (id, user_id, kind) VALUES ('e2', 'u1', 'chat')",
      "INSERT INTO usage_events (id, user_id, kind, mode) VALUES ('e3', 'u1', 'write', 'turbo')",
      "INSERT INTO usage_events (id, user_id, kind, status) VALUES ('e4', 'u1', 'write', 'maybe')",
      "INSERT INTO usage_events (id, user_id, kind, cost_usd) VALUES ('e5', 'u1', 'write', -1)",
      "INSERT INTO usage_events (id, user_id, kind, estimated) VALUES ('e6', 'u1', 'write', 2)",
    ];
    for (const sql of badInserts) {
      expect(() => db.prepare(sql).run()).toThrow(/CHECK/i);
    }
  });

  it("حذف المستخدم بيمسح جلساته وسجل استخدامه", () => {
    const db = memoryDb();
    db.prepare("INSERT INTO users (id, email, password_hash) VALUES ('u1', 'a@x.com', 'h')").run();
    db.prepare(
      "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('s1', 'u1', 'h', '2999-01-01T00:00:00Z')",
    ).run();
    db.prepare(
      "INSERT INTO usage_events (id, user_id, kind) VALUES ('e1', 'u1', 'revise')",
    ).run();
    db.prepare("DELETE FROM users WHERE id = 'u1'").run();
    for (const table of ["sessions", "usage_events"]) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });
});
