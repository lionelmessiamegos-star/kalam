import { describe, expect, it } from "vitest";

import { openDatabase, type KalamDatabase } from "../src/server/db/database";
import {
  LimitsConfigError,
  loadLimitsConfig,
  parseLimitsConfig,
  type LimitsConfig,
} from "../src/server/limits/config";
import {
  LimitExceededError,
  UsageError,
  assertWithinLimit,
  checkLimit,
  getUsageSummary,
  recordUsage,
} from "../src/server/limits/usage";

const NOW = new Date("2026-12-17T12:00:00.000Z");
const at = (iso: string) => ({ now: () => new Date(iso) });

function testConfig(overrides: Record<string, unknown> = {}): LimitsConfig {
  return parseLimitsConfig({
    version: 1,
    approved: false,
    windowHours: 24,
    countedStatuses: ["ok"],
    roles: {
      user: { write: 2, line_alternatives: 3, revise: 2, costUsd: 1 },
      admin: { write: 10, line_alternatives: 10, revise: 10, costUsd: 10 },
    },
    global: { costUsd: 5 },
    ...overrides,
  });
}

function freshDb(): KalamDatabase {
  const db = openDatabase({ path: ":memory:" });
  db.prepare(
    "INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, 'x', ?)",
  ).run("u1", "u1@example.com", "user");
  db.prepare(
    "INSERT INTO users (id, email, password_hash, role) VALUES (?, ?, 'x', ?)",
  ).run("u2", "u2@example.com", "user");
  return db;
}

describe("limits config", () => {
  it("الملف الحقيقي سليم ولسه مش معتمد", () => {
    const config = loadLimitsConfig();
    expect(config.version).toBe(1);
    expect(config.approved).toBe(false);
    expect(config.windowHours).toBe(24);
    expect(config.countedStatuses).toEqual(["ok"]);
    expect(config.roles.user.write).toBe(20);
    expect(config.roles.admin.costUsd).toBe(10);
    expect(config.global.costUsd).toBe(25);
  });

  it("بيرفض الأرقام والمفاتيح الغلط", () => {
    const good = {
      version: 1,
      approved: false,
      windowHours: 24,
      countedStatuses: ["ok"],
      roles: {
        user: { write: 2, line_alternatives: 3, revise: 2, costUsd: 1 },
        admin: { write: 10, line_alternatives: 10, revise: 10, costUsd: 10 },
      },
      global: { costUsd: 5 },
    };
    expect(() => parseLimitsConfig(null)).toThrow(LimitsConfigError);
    expect(() => parseLimitsConfig({ ...good, version: 2 })).toThrow(
      LimitsConfigError,
    );
    expect(() => parseLimitsConfig({ ...good, approved: "no" })).toThrow(
      LimitsConfigError,
    );
    expect(() => parseLimitsConfig({ ...good, windowHours: 0 })).toThrow(
      LimitsConfigError,
    );
    expect(() => parseLimitsConfig({ ...good, countedStatuses: [] })).toThrow(
      LimitsConfigError,
    );
    expect(
      () => parseLimitsConfig({ ...good, countedStatuses: ["ok", "ok"] }),
    ).toThrow(LimitsConfigError);
    expect(
      () => parseLimitsConfig({ ...good, countedStatuses: ["done"] }),
    ).toThrow(LimitsConfigError);
    expect(() => parseLimitsConfig({ ...good, extra: 1 })).toThrow(
      LimitsConfigError,
    );
    expect(
      () =>
        parseLimitsConfig({
          ...good,
          roles: { ...good.roles, user: { ...good.roles.user, write: -1 } },
        }),
    ).toThrow(LimitsConfigError);
    expect(
      () =>
        parseLimitsConfig({
          ...good,
          roles: { ...good.roles, user: { write: 2 } },
        }),
    ).toThrow(LimitsConfigError);
    expect(
      () => parseLimitsConfig({ ...good, global: { costUsd: 0 } }),
    ).toThrow(LimitsConfigError);
  });
});

