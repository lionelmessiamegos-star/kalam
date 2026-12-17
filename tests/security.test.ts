import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { AiError } from "../src/server/ai/provider";
import { OpenAiCompatibleProvider } from "../src/server/ai/providers/openai-compatible";
import { createApiContext } from "../src/server/api/context";
import { handleLogin, handleRegister } from "../src/server/api/handlers";
import { assertSameOrigin, clientErrorInfo } from "../src/server/api/http";
import {
  AuthRateLimiter,
  RateLimiter,
  clientKey,
  trustProxyFromEnv,
} from "../src/server/api/rate-limit";
import {
  DEFAULT_PASSWORD_PARAMS,
  hashPassword,
  needsRehash,
  verifyPassword,
} from "../src/server/auth/password";
import { openDatabase } from "../src/server/db/database";
import { parseLimitsConfig } from "../src/server/limits/config";
import {
  PipelineAbortError,
  runPipeline,
  type PipelineDeps,
} from "../src/server/pipeline/run";

const CHEAP_HASH = { N: 1024, r: 8, p: 1 };

function jsonRequest(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function authContext(authRateLimits = {}) {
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
    authRateLimits,
    pipelineFactory: async () => {
      throw new Error("مش مستخدمة");
    },
  });
}

describe("rate limiter", () => {
  it("نافذة منزلقة: بيحظر عند الحد وبيفضى بعد النافذة", () => {
    const limiter = new RateLimiter();
    expect(limiter.consume("k", 2, 1000, 0).allowed).toBe(true);
    expect(limiter.consume("k", 2, 1000, 100).allowed).toBe(true);
    const blocked = limiter.consume("k", 2, 1000, 200);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(1);
    expect(limiter.consume("k", 2, 1000, 1001).allowed).toBe(true);
    limiter.clear("k");
    expect(limiter.check("k", 2, 1000, 1001).remaining).toBe(2);
  });

  it("X-Forwarded-For بيتم تجاهله افتراضيًا وبيتصدّق مع TRUST_PROXY بس", () => {
    const request = jsonRequest(
      "/api/auth/login",
      {},
      { "x-forwarded-for": "1.2.3.4, 5.6.7.8", "x-real-ip": "9.9.9.9" },
    );
    expect(clientKey(request, false)).toBe("unknown");
    expect(clientKey(request, true)).toBe("1.2.3.4");
    expect(trustProxyFromEnv({})).toBe(false);
    expect(trustProxyFromEnv({ TRUST_PROXY: "0" })).toBe(false);
    expect(trustProxyFromEnv({ TRUST_PROXY: "1" })).toBe(true);

    // تزوير XFF ما بيغيّرش مفتاح الحظر من غير بروكسي موثوق.
    const limiter = new AuthRateLimiter({ loginFailures: 1 });
    const first = jsonRequest(
      "/api/auth/login",
      {},
      { "x-forwarded-for": "1.1.1.1" },
    );
    const spoofed = jsonRequest(
      "/api/auth/login",
      {},
      { "x-forwarded-for": "2.2.2.2" },
    );
    limiter.recordLoginFailure(first, "a@example.com", 0);
    expect(limiter.checkLogin(spoofed, "a@example.com", 1)).not.toBeNull();
  });
});

describe("auth rate limiting (routes)", () => {
  it("فشل دخول متكرر بيتحظر 429 قبل scrypt، والدخول الصح بيصفّر", async () => {
    const context = authContext({ loginFailures: 3 });
    const register = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "ahmed@example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    expect(register.status).toBe(201);

    for (let i = 0; i < 3; i++) {
      const wrong = await handleLogin(
        jsonRequest("/api/auth/login", {
          email: "ahmed@example.com",
          password: "غلط-غلط-غلط",
        }),
        context,
      );
      expect(wrong.status).toBe(401);
    }
    // حتى كلمة السر الصح بتتحظر لحد ما النافذة تفضى.
    const blocked = await handleLogin(
      jsonRequest("/api/auth/login", {
        email: "ahmed@example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    expect((await blocked.json()).error.code).toBe("rate_limited");
    // إيميل تاني مش محظور (الحظر بالإيميل مش عام).
    const other = await handleLogin(
      jsonRequest("/api/auth/login", {
        email: "other@example.com",
        password: "غلط-غلط-غلط",
      }),
      context,
    );
    expect(other.status).toBe(401);
  });

  it("تسجيل متكرر لنفس الإيميل بيتحظر 429", async () => {
    const context = authContext({ registerPerIdentity: 2 });
    for (let i = 0; i < 2; i++) {
      const response = await handleRegister(
        jsonRequest("/api/auth/register", {
          email: "dup@example.com",
          password: "كلمة-سر-طويلة",
        }),
        context,
      );
      expect([201, 409]).toContain(response.status);
    }
    const blocked = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "dup@example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    expect(blocked.status).toBe(429);
  });
});

describe("same origin hardening", () => {
  it("X-Forwarded-Host المزوّر ما بيعدّيش Origin غريب", () => {
    expect(() =>
      assertSameOrigin(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: {
            origin: "https://evil.example",
            host: "localhost",
            "x-forwarded-host": "evil.example",
          },
        }),
      ),
    ).toThrowError(expect.objectContaining({ status: 403 }));
    expect(() =>
      assertSameOrigin(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: { origin: "http://localhost", host: "localhost" },
        }),
      ),
    ).not.toThrow();
  });
});

