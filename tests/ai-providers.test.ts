// اختبارات المزوّدين (mock و openai-compatible) والـregistry.
// الاتصال بالشبكة مزيّف بـfetch وهمي: مفيش نت ولا تكلفة ولا مفاتيح حقيقية.

import { afterEach, describe, expect, it, vi } from "vitest";
import modelsJson from "../content/config/models.json";
import { calculateCost } from "../src/server/ai/cost";
import {
  AiError,
  isAiError,
  type CompletionRequest,
} from "../src/server/ai/provider";
import { MOCK_LABEL, MockProvider } from "../src/server/ai/providers/mock";
import { OpenAiCompatibleProvider } from "../src/server/ai/providers/openai-compatible";
import {
  buildRequest,
  createProvider,
  getProviderName,
  getStep,
} from "../src/server/ai/registry";

const baseRequest: CompletionRequest = {
  model: "test-model",
  messages: [{ role: "user", content: "اكتبلي سطر عن المطر" }],
};

const OPENAI_ENV = {
  AI_PROVIDER: "openai-compatible",
  AI_BASE_URL: "https://api.example.com/v1",
  AI_API_KEY: "sk-test",
};

function env(vars: Record<string, string>): NodeJS.ProcessEnv {
  return vars as unknown as NodeJS.ProcessEnv;
}

async function errorOf(promise: Promise<unknown>): Promise<AiError> {
  try {
    await promise;
  } catch (error) {
    if (isAiError(error)) return error;
    throw error;
  }
  throw new Error("المفروض يرمي AiError بس معملش");
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return isAiError(error) ? error.code : "خطأ مش AiError";
  }
  return "ما رماش خطأ";
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn(handler);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function makeProvider(): OpenAiCompatibleProvider {
  return new OpenAiCompatibleProvider({
    baseUrl: "https://api.example.com/v1/",
    apiKey: "sk-secret-123",
  });
}

const okBody = {
  choices: [{ message: { content: "سطر تجريبي من الخدمة" } }],
  usage: { prompt_tokens: 120, completion_tokens: 45 },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AiError", () => {
  it("رسالة المستخدم مختلفة عن التقنية، وقابلية الإعادة بتتحدد صح", () => {
    const error = new AiError("rate_limit", "HTTP 429: تفاصيل داخلية");
    expect(isAiError(error)).toBe(true);
    expect(isAiError(new Error("عادي"))).toBe(false);
    expect(error.userMessage).not.toBe(error.message);
    expect(error.userMessage).not.toContain("429");
    expect(error.retryable).toBe(true);
    expect(new AiError("auth", "x").retryable).toBe(false);
    expect(new AiError("provider_error", "x").retryable).toBe(false);
    expect(
      new AiError("provider_error", "x", { retryable: true }).retryable,
    ).toBe(true);
  });
});

describe("MockProvider", () => {
  it("الرد النصي عليه علامة وضع تجريبي", async () => {
    const result = await new MockProvider().complete(baseRequest);
    expect(result.isMock).toBe(true);
    expect(result.provider).toBe("mock");
    expect(result.text).toContain(MOCK_LABEL);
  });

  it("رد الـJSON سليم وعليه العلامة", async () => {
    const result = await new MockProvider().complete({
      ...baseRequest,
      expectJson: true,
    });
    const parsed = JSON.parse(result.text);
    expect(parsed.mock).toBe(true);
    expect(parsed.label).toBe(MOCK_LABEL);
  });

  it("عدد التوكنز أرقام موجبة", async () => {
    const result = await new MockProvider().complete(baseRequest);
    expect(result.usage.inputTokens).toBeGreaterThan(0);
    expect(result.usage.outputTokens).toBeGreaterThan(0);
  });

  it("علامة mock-fail:timeout بترمي خطأ مهلة قابل للإعادة", async () => {
    const error = await errorOf(
      new MockProvider().complete({
        ...baseRequest,
        messages: [{ role: "user", content: "جرّب [[mock-fail:timeout]]" }],
      }),
    );
    expect(error.code).toBe("timeout");
    expect(error.retryable).toBe(true);
  });

  it("علامة mock-fail:auth بترمي خطأ مش قابل للإعادة", async () => {
    const error = await errorOf(
      new MockProvider().complete({
        ...baseRequest,
        messages: [{ role: "user", content: "[[mock-fail:auth]]" }],
      }),
    );
    expect(error.code).toBe("auth");
    expect(error.retryable).toBe(false);
  });

  it("علامة بكود مش معروف بتتتجاهل", async () => {
    const result = await new MockProvider().complete({
      ...baseRequest,
      messages: [{ role: "user", content: "[[mock-fail:banana]]" }],
    });
    expect(result.isMock).toBe(true);
  });
});