describe("limits usage", () => {
  it("بيسمح تحت الحد وبيرفض عنده مع موعد تجديد", () => {
    const db = freshDb();
    const config = testConfig();
    const input = { userId: "u1", role: "user" as const, kind: "write" as const };

    expect(checkLimit(db, config, input, at(NOW.toISOString()))).toMatchObject({
      allowed: true,
      used: 0,
      limit: 2,
      remaining: 2,
      resetsAt: null,
    });

    recordUsage(db, { userId: "u1", kind: "write", status: "ok", costUsd: 0.1 }, at("2026-12-17T10:00:00.000Z"));
    recordUsage(db, { userId: "u1", kind: "write", status: "ok", costUsd: 0.1 }, at("2026-12-17T11:00:00.000Z"));

    const decision = checkLimit(db, config, input, at(NOW.toISOString()));
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("kind_limit");
    expect(decision.used).toBe(2);
    expect(decision.remaining).toBe(0);
    // أقدم طلب محسوب 10:00 + 24 ساعة.
    expect(decision.resetsAt).toBe("2026-12-18T10:00:00.000Z");
    expect(() => assertWithinLimit(db, config, input, at(NOW.toISOString()))).toThrow(
      LimitExceededError,
    );
  });

  it("السؤال والخطأ ما يتحسبوش من عدد الطلبات، بس تكلفتهم تتحسب", () => {
    const db = freshDb();
    const config = testConfig();
    recordUsage(db, { userId: "u1", kind: "write", status: "question", costUsd: 0.4 }, at("2026-12-17T10:00:00.000Z"));
    recordUsage(db, { userId: "u1", kind: "write", status: "error", costUsd: 0.4 }, at("2026-12-17T11:00:00.000Z"));

    const decision = checkLimit(
      db,
      config,
      { userId: "u1", role: "user", kind: "write" },
      at(NOW.toISOString()),
    );
    expect(decision.allowed).toBe(true);
    expect(decision.used).toBe(0);
    expect(decision.costUsedUsd).toBeCloseTo(0.8);

    recordUsage(db, { userId: "u1", kind: "write", status: "error", costUsd: 0.3 }, at("2026-12-17T11:30:00.000Z"));
    const blocked = checkLimit(
      db,
      config,
      { userId: "u1", role: "user", kind: "write" },
      at(NOW.toISOString()),
    );
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("cost_limit");
    expect(blocked.resetsAt).toBe("2026-12-18T10:00:00.000Z");
  });

  it("الأحداث بره النافذة ما تتحسبش، وكل نوع له حده", () => {
    const db = freshDb();
    const config = testConfig();
    // من يومين: بره نافذة 24 ساعة.
    recordUsage(db, { userId: "u1", kind: "write", status: "ok", costUsd: 9 }, at("2026-12-15T12:00:00.000Z"));
    recordUsage(db, { userId: "u1", kind: "revise", status: "ok", costUsd: 0.1 }, at("2026-12-17T11:00:00.000Z"));
    recordUsage(db, { userId: "u1", kind: "revise", status: "ok", costUsd: 0.1 }, at("2026-12-17T11:30:00.000Z"));

    expect(
      checkLimit(db, config, { userId: "u1", role: "user", kind: "write" }, at(NOW.toISOString())).allowed,
    ).toBe(true);
    const revise = checkLimit(
      db,
      config,
      { userId: "u1", role: "user", kind: "revise" },
      at(NOW.toISOString()),
    );
    expect(revise.allowed).toBe(false);
    expect(revise.reason).toBe("kind_limit");
  });

  it("الحد العالمي بيوقف الكل، والأدمن حدوده أعلى", () => {
    const db = freshDb();
    const config = testConfig();
    recordUsage(db, { userId: "u2", kind: "write", status: "ok", costUsd: 5 }, at("2026-12-17T11:00:00.000Z"));

    const decision = checkLimit(
      db,
      config,
      { userId: "u1", role: "user", kind: "write" },
      at(NOW.toISOString()),
    );
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("global_cost_limit");
    expect(decision.globalCostUsedUsd).toBe(5);

    // من غير الحد العالمي، الأدمن يقدر يكتب أكتر من المستخدم العادي.
    const roomy = testConfig({ global: { costUsd: 100 } });
    for (let i = 0; i < 3; i++) {
      recordUsage(db, { userId: "u1", kind: "write", status: "ok", costUsd: 0.01 }, at("2026-12-17T11:00:00.000Z"));
    }
    expect(
      checkLimit(db, roomy, { userId: "u1", role: "user", kind: "write" }, at(NOW.toISOString())).allowed,
    ).toBe(false);
    expect(
      checkLimit(db, roomy, { userId: "u1", role: "admin", kind: "write" }, at(NOW.toISOString())).allowed,
    ).toBe(true);
  });

  it("الملخص ورفض المدخلات الغلط", () => {
    const db = freshDb();
    const config = testConfig();
    recordUsage(db, { userId: "u1", kind: "write", status: "ok", costUsd: 0.2, inputTokens: 100, outputTokens: 50 }, at("2026-12-17T11:00:00.000Z"));
    recordUsage(db, { userId: "u1", kind: "write", status: "question", costUsd: 0.05 }, at("2026-12-17T11:30:00.000Z"));

    const summary = getUsageSummary(db, config, "u1", at(NOW.toISOString()));
    expect(summary.byKind.write).toEqual({ counted: 1, total: 2, costUsd: 0.25 });
    expect(summary.byKind.revise.total).toBe(0);
    expect(summary.totalEvents).toBe(2);
    expect(summary.totalCostUsd).toBeCloseTo(0.25);

    expect(() =>
      recordUsage(db, { userId: "u1", kind: "write", status: "ok", costUsd: -1 }),
    ).toThrow(UsageError);
    expect(() =>
      recordUsage(db, {
        userId: "u1",
        kind: "nope" as never,
        status: "ok",
      }),
    ).toThrow(UsageError);
    expect(() =>
      checkLimit(db, config, { userId: "u1", role: "user", kind: "nope" as never }),
    ).toThrow(UsageError);
  });
});
