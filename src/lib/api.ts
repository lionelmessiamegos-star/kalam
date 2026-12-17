/*
 * طبقة العميل للـAPI (م8): نداءات JSON وبث SSE للكتابة.
 *
 * الأشكال هنا مرآة لردود src/server/api/handlers.ts، وممنوع استيراد
 * أي حاجة من src/server/ هنا (دي ملفات متصفح).
 * أخطاء السيرفر شكلها { error: { code, message, resetsAt? } }
 * وبتتحول لـApiError برسالة عربي جاهزة للعرض.
 */

export interface PublicUser {
  id: string;
  email: string;
  displayName: string | null;
  role: "user" | "admin";
  createdAt: string;
}

export interface OptionItem {
  id: string;
  nameAr: string;
}

export interface OptionsResponse {
  mock: boolean;
  formats: OptionItem[];
  dialects: OptionItem[];
  defaultDialect: string;
  lengths: OptionItem[];
  defaultLength: string;
  moods: OptionItem[];
  audiences: OptionItem[];
  defaultAudience: string;
  revisions: OptionItem[];
}

export interface WriteBody {
  text: string;
  format?: string;
  dialect?: string;
  mood?: string;
  length?: string;
  audience?: string;
  clarification?: { question: string; answer: string };
}

/** حدث بث واحد من /api/write: meta ثم أحداث الخط ثم done أو error. */
export interface WriteStreamEvent {
  type: string;
  [key: string]: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** موعد تجديد حد الاستخدام (ISO) لو الخطأ 429. */
  readonly resetsAt: string | null;

  constructor(
    status: number,
    code: string,
    message: string,
    resetsAt: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.resetsAt = resetsAt;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isLimitExceeded(): boolean {
    return this.status === 429 || this.code === "limit_exceeded";
  }
}

const NETWORK_MESSAGE = "مش قادر أوصل للسيرفر. اتأكد من النت وجرّب تاني.";
const GENERIC_MESSAGE = "حصلت مشكلة غير متوقعة. جرّب تاني.";

function toApiError(status: number, payload: unknown): ApiError {
  const error =
    payload !== null && typeof payload === "object"
      ? (payload as { error?: unknown }).error
      : null;
  if (error !== null && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const message =
      typeof record.message === "string" && record.message.trim() !== ""
        ? record.message
        : GENERIC_MESSAGE;
    const code = typeof record.code === "string" ? record.code : "error";
    const resetsAt =
      typeof record.resetsAt === "string" ? record.resetsAt : null;
    return new ApiError(status, code, message, resetsAt);
  }
  return new ApiError(status, "error", GENERIC_MESSAGE);
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** نداء JSON واحد. بيرمي ApiError عند أي رد غير ناجح. */
export async function apiJson<T>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers:
        init.body === undefined
          ? undefined
          : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: "same-origin",
      signal: init.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    throw new ApiError(0, "network", NETWORK_MESSAGE);
  }
  const payload = await parseJsonSafe(response);
  if (!response.ok) throw toApiError(response.status, payload);
  return payload as T;
}

export function fetchMe(signal?: AbortSignal): Promise<{ user: PublicUser }> {
  return apiJson("/api/auth/me", { signal });
}

export function login(email: string, password: string): Promise<{ user: PublicUser }> {
  return apiJson("/api/auth/login", { body: { email, password } });
}

export function register(input: {
  email: string;
  password: string;
  displayName?: string;
}): Promise<{ user: PublicUser }> {
  return apiJson("/api/auth/register", { body: input });
}

export function logout(): Promise<{ ok: boolean }> {
  return apiJson("/api/auth/logout", { body: {} });
}

export function fetchOptions(signal?: AbortSignal): Promise<OptionsResponse> {
  return apiJson("/api/options", { signal });
}

/* ------------------------------------------------------------------ */
/* بدائل سطر والتعديل (م9)                                             */
/* ------------------------------------------------------------------ */

export interface CostSummaryView {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
}

export interface LineAlternativesResponse {
  mock: boolean;
  alternatives: string[];
  cost: CostSummaryView;
}

export function fetchLineAlternatives(body: {
  format: string;
  dialect: string;
  mood?: string;
  fullText: string;
  line: string;
}): Promise<LineAlternativesResponse> {
  return apiJson("/api/line-alternatives", { body });
}

export interface ReviseResponse {
  mock: boolean;
  title: string | null;
  text: string;
  note: string | null;
  cost: CostSummaryView;
}

export function fetchRevise(body: {
  format: string;
  dialect: string;
  mood?: string;
  text: string;
  title?: string | null;
  instruction: { kind: "preset"; id: string } | { kind: "free"; text: string };
}): Promise<ReviseResponse> {
  return apiJson("/api/revise", { body });
}

