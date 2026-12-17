import { describe, expect, it } from "vitest";

import {
  adminEmailsFromEnv,
  isAdminEmail,
  parseAdminEmails,
  promoteAdminIfListed,
} from "../src/server/auth/admin-emails";
import { createUser, findUserByEmail } from "../src/server/auth/users";
import { createApiContext, type ApiContext } from "../src/server/api/context";
import { handleLogin, handleRegister } from "../src/server/api/handlers";
import { openDatabase } from "../src/server/db/database";
import { parseLimitsConfig } from "../src/server/limits/config";

const CHEAP_HASH = { N: 1024, r: 8, p: 1 };

function testContext(adminEmails?: string): ApiContext {
  return createApiContext({
    db: openDatabase({ path: ":memory:" }),
    limits: parseLimitsConfig({
      version: 1,
      approved: false,
      windowHours: 24,
      countedStatuses: ["ok"],
      roles: {
        user: { write: 20, line_alternatives: 60, revise: 40, costUsd: 10 },
        admin: { write: 200, line_alternatives: 600, revise: 400, costUsd: 100 },
      },
      global: { costUsd: 100 },
    }),
    hashParams: CHEAP_HASH,
    adminEmails,
    pipelineFactory: async () => {
      throw new Error("مش مستخدمة في الاختبار");
    },
  });
}

function jsonRequest(path: string, body: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("ADMIN_EMAILS parsing", () => {
  it("بيفصل بفواصل ومسافات ويطبّع ويتجاهل الغلط والتكرار", () => {
    const parsed = parseAdminEmails(
      " Boss@Example.com, second@example.com;مش-إيميل\nboss@example.com ",
    );
    expect([...parsed].sort()).toEqual([
      "boss@example.com",
      "second@example.com",
    ]);
    expect(parseAdminEmails(undefined).size).toBe(0);
    expect(parseAdminEmails("").size).toBe(0);
    expect(adminEmailsFromEnv({ ADMIN_EMAILS: "a@example.com" })).toEqual(
      new Set(["a@example.com"]),
    );
    expect(isAdminEmail("BOSS@example.com", parsed)).toBe(true);
    expect(isAdminEmail("other@example.com", parsed)).toBe(false);
    expect(isAdminEmail("مش-إيميل", parsed)).toBe(false);
  });
});

describe("admin bootstrap", () => {
  it("التسجيل بإيميل في القائمة بيبدأ admin، وغيره user", async () => {
    const context = testContext("boss@example.com");
    const boss = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "Boss@Example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    expect(boss.status).toBe(201);
    expect((await boss.json()).user.role).toBe("admin");
    expect(findUserByEmail(context.db, "boss@example.com")?.role).toBe(
      "admin",
    );

    const normal = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "ahmed@example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    expect((await normal.json()).user.role).toBe("user");
  });

  it("حساب موجود بيترقّى عند الدخول لو إيميله اتضاف للقائمة", async () => {
    const context = testContext("boss@example.com");
    // حساب اتعمل قبل ما الإيميل يبقى في القائمة (دور user في القاعدة).
    await createUser(
      context.db,
      { email: "boss@example.com", password: "كلمة-سر-طويلة" },
      { hashParams: CHEAP_HASH },
    );
    expect(findUserByEmail(context.db, "boss@example.com")?.role).toBe("user");

    const login = await handleLogin(
      jsonRequest("/api/auth/login", {
        email: "boss@example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    expect(login.status).toBe(200);
    expect((await login.json()).user.role).toBe("admin");
    expect(findUserByEmail(context.db, "boss@example.com")?.role).toBe(
      "admin",
    );
  });

  it("من غير قائمة محدش بيترقّى، والترقية ما بتتكررش كتابة", async () => {
    const context = testContext("");
    const register = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "boss@example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    expect((await register.json()).user.role).toBe("user");

    const user = findUserByEmail(context.db, "boss@example.com")!;
    const promoted = promoteAdminIfListed(
      context.db,
      user,
      parseAdminEmails("boss@example.com"),
    );
    expect(promoted.role).toBe("admin");
    // أدمن أصلًا: بيرجع زي ما هو.
    expect(
      promoteAdminIfListed(context.db, promoted, parseAdminEmails("")),
    ).toBe(promoted);
  });
});
