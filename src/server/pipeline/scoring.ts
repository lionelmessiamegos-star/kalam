/**
 * حساب الدرجات واختيار أفضل مسودتين (المرحلة 3).
 *
 * المحرر (الموديل) بيدّي الدرجات الست والملاحظات بس. الحساب والاختيار هنا بالكود:
 *   1) أوزان المعايير بتتقرا من جدول «معايير التقييم» في ملف النوع.
 *   2) القافية والإيقاع بيتخطّوا من الحساب لو النوع مش محتاجهم
 *      (none)، أو اختياريين (optional) والمستخدم ما طلبهمش.
 *   3) المتوسط الموزون، وبعدين نختار أعلى مسودتين.
 *
 * الملف نقي: بياخد نصوص وأرقام ويرجّع نتايج، من غير قراءة ملفات.
 */

import { CRITERIA, CRITERION_LABELS_AR, FINAL_COUNT } from "./types";
import type {
  Brief,
  CriterionId,
  DraftCritique,
  ScoredDraft,
} from "./types";

/* ------------------------------------------------------------------ */
/* الأنواع                                                             */
/* ------------------------------------------------------------------ */

/** جدول المعايير في ملف النوع مش مطابق للمتوقع (مشكلة محتوى مش مشكلة موديل). */
export class ScoringConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScoringConfigError";
  }
}

export type WeightLevel = "high" | "medium" | "low";

/** قيمة الـfrontmatter: rhyme وrhythm في ملف النوع. */
export type Requirement = "required" | "optional" | "none";

/** الوزن الرقمي لكل مستوى. */
export const WEIGHT_VALUES: Record<WeightLevel, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

/** سياسة الحساب لطلب واحد. */
export interface ScoringPolicy {
  weights: Record<CriterionId, number>;
  /** المعايير اللي بتتخطى من المتوسط. */
  skipped: CriterionId[];
}

/* ------------------------------------------------------------------ */
/* قراءة جدول معايير التقييم                                           */
/* ------------------------------------------------------------------ */

const LEVEL_BY_WORD: Record<string, WeightLevel> = {
  عالي: "high",
  عال: "high",
  مرتفع: "high",
  متوسط: "medium",
  منخفض: "low",
};

