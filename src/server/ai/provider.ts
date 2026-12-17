// الواجهة الموحدة لأي مزوّد AI.
// باقي الكود يتعامل مع الملف ده بس، ومايعرفش أي مزوّد بعينه.
// ملف أنواع وأخطاء فقط: مفيش فيه أي اتصال بالشبكة.

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface CompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  expectJson?: boolean;
  timeoutMs?: number;
  /** قطع من العميل (م13): المزوّد لازم يوقف النداء لما تتفعّل. */
  signal?: AbortSignal;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface CompletionResult {
  text: string;
  usage: TokenUsage;
  model: string;
  provider: string;
  isMock: boolean;
}

export interface AiProvider {
  readonly name: string;
  readonly isMock: boolean;
  complete(request: CompletionRequest): Promise<CompletionResult>;
}

export type AiErrorCode =
  | "missing_config"
  | "auth"
  | "rate_limit"
  | "timeout"
  | "network"
  | "bad_response"
  | "provider_error"
  | "aborted";

// رسائل للمستخدم بالمصري. التفاصيل التقنية بتتسجل في السيرفر بس ومبتتعرضش.
const USER_MESSAGES: Record<AiErrorCode, string> = {
  missing_config: "إعدادات الكتابة ناقصة. راجع مفتاحك من الإعدادات.",
  auth: "مفتاح Gemini مش مقبول. راجعه من الإعدادات وحطه تاني.",
  rate_limit: "الخدمة مزدحمة دلوقتي. جرّب تاني بعد شوية.",
  timeout: "الطلب أخد وقت أطول من اللازم. جرّب تاني.",
  network: "في مشكلة في الاتصال بالخدمة. جرّب تاني.",
  bad_response: "الرد رجع بشكل مش مفهوم. جرّب تاني.",
  provider_error: "الخدمة فيها مشكلة مؤقتة. جرّب تاني.",
  aborted: "الاتصال اتقطع.",
};

const RETRYABLE_BY_DEFAULT: Record<AiErrorCode, boolean> = {
  missing_config: false,
  auth: false,
  rate_limit: true,
  timeout: true,
  network: true,
  bad_response: true,
  provider_error: false,
  aborted: false,
};

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly retryable: boolean;
  readonly userMessage: string;

  constructor(
    code: AiErrorCode,
    message: string,
    options: { retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "AiError";
    this.code = code;
    this.retryable = options.retryable ?? RETRYABLE_BY_DEFAULT[code];
    this.userMessage = USER_MESSAGES[code];
  }
}

export function isAiError(error: unknown): error is AiError {
  return error instanceof AiError;
}
