/*
 * منطق رحلة الكتابة (م8) من غير React: حالة البث وتحويل أحداثه،
 * تسميات الخطوات، التحقق من النماذج، وتنسيق التكلفة وموعد التجديد.
 * كله دوال نقية عشان يتختبر من غير متصفح.
 */

import type { WriteStreamEvent } from "./api";

/* ------------------------------------------------------------------ */
/* أشكال النتيجة (مرآة PipelineOutcome على السيرفر)                    */
/* ------------------------------------------------------------------ */

export interface BriefView {
  format: string;
  dialect: string;
  mood: string | null;
  length: string;
  audience: string;
  topic: string;
  facts: string[];
  placeholders: string[];
  assumptions: string[];
  angles: { id: number; title: string; idea: string }[];
}

export interface VersionView {
  rank: number;
  angleTitle: string;
  title: string | null;
  text: string;
  note: string | null;
}

export interface CostView {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
}

export type OutcomeView =
  | { status: "question"; question: string; cost: CostView }
  | {
      status: "done";
      brief: BriefView;
      versions: VersionView[];
      cost: CostView;
    };

/* ------------------------------------------------------------------ */
/* حالة البث                                                           */
/* ------------------------------------------------------------------ */

export const STEP_ORDER = [
  "understand_brainstorm",
  "draft",
  "critique",
  "rewrite",
] as const;

export type StepId = (typeof STEP_ORDER)[number];

export const STEP_LABELS: Record<StepId, string> = {
  understand_brainstorm: "بنفهم طلبك ونعصف أفكار",
  draft: "بنكتب 4 مسودات بزوايا مختلفة",
  critique: "المحرر الصارم بيقيّم المسودات",
  rewrite: "بنعيد كتابة أفضل نسختين",
};

export type JourneyPhase =
  | "idle"
  | "streaming"
  | "question"
  | "done"
  | "error";

export interface JourneyState {
  phase: JourneyPhase;
  /** هل النتيجة من الوضع التجريبي؟ (من حدث meta) */
  mock: boolean | null;
  /** الخطوة الجارية دلوقتي، أو null. */
  currentStep: StepId | null;
  /** خطوات خلصت فعلًا (من step_done). */
  completedSteps: StepId[];
  /** فهم الطلب أول ما يوصل (حدث brief). */
  brief: BriefView | null;
  /** سؤال التوضيح لو الخط وقف عليه. */
  question: string | null;
  outcome: OutcomeView | null;
  errorMessage: string | null;
  /** معرّف العمل في السجل (م10) لو النتيجة اتسجلت. */
  workId: string | null;
  /** معرّف كل نسخة في القاعدة برقمها (rank). */
  versionIds: Record<number, string>;
  /** النتيجة وصلت بس تسجيلها في السجل فشل. */
  saveFailed: boolean;
}

export const INITIAL_JOURNEY: JourneyState = {
  phase: "idle",
  mock: null,
  currentStep: null,
  completedSteps: [],
  brief: null,
  question: null,
  outcome: null,
  errorMessage: null,
  workId: null,
  versionIds: {},
  saveFailed: false,
};

function isStepId(value: unknown): value is StepId {
  return (
    typeof value === "string" &&
    (STEP_ORDER as readonly string[]).includes(value)
  );
}

function asBrief(value: unknown): BriefView | null {
  if (value === null || typeof value !== "object") return null;
  const brief = value as BriefView;
  return typeof brief.topic === "string" ? brief : null;
}

function asOutcome(value: unknown): OutcomeView | null {
  if (value === null || typeof value !== "object") return null;
  const outcome = value as OutcomeView;
  if (outcome.status === "question") {
    return typeof outcome.question === "string" ? outcome : null;
  }
  if (outcome.status === "done") {
    return Array.isArray(outcome.versions) ? outcome : null;
  }
  return null;
}

/** بيحوّل حدث بث واحد لحالة جديدة. أحداث مش معروفة بتتتجاهل. */
export function applyStreamEvent(
  state: JourneyState,
  event: WriteStreamEvent,
): JourneyState {
  switch (event.type) {
    case "meta":
      return {
        ...INITIAL_JOURNEY,
        phase: "streaming",
        mock: typeof event.mock === "boolean" ? event.mock : state.mock,
      };
    case "started":
      return { ...state, phase: "streaming" };
    case "step_start":
      return isStepId(event.step)
        ? { ...state, phase: "streaming", currentStep: event.step }
        : state;
    case "step_done": {
      if (!isStepId(event.step)) return state;
      const completed = state.completedSteps.includes(event.step)
        ? state.completedSteps
        : [...state.completedSteps, event.step];
      return {
        ...state,
        completedSteps: completed,
        currentStep:
          state.currentStep === event.step ? null : state.currentStep,
      };
    }
    case "brief": {
      const brief = asBrief(event.brief);
      return brief ? { ...state, brief } : state;
    }
    case "question":
      return typeof event.question === "string"
        ? { ...state, question: event.question }
        : state;
    case "done": {
      const outcome = asOutcome(event.outcome);
      if (!outcome) {
        return {
          ...state,
          phase: "error",
          currentStep: null,
          errorMessage: "النتيجة وصلت بشكل مش مفهوم. جرّب تاني.",
        };
      }
      if (outcome.status === "question") {
        return {
          ...state,
          phase: "question",
          currentStep: null,
          question: outcome.question,
          outcome,
        };
      }
      const work =
        event.work !== null && typeof event.work === "object"
          ? (event.work as {
              id?: unknown;
              versions?: { id?: unknown; rank?: unknown }[];
            })
          : null;
      const versionIds: Record<number, string> = {};
      for (const version of work?.versions ?? []) {
        if (typeof version.id === "string" && typeof version.rank === "number") {
          versionIds[version.rank] = version.id;
        }
      }
      return {
        ...state,
        phase: "done",
        currentStep: null,
        completedSteps: [...STEP_ORDER],
        brief: outcome.brief ?? state.brief,
        outcome,
        workId: typeof work?.id === "string" ? work.id : null,
        versionIds,
        saveFailed: event.saveFailed === true,
      };
    }
    case "error":
      return {
        ...state,
        phase: "error",
        currentStep: null,
        errorMessage:
          typeof event.message === "string" && event.message.trim() !== ""
            ? event.message
            : "حصلت مشكلة أثناء الكتابة. جرّب تاني.",
      };
    default:
      return state;
  }
}