/* ------------------------------------------------------------------ */
/* قارئ SSE                                                            */
/* ------------------------------------------------------------------ */

export interface SseMessage {
  event: string;
  data: string;
}

/**
 * قارئ SSE تدريجي: ادّيه قطع النص زي ما توصل من الشبكة،
 * وهو ينده onMessage لكل حدث كامل. بيتعامل مع تعليقات النبضة
 * (: ping) ونهايات \r\n وأسطر data متعددة.
 */
export function createSseParser(onMessage: (message: SseMessage) => void): {
  feed(chunk: string): void;
  end(): void;
} {
  let buffer = "";
  let eventName = "message";
  let dataLines: string[] = [];

  function dispatch(): void {
    if (dataLines.length > 0) {
      onMessage({ event: eventName, data: dataLines.join("\n") });
    }
    eventName = "message";
    dataLines = [];
  }

  function handleLine(line: string): void {
    if (line === "") {
      dispatch();
      return;
    }
    if (line.startsWith(":")) return; // تعليق/نبضة
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") eventName = value || "message";
    else if (field === "data") dataLines.push(value);
    // id وretry وباقي الحقول ما بنحتاجهاش هنا.
  }

  return {
    feed(chunk: string): void {
      buffer += chunk;
      let index: number;
      while ((index = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        handleLine(line);
      }
    },
    end(): void {
      if (buffer !== "") {
        handleLine(buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer);
        buffer = "";
      }
      dispatch();
    },
  };
}

/**
 * بيبعت طلب كتابة وبيستقبل أحداث البث أول بأول.
 * أخطاء ما قبل البث (جلسة/حد/مدخلات) بترجع ApiError،
 * وخطأ أثناء البث بييجي حدث type=error جوه onEvent.
 */
export async function streamWrite(
  body: WriteBody,
  options: {
    onEvent: (event: WriteStreamEvent) => void;
    signal?: AbortSignal;
  },
): Promise<void> {
  let response: Response;
  try {
    response = await fetch("/api/write", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    throw new ApiError(0, "network", NETWORK_MESSAGE);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok || !contentType.includes("text/event-stream")) {
    throw toApiError(response.status, await parseJsonSafe(response));
  }
  if (!response.body) {
    throw new ApiError(0, "network", NETWORK_MESSAGE);
  }

  const parser = createSseParser((message) => {
    try {
      const parsed = JSON.parse(message.data) as WriteStreamEvent;
      if (parsed !== null && typeof parsed === "object") {
        options.onEvent({ ...parsed, type: parsed.type ?? message.event });
      }
    } catch {
      // حدث مش JSON سليم: نتجاهله بدل ما نوقع الرحلة كلها.
    }
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.feed(decoder.decode(value, { stream: true }));
  }
  parser.feed(decoder.decode());
  parser.end();
}

/* ------------------------------------------------------------------ */
/* الأعمال: سجل وحفظ وتقييم (م10)                                      */
/* ------------------------------------------------------------------ */

export interface WorkRatingView {
  score: number;
  comment: string | null;
}

export interface WorkVersionView {
  id: string;
  rank: number;
  angleTitle: string | null;
  title: string | null;
  text: string;
  note: string | null;
  fromDraftId: number | null;
  source: "generated" | "saved";
  saved: boolean;
  createdAt: string;
  rating: WorkRatingView | null;
}

export interface WorkSummaryView {
  id: string;
  title: string | null;
  requestText: string;
  format: string | null;
  dialect: string | null;
  mood: string | null;
  length: string | null;
  audience: string | null;
  topic: string | null;
  mock: boolean;
  saved: boolean;
  savedAt: string | null;
  versionCount: number;
  savedVersionCount: number;
  bestScore: number | null;
  costUsd: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkDetailView extends WorkSummaryView {
  brief: Record<string, unknown> | null;
  versions: WorkVersionView[];
}

export function fetchWorks(options: {
  savedOnly?: boolean;
  query?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
} = {}): Promise<{ works: WorkSummaryView[]; total: number }> {
  const params = new URLSearchParams();
  if (options.savedOnly) params.set("saved", "1");
  if (options.query?.trim()) params.set("q", options.query.trim());
  if (options.limit) params.set("limit", String(options.limit));
  if (options.offset) params.set("offset", String(options.offset));
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return apiJson(`/api/works${suffix}`, { signal: options.signal });
}

export function fetchWork(id: string): Promise<{ work: WorkDetailView }> {
  return apiJson(`/api/works/${encodeURIComponent(id)}`);
}

export function saveWorkVersion(
  workId: string,
  body: {
    title?: string | null;
    text: string;
    note?: string | null;
    angleTitle?: string | null;
  },
): Promise<{ version: WorkVersionView; created: boolean }> {
  return apiJson(`/api/works/${encodeURIComponent(workId)}/versions`, {
    body,
  });
}

export function setWorkSaved(
  workId: string,
  saved: boolean,
): Promise<{ work: WorkSummaryView }> {
  return apiJson(`/api/works/${encodeURIComponent(workId)}/save`, {
    body: { saved },
  });
}

export function rateWorkVersion(
  workId: string,
  versionId: string,
  score: number,
  comment?: string,
): Promise<{ rating: WorkRatingView }> {
  return apiJson(`/api/works/${encodeURIComponent(workId)}/rate`, {
    body: { versionId, score, comment: comment?.trim() || undefined },
  });
}

export function deleteWork(workId: string): Promise<{ ok: boolean }> {
  return apiJson(`/api/works/${encodeURIComponent(workId)}`, {
    method: "DELETE",
  });
}

/* ------------------------------------------------------------------ */
/* التعلّم وذوق المستخدم (م11)                                         */
/* ------------------------------------------------------------------ */

export interface RankedPreferenceView {
  id: string;
  count: number;
}

export interface LearningProfileView {
  enabled: boolean;
  signalCount: number;
  ratingCount: number;
  averageScore: number | null;
  savedCount: number;
  likedFormats: RankedPreferenceView[];
  likedMoods: RankedPreferenceView[];
  likedLengths: RankedPreferenceView[];
  dislikedFormats: RankedPreferenceView[];
  dislikedMoods: RankedPreferenceView[];
  revisionPresets: RankedPreferenceView[];
  complaints: { tag: string; labelAr: string; count: number }[];
  counters: { key: string; count: number }[];
  tasteSummary: string | null;
  summaryNote: string | null;
}

export function fetchPreferences(
  signal?: AbortSignal,
): Promise<{ profile: LearningProfileView }> {
  return apiJson("/api/preferences", { signal });
}

export function updatePreferences(body: {
  enabled?: boolean;
  reset?: boolean;
}): Promise<{ profile: LearningProfileView }> {
  return apiJson("/api/preferences", { body });
}

/* ------------------------------------------------------------------ */
/* لوحة الأدمن (م12)                                                   */
/* ------------------------------------------------------------------ */

export interface AdminUsageView {
  requests: number; ok: number; errors: number; questions: number;
  costUsd: number; inputTokens: number; outputTokens: number;
}

export interface AdminStatsView {
  users: { total: number; admins: number; disabled: number; new7d: number };
  works: { total: number; saved: number; mock: number };
  ratings: { total: number; average: number | null; low: number };
  usage24h: AdminUsageView;
  usage7d: AdminUsageView;
  byFormat: { format: string; works: number }[];
  complaints: { tag: string; labelAr: string; count: number }[];
  recentLowRatings: {
    score: number; comment: string | null;
    format: string | null; dialect: string | null; createdAt: string;
  }[];
  limitsApproved: boolean;
}

export interface AdminUserView {
  id: string; email: string; displayName: string | null;
  role: "user" | "admin"; disabledAt: string | null; createdAt: string;
  works: number; ratings: number; usage7d: number; cost7dUsd: number;
}

export type AdminAction = "disable" | "enable" | "make_admin" | "make_user";

export function fetchAdminOverview(signal?: AbortSignal): Promise<{ stats: AdminStatsView }> {
  return apiJson("/api/admin/overview", { signal });
}

export function fetchAdminUsers(options: { q?: string; limit?: number; offset?: number } = {}): Promise<{ users: AdminUserView[]; total: number }> {
  const params = new URLSearchParams();
  if (options.q) params.set("q", options.q);
  if (options.limit) params.set("limit", String(options.limit));
  if (options.offset) params.set("offset", String(options.offset));
  const suffix = params.toString() ? `?${params}` : "";
  return apiJson(`/api/admin/users${suffix}`);
}

export function adminUserAction(id: string, action: AdminAction): Promise<{ user: AdminUserView }> {
  return apiJson(`/api/admin/users/${encodeURIComponent(id)}`, { body: { action } });
}

/* ------------------------------------------------------------------ */
/* مفتاح Gemini الخاص بالمستخدم (BYOK)                                 */
/* ------------------------------------------------------------------ */

export interface AiSettingsView {
  configured: boolean;
  provider: string;
  model: string;
  models: { id: string; label: string }[];
  keyHint: string | null;
  updatedAt: string | null;
  encryptionReady: boolean;
}

export function fetchAiSettings(): Promise<{ settings: AiSettingsView }> {
  return apiJson("/api/ai-settings");
}

export function saveAiSettings(input: {
  apiKey: string;
  model: string;
}): Promise<{ settings: AiSettingsView }> {
  return apiJson("/api/ai-settings", { body: input });
}

export function deleteAiSettings(): Promise<{ settings: AiSettingsView }> {
  return apiJson("/api/ai-settings", { method: "DELETE", body: {} });
}