describe("security headers config", () => {
  it("next.config فيه CSP مقفولة وهيدرز أمان لكل المسارات", () => {
    const config = readFileSync(
      new URL("../next.config.mjs", import.meta.url),
      "utf8",
    );
    for (const needle of [
      "Content-Security-Policy",
      "default-src 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "X-Content-Type-Options",
      "nosniff",
      "X-Frame-Options",
      "Referrer-Policy",
      "Permissions-Policy",
      "Strict-Transport-Security",
      'source: "/:path*"',
    ]) {
      expect(config).toContain(needle);
    }
    // مفيش مصدر خارجي مسموح في CSP.
    expect(config).not.toMatch(/https:\/\//);
  });
});

describe("scrypt audit", () => {
  it("الافتراضي OWASP، والهاش القديم الأضعف بيحتاج إعادة تشفير", async () => {
    expect(DEFAULT_PASSWORD_PARAMS).toEqual({ N: 131072, r: 8, p: 1 });
    const old = await hashPassword("كلمة-سر-طويلة", {
      N: 65536,
      r: 8,
      p: 1,
    });
    expect(needsRehash(old)).toBe(true);
    await expect(verifyPassword("كلمة-سر-طويلة", old)).resolves.toBe(true);
  });

  it("معاملات متلاعب فيها فوق السقف بتترفض من غير استهلاك ذاكرة", async () => {
    const salt = Buffer.alloc(16, 1).toString("base64");
    const hash = Buffer.alloc(64, 2).toString("base64");
    // N=131072 مع p=4 يعني 4 أضعاف الشغل الافتراضي.
    const tampered = `scrypt$131072$8$4$${salt}$${hash}`;
    await expect(verifyPassword("كلمة-سر-طويلة", tampered)).resolves.toBe(
      false,
    );
    expect(needsRehash(tampered)).toBe(true);
  });
});

describe("abort signal", () => {
  const deps = (callStep: PipelineDeps["callStep"]): PipelineDeps => ({
    source: {
      principles: () => "مبادئ",
      stepPrompt: (name) => name,
      formatSections: () => "نوع",
      dialectSections: () => "لهجة",
      optionLists: () => ({
        formats: [{ id: "song", name: "أغنية" }],
        dialects: [{ id: "egyptian", name: "المصرية" }],
        lengths: [{ id: "medium", name: "متوسط" }],
        moods: [{ id: "sad", name: "حزين" }],
        audiences: [{ id: "general", name: "عام" }],
      }),
      revisionInstruction: () => "تعليمات",
    },
    allowed: {
      formats: ["song"],
      dialects: ["egyptian"],
      lengths: ["medium"],
      moods: ["sad"],
      audiences: ["general"],
    },
    policyFor: () => ({
      weights: {
        originality: 3,
        emotion: 3,
        rhythm: 2,
        rhyme: 2,
        dialect: 3,
        fit: 3,
      },
      skipped: [],
    }),
    callStep,
  });

  it("إشارة ملغية قبل البدء: مفيش أي نداء موديل", async () => {
    const callStep = vi.fn(async () => {
      throw new Error("ما كانش لازم يتنادى");
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      runPipeline(deps(callStep), { text: "أغنية" }, { signal: controller.signal }),
    ).rejects.toBeInstanceOf(PipelineAbortError);
    expect(callStep).not.toHaveBeenCalled();
  });

  it("القطع في نص الخط بيوقف الخطوات الجاية ومفيش إعادة محاولة", async () => {
    const controller = new AbortController();
    let calls = 0;
    const callStep = async (
      _step: unknown,
      _messages: unknown,
      _attempt: unknown,
      signal?: AbortSignal,
    ) => {
      calls++;
      expect(signal).toBe(controller.signal);
      controller.abort();
      throw new AiError("aborted", "اتقطع");
    };
    await expect(
      runPipeline(
        deps(callStep as PipelineDeps["callStep"]),
        { text: "أغنية" },
        { signal: controller.signal, maxAttempts: 3 },
      ),
    ).rejects.toBeInstanceOf(PipelineAbortError);
    expect(calls).toBe(1);
    expect(clientErrorInfo(new PipelineAbortError())).toMatchObject({
      status: 499,
      code: "client_closed",
    });
  });

  it("المزوّد بيطلب https بره localhost ومبيسربش جسم رد الخدمة", async () => {
    expect(
      () =>
        new OpenAiCompatibleProvider({
          baseUrl: "http://api.example.com/v1",
          apiKey: "secret",
        }),
    ).toThrowError(expect.objectContaining({ code: "missing_config" }));
    expect(
      () =>
        new OpenAiCompatibleProvider({
          baseUrl: "http://localhost:11434/v1",
          apiKey: "",
        }),
    ).not.toThrow();

    const provider = new OpenAiCompatibleProvider({
      baseUrl: "https://api.example.com/v1",
      apiKey: "secret",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response("account detail xyz", { status: 500 }),
      ),
    );
    try {
      await expect(
        provider.complete({
          model: "m",
          messages: [{ role: "user", content: "hi" }],
        }),
      ).rejects.toMatchObject({ code: "provider_error", message: "HTTP 500" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("قطع العميل بيوصل لfetch بتاع المزوّد", async () => {
    const provider = new OpenAiCompatibleProvider({
      baseUrl: "https://api.example.com/v1",
      apiKey: "secret",
    });
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            });
          }),
      ),
    );
    try {
      const pending = provider.complete({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
        signal: controller.signal,
      });
      controller.abort();
      await expect(pending).rejects.toMatchObject({ code: "aborted" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
