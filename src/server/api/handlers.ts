import { createSession, revokeSession } from "../auth/sessions";
import { authenticateUser, createUser, type User } from "../auth/users";
import { isAdminEmail, promoteAdminIfListed } from "../auth/admin-emails";
import type { UsageKind, UsageStatus } from "../limits/config";
import { assertWithinLimit, recordUsage } from "../limits/usage";
import {
  runLineAlternatives,
  runPipeline,
  runRevise,
} from "../pipeline/run";
import type {
  CostSummary,
  LineAlternativesRequest,
  PipelineEvent,
  ReviseRequest,
  WriteRequest,
} from "../pipeline/types";
import type { WiredPipeline } from "../pipeline/wiring";
import {
  getLearningProfile,
  getTasteSummary,
  recordFreeRevisionComplaints,
  recordLineAlternativesSignal,
  recordRevisionPreset,
  refreshPreferenceCounters,
  resetLearning,
  setLearningEnabled,
} from "../learning/preferences";
import {
  deleteWork,
  getWork,
  listWorks,
  rateVersion,
  recordCompletedWork,
  saveVersionSnapshot,
  setWorkSaved,
} from "../works/works";
import {
  deleteUserAiSettings,
  getUserAiSettingsView,
  saveUserAiSettings,
} from "../ai/user-settings";
import {
  applyAdminAction,
  getAdminStats,
  listAdminUsers,
  AdminError,
} from "../admin/admin";
import {
  getApiContext,
  publicUser,
  requireAdmin,
  requireUser,
  type ApiContext,
  type RequestAuth,
} from "./context";
import {
  HttpError,
  assertSameOrigin,
  clearSessionCookie,
  clientErrorInfo,
  errorResponse,
  jsonResponse,
  readJsonObject,
  sessionCookie,
  sessionTokenFromRequest,
} from "./http";
import { createSseResponse } from "./sse";

/**
 * معالجات روتات API (المرحلة 6).
 *
 * ملفات src/app/api/** رفيعة وبتنده هنا بس، عشان الاختبارات تقدر
 * تمرر سياق وهمي (قاعدة في الذاكرة + خط كتابة وهمي) من غير Next.
 *
 * القواعد المشتركة:
 * - كل طلب معدّل بيعدّي فحص نفس المصدر (CSRF) الأول.
 * - الكتابة وبدائل السطر والتعديل محتاجين جلسة سارية، وفحص حد
 *   الاستخدام بيحصل قبل أي نداء للموديل، والتسجيل بعده بالحالة
 *   والتكلفة (ok / question / error).
 * - أخطاء ما قبل البث في /api/write بترجع JSON عادي؛ اللي بيحصل
 *   أثناء البث بيتبعت حدث error برسالة آمنة.
 * - حدث error اللي بيطلعه خط الكتابة نفسه ما بيتبعتش زي ما هو،
 *   لأن رسالته داخلية؛ المعالج بيبعت بداله رسالة العميل الآمنة.
 */

const MAX_WRITE_TEXT = 4000;
const MAX_FULL_TEXT = 20000;
const MAX_LINE_TEXT = 2000;
const MAX_TITLE_TEXT = 300;
const MAX_QUESTION_TEXT = 1000;
const MAX_ANSWER_TEXT = 2000;
const MAX_INSTRUCTION_TEXT = 1000;
const MAX_NOTE_TEXT = 1000;
const MAX_COMMENT_TEXT = 1000;
const MAX_SEARCH_TEXT = 200;

type Handler = (
  request: Request,
  context?: ApiContext,
) => Promise<Response>;

type InnerHandler = (
  request: Request,
  context: ApiContext,
) => Promise<Response>;

/** بيلف معالج وبيحوّل أي خطأ لرد JSON موحّد. */
function wrap(fn: InnerHandler): Handler {
  return async (request, context = getApiContext()) => {
    try {
      return await fn(request, context);
    } catch (error) {
      return errorResponse(error);
    }
  };
}

