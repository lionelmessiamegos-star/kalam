/**
 * أنواع خط الكتابة (المرحلة 3).
 *
 * الخط بيمشي في 4 خطوات: فهم + عصف ذهني ← 4 مسودات ← محرر صارم ← إعادة كتابة.
 * معرّفات النوع واللهجة والمزاج... إلخ جاية من content/config/options.json
 * فهي string وليست union ثابت. التحقق منها بيحصل وقت التشغيل.
 */

/* ------------------------------------------------------------------ */
/* ثوابت                                                               */
/* ------------------------------------------------------------------ */

/** عدد الزوايا والمسودات في كل طلب. */
export const DRAFT_COUNT = 4;

/** عدد النسخ النهائية اللي بتوصل للمستخدم. */
export const FINAL_COUNT = 2;

/** معايير التقييم الستة (نفس صفوف جدول «معايير التقييم» في ملفات الأنواع). */
export const CRITERIA = [
  "originality",
  "emotion",
  "rhythm",
  "rhyme",
  "dialect",
  "fit",
] as const;

export type CriterionId = (typeof CRITERIA)[number];

/** الاسم العربي لكل معيار، بالظبط زي ما هو مكتوب في جدول ملف النوع. */
export const CRITERION_LABELS_AR: Record<CriterionId, string> = {
  originality: "الأصالة",
  emotion: "الصدق العاطفي",
  rhythm: "الإيقاع",
  rhyme: "القافية",
  dialect: "اللهجة الطبيعية",
  fit: "المناسبة للطلب",
};

/** الدرجة من 1 إلى 10. */
export const SCORE_MIN = 1;
export const SCORE_MAX = 10;

/* ------------------------------------------------------------------ */
/* الطلب                                                               */
/* ------------------------------------------------------------------ */

export type PipelineMode = "full" | "fast";

/** اللي المستخدم بيبعته. كل الخيارات اختيارية، والخطوة 1 بتستنتج الناقص. */
export interface WriteRequest {
  /** طلب المستخدم بكلامه. */
  text: string;
  format?: string;
  dialect?: string;
  mood?: string;
  length?: string;
  audience?: string;
  /** لو الخطوة 1 سألت سؤال قبل كده، ده سؤالها ورد المستخدم عليه. */
  clarification?: Clarification;
}

export interface Clarification {
  question: string;
  answer: string;
}

/* ------------------------------------------------------------------ */
/* الخطوة 1: الفهم والعصف الذهني                                       */
/* ------------------------------------------------------------------ */

/** زاوية كتابة واحدة من الأربعة. */
export interface Angle {
  /** من 1 إلى DRAFT_COUNT. */
  id: number;
  title: string;
  idea: string;
}

/**
 * فهم الطلب بعد الاستنتاج والافتراضات. كل الخطوات بعد الأولى بتشتغل عليه.
 */
export interface Brief {
  format: string;
  dialect: string;
  /** null لو ما اتحددش ولا اتستنتج. */
  mood: string | null;
  length: string;
  audience: string;
  /** ملخص الموضوع في جملة أو اتنين. */
  topic: string;
  /** وقائع قالها المستخدم فعلًا (أسماء، أماكن، مناسبة). ممنوع نضيف عليها. */
  facts: string[];
  /** الناقص اللي هيتكتب بين أقواس مربعة، زي [اسم الشخص]. */
  placeholders: string[];
  /** الافتراضات اللي الموديل عملها، تتعرض للمستخدم. */
  assumptions: string[];
  /** هل المستخدم طلب قافية صراحة؟ بيأثر على التقييم في الأنواع optional. */
  userAskedRhyme: boolean;
  /** هل المستخدم طلب إيقاع/وزن صراحة؟ */
  userAskedRhythm: boolean;
  /** DRAFT_COUNT زوايا مختلفة. */
  angles: Angle[];
}

/** نتيجة الخطوة 1: إما سؤال واحد قصير، أو فهم جاهز للكتابة. */
export type UnderstandResult =
  | { kind: "question"; question: string }
  | { kind: "ready"; brief: Brief };

/* ------------------------------------------------------------------ */
/* الخطوة 2: المسودات                                                  */
/* ------------------------------------------------------------------ */

export interface Draft {
  /** من 1 إلى DRAFT_COUNT، نفس رقم الزاوية. */
  id: number;
  angleTitle: string;
  /** عنوان/كابشن/هوك حسب النوع، لو النوع له عنوان. */
  title: string | null;
  /** النص الكامل، كل سطر في سطر مستقل (\n). */
  text: string;
}

/* ------------------------------------------------------------------ */
/* الخطوة 3: المحرر                                                    */
/* ------------------------------------------------------------------ */

export type Scores = Record<CriterionId, number>;

