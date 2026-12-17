import { AiError } from "../ai/provider";
import { PasswordBusyError, PasswordError } from "../auth/password";
import { SessionError } from "../auth/sessions";
import { UserError } from "../auth/users";
import { DatabaseError } from "../db/database";
import { LimitExceededError } from "../limits/usage";
import { WorkError } from "../works/works";

/**
 * أدوات HTTP المشتركة لروتات API (المرحلة 6).
 *
 * الهدف إن كل route handler يتعامل بنفس الشكل:
 * - نجاح JSON من غير تخزين مؤقت.
 * - خطأ JSON فيه code ثابت ورسالة عربي آمنة للعميل.
 * - قراءة جسم JSON بحد حجم فعلي، مش اعتماد على Content-Length بس.
 * - كوكي جلسة HttpOnly، وفحص نفس المصدر للطلبات المعدّلة.
 *
 * التفاصيل الداخلية (رسالة الاستثناء الأصلية) ما بتطلعش للعميل أبدًا؛
 * اللي بيطلع هو userMessage المصممة للمستخدم أو رسالة عامة.
 */

export const SESSION_COOKIE_NAME = "kalam_session";
export const DEFAULT_MAX_JSON_BYTES = 64 * 1024;

const GENERIC_MESSAGE = "حصلت مشكلة. جرّب تاني بعد شوية.";
const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

export interface HttpErrorOptions {
  /** كود ثابت للعميل/الواجهة، مش نص للعرض. */
  code?: string;
  /** تفاصيل آمنة للعرض (لازم تكون مقصودة للعميل). */
  details?: Record<string, unknown>;
  headers?: Record<string, string>;
  cause?: unknown;
}

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly userMessage: string;
  readonly details?: Record<string, unknown>;
  readonly headers?: Record<string, string>;

  constructor(status: number, userMessage: string, options: HttpErrorOptions = {}) {
    super(userMessage, { cause: options.cause });
    this.name = "HttpError";
    this.status = status;
    this.code = options.code ?? defaultCodeForStatus(status);
    this.userMessage = userMessage;
    this.details = options.details;
    this.headers = options.headers;
  }
}

function defaultCodeForStatus(status: number): string {
  switch (status) {
    case 400:
      return "bad_request";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 405:
      return "method_not_allowed";
    case 409:
      return "conflict";
    case 413:
      return "payload_too_large";
    case 415:
      return "unsupported_media_type";
    case 429:
      return "rate_limited";
    default:
      return status >= 500 ? "internal_error" : "request_error";
  }
}

/**
 * الرسالة الوحيدة اللي ينفع تتعرض للعميل عن أي خطأ.
 * SSE وردود JSON بيستخدموها هما الاتنين، فمفيش مسار بيكشف
 * تفاصيل داخلية ومسار تاني لأ.
 */
export function clientErrorMessage(error: unknown): string {
  if (error instanceof HttpError) return error.userMessage;
  if (error instanceof AiError) return error.userMessage;
  if (error instanceof LimitExceededError) return error.userMessage;
  if (error instanceof DatabaseError) return error.userMessage;
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "client_closed"
  ) {
    return "الاتصال اتقطع.";
  }
  if (error instanceof WorkError) return error.userMessage;
  // رسائل دول مكتوبة للمستخدم أصلًا (تحقق من مدخلات).
  if (error instanceof UserError) return error.message;
  if (error instanceof PasswordError) return error.message;
  if (error instanceof PasswordBusyError) return error.message;
  if (error instanceof SessionError) {
    return error.code === "user_disabled"
      ? "الحساب ده موقوف."
      : "جلستك انتهت. سجّل دخولك تاني.";
  }
  return GENERIC_MESSAGE;
}

export interface ClientErrorInfo {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
  headers?: Record<string, string>;
}