type IdHandler = (
  request: Request,
  id: string,
  context?: ApiContext,
) => Promise<Response>;

/** زي wrap بس لروتات فيها معرّف في المسار (أعمال م10). */
function wrapId(
  fn: (request: Request, context: ApiContext, id: string) => Promise<Response>,
): IdHandler {
  return async (request, id, context = getApiContext()) => {
    try {
      if (!id || id.length > 100) throw badRequest("معرّف العمل مش صالح.");
      return await fn(request, context, id);
    } catch (error) {
      return errorResponse(error);
    }
  };
}

/* ------------------------------------------------------------------ */
/* التحقق من المدخلات                                                  */
/* ------------------------------------------------------------------ */

function badRequest(message: string, code = "invalid_input"): HttpError {
  return new HttpError(400, message, { code });
}

function assertOnlyKeys(
  body: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw badRequest(`حقل غير معروف: ${key}`);
    }
  }
}

function requiredString(
  body: Record<string, unknown>,
  key: string,
  max: number,
  label: string,
): string {
  const value = body[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw badRequest(`${label} مطلوب.`);
  }
  if (value.length > max) {
    throw badRequest(`${label} طويل زيادة عن اللازم.`);
  }
  return value;
}

function optionalString(
  body: Record<string, unknown>,
  key: string,
  max: number,
  label: string,
): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw badRequest(`${label} مش صالح.`);
  }
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > max) {
    throw badRequest(`${label} طويل زيادة عن اللازم.`);
  }
  return trimmed;
}

function optionalId(
  body: Record<string, unknown>,
  key: string,
  allowed: readonly string[],
  label: string,
): string | undefined {
  const value = optionalString(body, key, 64, label);
  if (value === undefined) return undefined;
  if (!allowed.includes(value)) {
    throw badRequest(`${label} غير معروف.`, "invalid_option");
  }
  return value;
}

function requiredId(
  body: Record<string, unknown>,
  key: string,
  allowed: readonly string[],
  label: string,
): string {
  const value = optionalId(body, key, allowed, label);
  if (value === undefined) throw badRequest(`${label} مطلوب.`);
  return value;
}

function optionIds(items: readonly { id: string }[]): string[] {
  return items.map((item) => item.id);
}

/* ------------------------------------------------------------------ */
/* الحسابات                                                            */
/* ------------------------------------------------------------------ */

function sessionResponse(
  context: ApiContext,
  user: User,
  status = 200,
): Response {
  const session = createSession(context.db, user.id, { now: context.now });
  return jsonResponse(
    { user: publicUser(user), expiresAt: session.expiresAt },
    {
      status,
      headers: {
        "Set-Cookie": sessionCookie(session.token, session.expiresAt),
      },
    },
  );
}

function rateLimited(retryAfterSeconds: number): HttpError {
  return new HttpError(
    429,
    "محاولات كتير في وقت قصير. استنى شوية وجرّب تاني.",
    {
      code: "rate_limited",
      details: { retryAfterSeconds },
      headers: { "Retry-After": String(retryAfterSeconds) },
    },
  );
}

export const handleRegister = wrap(async (request, context) => {
  assertSameOrigin(request);
  const body = await readJsonObject(request);
  assertOnlyKeys(body, ["email", "password", "displayName"]);
  const email = requiredString(body, "email", 254, "الإيميل");
  // كلمة السر ما بتتقصّش؛ التحقق من طولها في طبقة auth.
  const password = body.password;
  if (typeof password !== "string" || password === "") {
    throw badRequest("كلمة السر مطلوبة.");
  }
  const displayName = optionalString(body, "displayName", 60, "الاسم");
  // حد المعدل قبل scrypt: التسجيل المتكرر ما يستنزفش CPU.
  const limited = context.authRateLimiter.checkRegister(
    request,
    email,
    context.now().getTime(),
  );
  if (limited) throw rateLimited(limited.retryAfterSeconds);
  const user = await createUser(
    context.db,
    {
      email,
      password,
      displayName: displayName ?? null,
      // Bootstrap الأدمن: إيميل في ADMIN_EMAILS (بيئة السيرفر بس)
      // بيبدأ admin على طول. العميل ما يقدرش يبعت role أصلًا.
      role: isAdminEmail(email, context.adminEmails) ? "admin" : "user",
    },
    { now: context.now, hashParams: context.hashParams },
  );
  return sessionResponse(context, user, 201);
});