/** ملاحظة المحرر على سطر بعينه. */
export interface LineNote {
  /** نص السطر زي ما هو في المسودة. */
  quote: string;
  note: string;
}

/** تقرير المحرر على مسودة واحدة، زي ما رجع من الموديل. */
export interface DraftCritique {
  draftId: number;
  scores: Scores;
  /** أبرز ما نجح. */
  strengths: string[];
  /** أبرز ما يتصلّح. */
  weaknesses: string[];
  lineNotes: LineNote[];
}

/** التقرير بعد حساب الكود (المحرر بيدّي درجات وملاحظات بس). */
export interface ScoredDraft extends DraftCritique {
  /** المتوسط الموزون من 1 إلى 10، مقرّب لرقمين عشريين. */
  total: number;
  /** معايير اتخطّت من الحساب (قافية/إيقاع مش مطلوبين). */
  skipped: CriterionId[];
}

/* ------------------------------------------------------------------ */
/* الخطوة 4: إعادة الكتابة                                             */
/* ------------------------------------------------------------------ */

export interface FinalVersion {
  /** 1 أو 2. */
  rank: number;
  /** المسودة الأصلية اللي اتبنت عليها. */
  fromDraftId: number;
  angleTitle: string;
  title: string | null;
  text: string;
  /** جملة قصيرة تشرح إيه اللي اتحسّن. */
  note: string | null;
}

/* ------------------------------------------------------------------ */
/* التكلفة وسجل الخطوات                                                */
/* ------------------------------------------------------------------ */

export type StepName =
  | "understand_brainstorm"
  | "draft"
  | "critique"
  | "rewrite"
  | "line_alternatives"
  | "revise"
  | "taste_summary";

export interface StepLog {
  step: StepName;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  /** عدد المحاولات (أكتر من 1 لو حصلت إعادة). */
  attempts: number;
}

/** إجمالي التكلفة لعملية كاملة. */
export interface CostSummary {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  /** true طول ما أسعار pricing.json مش متراجعة (verified=false). */
  estimated: boolean;
}

/* ------------------------------------------------------------------ */
/* نتيجة الخط الكامل                                                   */
/* ------------------------------------------------------------------ */

/** الخط وقف لأن الخطوة 1 محتاجة إجابة. */
export interface PipelineQuestion {
  status: "question";
  question: string;
  steps: StepLog[];
  cost: CostSummary;
}

/** الخط خلص بنسختين. */
export interface PipelineResult {
  status: "done";
  mode: PipelineMode;
  brief: Brief;
  drafts: Draft[];
  critique: ScoredDraft[];
  /** معرّفات المسودتين اللي الكود اختارهم، الأعلى أولًا. */
  selectedDraftIds: number[];
  versions: FinalVersion[];
  steps: StepLog[];
  cost: CostSummary;
}

export type PipelineOutcome = PipelineQuestion | PipelineResult;

/* ------------------------------------------------------------------ */
/* أحداث البث (CLI دلوقتي، SSE في م6)                                  */
/* ------------------------------------------------------------------ */

export type PipelineEvent =
  | { type: "started"; mode: PipelineMode }
  | { type: "step_start"; step: StepName; index: number; total: number }
  | { type: "step_done"; step: StepName; log: StepLog }
  | { type: "brief"; brief: Brief }
  | { type: "question"; question: string }
  | { type: "scored"; critique: ScoredDraft[]; selectedDraftIds: number[] }
  | { type: "done"; outcome: PipelineOutcome }
  | { type: "error"; message: string; step: StepName | null };

export type PipelineEventHandler = (event: PipelineEvent) => void;

/* ------------------------------------------------------------------ */
/* بدائل سطر                                                           */
/* ------------------------------------------------------------------ */

export const ALTERNATIVES_COUNT = 3;

export interface LineAlternativesRequest {
  format: string;
  dialect: string;
  mood?: string;
  /** النسخة الكاملة اللي السطر جواها (للسياق). */
  fullText: string;
  /** السطر المطلوب بدائله. */
  line: string;
}

export interface LineAlternativesResult {
  /** ALTERNATIVES_COUNT بدائل. */
  alternatives: string[];
  steps: StepLog[];
  cost: CostSummary;
}

/* ------------------------------------------------------------------ */
/* تعديل نسخة كاملة                                                    */
/* ------------------------------------------------------------------ */

export type ReviseInstruction =
  | { kind: "preset"; id: string }
  | { kind: "free"; text: string };

export interface ReviseRequest {
  format: string;
  dialect: string;
  mood?: string;
  /** النسخة الحالية. */
  text: string;
  title?: string | null;
  instruction: ReviseInstruction;
}

export interface ReviseResult {
  title: string | null;
  text: string;
  /** جملة قصيرة تشرح إيه اللي اتغيّر. */
  note: string | null;
  steps: StepLog[];
  cost: CostSummary;
}
