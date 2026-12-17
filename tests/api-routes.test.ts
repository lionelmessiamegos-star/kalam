import { describe, expect, it } from "vitest";

import { AiError } from "../src/server/ai/provider";
import {
  createApiContext,
  type ApiContext,
} from "../src/server/api/context";
import {
  handleDeleteWork,
  handleLineAlternatives,
  handleLogin,
  handleLogout,
  handleMe,
  handleOptions,
  handlePreferences,
  handleRateWork,
  handleRegister,
  handleRevise,
  handleSaveVersion,
  handleUpdatePreferences,
  handleWorkDetail,
  handleWorkSaved,
  handleWorksList,
  handleWrite,
} from "../src/server/api/handlers";
import { SESSION_COOKIE_NAME } from "../src/server/api/http";
import { openDatabase } from "../src/server/db/database";
import { parseLimitsConfig } from "../src/server/limits/config";
import { mockReplyText, type MockStep } from "../src/server/pipeline/mock-replies";
import type { PromptSource } from "../src/server/pipeline/prompts";
import type { PipelineDeps } from "../src/server/pipeline/run";
import type { WiredPipeline } from "../src/server/pipeline/wiring";

const CHEAP_HASH = { N: 1024, r: 8, p: 1 };

const source: PromptSource = {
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
  revisionInstruction: () => "خليه أحزن",
};

function fakePipeline(overrides: Partial<PipelineDeps> = {}): WiredPipeline {
  const deps: PipelineDeps = {
    source,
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
    callStep: async (step, messages) => ({
      text: mockReplyText(step as MockStep, {
        model: "mock",
        messages: [
          { role: "system", content: messages.system },
          { role: "user", content: messages.user },
        ],
      }),
      model: "mock",
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.01,
    }),
    estimatedCost: true,
    ...overrides,
  };
  return {
    ...deps,
    policyFor: deps.policyFor as WiredPipeline["policyFor"],
    options: {
      version: 1,
      formats: [{ id: "song", nameAr: "أغنية" }],
      dialects: [{ id: "egyptian", nameAr: "المصرية" }],
      defaultDialect: "egyptian",
      lengths: [{ id: "medium", nameAr: "متوسط" }],
      defaultLength: "medium",
      moods: [{ id: "sad", nameAr: "حزين" }],
      audiences: [{ id: "general", nameAr: "عام" }],
      defaultAudience: "general",
      revisions: [
        { id: "sadder", nameAr: "أحزن", instruction: "تعليمات سرية" },
      ],
    },
    providerName: "mock",
    isMock: true,
    describe: () => {
      throw new Error("مش مستخدمة في الاختبار");
    },
    preview: () => {
      throw new Error("مش مستخدمة في الاختبار");
    },
    previewStep: () => {
      throw new Error("مش مستخدمة في الاختبار");
    },
  };
}

function testContext(
  options: {
    writeLimit?: number;
    pipeline?: WiredPipeline;
  } = {},
): ApiContext {
  return createApiContext({
    db: openDatabase({ path: ":memory:" }),
    limits: parseLimitsConfig({
      version: 1,
      approved: false,
      windowHours: 24,
      countedStatuses: ["ok"],
      roles: {
        user: {
          write: options.writeLimit ?? 20,
          line_alternatives: 60,
          revise: 40,
          costUsd: 10,
        },
        admin: {
          write: 200,
          line_alternatives: 600,
          revise: 400,
          costUsd: 100,
        },
      },
      global: { costUsd: 100 },
    }),
    hashParams: CHEAP_HASH,
    pipelineFactory: async () => options.pipeline ?? fakePipeline(),
  });
}

