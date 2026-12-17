import { randomBytes } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { GeminiProvider } from "../src/server/ai/providers/gemini";
import {
  decryptApiKey,
  deleteUserAiSettings,
  encryptApiKey,
  getUserAiSecret,
  getUserAiSettingsView,
  parseEncryptionKey,
  saveUserAiSettings,
} from "../src/server/ai/user-settings";
import { createApiContext } from "../src/server/api/context";
import {
  handleAiSettings,
  handleDeleteAiSettings,
  handleRegister,
  handleSaveAiSettings,
} from "../src/server/api/handlers";
import { openDatabase, type KalamDatabase } from "../src/server/db/database";
import { parseLimitsConfig } from "../src/server/limits/config";

const ENC_KEY = randomBytes(32);
const FAKE_KEY = "AIzaSyFakeKeyForTestsOnly1234567890";

function dbWithUser(): KalamDatabase {
  const db = openDatabase({ path: ":memory:" });
  db.prepare(
    `INSERT INTO users (id, email, password_hash, role)
     VALUES ('u1', 'a@b.c', 'x', 'user')`,
  ).run();
  return db;
}

describe("byok: تشفير المفتاح", () => {
  it("roundtrip، والمخزّن مش فيه المفتاح، والعبث بيترفض", () => {
    const stored = encryptApiKey(FAKE_KEY, ENC_KEY);
    expect(stored).not.toContain(FAKE_KEY);
    expect(decryptApiKey(stored, ENC_KEY)).toBe(FAKE_KEY);
    const tampered = stored.slice(0, -2) + "aa";
    expect(() => decryptApiKey(tampered, ENC_KEY)).toThrow();
    expect(() => decryptApiKey(stored, randomBytes(32))).toThrow();
  });

  it("مفتاح التشفير base64 أو hex بطول 32 بايت بس", () => {
    expect(parseEncryptionKey(ENC_KEY.toString("base64"))?.length).toBe(32);
    expect(parseEncryptionKey(ENC_KEY.toString("hex"))?.length).toBe(32);
    expect(parseEncryptionKey("قصير")).toBeNull();
    expect(parseEncryptionKey(undefined)).toBeNull();
  });
});

describe("byok: إعدادات المستخدم", () => {
  it("حفظ وعرض من غير تسريب، ومسح", () => {
    const db = dbWithUser();
    const view = saveUserAiSettings(
      db,
      "u1",
      { apiKey: FAKE_KEY },
      ENC_KEY,
    );
    expect(view.configured).toBe(true);
    expect(view.model).toBe("gemini-3.8-flash");
    expect(view.keyHint).toBe(FAKE_KEY.slice(-4));
    expect(JSON.stringify(view)).not.toContain(FAKE_KEY);
    const row = db
      .prepare("SELECT encrypted_key FROM user_ai_settings WHERE user_id='u1'")
      .get() as { encrypted_key: string };
    expect(row.encrypted_key).not.toContain(FAKE_KEY);
    expect(getUserAiSecret(db, "u1", ENC_KEY)?.apiKey).toBe(FAKE_KEY);

    expect(deleteUserAiSettings(db, "u1")).toBe(true);
    expect(getUserAiSettingsView(db, "u1", ENC_KEY).configured).toBe(false);
    expect(getUserAiSecret(db, "u1", ENC_KEY)).toBeNull();
  });

  it("من غير مفتاح تشفير على السيرفر الحفظ بيرفض", () => {
    const db = dbWithUser();
    expect(() =>
      saveUserAiSettings(db, "u1", { apiKey: FAKE_KEY }, null),
    ).toThrow(/مش مجهّز/);
  });

  it("موديل بره القائمة ومفتاح قصير بيترفضوا", () => {
    const db = dbWithUser();
    expect(() =>
      saveUserAiSettings(db, "u1", { apiKey: FAKE_KEY, model: "gpt-4o" }, ENC_KEY),
    ).toThrow(/الموديل/);
    expect(() =>
      saveUserAiSettings(db, "u1", { apiKey: "قصير" }, ENC_KEY),
    ).toThrow(/مفتاح Gemini/);
  });
});