/** بيحوّل أي خطأ داخلي لمعلومات رد آمنة (حالة + كود + رسالة). */
export function clientErrorInfo(error: unknown): ClientErrorInfo {
  const message = clientErrorMessage(error);

  if (error instanceof HttpError) {
    return {
      status: error.status,
      code: error.code,
      message,
      details: error.details,
      headers: error.headers,
    };
  }
  if (error instanceof UserError) {
    return {
      status: error.code === "email_taken" ? 409 : 400,
      code: error.code,
      message,
    };
  }
  if (error instanceof PasswordError) {
    return { status: 400, code: "invalid_password", message };
  }
  if (error instanceof PasswordBusyError) {
    return {
      status: 429,
      code: "rate_limited",
      message,
      headers: { "Retry-After": "5" },
    };
  }
  if (error instanceof WorkError) {
    return {
      status: error.code === "not_found" ? 404 : 400,
      code: error.code === "not_found" ? "not_found" : "invalid_input",
      message,
    };
  }
  if (error instanceof SessionError) {
    return {
      status: error.code === "user_disabled" ? 403 : 401,
      code: error.code,
      message,
    };
  }
  if (error instanceof LimitExceededError) {
    const { decision } = error;
    const headers: Record<string, string> = {};
    if (decision.resetsAt) {
      const seconds = Math.max(
        0,
        Math.ceil((Date.parse(decision.resetsAt) - Date.now()) / 1000),
      );
      if (Number.isFinite(seconds)) headers["Retry-After"] = String(seconds);
    }
    return {
      status: 429,
      code: "limit_exceeded",
      message,
      details: {
        reason: decision.reason,
        resetsAt: decision.resetsAt,
        remaining: decision.remaining,
      },
      headers,
    };
  }
  if (error instanceof AiError) {
    const status =
      error.code === "aborted"
        ? 499
        : error.code === "rate_limit"
        ? 429
        : error.code === "timeout"
          ? 504
          : error.code === "missing_config" || error.code === "auth"
            ? 500
            : 502;
    return { status, code: `ai_${error.code}`, message };
  }
  if (error instanceof DatabaseError) {
    return { status: 500, code: "database_error", message };
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "client_closed"
  ) {
    return { status: 499, code: "client_closed", message };
  }
  return { status: 500, code: "internal_error", message };
}

/* ------------------------------------------------------------------ */
/* ردود JSON                                                           */
/* ------------------------------------------------------------------ */

export interface JsonResponseOptions {
  status?: number;
  headers?: Record<string, string>;
}

export function jsonResponse(
  data: unknown,
  options: JsonResponseOptions = {},
): Response {
  return new Response(JSON.stringify(data), {
    status: options.status ?? 200,
    headers: {
      "Content-Type": JSON_CONTENT_TYPE,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      ...options.headers,
    },
  });
}

/** رد خطأ موحّد: { error: { code, message, ...details } }. */
export function errorResponse(error: unknown): Response {
  const info = clientErrorInfo(error);
  return jsonResponse(
    { error: { code: info.code, message: info.message, ...info.details } },
    { status: info.status, headers: info.headers },
  );
}

export function unauthorized(message = "لازم تسجّل دخولك الأول."): HttpError {
  return new HttpError(401, message, { code: "unauthorized" });
}

export function notFound(message = "اللي بتدوّر عليه مش موجود."): HttpError {
  return new HttpError(404, message, { code: "not_found" });
}

export function methodNotAllowed(allowed: readonly string[]): HttpError {
  return new HttpError(405, "الطريقة دي مش مسموحة هنا.", {
    code: "method_not_allowed",
    headers: { Allow: allowed.join(", ") },
  });
}

/* ------------------------------------------------------------------ */
/* قراءة جسم JSON                                                      */
/* ------------------------------------------------------------------ */

export interface ReadJsonOptions {
  /** أقصى حجم للجسم بالبايت. الافتراضي 64KB. */
  maxBytes?: number;
}

function isJsonContentType(value: string | null): boolean {
  if (!value) return false;
  const mediaType = value.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/json" || mediaType.endsWith("+json");
}

/**
 * بيقرا جسم الطلب كـJSON مع حد حجم فعلي أثناء القراءة.
 * بيرمي HttpError: 415 لنوع محتوى غلط، 413 لجسم كبير،
 * 400 لجسم فاضي أو JSON بايظ.
 */