export const handleLogin = wrap(async (request, context) => {
  assertSameOrigin(request);
  const body = await readJsonObject(request);
  assertOnlyKeys(body, ["email", "password"]);
  const email = requiredString(body, "email", 254, "الإيميل");
  const password = body.password;
  if (typeof password !== "string" || password === "") {
    throw badRequest("كلمة السر مطلوبة.");
  }
  // حد المعدل قبل scrypt: فشل متكرر لنفس الإيميل بيتحظر مؤقتًا،
  // وسقف محاولات للعميل بيحمي CPU. الرد 429 ما بيقولش الإيميل موجود ولا لأ.
  const limited = context.authRateLimiter.checkLogin(
    request,
    email,
    context.now().getTime(),
  );
  if (limited) throw rateLimited(limited.retryAfterSeconds);
  const authenticated = await authenticateUser(context.db, email, password, {
    now: context.now,
    hashParams: context.hashParams,
  });
  // حساب موجود قبل ما إيميله يتحط في ADMIN_EMAILS بيترقّى عند الدخول.
  const user = authenticated
    ? promoteAdminIfListed(context.db, authenticated, context.adminEmails, {
        now: context.now,
      })
    : null;
  if (!user) {
    context.authRateLimiter.recordLoginFailure(
      request,
      email,
      context.now().getTime(),
    );
    // من غير تفريق بين إيميل غلط وكلمة سر غلط وحساب موقوف.
    throw new HttpError(401, "الإيميل أو كلمة السر غلط.", {
      code: "invalid_credentials",
    });
  }
  context.authRateLimiter.recordLoginSuccess(request, email);
  return sessionResponse(context, user);
});

export const handleLogout = wrap(async (request, context) => {
  assertSameOrigin(request);
  const token = sessionTokenFromRequest(request);
  if (token) revokeSession(context.db, token);
  return jsonResponse(
    { ok: true },
    { headers: { "Set-Cookie": clearSessionCookie() } },
  );
});

export const handleMe = wrap(async (request, context) => {
  const auth = requireUser(request, context);
  return jsonResponse(
    { user: publicUser(auth.user), expiresAt: auth.expiresAt },
    { headers: auth.headers },
  );
});

/* ------------------------------------------------------------------ */
/* الخيارات                                                            */
/* ------------------------------------------------------------------ */

export const handleOptions = wrap(async (request, context) => {
  const auth = requireUser(request, context);
  const pipeline = await context.getPipeline(auth.user.id);
  const options = pipeline.options;
  return jsonResponse(
    {
      mock: pipeline.isMock,
      formats: options.formats,
      dialects: options.dialects,
      defaultDialect: options.defaultDialect,
      lengths: options.lengths,
      defaultLength: options.defaultLength,
      moods: options.moods,
      audiences: options.audiences,
      defaultAudience: options.defaultAudience,
      // تعليمات أزرار التعديل داخلية؛ العميل بيبعت المعرّف بس.
      revisions: options.revisions.map((item) => ({
        id: item.id,
        nameAr: item.nameAr,
      })),
    },
    { headers: auth.headers },
  );
});

/* ------------------------------------------------------------------ */
/* تسجيل الاستخدام                                                     */
/* ------------------------------------------------------------------ */

