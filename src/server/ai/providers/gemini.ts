// مزوّد Google Gemini الأصلي (generateContent) لمفاتيح BYOK.
// المفتاح بيتبعت في هيدر x-goog-api-key بس، عمره ما بيتحط في URL
// ولا بيتسجل. جسم رد الخطأ ما بيطلعش في رسائلنا (م13).

import {
  AiError,
  isAiError,
  type AiProvider,
  type CompletionRequest,
  type CompletionResult,
} from "../provider";

export const GEMINI_DEFAULT_MODEL = "gemini-3.8-flash";
export const GEMINI_MODELS = [
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
  { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite" },
] as const;

export interface GeminiConfig {
  apiKey: string;
  /** للاختبارات بس؛ الإنتاج دايمًا عنوان Google الرسمي. */
  baseUrl?: string;
  defaultTimeoutMs?: number;
  fetchFn?: typeof fetch;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: unknown; thought?: unknown }> };
    finishReason?: unknown;
  }>;
  promptFeedback?: { blockReason?: unknown };
  usageMetadata?: {
    promptTokenCount?: unknown;
    candidatesTokenCount?: unknown;
    thoughtsTokenCount?: unknown;
  };
  modelVersion?: unknown;
}

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_TIMEOUT_MS = 60000;

function asCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export class GeminiProvider implements AiProvider {
  readonly name = "gemini";
  readonly isMock = false;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: GeminiConfig) {
    const apiKey = config.apiKey.trim();
    if (!apiKey) throw new AiError("missing_config", "مفتاح Gemini فاضي");
    const baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new AiError("missing_config", "عنوان Gemini مش صحيح");
    }
    const local =
      parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (parsed.protocol !== "https:" && !local) {
      throw new AiError("missing_config", "عنوان Gemini لازم يكون https");
    }
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    if (request.signal?.aborted) {
      throw new AiError("aborted", "الطلب اتقطع من العميل");
    }
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onExternalAbort = () => controller.abort();
    request.signal?.addEventListener("abort", onExternalAbort, { once: true });
    try {
      const response = await this.send(request, controller.signal);
      if (!response.ok) throw await this.errorFromResponse(response);
      return await this.parse(response, request);
    } catch (error) {
      throw this.normalize(error, timeoutMs, timedOut, request.signal);
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  private send(request: CompletionRequest, signal: AbortSignal): Promise<Response> {
    const system = request.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const contents = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));
    if (contents.length === 0) contents.push({ role: "user", parts: [{ text: "" }] });

    const generationConfig: Record<string, unknown> = {};
    // temperature/topP/topK اتلغت في عيلة Gemini 3.5+ وبتتتجاهل؛
    // ما بنبعتهاش أصلًا عشان ما نوهمش نفسنا إنها شغالة.
    if (request.maxOutputTokens !== undefined) {
      generationConfig.maxOutputTokens = request.maxOutputTokens;
    }
    if (request.expectJson) {
      generationConfig.responseMimeType = "application/json";
    }

    const body: Record<string, unknown> = { contents, generationConfig };
    if (system) body.systemInstruction = { parts: [{ text: system }] };

    return this.fetchFn(
      `${this.baseUrl}/models/${encodeURIComponent(request.model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        body: JSON.stringify(body),
        signal,
      },
    );
  }

  private async errorFromResponse(response: Response): Promise<AiError> {
    await response.body?.cancel().catch(() => undefined);
    const detail = `Gemini HTTP ${response.status}`;
    const status = response.status;
    if (status === 400) {
      // غالبًا مفتاح/موديل غلط عند BYOK؛ رسالة auth أوضح للمستخدم.
      return new AiError("auth", detail);
    }
    if (status === 401 || status === 403) return new AiError("auth", detail);
    if (status === 429) return new AiError("rate_limit", detail);
    if (status === 408 || status === 504) return new AiError("timeout", detail);
    if (status >= 500) {
      return new AiError("provider_error", detail, { retryable: true });
    }
    return new AiError("provider_error", detail);
  }

  private async parse(
    response: Response,
    request: CompletionRequest,
  ): Promise<CompletionResult> {
    let data: GeminiResponse | null;
    try {
      data = (await response.json()) as GeminiResponse | null;
    } catch (cause) {
      if (isAbortError(cause)) throw cause;
      throw new AiError("bad_response", "رد Gemini مش JSON سليم", { cause });
    }
    const parts = data?.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .filter((part) => part.thought !== true && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("");
    if (text.trim() === "") {
      const blocked = data?.promptFeedback?.blockReason;
      throw new AiError(
        "bad_response",
        blocked ? "Gemini حجب الرد" : "مفيش نص في رد Gemini",
      );
    }
    const allInput = request.messages.map((m) => m.content).join("\n");
    const inputTokens =
      asCount(data?.usageMetadata?.promptTokenCount) ?? estimateTokens(allInput);
    const candidateTokens = asCount(data?.usageMetadata?.candidatesTokenCount);
    const thoughtTokens = asCount(data?.usageMetadata?.thoughtsTokenCount) ?? 0;
    const outputTokens =
      candidateTokens === null
        ? estimateTokens(text)
        : candidateTokens + thoughtTokens;
    return {
      text,
      usage: { inputTokens, outputTokens },
      model:
        typeof data?.modelVersion === "string" && data.modelVersion
          ? data.modelVersion
          : request.model,
      provider: this.name,
      isMock: false,
    };
  }

  private normalize(
    error: unknown,
    timeoutMs: number,
    timedOut: boolean,
    externalSignal?: AbortSignal,
  ): AiError {
    if (isAiError(error)) return error;
    if (isAbortError(error)) {
      if (externalSignal?.aborted && !timedOut) {
        return new AiError("aborted", "الطلب اتقطع من العميل", { cause: error });
      }
      return new AiError("timeout", `طلب Gemini عدّى المهلة (${timeoutMs}ms)`, {
        cause: error,
      });
    }
    return new AiError("network", "فشل الاتصال بـGemini", { cause: error });
  }
}