export async function readJsonBody(
  request: Request,
  options: ReadJsonOptions = {},
): Promise<unknown> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_JSON_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new HttpError(500, GENERIC_MESSAGE, { code: "internal_error" });
  }
  if (!isJsonContentType(request.headers.get("content-type"))) {
    throw new HttpError(415, "ابعت البيانات بصيغة JSON.", {
      code: "unsupported_media_type",
    });
  }

  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, "الطلب كبير زيادة عن اللازم.", {
      code: "payload_too_large",
    });
  }

  if (!request.body) {
    throw new HttpError(400, "الطلب فاضي.", { code: "invalid_json" });
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new HttpError(413, "الطلب كبير زيادة عن اللازم.", {
          code: "payload_too_large",
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) {
    throw new HttpError(400, "الطلب فاضي.", { code: "invalid_json" });
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch (error) {
    throw new HttpError(400, "البيانات اللي وصلت مش سليمة.", {
      code: "invalid_json",
      cause: error,
    });
  }
}

/** زي readJsonBody بس بيطلب إن الناتج يكون كائن (مش قائمة/نص/رقم). */
export async function readJsonObject(
  request: Request,
  options: ReadJsonOptions = {},
): Promise<Record<string, unknown>> {
  const body = await readJsonBody(request, options);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "البيانات اللي وصلت مش سليمة.", {
      code: "invalid_json",
    });
  }
  return body as Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* كوكي الجلسة                                                         */
/* ------------------------------------------------------------------ */

export interface SessionCookieOptions {
  /** Secure على HTTPS. الافتراضي في الإنتاج true. */
  secure?: boolean;
  path?: string;
}

function cookieSecure(options: SessionCookieOptions): boolean {
  return options.secure ?? process.env.NODE_ENV === "production";
}

/** قيمة هيدر Set-Cookie لجلسة جديدة/متجددة. التوكن الخام هنا بس. */
export function sessionCookie(
  token: string,
  expiresAt: string | Date,
  options: SessionCookieOptions = {},
): string {
  const expires = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  const maxAge = Math.max(
    0,
    Math.floor((expires.getTime() - Date.now()) / 1000),
  );
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    `Path=${options.path ?? "/"}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    `Expires=${expires.toUTCString()}`,
  ];
  if (cookieSecure(options)) parts.push("Secure");
  return parts.join("; ");
}

/** قيمة هيدر Set-Cookie لمسح الجلسة (تسجيل خروج). */
export function clearSessionCookie(
  options: SessionCookieOptions = {},
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    `Path=${options.path ?? "/"}`,
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ];
  if (cookieSecure(options)) parts.push("Secure");
  return parts.join("; ");
}

/** بيقرا كوكيز الطلب لخريطة اسم ← قيمة (من غير فك ترميز بايظ يكسره). */
export function parseCookies(
  header: string | null,
): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const raw = part.slice(eq + 1).trim();
    if (!name || name in cookies) continue;
    try {
      cookies[name] = decodeURIComponent(raw);
    } catch {
      cookies[name] = raw;
    }
  }
  return cookies;
}

/** توكن الجلسة من كوكي الطلب، أو null لو مش موجود. */
export function sessionTokenFromRequest(request: Request): string | null {
  const token = parseCookies(request.headers.get("cookie"))[
    SESSION_COOKIE_NAME
  ];
  return token ? token : null;
}

/* ------------------------------------------------------------------ */
/* نفس المصدر (CSRF)                                                   */
/* ------------------------------------------------------------------ */

/**
 * بيتحقق إن الطلب المعدّل جاي من نفس مصدر الموقع.
 * SameSite=Lax بيغطي أغلب الحالات، وده خط دفاع تاني:
 * - Sec-Fetch-Site: cross-site بيترفض فورًا.
 * - Origin لو موجود لازم يطابق مصدر الطلب نفسه (URL/Host).
 * - X-Forwarded-Host ما بيتصدّقش افتراضيًا (الاستضافة لسه مش محسومة،
 *   وأي عميل يقدر يزوّره)؛ بيُستخدم بس مع TRUST_PROXY=1 ورا بروكسي موثوق.
 * غياب الاتنين (عميل مش متصفح) بيعدّي، لأن مفيش كوكي بتتبعت تلقائيًا.
 */
export function assertSameOrigin(request: Request): void {
  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") {
    throw new HttpError(403, "الطلب ده مش مسموح.", { code: "forbidden" });
  }

  const origin = request.headers.get("origin");
  if (!origin) return;

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, "الطلب ده مش مسموح.", { code: "forbidden" });
  }
  const trustProxy =
    process.env.TRUST_PROXY?.trim().toLowerCase() === "1" ||
    process.env.TRUST_PROXY?.trim().toLowerCase() === "true";
  const host =
    (trustProxy ? request.headers.get("x-forwarded-host") : null) ??
    request.headers.get("host") ??
    safeUrlHost(request.url);
  // من غير Host ما نقدرش نقارن؛ في الحالة دي بنعتمد على SameSite.
  if (host && originHost !== host) {
    throw new HttpError(403, "الطلب ده مش مسموح.", { code: "forbidden" });
  }
}

function safeUrlHost(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}