function jsonRequest(
  path: string,
  body: unknown,
  cookie?: string,
  headers: Record<string, string> = {},
): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function getRequest(path: string, cookie?: string): Request {
  return new Request(`http://localhost${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

function cookieFrom(response: Response): string {
  const header = response.headers.get("set-cookie") ?? "";
  const pair = header.split(";")[0] ?? "";
  expect(pair.startsWith(`${SESSION_COOKIE_NAME}=`)).toBe(true);
  return pair;
}

async function registeredCookie(context: ApiContext): Promise<string> {
  const response = await handleRegister(
    jsonRequest("/api/auth/register", {
      email: "ahmed@example.com",
      password: "كلمة-سر-طويلة",
      displayName: "أحمد",
    }),
    context,
  );
  expect(response.status).toBe(201);
  return cookieFrom(response);
}

function parseSse(text: string): { event: string; data: any }[] {
  return text
    .split("\n\n")
    .filter((block) => block.includes("data:"))
    .map((block) => {
      const event = /^event: (.+)$/m.exec(block)?.[1] ?? "message";
      const data = /^data: (.+)$/m.exec(block)?.[1] ?? "{}";
      return { event, data: JSON.parse(data) };
    });
}

function usageRows(context: ApiContext) {
  return context.db
    .prepare(
      "SELECT kind, status, cost_usd, input_tokens, output_tokens FROM usage_events ORDER BY created_at, rowid",
    )
    .all() as Record<string, unknown>[];
}

describe("auth routes", () => {
  it("تسجيل ثم me ثم خروج ثم me بيرفض", async () => {
    const context = testContext();
    const register = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "Ahmed@Example.com",
        password: "كلمة-سر-طويلة",
        displayName: "أحمد",
      }),
      context,
    );
    expect(register.status).toBe(201);
    expect(register.headers.get("set-cookie")).toContain("HttpOnly");
    const body = await register.json();
    expect(body.user).toMatchObject({
      email: "ahmed@example.com",
      displayName: "أحمد",
      role: "user",
    });
    expect(body.user.passwordHash).toBeUndefined();
    const cookie = cookieFrom(register);

    const me = await handleMe(getRequest("/api/auth/me", cookie), context);
    expect(me.status).toBe(200);
    expect((await me.json()).user.email).toBe("ahmed@example.com");

    const logout = await handleLogout(
      jsonRequest("/api/auth/logout", {}, cookie),
      context,
    );
    expect(logout.status).toBe(200);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");

    const meAfter = await handleMe(
      getRequest("/api/auth/me", cookie),
      context,
    );
    expect(meAfter.status).toBe(401);
  });

  it("تكرار الإيميل 409 ودخول غلط 401 ودخول صح بيفتح جلسة", async () => {
    const context = testContext();
    await registeredCookie(context);

    const duplicate = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "ahmed@example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).error.code).toBe("email_taken");

    const wrong = await handleLogin(
      jsonRequest("/api/auth/login", {
        email: "ahmed@example.com",
        password: "غلط-غلط-غلط",
      }),
      context,
    );
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).error.code).toBe("invalid_credentials");

    const login = await handleLogin(
      jsonRequest("/api/auth/login", {
        email: "ahmed@example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    expect(login.status).toBe(200);
    expect(cookieFrom(login)).toContain(SESSION_COOKIE_NAME);
  });

  it("مدخلات غلط ومصدر غريب بيترفضوا", async () => {
    const context = testContext();
    const short = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "a@example.com",
        password: "قصيرة",
      }),
      context,
    );
    expect(short.status).toBe(400);

    const unknownField = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "a@example.com",
        password: "كلمة-سر-طويلة",
        role: "admin",
      }),
      context,
    );
    expect(unknownField.status).toBe(400);

    const crossSite = await handleLogin(
      jsonRequest(
        "/api/auth/login",
        { email: "a@example.com", password: "كلمة-سر-طويلة" },
        undefined,
        { origin: "https://evil.example", host: "localhost" },
      ),
      context,
    );
    expect(crossSite.status).toBe(403);
  });
});

describe("options route", () => {
  it("محتاج جلسة وبيخفي تعليمات أزرار التعديل", async () => {
    const context = testContext();
    const anonymous = await handleOptions(
      getRequest("/api/options"),
      context,
    );
    expect(anonymous.status).toBe(401);

    const cookie = await registeredCookie(context);
    const response = await handleOptions(
      getRequest("/api/options", cookie),
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.mock).toBe(true);
    expect(body.formats).toEqual([{ id: "song", nameAr: "أغنية" }]);
    expect(body.revisions).toEqual([{ id: "sadder", nameAr: "أحزن" }]);
    expect(JSON.stringify(body)).not.toContain("تعليمات سرية");
  });
});

describe("write route (SSE)", () => {
  it("بيبث الأحداث لحد done بنسختين وبيسجل الاستخدام", async () => {
    const context = testContext();
    const cookie = await registeredCookie(context);
    const response = await handleWrite(
      jsonRequest(
        "/api/write",
        { text: "أغنية عن الغربة", format: "song", mood: "sad" },
        cookie,
      ),
      context,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    const events = parseSse(await response.text());
    expect(events[0]).toMatchObject({
      event: "meta",
      data: { mock: true },
    });
    expect(events.map((e) => e.event)).toContain("started");
    expect(events.map((e) => e.event)).toContain("brief");
    expect(events.map((e) => e.event)).toContain("scored");
    const done = events.at(-1);
    expect(done?.event).toBe("done");
    expect(done?.data.outcome.status).toBe("done");
    expect(done?.data.outcome.versions).toHaveLength(2);
    expect(done?.data.outcome.versions[0].text).toContain("تجريبية");
    // م10: النتيجة اتسجلت في السجل ومعرّفاتها وصلت مع done.
    expect(done?.data.saveFailed).toBe(false);
    expect(done?.data.work.id).toBeTruthy();
    expect(done?.data.work.versions).toHaveLength(2);

    const rows = usageRows(context);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "write",
      status: "ok",
      input_tokens: 40,
      output_tokens: 20,
    });
    expect(Number(rows[0].cost_usd)).toBeCloseTo(0.04);
  });

  it("سؤال التوضيح بيتبث وبيتسجل question مش ok", async () => {
    const context = testContext({
      pipeline: fakePipeline({
        callStep: async () => ({
          text: '{"status":"question","question":"لمن التهنئة؟"}',
          model: "mock",
          inputTokens: 3,
          outputTokens: 2,
          costUsd: 0.001,
        }),
      }),
    });
    const cookie = await registeredCookie(context);
    const response = await handleWrite(
      jsonRequest("/api/write", { text: "تهنئة" }, cookie),
      context,
    );
    const events = parseSse(await response.text());
    expect(events.map((e) => e.event)).toContain("question");
    expect(events.at(-1)?.data.outcome).toMatchObject({
      status: "question",
      question: "لمن التهنئة؟",
    });
    expect(usageRows(context)[0]).toMatchObject({
      kind: "write",
      status: "question",
    });
  });

  it("خطأ الموديل بيتبث برسالة آمنة وبيتسجل error", async () => {
    const context = testContext({
      pipeline: fakePipeline({
        callStep: async () => {
          throw new AiError("auth", "secret internal detail xyz");
        },
      }),
    });
    const cookie = await registeredCookie(context);
    const response = await handleWrite(
      jsonRequest("/api/write", { text: "أغنية" }, cookie),
      context,
    );
    const text = await response.text();
    expect(text).not.toContain("secret internal detail");
    const events = parseSse(text);
    expect(events.at(-1)).toMatchObject({
      event: "error",
      data: { code: "ai_auth" },
    });
    expect(usageRows(context)[0]).toMatchObject({
      kind: "write",
      status: "error",
    });
  });

  it("من غير جلسة 401 وخيار غلط 400 قبل أي بث", async () => {
    const context = testContext();
    const anonymous = await handleWrite(
      jsonRequest("/api/write", { text: "أغنية" }),
      context,
    );
    expect(anonymous.status).toBe(401);

    const cookie = await registeredCookie(context);
    const badOption = await handleWrite(
      jsonRequest("/api/write", { text: "أغنية", format: "movie" }, cookie),
      context,
    );
    expect(badOption.status).toBe(400);
    expect(badOption.headers.get("content-type")).toContain(
      "application/json",
    );
    expect(usageRows(context)).toHaveLength(0);
  });

  it("تجاوز الحد بيرجع 429 JSON قبل البث", async () => {
    const context = testContext({ writeLimit: 1 });
    const cookie = await registeredCookie(context);
    const first = await handleWrite(
      jsonRequest("/api/write", { text: "أغنية" }, cookie),
      context,
    );
    await first.text();

    const second = await handleWrite(
      jsonRequest("/api/write", { text: "أغنية تانية" }, cookie),
      context,
    );
    expect(second.status).toBe(429);
    expect(second.headers.get("content-type")).toContain("application/json");
    const body = await second.json();
    expect(body.error.code).toBe("limit_exceeded");
    expect(body.error.resetsAt).toBeTruthy();
    expect(usageRows(context)).toHaveLength(1);
  });
});

describe("line alternatives and revise routes", () => {
  it("بدائل سطر بترجع 3 وبتتسجل", async () => {
    const context = testContext();
    const cookie = await registeredCookie(context);
    const response = await handleLineAlternatives(
      jsonRequest(
        "/api/line-alternatives",
        {
          format: "song",
          dialect: "egyptian",
          fullText: "سطر أول\nسطر أصلي",
          line: "سطر أصلي",
        },
        cookie,
      ),
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.mock).toBe(true);
    expect(body.alternatives).toHaveLength(3);
    expect(usageRows(context)[0]).toMatchObject({
      kind: "line_alternatives",
      status: "ok",
    });
  });

  it("تعديل بزر جاهز وبطلب حر، وزر غلط بيترفض", async () => {
    const context = testContext();
    const cookie = await registeredCookie(context);

    const preset = await handleRevise(
      jsonRequest(
        "/api/revise",
        {
          format: "song",
          dialect: "egyptian",
          text: "نص أصلي",
          title: "عنوان",
          instruction: { kind: "preset", id: "sadder" },
        },
        cookie,
      ),
      context,
    );
    expect(preset.status).toBe(200);
    expect((await preset.json()).text).toContain("وضع تجريبي");

    const free = await handleRevise(
      jsonRequest(
        "/api/revise",
        {
          format: "song",
          dialect: "egyptian",
          text: "نص أصلي",
          instruction: { kind: "free", text: "خليه أقصر" },
        },
        cookie,
      ),
      context,
    );
    expect(free.status).toBe(200);

    const bad = await handleRevise(
      jsonRequest(
        "/api/revise",
        {
          format: "song",
          dialect: "egyptian",
          text: "نص أصلي",
          instruction: { kind: "preset", id: "unknown" },
        },
        cookie,
      ),
      context,
    );
    expect(bad.status).toBe(400);

    const rows = usageRows(context);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.kind === "revise")).toBe(true);
  });
});

describe("works routes (م10)", () => {
  it("كتابة ثم سجل وتفاصيل وحفظ لقطة وتقييم وحذف", async () => {
    const context = testContext();
    const cookie = await registeredCookie(context);

    const write = await handleWrite(
      jsonRequest("/api/write", { text: "أغنية عن الغربة" }, cookie),
      context,
    );
    const done = parseSse(await write.text()).at(-1);
    const workId = done?.data.work.id as string;
    const versionId = done?.data.work.versions[0].id as string;

    const list = await handleWorksList(getRequest("/api/works", cookie), context);
    expect(list.status).toBe(200);
    const listBody = await list.json();
    expect(listBody.total).toBe(1);
    expect(listBody.works[0]).toMatchObject({ id: workId, versionCount: 2 });

    const detail = await handleWorkDetail(
      getRequest(`/api/works/${workId}`, cookie),
      workId,
      context,
    );
    expect(detail.status).toBe(200);
    expect((await detail.json()).work.versions).toHaveLength(2);

    const saved = await handleSaveVersion(
      jsonRequest(
        `/api/works/${workId}/versions`,
        { title: "عنواني", text: "نص معدّل من عندي", angleTitle: "زاوية" },
        cookie,
      ),
      workId,
      context,
    );
    expect(saved.status).toBe(201);
    const savedBody = await saved.json();
    expect(savedBody.version).toMatchObject({ rank: 3, saved: true });

    const savedList = await handleWorksList(
      getRequest("/api/works?saved=1", cookie),
      context,
    );
    expect((await savedList.json()).total).toBe(1);

    const rated = await handleRateWork(
      jsonRequest(
        `/api/works/${workId}/rate`,
        { versionId, score: 5, comment: "دي بتاعتي" },
        cookie,
      ),
      workId,
      context,
    );
    expect(rated.status).toBe(200);
    expect((await rated.json()).rating).toEqual({
      score: 5,
      comment: "دي بتاعتي",
    });

    const badRate = await handleRateWork(
      jsonRequest(
        `/api/works/${workId}/rate`,
        { versionId, score: 9 },
        cookie,
      ),
      workId,
      context,
    );
    expect(badRate.status).toBe(400);

    const unsaved = await handleWorkSaved(
      jsonRequest(`/api/works/${workId}/save`, { saved: false }, cookie),
      workId,
      context,
    );
    expect((await unsaved.json()).work.saved).toBe(false);

    const deleted = await handleDeleteWork(
      new Request(`http://localhost/api/works/${workId}`, {
        method: "DELETE",
        headers: { cookie },
      }),
      workId,
      context,
    );
    expect(deleted.status).toBe(200);
    const after = await handleWorksList(getRequest("/api/works", cookie), context);
    expect((await after.json()).total).toBe(0);
  });

  it("من غير جلسة 401 وعمل مستخدم تاني 404", async () => {
    const context = testContext();
    const anonymous = await handleWorksList(getRequest("/api/works"), context);
    expect(anonymous.status).toBe(401);

    const cookie = await registeredCookie(context);
    const write = await handleWrite(
      jsonRequest("/api/write", { text: "أغنية" }, cookie),
      context,
    );
    const workId = parseSse(await write.text()).at(-1)?.data.work.id as string;

    const other = await handleRegister(
      jsonRequest("/api/auth/register", {
        email: "other@example.com",
        password: "كلمة-سر-طويلة",
      }),
      context,
    );
    const otherCookie = cookieFrom(other);
    const stolen = await handleWorkDetail(
      getRequest(`/api/works/${workId}`, otherCookie),
      workId,
      context,
    );
    expect(stolen.status).toBe(404);
    const otherList = await handleWorksList(
      getRequest("/api/works", otherCookie),
      context,
    );
    expect((await otherList.json()).total).toBe(0);
  });
});


