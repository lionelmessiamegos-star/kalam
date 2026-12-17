import { describe, expect, it } from "vitest";

import { AiError } from "../src/server/ai/provider";
import {
  HttpError,
  SESSION_COOKIE_NAME,
  assertSameOrigin,
  clearSessionCookie,
  clientErrorInfo,
  clientErrorMessage,
  errorResponse,
  jsonResponse,
  methodNotAllowed,
  parseCookies,
  readJsonBody,
  readJsonObject,
  sessionCookie,
  sessionTokenFromRequest,
} from "../src/server/api/http";
import { createSseResponse } from "../src/server/api/sse";
import { PasswordError } from "../src/server/auth/password";
import { SessionError } from "../src/server/auth/sessions";
import { UserError } from "../src/server/auth/users";
import { DatabaseError } from "../src/server/db/database";
import { LimitExceededError } from "../src/server/limits/usage";

function jsonRequest(body: string, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

describe("clientErrorMessage / clientErrorInfo", () => {
  it("الخطأ المجهول رسالة عامة من غير تفاصيل داخلية", () => {
    const error = new Error("secret stack /home/user/key");
    expect(clientErrorMessage(error)).toBe("حصلت مشكلة. جرّب تاني بعد شوية.");
    expect(clientErrorMessage(error)).not.toContain("secret");
    expect(clientErrorInfo(error)).toMatchObject({
      status: 500,
      code: "internal_error",
    });
    expect(clientErrorMessage("نص غريب")).toBe(
      "حصلت مشكلة. جرّب تاني بعد شوية.",
    );
  });

  it("أخطاء المجال بتطلع برسالتها الآمنة وحالتها المناسبة", () => {
    expect(
      clientErrorInfo(new UserError("email_taken", "الإيميل ده مسجّل قبل كده.")),
    ).toMatchObject({ status: 409, code: "email_taken" });
    expect(
      clientErrorInfo(new UserError("invalid_email", "الإيميل مش صالح.")),
    ).toMatchObject({ status: 400, code: "invalid_email" });
    expect(clientErrorInfo(new PasswordError("كلمة السر قصيرة."))).toMatchObject({
      status: 400,
      code: "invalid_password",
      message: "كلمة السر قصيرة.",
    });
    expect(
      clientErrorInfo(new SessionError("user_disabled", "الحساب موقوف.")),
    ).toMatchObject({ status: 403, message: "الحساب ده موقوف." });
    expect(
      clientErrorInfo(new DatabaseError("disk /secret/path full")),
    ).toMatchObject({ status: 500, code: "database_error" });
    expect(clientErrorMessage(new DatabaseError("disk full"))).not.toContain(
      "disk",
    );
  });

  it("أخطاء الـAI بتتترجم لحالات HTTP من غير رسالتها التقنية", () => {
    const rate = new AiError("rate_limit", "provider said 429 with key abc");
    expect(clientErrorInfo(rate)).toMatchObject({
      status: 429,
      code: "ai_rate_limit",
    });
    expect(clientErrorMessage(rate)).not.toContain("abc");
    expect(clientErrorInfo(new AiError("timeout", "slow"))).toMatchObject({
      status: 504,
    });
    expect(clientErrorInfo(new AiError("auth", "bad key"))).toMatchObject({
      status: 500,
      code: "ai_auth",
    });
    expect(clientErrorInfo(new AiError("network", "dns"))).toMatchObject({
      status: 502,
    });
  });

  it("تجاوز الحد 429 مع موعد التجديد وRetry-After", () => {
    const resetsAt = new Date(Date.now() + 90_000).toISOString();
    const error = new LimitExceededError({
      allowed: false,
      reason: "kind_limit",
      kind: "write",
      used: 20,
      limit: 20,
      remaining: 0,
      costUsedUsd: 0,
      costLimitUsd: 1,
      globalCostUsedUsd: 0,
      globalCostLimitUsd: 25,
      resetsAt,
      windowHours: 24,
    });
    const info = clientErrorInfo(error);
    expect(info.status).toBe(429);
    expect(info.code).toBe("limit_exceeded");
    expect(info.details).toMatchObject({ reason: "kind_limit", resetsAt });
    const retryAfter = Number(info.headers?.["Retry-After"]);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(90);
  });

  it("SSE بيستخدم نفس رسالة العميل الآمنة", async () => {
    const response = createSseResponse(
      () => {
        throw new AiError("rate_limit", "internal provider detail");
      },
      { heartbeatMs: 0 },
    );
    const body = await response.text();
    expect(body).toContain("الخدمة مزدحمة دلوقتي");
    expect(body).not.toContain("internal provider detail");
  });
});

describe("json responses", () => {
  it("jsonResponse بيحط نوع المحتوى ومنع التخزين", async () => {
    const response = jsonResponse({ ok: true }, { status: 201 });
    expect(response.status).toBe(201);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("errorResponse شكله موحّد", async () => {
    const response = errorResponse(
      new HttpError(400, "الطلب ناقص.", {
        code: "missing_field",
        details: { field: "email" },
      }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: { code: "missing_field", message: "الطلب ناقص.", field: "email" },
    });
  });

  it("methodNotAllowed بيحط Allow", () => {
    const info = clientErrorInfo(methodNotAllowed(["GET", "POST"]));
    expect(info.status).toBe(405);
    expect(info.headers?.Allow).toBe("GET, POST");
  });
});

describe("readJsonBody", () => {
  it("بيقرا JSON سليم وreadJsonObject بيطلب كائن", async () => {
    await expect(readJsonBody(jsonRequest('{"a":1}'))).resolves.toEqual({ a: 1 });
    await expect(readJsonObject(jsonRequest('{"a":"تمام"}'))).resolves.toEqual({
      a: "تمام",
    });
    await expect(readJsonObject(jsonRequest("[1,2]"))).rejects.toMatchObject({
      status: 400,
      code: "invalid_json",
    });
  });

  it("بيرفض نوع محتوى مش JSON", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    });
    await expect(readJsonBody(request)).rejects.toMatchObject({
      status: 415,
      code: "unsupported_media_type",
    });
  });

  it("بيرفض JSON بايظ وجسم فاضي", async () => {
    await expect(readJsonBody(jsonRequest("{oops"))).rejects.toMatchObject({
      status: 400,
      code: "invalid_json",
    });
    await expect(readJsonBody(jsonRequest(""))).rejects.toMatchObject({
      status: 400,
      code: "invalid_json",
    });
  });

  it("حد الحجم بيتنفذ على البايتات الفعلية مش الهيدر بس", async () => {
    await expect(
      readJsonBody(jsonRequest('{"a":"1234567890"}'), { maxBytes: 8 }),
    ).rejects.toMatchObject({ status: 413, code: "payload_too_large" });
  });
});

