// المزوّد التجريبي: بيشتغل من غير مفتاح ومن غير شبكة.
// كل رد منه عليه علامة "وضع تجريبي" عشان محدش يفتكره كتابة حقيقية.

import {
  AiError,
  type AiErrorCode,
  type AiProvider,
  type CompletionRequest,
  type CompletionResult,
} from "../provider";
import {
  detectMockStep,
  mockCompletion,
} from "../../pipeline/mock-replies";

export const MOCK_LABEL = "وضع تجريبي";
const MOCK_MODEL_ID = "mock-local";
const FAIL_TAG = /\[\[mock-fail:([a-z_]+)\]\]/;

const ERROR_CODES: readonly AiErrorCode[] = [
  "missing_config",
  "auth",
  "rate_limit",
  "timeout",
  "network",
  "bad_response",
  "provider_error",
];

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function lastUserMessage(request: CompletionRequest): string {
  for (let i = request.messages.length - 1; i >= 0; i--) {
    const message = request.messages[i];
    if (message.role === "user") return message.content;
  }
  return "";
}

export class MockProvider implements AiProvider {
  readonly name = "mock";
  readonly isMock = true;

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    if (request.signal?.aborted) {
      throw new AiError("aborted", "الطلب اتقطع من العميل");
    }
    const userText = lastUserMessage(request);
    this.failIfRequested(userText);

    // طلبات خط الكتابة بتاخد رد JSON مطابق لشكل الخطوة، عشان الخط
    // كله يشتغل في الوضع التجريبي. أي طلب تاني بياخد الرد العام تحت.
    if (request.expectJson) {
      const step = detectMockStep(request);
      if (step) return mockCompletion(step, request);
    }

    const text = request.expectJson
      ? JSON.stringify({ mock: true, label: MOCK_LABEL, echo: userText.slice(0, 80) })
      : `[${MOCK_LABEL}] ده رد تجريبي ثابت، مش كتابة حقيقية.`;

    const allInput = request.messages.map((m) => m.content).join("\n");
    return {
      text,
      usage: {
        inputTokens: estimateTokens(allInput),
        outputTokens: estimateTokens(text),
      },
      model: request.model || MOCK_MODEL_ID,
      provider: this.name,
      isMock: true,
    };
  }

  // لو آخر رسالة فيها [[mock-fail:timeout]] مثلًا، بنرمي الخطأ ده عن قصد
  // عشان نختبر حالات الخطأ والإعادة من غير خدمة حقيقية.
  private failIfRequested(userText: string): void {
    const match = FAIL_TAG.exec(userText);
    if (!match) return;
    const code = ERROR_CODES.find((c) => c === match[1]);
    if (code) throw new AiError(code, `خطأ تجريبي مقصود: ${code}`);
  }
}