/** بيشيل التشكيل والتطويل وعلامات الماركداون من خلية. */
function cleanCell(s: string): string {
  return s
    .replace(/[\u064B-\u065F\u0640]/g, "")
    .replace(/[*`_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function levelOf(cell: string): WeightLevel | null {
  const word = cell.replace(/[.:،؛]+$/, "").trim();
  return LEVEL_BY_WORD[word] ?? null;
}

/** الخلية الأولى هي اسم المعيار، ممكن يكمّله شرح بين قوسين. */
function labelMatches(cell: string, label: string): boolean {
  if (cell === label) return true;
  return cell.startsWith(label) && /^[\s(（:：\-–—]/.test(cell.slice(label.length));
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map(cleanCell);
}

/**
 * بيقرا مستوى وزن كل معيار من نص جدول «معايير التقييم».
 * الصف: خليته الأولى اسم المعيار، وفي باقي خلاياه خلية واحدة بالظبط قيمتها
 * عالي أو متوسط أو منخفض. أي معيار ناقص أو مكرر أو من غير وزن واضح يرمي
 * ScoringConfigError.
 */
export function parseCriteriaWeights(sectionText: string): Record<CriterionId, WeightLevel> {
  const found = new Map<CriterionId, WeightLevel>();

  for (const line of sectionText.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) continue;
    const cells = splitRow(line);
    if (cells.every((c) => c === "" || /^:?-+:?$/.test(c))) continue; // صف الفاصل

    const first = cells[0] ?? "";
    for (const id of CRITERIA) {
      const label = CRITERION_LABELS_AR[id];
      if (!labelMatches(first, label)) continue;

      if (found.has(id)) {
        throw new ScoringConfigError(`معيار «${label}» متكرر في جدول معايير التقييم`);
      }
      const levels = cells
        .slice(1)
        .map(levelOf)
        .filter((l): l is WeightLevel => l !== null);
      if (levels.length === 0) {
        throw new ScoringConfigError(
          `معيار «${label}»: مفيش خلية وزن واضحة (عالي أو متوسط أو منخفض)`,
        );
      }
      if (levels.length > 1) {
        throw new ScoringConfigError(`معيار «${label}»: في أكتر من خلية وزن في نفس الصف`);
      }
      found.set(id, levels[0] as WeightLevel);
    }
  }

  const out = {} as Record<CriterionId, WeightLevel>;
  for (const id of CRITERIA) {
    const level = found.get(id);
    if (!level) {
      throw new ScoringConfigError(
        `معيار «${CRITERION_LABELS_AR[id]}» مش موجود في جدول معايير التقييم`,
      );
    }
    out[id] = level;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* السياسة                                                             */
/* ------------------------------------------------------------------ */

function isSkipped(requirement: Requirement, userAsked: boolean): boolean {
  if (requirement === "none") return true;
  if (requirement === "optional") return !userAsked;
  return false;
}

/**
 * بيبني سياسة الحساب لطلب واحد.
 * القافية والإيقاع: required بيتحسب دايمًا، none بيتخطى دايمًا،
 * optional بيتحسب بس لو المستخدم طلبه صراحة.
 */
export function buildPolicy(
  levels: Record<CriterionId, WeightLevel>,
  settings: { rhyme: Requirement; rhythm: Requirement },
  asked: Pick<Brief, "userAskedRhyme" | "userAskedRhythm">,
): ScoringPolicy {
  const weights = {} as Record<CriterionId, number>;
  for (const id of CRITERIA) weights[id] = WEIGHT_VALUES[levels[id]];

  const skipped: CriterionId[] = [];
  for (const id of CRITERIA) {
    if (id === "rhyme" && isSkipped(settings.rhyme, asked.userAskedRhyme)) skipped.push(id);
    if (id === "rhythm" && isSkipped(settings.rhythm, asked.userAskedRhythm)) skipped.push(id);
  }
  return { weights, skipped };
}

/* ------------------------------------------------------------------ */
/* الحساب والاختيار                                                    */
/* ------------------------------------------------------------------ */

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** المتوسط الموزون لمسودة واحدة، مقرّب لرقمين عشريين. */
export function scoreDraft(critique: DraftCritique, policy: ScoringPolicy): ScoredDraft {
  let sum = 0;
  let weightSum = 0;
  for (const id of CRITERIA) {
    if (policy.skipped.includes(id)) continue;
    const w = policy.weights[id];
    sum += critique.scores[id] * w;
    weightSum += w;
  }
  if (weightSum <= 0) {
    throw new Error("كل المعايير اتخطّت أو أوزانها صفر، مفيش حاجة تتحسب");
  }
  return { ...critique, total: round2(sum / weightSum), skipped: [...policy.skipped] };
}

export function scoreDrafts(critiques: DraftCritique[], policy: ScoringPolicy): ScoredDraft[] {
  return critiques.map((c) => scoreDraft(c, policy));
}

/**
 * بيختار أعلى `count` مسودات، الأعلى أولًا.
 * لو التساوي في المجموع: الأعلى أصالة، بعدها الأعلى مناسبة، بعدها الأقل رقمًا.
 */
export function selectBest(scored: ScoredDraft[], count: number = FINAL_COUNT): number[] {
  if (scored.length < count) {
    throw new Error(`مطلوب ${count} مسودات بس عندنا ${scored.length}`);
  }
  const ranked = [...scored].sort(
    (a, b) =>
      b.total - a.total ||
      b.scores.originality - a.scores.originality ||
      b.scores.fit - a.scores.fit ||
      a.draftId - b.draftId,
  );
  return ranked.slice(0, count).map((s) => s.draftId);
}