describe("OpenAiCompatibleProvider: الإعدادات", () => {
  it("عنوان فاضي بيرمي missing_config", () => {
    const code = codeOf(
      () => new OpenAiCompatibleProvider({ baseUrl: "  ", apiKey: "k" }),
    );
    expect(code).toBe("missing_config");
  });

  it("عنوان مش صحيح بيرمي missing_config", () => {
    const code = codeOf(
      () => new OpenAiCompatibleProvider({ baseUrl: "مش-عنوان", apiKey: "k" }),
    );
    expect(code).toBe("missing_config");
  });

  it("مفتاح فاضي مع عنوان بعيد بيرمي missing_config", () => {
    const code = codeOf(
      () =>
        new OpenAiCompatibleProvider({
          baseUrl: "https://api.example.com/v1",
          apiKey: "",
        }),
    );
    expect(code).toBe("missing_config");
  });

  it("مفتاح فاضي مع localhost مسموح", () => {
    const provider = new OpenAiCompatibleProvider({
      baseUrl: "http://localhost:11434/v1",
      apiKey: "",
    });
    expect(provider.isMock).toBe(false);
  });
});

describe("OpenAiCompatibleProvider: الاتصال (fetch مزيّف)", () => {
  it("رد سليم بيرجع النص والتوكنز ومعلّم إنه مش تجريبي", async () => {
    stubFetch(async () => jsonResponse(okBody));
    const result = await makeProvider().complete(baseRequest);
    expect(result.text).toBe("سطر تجريبي من الخدمة");
    expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 45 });
    expect(result.isMock).toBe(false);
    expect(result.provider).toBe("openai-compatible");
    expect(result.model).toBe("test-model");
  });

  it("شكل الطلب: العنوان والمفتاح في الـheader والإعدادات في الـbody", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(okBody));
    await makeProvider().complete({
      ...baseRequest,
      temperature: 0.5,
      maxOutputTokens: 300,
      expectJson: true,
    });
    await makeProvider().complete(baseRequest);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-secret-123");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("test-model");
    expect(body.temperature).toBe(0.5);
    expect(body.max_tokens).toBe(300);
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages).toEqual(baseRequest.messages);

    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(secondBody.response_format).toBeUndefined();
  });

  it("لو الخدمة مرجعتش usage بيتقدّر العدد", async () => {
    stubFetch(async () =>
      jsonResponse({ choices: [{ message: { content: "نص" } }] }),
    );
    const result = await makeProvider().complete(baseRequest);
    expect(result.usage.inputTokens).toBeGreaterThan(0);
    expect(result.usage.outputTokens).toBeGreaterThan(0);
  });

  it("401 بيتحول لـauth ومش قابل للإعادة", async () => {
    stubFetch(async () => jsonResponse({ error: "no" }, 401));
    const error = await errorOf(makeProvider().complete(baseRequest));
    expect(error.code).toBe("auth");
    expect(error.retryable).toBe(false);
  });

  it("429 بيتحول لـrate_limit وقابل للإعادة", async () => {
    stubFetch(async () => jsonResponse({ error: "slow down" }, 429));
    const error = await errorOf(makeProvider().complete(baseRequest));
    expect(error.code).toBe("rate_limit");
    expect(error.retryable).toBe(true);
  });

  it("500 بيتحول لـprovider_error وقابل للإعادة", async () => {
    stubFetch(async () => jsonResponse({ error: "boom" }, 500));
    const error = await errorOf(makeProvider().complete(baseRequest));
    expect(error.code).toBe("provider_error");
    expect(error.retryable).toBe(true);
  });

  it("400 بيتحول لـprovider_error ومش قابل للإعادة", async () => {
    stubFetch(async () => jsonResponse({ error: "bad request" }, 400));
    const error = await errorOf(makeProvider().complete(baseRequest));
    expect(error.code).toBe("provider_error");
    expect(error.retryable).toBe(false);
  });

  it("رد مش JSON بيتحول لـbad_response", async () => {
    stubFetch(async () => new Response("مش json", { status: 200 }));
    const error = await errorOf(makeProvider().complete(baseRequest));
    expect(error.code).toBe("bad_response");
  });

  it("رد من غير نص بيتحول لـbad_response", async () => {
    stubFetch(async () => jsonResponse({ choices: [] }));
    const error = await errorOf(makeProvider().complete(baseRequest));
    expect(error.code).toBe("bad_response");
  });

  it("فشل الشبكة بيتحول لـnetwork وقابل للإعادة", async () => {
    stubFetch(async () => {
      throw new TypeError("fetch failed");
    });
    const error = await errorOf(makeProvider().complete(baseRequest));
    expect(error.code).toBe("network");
    expect(error.retryable).toBe(true);
  });

  it("تعدّي المهلة بيتحول لـtimeout وقابل للإعادة", async () => {
    stubFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const abortError = new Error("aborted");
            abortError.name = "AbortError";
            reject(abortError);
          });
        }),
    );
    const error = await errorOf(
      makeProvider().complete({ ...baseRequest, timeoutMs: 20 }),
    );
    expect(error.code).toBe("timeout");
    expect(error.retryable).toBe(true);
  });

  it("رسالة المستخدم مبتكشفش المفتاح ولا تفاصيل HTTP", async () => {
    stubFetch(async () =>
      jsonResponse({ error: "bad key sk-secret-123" }, 401),
    );
    const error = await errorOf(makeProvider().complete(baseRequest));
    expect(error.userMessage).not.toContain("sk-secret-123");
    expect(error.userMessage).not.toContain("HTTP");
  });
});