describe("session cookie", () => {
  it("كوكي الجلسة HttpOnly وSameSite وSecure عند الطلب", () => {
    const expires = new Date(Date.now() + 60_000);
    const cookie = sessionCookie("tok en", expires, { secure: true });
    expect(cookie).toContain(`${SESSION_COOKIE_NAME}=tok%20en`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Max-Age=");
  });

  it("مسح الكوكي بيصفّر العمر", () => {
    expect(clearSessionCookie({ secure: false })).toContain("Max-Age=0");
  });

  it("قراءة الكوكيز من الطلب", () => {
    expect(parseCookies("a=1; b=hello%20world; a=2; broken")).toEqual({
      a: "1",
      b: "hello world",
    });
    const request = new Request("http://localhost/", {
      headers: { cookie: `other=x; ${SESSION_COOKIE_NAME}=abc123` },
    });
    expect(sessionTokenFromRequest(request)).toBe("abc123");
    expect(sessionTokenFromRequest(new Request("http://localhost/"))).toBeNull();
  });
});

describe("assertSameOrigin", () => {
  it("بيعدّي نفس المصدر وغياب Origin", () => {
    expect(() =>
      assertSameOrigin(
        new Request("http://localhost/api", {
          method: "POST",
          headers: { origin: "http://localhost", host: "localhost" },
        }),
      ),
    ).not.toThrow();
    expect(() =>
      assertSameOrigin(new Request("http://localhost/api", { method: "POST" })),
    ).not.toThrow();
  });

  it("بيرفض مصدر غريب وcross-site", () => {
    expect(() =>
      assertSameOrigin(
        new Request("http://localhost/api", {
          method: "POST",
          headers: { origin: "https://evil.example", host: "localhost" },
        }),
      ),
    ).toThrow(HttpError);
    expect(() =>
      assertSameOrigin(
        new Request("http://localhost/api", {
          method: "POST",
          headers: { "sec-fetch-site": "cross-site" },
        }),
      ),
    ).toThrow(HttpError);
  });
});
