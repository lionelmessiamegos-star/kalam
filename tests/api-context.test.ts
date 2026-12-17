import { describe, expect, it } from "vitest";

import {
  applyAuthHeaders,
  authenticateRequest,
  createApiContext,
  publicUser,
  requireAdmin,
  requireUser,
  type ApiContext,
} from "../src/server/api/context";
import { SESSION_COOKIE_NAME, jsonResponse } from "../src/server/api/http";
import { createSession } from "../src/server/auth/sessions";
import { createUser } from "../src/server/auth/users";
import { openDatabase } from "../src/server/db/database";
import { parseLimitsConfig } from "../src/server/limits/config";
import type { WiredPipeline } from "../src/server/pipeline/wiring";

const CHEAP_HASH = { N: 1024, r: 8, p: 1 };
const LIMITS = parseLimitsConfig({
  version: 1,
  approved: false,
  windowHours: 24,
  countedStatuses: ["ok"],
  roles: {
    user: { write: 20, line_alternatives: 60, revise: 40, costUsd: 1 },
    admin: { write: 200, line_alternatives: 600, revise: 400, costUsd: 10 },
  },
  global: { costUsd: 25 },
});

function testContext(options: Parameters<typeof createApiContext>[0] = {}): ApiContext {
  return createApiContext({
    db: openDatabase({ path: ":memory:" }),
    limits: LIMITS,
    pipelineFactory: async () => ({}) as WiredPipeline,
    ...options,
  });
}

function requestWithToken(token?: string): Request {
  return new Request("http://localhost/api/me", {
    headers: token ? { cookie: `${SESSION_COOKIE_NAME}=${token}` } : {},
  });
}

async function userWithSession(
  context: ApiContext,
  role: "user" | "admin" = "user",
  sessionNow?: Date,
) {
  const user = await createUser(
    context.db,
    { email: `${role}@example.com`, password: "كلمة-سر-طويلة", role },
    { hashParams: CHEAP_HASH },
  );
  const session = createSession(context.db, user.id, {
    now: sessionNow ? () => sessionNow : undefined,
  });
  return { user, token: session.token };
}

describe("createApiContext", () => {
  it("بيستخدم القاعدة والحدود الممررة", () => {
    const context = testContext();
    expect(context.limits).toBe(LIMITS);
    expect(context.now()).toBeInstanceOf(Date);
  });

  it("خط الكتابة بيتبني مرة واحدة ويتخزّن", async () => {
    let calls = 0;
    const context = testContext({
      pipelineFactory: async () => {
        calls += 1;
        return { calls } as unknown as WiredPipeline;
      },
    });
    const [first, second] = await Promise.all([
      context.getPipeline(),
      context.getPipeline(),
    ]);
    expect(first).toBe(second);
    expect(calls).toBe(1);
  });

  it("فشل بناء الخط ما يتخزّنش والطلب الجاي يحاول تاني", async () => {
    let calls = 0;
    const context = testContext({
      pipelineFactory: async () => {
        calls += 1;
        if (calls === 1) throw new Error("محتوى ناقص");
        return {} as WiredPipeline;
      },
    });
    await expect(context.getPipeline()).rejects.toThrow("محتوى ناقص");
    await expect(context.getPipeline()).resolves.toBeDefined();
    expect(calls).toBe(2);
  });
});

describe("authenticateRequest", () => {
  it("من غير كوكي: مفيش مستخدم ومفيش هيدرز", () => {
    const auth = authenticateRequest(requestWithToken(), testContext());
    expect(auth.user).toBeNull();
    expect(auth.headers).toEqual({});
  });

  it("كوكي سارية بترجّع المستخدم", async () => {
    const context = testContext();
    const { user, token } = await userWithSession(context);
    const auth = authenticateRequest(requestWithToken(token), context);
    expect(auth.user?.id).toBe(user.id);
    expect(auth.renewed).toBe(false);
    expect(auth.headers).toEqual({});
  });

  it("توكن بايظ: مفيش مستخدم والكوكي بتتمسح", () => {
    const auth = authenticateRequest(
      requestWithToken("x".repeat(43)),
      testContext(),
    );
    expect(auth.user).toBeNull();
    expect(auth.headers["Set-Cookie"]).toContain("Max-Age=0");
  });

  it("جلسة قربت تخلص بتتجدد والكوكي بتتحدث", async () => {
    const context = testContext();
    const twentyDaysAgo = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
    const { token } = await userWithSession(context, "user", twentyDaysAgo);
    const auth = authenticateRequest(requestWithToken(token), context);
    expect(auth.user).not.toBeNull();
    expect(auth.renewed).toBe(true);
    expect(auth.headers["Set-Cookie"]).toContain(`${SESSION_COOKIE_NAME}=${token}`);
    expect(auth.headers["Set-Cookie"]).toContain("HttpOnly");
  });
});

describe("requireUser / requireAdmin", () => {
  it("requireUser بيرمي 401 من غير جلسة", () => {
    expect(() => requireUser(requestWithToken(), testContext())).toThrow(
      expect.objectContaining({ status: 401, code: "unauthorized" }),
    );
  });

  it("requireUser مع توكن بايظ بيحمل هيدر مسح الكوكي", () => {
    try {
      requireUser(requestWithToken("x".repeat(43)), testContext());
      expect.unreachable();
    } catch (error) {
      const headers = (error as { headers?: Record<string, string> }).headers;
      expect(headers?.["Set-Cookie"]).toContain("Max-Age=0");
    }
  });

  it("requireAdmin بيرفض المستخدم العادي ويقبل الأدمن", async () => {
    const context = testContext();
    const plain = await userWithSession(context, "user");
    expect(() =>
      requireAdmin(requestWithToken(plain.token), context),
    ).toThrow(expect.objectContaining({ status: 403 }));

    const admin = await userWithSession(context, "admin");
    expect(requireAdmin(requestWithToken(admin.token), context).user.role).toBe(
      "admin",
    );
  });
});

describe("publicUser / applyAuthHeaders", () => {
  it("publicUser ما بيطلّعش حقول داخلية", async () => {
    const context = testContext();
    const { user } = await userWithSession(context);
    const view = publicUser(user);
    expect(view).toEqual({
      id: user.id,
      email: user.email,
      displayName: null,
      role: "user",
      createdAt: user.createdAt,
    });
    expect(view).not.toHaveProperty("disabledAt");
  });

  it("applyAuthHeaders بيحط Set-Cookie على الرد", () => {
    const response = applyAuthHeaders(jsonResponse({ ok: true }), {
      user: null,
      expiresAt: null,
      renewed: false,
      headers: { "Set-Cookie": "kalam_session=; Max-Age=0" },
    });
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(response.headers.get("content-type")).toContain("application/json");
  });
});