describe("registry", () => {
  it("getProviderName: الفاضي معناه mock والباقي بيتنضّف", () => {
    expect(getProviderName(env({}))).toBe("mock");
    expect(getProviderName(env({ AI_PROVIDER: "" }))).toBe("mock");
    expect(getProviderName(env({ AI_PROVIDER: "  Mock " }))).toBe("mock");
    expect(getProviderName(env({ AI_PROVIDER: "openai-compatible" }))).toBe(
      "openai-compatible",
    );
  });

  it("createProvider: mock بيشتغل من غير أي إعداد", () => {
    const provider = createProvider("mock", env({}));
    expect(provider).toBeInstanceOf(MockProvider);
    expect(provider.isMock).toBe(true);
  });

  it("createProvider: اسم مزوّد غلط بيرمي خطأ مش بيرجع mock بصمت", () => {
    expect(codeOf(() => createProvider("opnai", env({})))).toBe(
      "missing_config",
    );
  });

  it("createProvider: openai-compatible من غير عنوان بيرمي missing_config", () => {
    expect(codeOf(() => createProvider("openai-compatible", env({})))).toBe(
      "missing_config",
    );
  });

  it("createProvider: openai-compatible بإعدادات سليمة بيتعمل", () => {
    const provider = createProvider("openai-compatible", env(OPENAI_ENV));
    expect(provider).toBeInstanceOf(OpenAiCompatibleProvider);
    expect(provider.isMock).toBe(false);
  });

  it("getStep مع mock: الموديل والتسعير والإعدادات من models.json", () => {
    const step = getStep("draft", env({}));
    expect(step.providerName).toBe("mock");
    expect(step.modelId).toBe("mock-local");
    expect(step.pricingKey).toBe("mock");
    expect(step.provider.isMock).toBe(true);
    expect(step.temperature).toBe(modelsJson.steps.draft.temperature);
    expect(step.maxOutputTokens).toBe(modelsJson.steps.draft.maxOutputTokens);
    expect(step.expectJson).toBe(true);
  });

  it("getStep مع openai-compatible: المسودات على الأقوى والمحرر على الاقتصادي", () => {
    const draft = getStep("draft", env(OPENAI_ENV));
    const critique = getStep("critique", env(OPENAI_ENV));
    expect(draft.providerName).toBe("openai-compatible");
    expect(draft.provider.isMock).toBe(false);
    expect(draft.modelId).toBe("gpt-4o");
    expect(draft.pricingKey).toBe("gpt-4o");
    expect(critique.modelId).toBe("gpt-4o-mini");
    expect(critique.pricingKey).toBe("gpt-4o-mini");
  });

  it("getStep: خطوة مش معروفة (حتى لو اسم جاهز في JavaScript) بترمي خطأ", () => {
    expect(codeOf(() => getStep("no-such-step", env({})))).toBe(
      "missing_config",
    );
    expect(codeOf(() => getStep("constructor", env({})))).toBe(
      "missing_config",
    );
  });

  it("getStep: مزوّد غلط في AI_PROVIDER بيرمي خطأ", () => {
    expect(codeOf(() => getStep("draft", env({ AI_PROVIDER: "opnai" })))).toBe(
      "missing_config",
    );
  });

  it("كل خطوات models.json بتتحل مع المزوّدين الاتنين", () => {
    const names = Object.keys(modelsJson.steps);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(getStep(name, env({})).providerName).toBe("mock");
      expect(getStep(name, env(OPENAI_ENV)).providerName).toBe(
        "openai-compatible",
      );
    }
  });

  it("buildRequest بيحط إعدادات الخطوة في الطلب", () => {
    const step = getStep("critique", env({}));
    const request = buildRequest(step, baseRequest.messages);
    expect(request.model).toBe(step.modelId);
    expect(request.messages).toEqual(baseRequest.messages);
    expect(request.temperature).toBe(modelsJson.steps.critique.temperature);
    expect(request.maxOutputTokens).toBe(
      modelsJson.steps.critique.maxOutputTokens,
    );
    expect(request.expectJson).toBe(true);
    expect(request.timeoutMs).toBe(modelsJson.runtime.requestTimeoutMs);
  });

  it("من أول الخط لآخره في الوضع التجريبي: رد معلّم وتكلفته صفر", async () => {
    const step = getStep("draft", env({}));
    const result = await step.provider.complete(
      buildRequest(step, baseRequest.messages),
    );
    expect(result.isMock).toBe(true);
    expect(calculateCost(step.pricingKey, result.usage).usd).toBe(0);
  });
});