interface UsageTally {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

function tallyFromCost(cost: CostSummary): UsageTally {
  return {
    costUsd: cost.costUsd,
    inputTokens: cost.inputTokens,
    outputTokens: cost.outputTokens,
  };
}

function record(
  context: ApiContext,
  auth: RequestAuth & { user: User },
  kind: UsageKind,
  status: UsageStatus,
  tally: UsageTally,
  estimated: boolean,
  workId?: string,
): void {
  recordUsage(
    context.db,
    {
      userId: auth.user.id,
      workId,
      kind,
      mode: "full",
      status,
      costUsd: tally.costUsd,
      inputTokens: tally.inputTokens,
      outputTokens: tally.outputTokens,
      estimated,
    },
    { now: context.now },
  );
}

function assertLimit(
  context: ApiContext,
  auth: RequestAuth & { user: User },
  kind: UsageKind,
): void {
  assertWithinLimit(
    context.db,
    context.limits,
    { userId: auth.user.id, role: auth.user.role, kind },
    { now: context.now },
  );
}


/* ------------------------------------------------------------------ */
/* الكتابة (SSE)                                                       */
/* ------------------------------------------------------------------ */

function parseWriteRequest(
  body: Record<string, unknown>,
  pipeline: WiredPipeline,
): WriteRequest {
  assertOnlyKeys(body, [
    "text",
    "format",
    "dialect",
    "mood",
    "length",
    "audience",
    "clarification",
  ]);
  const options = pipeline.options;
  const request: WriteRequest = {
    text: requiredString(body, "text", MAX_WRITE_TEXT, "طلب الكتابة").trim(),
    format: optionalId(body, "format", optionIds(options.formats), "النوع"),
    dialect: optionalId(body, "dialect", optionIds(options.dialects), "اللهجة"),
    mood: optionalId(body, "mood", optionIds(options.moods), "المزاج"),
    length: optionalId(body, "length", optionIds(options.lengths), "الطول"),
    audience: optionalId(
      body,
      "audience",
      optionIds(options.audiences),
      "الجمهور",
    ),
  };

  const clarification = body.clarification;
  if (clarification !== undefined && clarification !== null) {
    if (
      typeof clarification !== "object" ||
      Array.isArray(clarification)
    ) {
      throw badRequest("التوضيح مش صالح.");
    }
    const record = clarification as Record<string, unknown>;
    assertOnlyKeys(record, ["question", "answer"]);
    request.clarification = {
      question: requiredString(
        record,
        "question",
        MAX_QUESTION_TEXT,
        "سؤال التوضيح",
      ).trim(),
      answer: requiredString(
        record,
        "answer",
        MAX_ANSWER_TEXT,
        "رد التوضيح",
      ).trim(),
    };
  }
  return request;
}

export const handleWrite = wrap(async (request, context) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  const body = await readJsonObject(request);
  const pipeline = await context.getPipeline(auth.user.id);
  const writeRequest = parseWriteRequest(body, pipeline);
  // فحص الحد قبل فتح البث: الرفض يرجع JSON 429 واضح.
  assertLimit(context, auth, "write");
  const tasteSummary = getTasteSummary(context.db, auth.user.id, {
    now: context.now,
  });

  return createSseResponse(
    async (sink, signal) => {
      sink.send({
        event: "meta",
        data: { type: "meta", mock: pipeline.isMock },
      });
      const tally: UsageTally = {
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
      };
      const onEvent = (event: PipelineEvent) => {
        if (event.type === "step_done") {
          tally.costUsd += event.log.costUsd;
          tally.inputTokens += event.log.inputTokens;
          tally.outputTokens += event.log.outputTokens;
        }
        // done بيتبعت بعد تسجيل الاستخدام، وerror رسالته داخلية
        // فبيتبعت بداله حدث آمن من catch اللي تحت.
        if (event.type === "done" || event.type === "error") return;
        sink.sendPipelineEvent(event);
      };
      try {
        const outcome = await runPipeline(pipeline, writeRequest, {
          onEvent,
          tasteSummary,
          signal,
        });
        // النتيجة الكاملة بتتسجل في السجل تلقائيًا (م10). لو التسجيل
        // فشل ما بنضيّعش نتيجة اتدفع تمنها: بنبعتها مع تنبيه إنها
        // ما اتحفظتش، والواجهة بتعرضه.
        let work: { id: string; versions: { id: string; rank: number }[] } | null =
          null;
        let saveFailed = false;
        if (outcome.status === "done") {
          try {
            const recorded = recordCompletedWork(
              context.db,
              auth.user.id,
              writeRequest,
              outcome,
              pipeline.isMock,
              { now: context.now },
            );
            work = { id: recorded.workId, versions: recorded.versions };
          } catch (error) {
            saveFailed = true;
            console.error("[works] تسجيل العمل في السجل فشل:", error);
          }
        }
        record(
          context,
          auth,
          "write",
          outcome.status === "question" ? "question" : "ok",
          tallyFromCost(outcome.cost),
          outcome.cost.estimated,
          work?.id,
        );
        sink.send({
          event: "done",
          data: { type: "done", outcome, work, saveFailed },
        });
      } catch (error) {
        record(
          context,
          auth,
          "write",
          "error",
          tally,
          pipeline.estimatedCost ?? true,
        );
        throw error;
      }
    },
    {
      signal: request.signal,
      headers: auth.headers,
      onError: (error) => {
        const info = clientErrorInfo(error);
        return {
          type: "error",
          code: info.code,
          message: info.message,
          status: info.status,
          step: null,
        };
      },
    },
  );
});

