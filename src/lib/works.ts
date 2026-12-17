/*
 * منطق عرض الأعمال والسجل (م10) من غير React: عناوين بديلة،
 * تواريخ قريبة، نجوم التقييم، والتحقق من تعليق التقييم.
 */

import type { WorkSummaryView } from "./api";

export const MAX_RATING_COMMENT = 1000;

/** عنوان العمل في السجل: عنوانه، وإلا موضوعه، وإلا أول طلب المستخدم. */
export function workDisplayTitle(work: WorkSummaryView): string {
  const title = work.title?.trim();
  if (title) return title;
  const topic = work.topic?.trim();
  if (topic) return topic;
  const request = work.requestText.trim().replace(/\s+/g, " ");
  return request.length > 80 ? `${request.slice(0, 80)}…` : request || "عمل من غير عنوان";
}

/** مقتطف الطلب تحت العنوان في بطاقة السجل. */
export function workRequestSnippet(work: WorkSummaryView, max = 120): string {
  const request = work.requestText.trim().replace(/\s+/g, " ");
  return request.length > max ? `${request.slice(0, max)}…` : request;
}

/** تاريخ قريب: «النهاردة ٩:٤٠ م» أو «امبارح» أو تاريخ كامل. */
export function formatWorkDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const startOfDay = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  const time = date.toLocaleTimeString("ar-EG", {
    hour: "numeric",
    minute: "2-digit",
  });
  if (dayDiff === 0) return `النهاردة ${time}`;
  if (dayDiff === 1) return `امبارح ${time}`;
  return date.toLocaleDateString("ar-EG", {
    day: "numeric",
    month: "long",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

/** خمس نجوم: true للمليانة حسب التقييم (0 = لسه ما اتقيّمش). */
export function starStates(score: number | null): boolean[] {
  const filled = Math.min(5, Math.max(0, Math.round(score ?? 0)));
  return [1, 2, 3, 4, 5].map((star) => star <= filled);
}

export const RATING_LABELS: Record<number, string> = {
  1: "مش عاجباني",
  2: "ضعيفة",
  3: "مقبولة",
  4: "حلوة",
  5: "ممتازة، دي بتاعتي",
};

export function validateRating(score: number, comment: string): string | null {
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    return "اختار تقييم من نجمة لخمس نجوم.";
  }
  if (comment.trim().length > MAX_RATING_COMMENT) {
    return `التعليق طويل زيادة عن اللازم (الحد ${MAX_RATING_COMMENT} حرف).`;
  }
  return null;
}

/** اسم خيار عربي من قائمة الخيارات، وإلا المعرّف نفسه. */
export function optionLabel(
  items: { id: string; nameAr: string }[] | undefined,
  id: string | null,
): string | null {
  if (!id) return null;
  return items?.find((item) => item.id === id)?.nameAr ?? id;
}
