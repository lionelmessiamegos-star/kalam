// المزوّد اللي بيكلّم أي خدمة بتدعم صيغة OpenAI (chat/completions).
// مبيقرأش .env بنفسه: الإعدادات بتجيله من registry.ts.

import {
  AiError,
  isAiError,
  type AiProvider,
  type CompletionRequest,
  type CompletionResult,
} from "../provider";

export interface OpenAiCompatibleConfig {
  baseUrl: string;
  apiKey: string;
  defaultTimeoutMs?: number;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

const DEFAULT_TIMEOUT_MS = 60000;

function isLocalUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function asCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly name = "openai-compatible";
  readonly isMock = false;

  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly defaultTimeoutMs: number;

  constructor(config: OpenAiCompatibleConfig) {
    const baseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    const apiKey = config.apiKey.trim();
    if (!baseUrl) throw new AiError("missing_config", "AI_BASE_URL فاضي");
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(baseUrl);
    } catch {
      throw new AiError("missing_config", "AI_BASE_URL مش عنوان صحيح");
    }
    // المفتاح بيتبعت في هيدر: http بره الجهاز المحلي ممنوع (م13).
    if (parsedUrl.protocol !== "https:" && !isLocalUrl(baseUrl)) {
      throw new AiError(
        "missing_config",
        "AI_BASE_URL لازم يكون https (أو localhost للتطوير)",
      );
    }
    if (!apiKey && !isLocalUrl(baseUrl)) {
      throw new AiError("missing_config", "AI_API_KEY فاضي");
    }
    this.endpoint = `${baseUrl}/chat/completions`;
    this.apiKey = apiKey;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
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
    request.signal?.addEventListener("abort", onExternalAbort, {
      once: true,
    });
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
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
    };
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.maxOutputTokens !== undefined) {
      body.max_tokens = request.maxOutputTokens;
    }
    if (request.expectJson) body.response_format = { type: "json_object" };

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    return fetch(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
  }

  private async errorFromResponse(response: Response): Promise<AiError> {
    // جسم رد الخدمة ما بيتسجلش ولا بيطلع في رسالة الخطأ (م13):
    // ممكن يكون فيه تفاصيل حساب/مفتاح. الحالة بس كفاية للتشخيص.
    await response.body?.cancel().catch(() => undefined);
    const detail = `HTTP ${response.status}`;
    const status = response.status;
    if (status === 401 || status === 403) return new AiError("auth", detail);
    if (status === 429) return new AiError("rate_limit", detail);
    if (status === 408) return new AiError("timeout", detail);
    if (status >= 500) {
      return new AiError("provider_error", detail, { retryable: true });
    }
    return new AiError("provider_error", detail);
  }

  private async parse(
    response: Response,
    request: CompletionRequest,
  ): Promise<CompletionResult> {
    let data: ChatCompletionResponse | null;
    try {
      data = (await response.json()) as ChatCompletionResponse | null;
    } catch (cause) {
      if (isAbortError(cause)) throw cause;
      throw new AiError("bad_response", "الرد مش JSON سليم", { cause });
    }

    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || text.trim() === "") {
      throw new AiError("bad_response", "مفيش نص في رد الخدمة");
    }

    const allInput = request.messages.map((m) => m.content).join("\n");
    const inputTokens =
      asCount(data?.usage?.prompt_tokens) ?? estimateTokens(allInput);
    const outputTokens =
      asCount(data?.usage?.completion_tokens) ?? estimateTokens(text);

    return {
      text,
      usage: { inputTokens, outputTokens },
      model: request.model,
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
        return new AiError("aborted", "الطلب اتقطع من العميل", {
          cause: error,
        });
      }
      return new AiError("timeout", `الطلب عدّى المهلة (${timeoutMs}ms)`, {
        cause: error,
      });
    }
    return new AiError("network", "فشل الاتصال بالخدمة", { cause: error });
  }
}