describe("byok: مزوّد Gemini", () => {
  it("بيبعت generateContent بالمفتاح في الهيدر وJSON من غير temperature", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: '{"ok":true}' }] } },
          ],
          usageMetadata: {
            promptTokenCount: 100,
            candidatesTokenCount: 20,
            thoughtsTokenCount: 5,
          },
          modelVersion: "gemini-3.8-flash",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const provider = new GeminiProvider({
      apiKey: FAKE_KEY,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const result = await provider.complete({
      model: "gemini-3.8-flash",
      messages: [
        { role: "system", content: "نظام" },
        { role: "user", content: "اكتب" },
      ],
      temperature: 0.9,
      maxOutputTokens: 500,
      expectJson: true,
    });
    expect(result.text).toBe('{"ok":true}');
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 25 });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain("/models/gemini-3.8-flash:generateContent");
    expect(url).not.toContain(FAKE_KEY);
    expect(
      (init.headers as Record<string, string>)["x-goog-api-key"],
    ).toBe(FAKE_KEY);
    const body = JSON.parse(String(init.body));
    expect(body.systemInstruction.parts[0].text).toBe("نظام");
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.temperature).toBeUndefined();
  });

  it("مفتاح مرفوض = خطأ auth برسالة إعدادات", async () => {
    const provider = new GeminiProvider({
      apiKey: FAKE_KEY,
      fetchFn: (async () =>
        new Response("{}", { status: 400 })) as unknown as typeof fetch,
    });
    await expect(
      provider.complete({
        model: "gemini-3.8-flash",
        messages: [{ role: "user", content: "x" }],
      }),
    ).rejects.toMatchObject({ code: "auth" });
  });
});

describe("byok: خط المستخدم والروتات", () => {
  it("اللي حاطط مفتاح بياخد خط Gemini، وغيره تجريبي", async () => {
    const db = dbWithUser();
    const context = createApiContext({
      db,
      limits: parseLimitsConfig({
        version: 1,
        approved: false,
        windowHours: 24,
        countedStatuses: ["ok"],
        roles: {
          user: { write: 20, line_alternatives: 60, revise: 40, costUsd: 1 },
          admin: { write: 200, line_alternatives: 600, revise: 400, costUsd: 10 },
        },
        global: { costUsd: 25 },
      }),
      byokEncryptionKey: ENC_KEY,
      wiringOptions: { forceMock: true },
    });
    expect((await context.getPipeline("u1")).isMock).toBe(true);
    saveUserAiSettings(db, "u1", { apiKey: FAKE_KEY }, ENC_KEY);
    const pipeline = await context.getPipeline("u1");
    expect(pipeline.isMock).toBe(false);
    expect(pipeline.providerName).toBe("gemini");
    expect(pipeline.describe().steps[0]?.modelId).toBe("gemini-3.8-flash");
  });

  it("روتات الإعدادات: ضيف 401، وحفظ ومسح من غير تسريب المفتاح", async () => {
    const db = openDatabase({ path: ":memory:" });
    const context = createApiContext({
      db,
      byokEncryptionKey: ENC_KEY,
      hashParams: { N: 1024, r: 8, p: 1 },
      wiringOptions: { forceMock: true },
    });
    const anon = await handleAiSettings(
      new Request("http://localhost/api/ai-settings"),
      context,
    );
    expect(anon.status).toBe(401);

    const registered = await handleRegister(
      new Request("http://localhost/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "osama@example.com",
          password: "كلمة-سر-طويلة",
        }),
      }),
      context,
    );
    expect(registered.status).toBe(201);
    const cookie = registered.headers.get("set-cookie")!.split(";")[0]!;

    const saved = await handleSaveAiSettings(
      new Request("http://localhost/api/ai-settings", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ apiKey: FAKE_KEY, model: "gemini-3.8-flash" }),
      }),
      context,
    );
    expect(saved.status).toBe(200);
    const savedText = await saved.text();
    expect(savedText).not.toContain(FAKE_KEY);
    expect(JSON.parse(savedText).settings.configured).toBe(true);

    const deleted = await handleDeleteAiSettings(
      new Request("http://localhost/api/ai-settings", {
        method: "DELETE",
        headers: { cookie },
      }),
      context,
    );
    expect(deleted.status).toBe(200);
    expect((await deleted.json()).settings.configured).toBe(false);
  });
});