/* ------------------------------------------------------------------ */
/* بدائل سطر والتعديل (JSON)                                           */
/* ------------------------------------------------------------------ */

export const handleLineAlternatives = wrap(async (request, context) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  const body = await readJsonObject(request);
  assertOnlyKeys(body, ["format", "dialect", "mood", "fullText", "line"]);
  const pipeline = await context.getPipeline(auth.user.id);
  const options = pipeline.options;
  const lineRequest: LineAlternativesRequest = {
    format: requiredId(body, "format", optionIds(options.formats), "النوع"),
    dialect: requiredId(body, "dialect", optionIds(options.dialects), "اللهجة"),
    mood: optionalId(body, "mood", optionIds(options.moods), "المزاج"),
    fullText: requiredString(body, "fullText", MAX_FULL_TEXT, "النص الكامل"),
    line: requiredString(body, "line", MAX_LINE_TEXT, "السطر"),
  };
  assertLimit(context, auth, "line_alternatives");
  const tasteSummary = getTasteSummary(context.db, auth.user.id, {
    now: context.now,
  });

  const tally: UsageTally = { costUsd: 0, inputTokens: 0, outputTokens: 0 };
  try {
    const result = await runLineAlternatives(pipeline, lineRequest, {
      tasteSummary,
      signal: request.signal,
      onEvent: (event) => {
        if (event.type === "step_done") {
          tally.costUsd += event.log.costUsd;
          tally.inputTokens += event.log.inputTokens;
          tally.outputTokens += event.log.outputTokens;
        }
      },
    });
    recordLineAlternativesSignal(context.db, auth.user.id, {
      now: context.now,
    });
    record(
      context,
      auth,
      "line_alternatives",
      "ok",
      tallyFromCost(result.cost),
      result.cost.estimated,
    );
    return jsonResponse(
      {
        mock: pipeline.isMock,
        alternatives: result.alternatives,
        cost: result.cost,
      },
      { headers: auth.headers },
    );
  } catch (error) {
    record(
      context,
      auth,
      "line_alternatives",
      "error",
      tally,
      pipeline.estimatedCost ?? true,
    );
    throw error;
  }
});

