import { describe, expect, it } from "vitest";

import {
  AdminError,
  applyAdminAction,
  getAdminStats,
  listAdminUsers,
  makeAdminByEmail,
} from "../src/server/admin/admin";
import { createApiContext } from "../src/server/api/context";
import {
  handleAdminOverview,
  handleAdminUserAction,
  handleAdminUsers,
  handleRegister,
} from "../src/server/api/handlers";
import { createUser } from "../src/server/auth/users";
import { openDatabase, type KalamDatabase } from "../src/server/db/database";
import { parseMakeAdminArgs } from "../scripts/make-admin";

const CHEAP = { N: 1024, r: 8, p: 1 };
const NOW = new Date("2026-12-17T12:00:00.000Z");
const now = () => NOW;

async function seed() {
  const db = openDatabase({ path: ":memory:" });
  const admin = await createUser(
    db,
    { email: "admin@kalam.test", password: "كلمة-سر-طويلة", role: "admin" },
    { hashParams: CHEAP, now },
  );
  const user = await createUser(
    db,
    { email: "user@kalam.test", password: "كلمة-سر-طويلة", displayName: "أسامة" },
    { hashParams: CHEAP, now },
  );
  db.prepare(
    `INSERT INTO works (id, user_id, request_text, format, dialect, cost_usd, is_mock, created_at, updated_at, saved_at)
     VALUES ('w1', ?, 'أغنية حزينة', 'song', 'egyptian', 0, 1, ?, ?, ?)`,
  ).run(user.id, NOW.toISOString(), NOW.toISOString(), NOW.toISOString());
  db.prepare(
    `INSERT INTO ratings (id, user_id, work_id, score, comment, created_at, updated_at)
     VALUES ('r1', ?, 'w1', 2, 'كليشيه زيادة', ?, ?)`,
  ).run(user.id, NOW.toISOString(), NOW.toISOString());
  db.prepare(
    `INSERT INTO preference_counters (user_id, key, count, updated_at)
     VALUES (?, 'complaint:cliche', 3, ?)`,
  ).run(user.id, NOW.toISOString());
  db.prepare(
    `INSERT INTO usage_events (id, user_id, kind, status, cost_usd, input_tokens, output_tokens, created_at)
     VALUES ('e1', ?, 'write', 'ok', 0.05, 100, 50, ?)`,
  ).run(user.id, NOW.toISOString());
  return { db, admin, user };
}

describe("لوحة الأدمن (م12)", () => {
  it("إحصائيات وشكاوى وتقييمات منخفضة", async () => {
    const { db } = await seed();
    const stats = getAdminStats(db, { now, limitsApproved: false });
    expect(stats.users).toMatchObject({ total: 2, admins: 1, disabled: 0 });
    expect(stats.works).toMatchObject({ total: 1, saved: 1, mock: 1 });
    expect(stats.ratings).toMatchObject({ total: 1, average: 2, low: 1 });
    expect(stats.usage24h).toMatchObject({ requests: 1, ok: 1, costUsd: 0.05 });
    expect(stats.complaints[0]).toMatchObject({ tag: "cliche", count: 3 });
    expect(stats.recentLowRatings[0]?.comment).toBe("كليشيه زيادة");
    expect(stats.limitsApproved).toBe(false);
  });

  it("قائمة مستخدمين ببحث وأعداد", async () => {
    const { db } = await seed();
    const { users, total } = listAdminUsers(db, { query: "user@", now });
    expect(total).toBe(1);
    expect(users[0]).toMatchObject({ works: 1, ratings: 1, usage7d: 1 });
  });

  it("تعطيل وترقية مع حماية النفس وآخر أدمن", async () => {
    const { db, admin, user } = await seed();
    expect(() => applyAdminAction(db, admin.id, admin.id, "disable", { now }))
      .toThrowError(AdminError);
    expect(() => applyAdminAction(db, user.id, admin.id, "make_user", { now }))
      .toThrowError(/آخر أدمن/);

    const promoted = applyAdminAction(db, admin.id, user.id, "make_admin", { now });
    expect(promoted.role).toBe("admin");
    const disabled = applyAdminAction(db, admin.id, user.id, "disable", { now });
    expect(disabled.disabledAt).not.toBeNull();
    const enabled = applyAdminAction(db, admin.id, user.id, "enable", { now });
    expect(enabled.disabledAt).toBeNull();
    expect(() => applyAdminAction(db, admin.id, "missing", "disable", { now }))
      .toThrowError(/مش موجود/);
  });

  it("make-admin بالإيميل ورفض تنزيل آخر أدمن", async () => {
    const { db } = await seed();
    expect(makeAdminByEmail(db, "USER@kalam.test", { now })).toBe(true);
    expect(makeAdminByEmail(db, "none@kalam.test", { now })).toBe(false);
    expect(makeAdminByEmail(db, "user@kalam.test", { demote: true, now })).toBe(true);
    expect(() => makeAdminByEmail(db, "admin@kalam.test", { demote: true, now }))
      .toThrowError(/آخر أدمن/);
    expect(parseMakeAdminArgs(["--demote", "a@b.c"])).toEqual({
      email: "a@b.c",
      demote: true,
    });
    expect(() => parseMakeAdminArgs([])).toThrowError(/الاستخدام/);
  });

  it("الروتات للأدمن بس: 401 ضيف و403 مستخدم عادي", async () => {
    const db: KalamDatabase = openDatabase({ path: ":memory:" });
    const context = createApiContext({ db, hashParams: CHEAP, now });
    const register = (email: string) =>
      handleRegister(
        new Request("http://x/api/auth/register", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://x", host: "x" },
          body: JSON.stringify({ email, password: "كلمة-سر-طويلة" }),
        }),
        context,
      );
    const first = await register("boss@kalam.test");
    const cookie = first.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).toContain("kalam_session=");

    const guest = await handleAdminOverview(new Request("http://x/api/admin/overview"), context);
    expect(guest.status).toBe(401);

    const forbidden = await handleAdminUsers(
      new Request("http://x/api/admin/users", { headers: { cookie } }),
      context,
    );
    expect(forbidden.status).toBe(403);

    makeAdminByEmail(db, "boss@kalam.test", { now });
    const overview = await handleAdminOverview(
      new Request("http://x/api/admin/overview", { headers: { cookie } }),
      context,
    );
    expect(overview.status).toBe(200);
    const body = (await overview.json()) as { stats: { users: { admins: number } } };
    expect(body.stats.users.admins).toBe(1);

    const selfDisable = await handleAdminUserAction(
      new Request("http://x/api/admin/users/me", {
        method: "POST",
        headers: { "content-type": "application/json", cookie, origin: "http://x", host: "x" },
        body: JSON.stringify({ action: "disable" }),
      }),
      "me",
      context,
    );
    expect(selfDisable.status).toBe(404);
  });
});