/** نسبة التقدم 0..100 من الخطوات اللي خلصت والجارية. */
export function journeyProgress(state: JourneyState): number {
  if (state.phase === "done") return 100;
  const done = state.completedSteps.length;
  const running = state.currentStep ? 0.5 : 0;
  return Math.min(100, Math.round(((done + running) / STEP_ORDER.length) * 100));
}

/* ------------------------------------------------------------------ */
/* التحقق من النماذج                                                   */
/* ------------------------------------------------------------------ */

export const MAX_WRITE_TEXT = 4000;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

export interface AuthFormErrors {
  email?: string;
  password?: string;
  displayName?: string;
}

export function validateAuthForm(input: {
  email: string;
  password: string;
  displayName?: string;
  mode: "login" | "register";
}): AuthFormErrors {
  const errors: AuthFormErrors = {};
  const email = input.email.trim();
  if (email === "") errors.email = "الإيميل مطلوب.";
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = "الإيميل مش صالح.";
  }
  if (input.password === "") errors.password = "كلمة السر مطلوبة.";
  else if (
    input.mode === "register" &&
    Array.from(input.password).length < MIN_PASSWORD_LENGTH
  ) {
    errors.password = `كلمة السر لازم تكون ${MIN_PASSWORD_LENGTH} حروف على الأقل.`;
  } else if (Array.from(input.password).length > MAX_PASSWORD_LENGTH) {
    errors.password = `كلمة السر لازم ما تزيدش عن ${MAX_PASSWORD_LENGTH} حرف.`;
  }
  if (
    input.displayName !== undefined &&
    Array.from(input.displayName.trim()).length > 60
  ) {
    errors.displayName = "الاسم لازم ما يزيدش عن 60 حرف.";
  }
  return errors;
}

export function validateWriteText(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "اكتب طلبك الأول، حتى لو سطر واحد.";
  if (trimmed.length > MAX_WRITE_TEXT) {
    return `الطلب طويل زيادة عن اللازم (الحد ${MAX_WRITE_TEXT} حرف).`;
  }
  return null;
}

export function validateAnswer(answer: string): string | null {
  if (answer.trim() === "") return "جاوب على السؤال عشان نكمل.";
  if (answer.trim().length > 2000) return "الإجابة طويلة زيادة عن اللازم.";
  return null;
}

/* ------------------------------------------------------------------ */
/* تنسيق                                                               */
/* ------------------------------------------------------------------ */

/** سطر التكلفة اللي بيظهر تحت النتيجة. في التجريبي التكلفة صفر. */
export function formatCost(cost: CostView, mock: boolean | null): string {
  if (mock) return "وضع تجريبي — مفيش تكلفة ولا كتابة حقيقية لسه.";
  const dollars =
    cost.costUsd < 0.01
      ? "أقل من سنت"
      : `${cost.costUsd.toFixed(cost.costUsd < 1 ? 3 : 2)} دولار`;
  const estimated = cost.estimated ? " (تقديري)" : "";
  return `تكلفة الطلب: ${dollars}${estimated}.`;
}

/** موعد تجديد الحد بصيغة قريبة: «بعد ساعتين» أو وقت محدد. */
export function formatResetTime(
  resetsAt: string | null,
  now: Date = new Date(),
): string | null {
  if (!resetsAt) return null;
  const target = Date.parse(resetsAt);
  if (!Number.isFinite(target)) return null;
  const diffMs = target - now.getTime();
  if (diffMs <= 0) return "تقدر تجرّب دلوقتي.";
  const minutes = Math.ceil(diffMs / 60_000);
  if (minutes < 60) {
    return minutes === 1
      ? "الحد هيتجدد بعد دقيقة."
      : `الحد هيتجدد بعد ${minutes} دقيقة.`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return hours === 1
      ? "الحد هيتجدد بعد ساعة."
      : hours === 2
        ? "الحد هيتجدد بعد ساعتين."
        : `الحد هيتجدد بعد ${hours} ساعة.`;
  }
  const when = new Date(target).toLocaleString("ar-EG", {
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
  });
  return `الحد هيتجدد ${when}.`;
}