function parseReviseRequest(
  body: Record<string, unknown>,
  pipeline: WiredPipeline,
): ReviseRequest {
  assertOnlyKeys(body, ["format", "dialect", "mood", "text", "title", "instruction"]);
  const options = pipeline.options;
  const instruction = body.instruction;
  if (
    typeof instruction !== "object" ||
    instruction === null ||
    Array.isArray(instruction)
  ) {
    throw badRequest("طلب التعديل مطلوب.");
  }
  const record = instruction as Record<string, unknown>;
  let parsedInstruction: ReviseRequest["instruction"];
  if (record.kind === "preset") {
    assertOnlyKeys(record, ["kind", "id"]);
    parsedInstruction = {
      kind: "preset",
      id: requiredId(
        record,
        "id",
        optionIds(options.revisions),
        "زر التعديل",
      ),
    };
  } else if (record.kind === "free") {
    assertOnlyKeys(record, ["kind", "text"]);
    parsedInstruction = {
      kind: "free",
      text: requiredString(
        record,
        "text",
        MAX_INSTRUCTION_TEXT,
        "طلب التعديل",
      ).trim(),
    };
  } else {
    throw badRequest("طلب التعديل مش صالح.");
  }

  const title = body.title;
  if (title !== undefined && title !== null && typeof title !== "string") {
    throw badRequest("العنوان مش صالح.");
  }
  if (typeof title === "string" && title.length > MAX_TITLE_TEXT) {
    throw badRequest("العنوان طويل زيادة عن اللازم.");
  }

  return {
    format: requiredId(body, "format", optionIds(options.formats), "النوع"),
    dialect: requiredId(body, "dialect", optionIds(options.dialects), "اللهجة"),
    mood: optionalId(body, "mood", optionIds(options.moods), "المزاج"),
    text: requiredString(body, "text", MAX_FULL_TEXT, "النص"),
    title: typeof title === "string" && title.trim() !== "" ? title : null,
    instruction: parsedInstruction,
  };
}

export const handleRevise = wrap(async (request, context) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  const body = await readJsonObject(request);
  const pipeline = await context.getPipeline(auth.user.id);
  const reviseRequest = parseReviseRequest(body, pipeline);
  assertLimit(context, auth, "revise");
  const tasteSummary = getTasteSummary(context.db, auth.user.id, {
    now: context.now,
  });

  const tally: UsageTally = { costUsd: 0, inputTokens: 0, outputTokens: 0 };
  try {
    const result = await runRevise(pipeline, reviseRequest, {
      tasteSummary,
      signal: request.signal,
      onEvent: (event) => {
        if (event.type === "step_done") {
          tally.costUsd += event.log.costUsd;
          tally.inputTokens += event.log.inputTokens;
          tally.outputTokens += event.log.outputTokens;
        }
      },
    });
    if (reviseRequest.instruction.kind === "preset") {
      recordRevisionPreset(context.db, auth.user.id, reviseRequest.instruction.id, {
        now: context.now,
      });
    } else {
      recordFreeRevisionComplaints(
        context.db,
        auth.user.id,
        reviseRequest.instruction.text,
        { now: context.now },
      );
    }
    record(
      context,
      auth,
      "revise",
      "ok",
      tallyFromCost(result.cost),
      result.cost.estimated,
    );
    return jsonResponse(
      {
        mock: pipeline.isMock,
        title: result.title,
        text: result.text,
        note: result.note,
        cost: result.cost,
      },
      { headers: auth.headers },
    );
  } catch (error) {
    record(context, auth, "revise", "error", tally, pipeline.estimatedCost ?? true);
    throw error;
  }
});

/* ------------------------------------------------------------------ */
/* مفتاح Gemini الخاص بالمستخدم (BYOK)                                 */
/* ------------------------------------------------------------------ */

export const handleAiSettings = wrap(async (request, context) => {
  const auth = requireUser(request, context);
  return jsonResponse(
    {
      settings: getUserAiSettingsView(
        context.db,
        auth.user.id,
        context.byokEncryptionKey,
      ),
    },
    { headers: auth.headers },
  );
});

export const handleSaveAiSettings = wrap(async (request, context) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  const body = await readJsonObject(request);
  assertOnlyKeys(body, ["apiKey", "model"]);
  const settings = saveUserAiSettings(
    context.db,
    auth.user.id,
    { apiKey: body.apiKey, model: body.model },
    context.byokEncryptionKey,
    { now: context.now },
  );
  context.clearUserPipeline(auth.user.id);
  return jsonResponse({ settings }, { headers: auth.headers });
});

