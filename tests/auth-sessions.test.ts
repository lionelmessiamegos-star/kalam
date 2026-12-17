import { afterEach, describe, expect, it } from "vitest";

import {
  MAX_SESSIONS_PER_USER,
  SessionError,
  countUserSessions,
  createSession,
  purgeExpiredSessions,
  revokeAllUserSessions,
  revokeSession,
  validateSession,
} from "../src/server/auth/sessions";
import { createUser, setUserDisabled, type User } from "../src/server/auth/users";
import { openDatabase, type KalamDatabase } from "../src/server/db/database";

const HP = { N: 1024, r: 8, p: 1 };
const DAY = 24 * 60 * 60 * 1000;
const opened: KalamDatabase[] = [];

function db(): KalamDatabase {
  const d = openDatabase({ path: ":memory:" });
  opened.push(d);
  return d;
}

async function makeUser(d: KalamDatabase, email = "ahmed@example.com"): Promise<User> {
  return createUser(d, { email, password: "كلمة-سر-طويلة" }, { hashParams: HP });
}

afterEach(() => {
  for (const d of opened.splice(0)) {
    try {
      d.close();
    } catch {
      /* اتقفلت */
    }
  }
});

describe("sessions: الإنشاء والتحقق", () => {
  it("بينشئ توكن 43 حرف وبيتحقق منه، والقاعدة فيها hash بس", async () => {
    const d = db();
    const user = await makeUser(d);
    const s = createSession(d, user.id);
    expect(s.token).toHaveLength(43);
    const valid = validateSession(d, s.token);
    expect(valid?.user.email).toBe("ahmed@example.com");
    expect(valid?.renewed).toBe(false);
    expect(valid?.expiresAt).toBe(s.expiresAt);
    const row = d.prepare("SELECT token_hash FROM sessions").get() as {
      token_hash: string;
    };
    expect(row.token_hash).not.toBe(s.token);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("بيرفض توكن غلط الشكل أو مش موجود من غير تفريق", async () => {
    const d = db();
    await makeUser(d);
    expect(validateSession(d, "x".repeat(43))).toBeNull();
    expect(validateSession(d, "قصير")).toBeNull();
    expect(validateSession(d, null)).toBeNull();
    expect(validateSession(d, 42)).toBeNull();
  });

  it("بيرمي لو المستخدم مش موجود أو موقوف أو المدة غلط", async () => {
    const d = db();
    const user = await makeUser(d);
    expect(() => createSession(d, "missing")).toThrowError(SessionError);
    expect(() => createSession(d, "missing")).toThrowError(
      expect.objectContaining({ code: "user_not_found" }),
    );
    setUserDisabled(d, user.id, true);
    expect(() => createSession(d, user.id)).toThrowError(
      expect.objectContaining({ code: "user_disabled" }),
    );
    setUserDisabled(d, user.id, false);
    expect(() => createSession(d, user.id, { ttlMs: 0 })).toThrowError(
      expect.objectContaining({ code: "invalid_ttl" }),
    );
  });
});

describe("sessions: الانتهاء والتجديد والإيقاف", () => {
  it("الجلسة المنتهية بترجع null وبتتمسح", async () => {
    const d = db();
    const user = await makeUser(d);
    const t0 = new Date("2026-12-17T00:00:00.000Z");
    const s = createSession(d, user.id, { now: () => t0, ttlMs: DAY });
    const after = new Date(t0.getTime() + DAY + 1000);
    expect(validateSession(d, s.token, { now: () => after, ttlMs: DAY })).toBeNull();
    expect(countUserSessions(d, user.id)).toBe(0);
  });

  it("بيجدد لما يفضل أقل من النص، ومش بيجدد قبل كده", async () => {
    const d = db();
    const user = await makeUser(d);
    const t0 = new Date("2026-12-17T00:00:00.000Z");
    const ttl = 30 * DAY;
    const s = createSession(d, user.id, { now: () => t0, ttlMs: ttl });
    const early = new Date(t0.getTime() + 10 * DAY);
    expect(validateSession(d, s.token, { now: () => early, ttlMs: ttl })?.renewed).toBe(false);
    const late = new Date(t0.getTime() + 20 * DAY);
    const renewed = validateSession(d, s.token, { now: () => late, ttlMs: ttl });
    expect(renewed?.renewed).toBe(true);
    expect(renewed?.expiresAt).toBe(new Date(late.getTime() + ttl).toISOString());
  });

  it("إيقاف الحساب بيرفض الجلسة فورًا، والتفعيل بيرجعها", async () => {
    const d = db();
    const user = await makeUser(d);
    const s = createSession(d, user.id);
    setUserDisabled(d, user.id, true);
    expect(validateSession(d, s.token)).toBeNull();
    setUserDisabled(d, user.id, false);
    expect(validateSession(d, s.token)?.user.id).toBe(user.id);
  });
});

describe("sessions: الحد الأقصى والإلغاء والتنضيف", () => {
  it("بيقص الجلسات للحد الأقصى ويمسح الأقدم", async () => {
    const d = db();
    const user = await makeUser(d);
    const tokens: string[] = [];
    for (let i = 0; i < MAX_SESSIONS_PER_USER + 2; i++) {
      tokens.push(createSession(d, user.id).token);
    }
    expect(countUserSessions(d, user.id)).toBe(MAX_SESSIONS_PER_USER);
    expect(validateSession(d, tokens[0])).toBeNull();
    expect(validateSession(d, tokens[tokens.length - 1])?.user.id).toBe(user.id);
  });

  it("الإلغاء الفردي والجماعي وتنضيف المنتهية", async () => {
    const d = db();
    const user = await makeUser(d);
    const a = createSession(d, user.id);
    const b = createSession(d, user.id);
    expect(revokeSession(d, a.token)).toBe(true);
    expect(validateSession(d, a.token)).toBeNull();
    expect(revokeSession(d, a.token)).toBe(false);
    expect(revokeSession(d, "مش-توكن")).toBe(false);
    expect(revokeAllUserSessions(d, user.id)).toBe(1);
    expect(validateSession(d, b.token)).toBeNull();

    const t0 = new Date("2026-12-17T00:00:00.000Z");
    createSession(d, user.id, { now: () => t0, ttlMs: DAY });
    createSession(d, user.id, { now: () => t0, ttlMs: 30 * DAY });
    const purged = purgeExpiredSessions(d, {
      now: () => new Date(t0.getTime() + 2 * DAY),
    });
    expect(purged).toBe(1);
    expect(countUserSessions(d, user.id)).toBe(1);
  });
});