describe("preferences routes (م11)", () => {
  it("تقييمات وتعديل بيبنوا ملخص وبيتحقن في الكتابة الجاية، والقفل بيوقفه", async () => {
    const seenUsers: string[] = [];
    const base = fakePipeline();
    const pipeline = fakePipeline({
      callStep: async (step, messages, attempt) => {
        seenUsers.push(messages.user);
        return base.callStep(step, messages, attempt);
      },
    });
    const context = testContext({ pipeline });
    const cookie = await registeredCookie(context);

    for (let i = 0; i < 3; i++) {
      const write = await handleWrite(
        jsonRequest("/api/write", { text: `أغنية حزينة ${i}` }, cookie),
        context,
      );
      const done = parseSse(await write.text()).at(-1);
      const workId = done?.data.work.id as string;
      const versionId = done?.data.work.versions[0].id as string;
      const rated = await handleRateWork(
        jsonRequest(
          `/api/works/${workId}/rate`,
          { versionId, score: i === 2 ? 2 : 5, comment: i === 2 ? "كليشيه" : "حلوة" },
          cookie,
        ),
        workId,
        context,
      );
      expect(rated.status).toBe(200);
    }

    const revised = await handleRevise(
      jsonRequest(
        "/api/revise",
        {
          format: "song",
          dialect: "egyptian",
          text: "نص",
          instruction: { kind: "preset", id: "sadder" },
        },
        cookie,
      ),
      context,
    );
    expect(revised.status).toBe(200);

    const preferences = await handlePreferences(
      getRequest("/api/preferences", cookie),
      context,
    );
    expect(preferences.status).toBe(200);
    const profile = (await preferences.json()).profile;
    expect(profile.ratingCount).toBe(3);
    expect(profile.complaints[0]).toMatchObject({ tag: "cliche", count: 1 });
    expect(profile.revisionPresets[0]).toMatchObject({ id: "sadder", count: 1 });
    expect(profile.tasteSummary).toContain("ذوق المستخدم");

    seenUsers.length = 0;
    const nextWrite = await handleWrite(
      jsonRequest("/api/write", { text: "أغنية جديدة" }, cookie),
      context,
    );
    await nextWrite.text();
    expect(seenUsers.some((user) => user.includes("=== ذوق المستخدم ==="))).toBe(true);

    const disabled = await handleUpdatePreferences(
      jsonRequest("/api/preferences", { enabled: false }, cookie),
      context,
    );
    expect((await disabled.json()).profile.tasteSummary).toBeNull();

    seenUsers.length = 0;
    const afterDisable = await handleWrite(
      jsonRequest("/api/write", { text: "أغنية تانية" }, cookie),
      context,
    );
    await afterDisable.text();
    expect(seenUsers.some((user) => user.includes("=== ذوق المستخدم ==="))).toBe(false);

    const anonymous = await handlePreferences(getRequest("/api/preferences"), context);
    expect(anonymous.status).toBe(401);
  });
});