export const handleDeleteAiSettings = wrap(async (request, context) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  deleteUserAiSettings(context.db, auth.user.id);
  context.clearUserPipeline(auth.user.id);
  return jsonResponse(
    {
      settings: getUserAiSettingsView(
        context.db,
        auth.user.id,
        context.byokEncryptionKey,
      ),
    },
    { headers: auth.headers },
  );
});

/* ------------------------------------------------------------------ */
/* الأعمال: سجل وحفظ وتقييم (م10)                                      */
/* ------------------------------------------------------------------ */

function queryInt(
  params: URLSearchParams,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = params.get(key);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw badRequest(`قيمة ${key} مش صالحة.`);
  }
  return value;
}

export const handleWorksList = wrap(async (request, context) => {
  const auth = requireUser(request, context);
  const params = new URL(request.url).searchParams;
  for (const key of params.keys()) {
    if (!["limit", "offset", "saved", "q"].includes(key)) {
      throw badRequest(`معامل غير معروف: ${key}`);
    }
  }
  const savedRaw = params.get("saved");
  if (savedRaw !== null && savedRaw !== "1" && savedRaw !== "0") {
    throw badRequest("قيمة saved مش صالحة.");
  }
  const query = params.get("q")?.trim() || undefined;
  if (query && query.length > MAX_SEARCH_TEXT) {
    throw badRequest("نص البحث طويل زيادة عن اللازم.");
  }
  const { works, total } = listWorks(context.db, auth.user.id, {
    limit: queryInt(params, "limit", 20, 1, 50),
    offset: queryInt(params, "offset", 0, 0, 100_000),
    savedOnly: savedRaw === "1",
    query,
  });
  return jsonResponse({ works, total }, { headers: auth.headers });
});

export const handleWorkDetail = wrapId(async (request, context, id) => {
  const auth = requireUser(request, context);
  const work = getWork(context.db, auth.user.id, id);
  return jsonResponse({ work }, { headers: auth.headers });
});

export const handleSaveVersion = wrapId(async (request, context, id) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  const body = await readJsonObject(request);
  assertOnlyKeys(body, ["title", "text", "note", "angleTitle"]);
  const text = requiredString(body, "text", MAX_FULL_TEXT, "النص");
  const { version, created } = saveVersionSnapshot(
    context.db,
    auth.user.id,
    id,
    {
      title: optionalString(body, "title", MAX_TITLE_TEXT, "العنوان") ?? null,
      text,
      note: optionalString(body, "note", MAX_NOTE_TEXT, "الملحوظة") ?? null,
      angleTitle:
        optionalString(body, "angleTitle", MAX_TITLE_TEXT, "الزاوية") ?? null,
    },
    { now: context.now },
  );
  refreshPreferenceCounters(context.db, auth.user.id, { now: context.now });
  return jsonResponse(
    { version, created },
    { status: created ? 201 : 200, headers: auth.headers },
  );
});

export const handleWorkSaved = wrapId(async (request, context, id) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  const body = await readJsonObject(request);
  assertOnlyKeys(body, ["saved"]);
  if (typeof body.saved !== "boolean") {
    throw badRequest("قيمة saved مطلوبة (true/false).");
  }
  const work = setWorkSaved(context.db, auth.user.id, id, body.saved, {
    now: context.now,
  });
  refreshPreferenceCounters(context.db, auth.user.id, { now: context.now });
  return jsonResponse({ work }, { headers: auth.headers });
});

export const handleRateWork = wrapId(async (request, context, id) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  const body = await readJsonObject(request);
  assertOnlyKeys(body, ["versionId", "score", "comment"]);
  const versionId = requiredString(body, "versionId", 100, "النسخة");
  if (
    typeof body.score !== "number" ||
    !Number.isInteger(body.score) ||
    body.score < 1 ||
    body.score > 5
  ) {
    throw badRequest("التقييم لازم يكون من 1 لـ5 نجوم.");
  }
  const rating = rateVersion(
    context.db,
    auth.user.id,
    id,
    versionId,
    body.score,
    optionalString(body, "comment", MAX_COMMENT_TEXT, "التعليق") ?? null,
    { now: context.now },
  );
  refreshPreferenceCounters(context.db, auth.user.id, { now: context.now });
  return jsonResponse({ rating }, { headers: auth.headers });
});

