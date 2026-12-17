/*
 * منطق التفاعل مع النص (م9) من غير React: تقسيم النسخة لأسطر قابلة
 * للضغط، استبدال سطر ببديل، وسجل تراجع/إعادة لكل نسخة.
 * كله دوال نقية عشان يتختبر من غير متصفح.
 */

export interface EditableVersion {
  rank: number;
  angleTitle: string;
  title: string | null;
  text: string;
  note: string | null;
}

/** أسطر النص زي ما هي (الفاضية بتفضل عشان الشكل ما يتكسرش). */
export function splitLines(text: string): string[] {
  return text.split("\n");
}

/** هل السطر ده يستاهل بدائل؟ الفاضي والقصير أوي لأ. */
export function isTappableLine(line: string): boolean {
  return line.trim().length >= 2;
}

/**
 * بيستبدل سطر واحد ببديله ويرجّع النص الجديد.
 * مؤشر بره النطاق أو بديل فاضي = النص زي ما هو.
 */
export function replaceLine(
  text: string,
  lineIndex: number,
  replacement: string,
): string {
  const lines = splitLines(text);
  if (lineIndex < 0 || lineIndex >= lines.length) return text;
  if (replacement.trim() === "") return text;
  lines[lineIndex] = replacement;
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* سجل التراجع                                                         */
/* ------------------------------------------------------------------ */

export interface VersionHistory {
  /** حالات سابقة (الأحدث آخر واحدة). */
  past: EditableVersion[];
  current: EditableVersion;
  /** حالات اتراجع عنها وممكن تتعاد. */
  future: EditableVersion[];
}

export const MAX_HISTORY = 30;

export function initHistory(version: EditableVersion): VersionHistory {
  return { past: [], current: version, future: [] };
}

/** بيسجّل حالة جديدة (بديل سطر أو تعديل كامل) ويمسح الإعادة. */
export function pushHistory(
  history: VersionHistory,
  next: EditableVersion,
): VersionHistory {
  if (next.text === history.current.text && next.title === history.current.title) {
    return history;
  }
  const past = [...history.past, history.current].slice(-MAX_HISTORY);
  return { past, current: next, future: [] };
}

export function canUndo(history: VersionHistory): boolean {
  return history.past.length > 0;
}

export function canRedo(history: VersionHistory): boolean {
  return history.future.length > 0;
}

export function undoHistory(history: VersionHistory): VersionHistory {
  const previous = history.past[history.past.length - 1];
  if (!previous) return history;
  return {
    past: history.past.slice(0, -1),
    current: previous,
    future: [history.current, ...history.future],
  };
}

export function redoHistory(history: VersionHistory): VersionHistory {
  const next = history.future[0];
  if (!next) return history;
  return {
    past: [...history.past, history.current],
    current: next,
    future: history.future.slice(1),
  };
}

/* ------------------------------------------------------------------ */
/* التحقق                                                              */
/* ------------------------------------------------------------------ */

export const MAX_FREE_INSTRUCTION = 1000;

export function validateFreeInstruction(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "اكتب عايز تعدّل إيه، حتى لو كلمتين.";
  if (trimmed.length > MAX_FREE_INSTRUCTION) {
    return `طلب التعديل طويل زيادة عن اللازم (الحد ${MAX_FREE_INSTRUCTION} حرف).`;
  }
  return null;
}