export const handleDeleteWork = wrapId(async (request, context, id) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  deleteWork(context.db, auth.user.id, id);
  refreshPreferenceCounters(context.db, auth.user.id, { now: context.now });
  return jsonResponse({ ok: true }, { headers: auth.headers });
});

/* ------------------------------------------------------------------ */
/* التعلّم وذوق المستخدم (م11)                                         */
/* ------------------------------------------------------------------ */

export const handlePreferences = wrap(async (request, context) => {
  const auth = requireUser(request, context);
  const profile = getLearningProfile(context.db, auth.user.id, {
    now: context.now,
  });
  return jsonResponse({ profile }, { headers: auth.headers });
});

export const handleUpdatePreferences = wrap(async (request, context) => {
  assertSameOrigin(request);
  const auth = requireUser(request, context);
  const body = await readJsonObject(request);
  assertOnlyKeys(body, ["enabled", "reset"]);
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
    throw badRequest("قيمة enabled مش صالحة.");
  }
  if (body.reset !== undefined && typeof body.reset !== "boolean") {
    throw badRequest("قيمة reset مش صالحة.");
  }
  if (body.enabled === undefined && body.reset !== true) {
    throw badRequest("مفيش تغيير مطلوب.");
  }
  let profile = getLearningProfile(context.db, auth.user.id, {
    now: context.now,
  });
  if (body.reset === true) {
    profile = resetLearning(context.db, auth.user.id, { now: context.now });
  }
  if (typeof body.enabled === "boolean") {
    profile = setLearningEnabled(context.db, auth.user.id, body.enabled, {
      now: context.now,
    });
  }
  return jsonResponse({ profile }, { headers: auth.headers });
});

/* ------------------------------------------------------------------ */
/* لوحة الأدمن (م12)                                                   */
/* ------------------------------------------------------------------ */

export const handleAdminOverview = wrap(async (request, context) => {
  const auth = requireAdmin(request, context);
  const stats = getAdminStats(context.db, {
    now: context.now,
    limitsApproved: context.limits.approved,
  });
  return jsonResponse({ stats }, { headers: auth.headers });
});

export const handleAdminUsers = wrap(async (request, context) => {
  const auth = requireAdmin(request, context);
  const params = new URL(request.url).searchParams;
  for (const key of params.keys()) {
    if (!["limit", "offset", "q"].includes(key)) {
      throw badRequest(`معامل غير معروف: ${key}`);
    }
  }
  const query = params.get("q")?.trim() || undefined;
  if (query && query.length > MAX_SEARCH_TEXT) {
    throw badRequest("نص البحث طويل زيادة عن اللازم.");
  }
  const result = listAdminUsers(context.db, {
    query,
    limit: queryInt(params, "limit", 20, 1, 50),
    offset: queryInt(params, "offset", 0, 0, 100_000),
    now: context.now,
  });
  return jsonResponse(result, { headers: auth.headers });
});

const ADMIN_ACTIONS = ["disable", "enable", "make_admin", "make_user"] as const;

export const handleAdminUserAction = wrapId(async (request, context, id) => {
  assertSameOrigin(request);
  const auth = requireAdmin(request, context);
  const body = await readJsonObject(request);
  assertOnlyKeys(body, ["action"]);
  const action = requiredId(body, "action", [...ADMIN_ACTIONS], "الإجراء");
  try {
    const user = applyAdminAction(
      context.db,
      auth.user.id,
      id,
      action as (typeof ADMIN_ACTIONS)[number],
      { now: context.now },
    );
    return jsonResponse({ user }, { headers: auth.headers });
  } catch (error) {
    if (error instanceof AdminError) {
      throw new HttpError(error.status, error.message, { code: error.code });
    }
    throw error;
  }
});
