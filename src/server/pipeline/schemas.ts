/**
 * التحقق من مخرجات الموديل (المرحلة 3).
 *
 * الموديل بيرجّع نص، والنص ممكن يبقى JSON بايظ أو ناقص أو بقيم غلط.
 * كل دالة parse* هنا بتاخد النص الخام وبترجّع النوع الجاهز من types.ts،
 * أو بترمي SchemaError. التحقق يدوي من غير مكتبات.
 *
 * شكل الرد المطلوب من الموديل (البرومبتات لازم تمشي عليه بالحرف):
 *
 * الخطوة 1 (understand_brainstorm):
 *   {"status":"question","question":"..."}
 *   {"status":"ready","brief":{
 *      "format","dialect","mood"(أو null),"length","audience","topic",
 *      "facts":[],"placeholders":[],"assumptions":[],
 *      "user_asked_rhyme":bool,"user_asked_rhythm":bool,
 *      "angles":[{"title","idea"} x4]}}
 *
 * الخطوة 2 (draft):
 *   {"drafts":[{"title":"..."|null,"text":"..."} x4]}   بنفس ترتيب الزوايا
 *
 * الخطوة 3 (critique):
 *   {"critiques":[{"draft_id":1,
 *      "scores":{"originality","emotion","rhythm","rhyme","dialect","fit"},
 *      "strengths":[],"weaknesses":[],
 *      "line_notes":[{"quote":"...","note":"..."}]} x4]}
 *
 * الخطوة 4 (rewrite):
 *   {"versions":[{"from_draft_id":2,"title":"..."|null,"text":"...","note":"..."} x2]}
 *
 * line_alternatives:  {"alternatives":["...","...","..."]}
 * revise:             {"title":"..."|null,"text":"...","note":"..."}
 */

import {
  ALTERNATIVES_COUNT,
  CRITERIA,
  DRAFT_COUNT,
  SCORE_MAX,
  SCORE_MIN,
} from "./types";
import type {
  Angle,
  Brief,
  Draft,
  DraftCritique,
  FinalVersion,
  LineNote,
  Scores,
  StepName,
  UnderstandResult,
} from "./types";

/* ------------------------------------------------------------------ */
/* الأخطاء والأنواع المساعدة                                           */
/* ------------------------------------------------------------------ */

/** مخرجات الموديل مش مطابقة للشكل المطلوب. */
export class SchemaError extends Error {
  readonly step: StepName;

  constructor(step: StepName, message: string) {
    super(`[${step}] ${message}`);
    this.name = "SchemaError";
    this.step = step;
  }
}

/** القيم المسموحة لكل خيار (بتتبني من options.json في run.ts). */
export interface AllowedIds {
  formats: readonly string[];
  dialects: readonly string[];
  moods: readonly string[];
  lengths: readonly string[];
  audiences: readonly string[];
}

/** نتيجة التعديل قبل ما التكلفة والسجل يتضافوا. */
export interface RevisedText {
  title: string | null;
  text: string;
  note: string | null;
}

/* ------------------------------------------------------------------ */
/* أدوات داخلية                                                        */
/* ------------------------------------------------------------------ */

const MAX_QUESTION_CHARS = 300;
const MAX_TEXT_CHARS = 8000;

type Obj = Record<string, unknown>;

/** خطأ داخلي، بيتحوّل لـSchemaError في guard. */
class Fail extends Error {}

function fail(message: string): never {
  throw new Fail(message);
}

function guard<T>(step: StepName, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof Fail) throw new SchemaError(step, e.message);
    throw e;
  }
}

function squash(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function normalizeBlock(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function asObject(v: unknown, path: string): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    fail(`${path}: لازم يكون كائن`);
  }
  return v as Obj;
}

function asArray(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) fail(`${path}: لازم يكون قايمة`);
  return v as unknown[];
}

/** نص قصير في سطر واحد، مش فاضي. */
function asLine(v: unknown, path: string): string {
  if (typeof v !== "string") fail(`${path}: لازم يكون نص`);
  const s = squash(v as string);
  if (s === "") fail(`${path}: فاضي`);
  return s;
}

/** نص متعدد الأسطر، مش فاضي. */
function asBlock(v: unknown, path: string): string {
  if (typeof v !== "string") fail(`${path}: لازم يكون نص`);
  const s = normalizeBlock(v as string);
  if (s === "") fail(`${path}: فاضي`);
  if (s.length > MAX_TEXT_CHARS) {
    fail(`${path}: طويل زيادة (${s.length} حرف، الحد ${MAX_TEXT_CHARS})`);
  }
  return s;
}

/** نص اختياري: null أو undefined أو فاضي ← null. */
function optionalLine(v: unknown, path: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") fail(`${path}: لازم يكون نص أو null`);
  const s = squash(v as string);
  return s === "" ? null : s;
}

/** قايمة نصوص. الناقص ← قايمة فاضية، والعناصر الفاضية بتتشال. */
function asStringList(v: unknown, path: string): string[] {
  if (v === undefined || v === null) return [];
  const arr = asArray(v, path);
  const out: string[] = [];
  arr.forEach((item, i) => {
    if (typeof item !== "string") fail(`${path}[${i}]: لازم يكون نص`);
    const s = squash(item as string);
    if (s !== "") out.push(s);
  });
  return out;
}

function asId(v: unknown, path: string): number {
  let n = Number.NaN;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\d+$/.test(v.trim())) n = Number(v.trim());
  if (!Number.isInteger(n)) fail(`${path}: لازم يكون رقم صحيح`);
  return n;
}

function asAllowed(v: unknown, path: string, allowed: readonly string[]): string {
  if (typeof v !== "string") fail(`${path}: لازم يكون نص`);
  const s = (v as string).trim();
  if (!allowed.includes(s)) {
    fail(`${path}: "${s}" مش من القيم المسموحة (${allowed.join(", ")})`);
  }
  return s;
}

function readScore(v: unknown, path: string): number {
  let n = Number.NaN;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim())) {
    n = Number(v.trim());
  }
  if (!Number.isFinite(n)) fail(`${path}: لازم يكون رقم`);
  if (n < SCORE_MIN || n > SCORE_MAX) {
    fail(`${path}: ${n} برّه النطاق ${SCORE_MIN}–${SCORE_MAX}`);
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* استخراج JSON من رد الموديل                                          */
/* ------------------------------------------------------------------ */

/**
 * بيفك JSON من رد الموديل. بيتحمّل سياج ```json وكلام قبل/بعد الـJSON.
 */
export function parseModelJson(raw: string): unknown {
  let text = raw.replace(/^\uFEFF/, "").trim();
  if (text === "") throw new Fail("الرد فاضي");

  const fenced = text.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```\s*$/);
  const inner = fenced?.[1];
  if (inner !== undefined) text = inner.trim();

  try {
    return JSON.parse(text);
  } catch {
    // نجرّب نقص الكلام اللي حوالين أول { وآخر }
  }

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      // نقع في الرسالة اللي تحت
    }
  }
  throw new Fail("الرد مش JSON صالح");
}

/* ------------------------------------------------------------------ */
/* الخطوة 1: الفهم والعصف الذهني                                       */
/* ------------------------------------------------------------------ */

function readMood(v: unknown, allowed: readonly string[]): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") fail("brief.mood: لازم يكون نص أو null");
  const s = (v as string).trim();
  if (s === "" || s === "null" || s === "none") return null;
  return asAllowed(s, "brief.mood", allowed);
}

function readAngles(v: unknown): Angle[] {
  const arr = asArray(v, "brief.angles");
  if (arr.length !== DRAFT_COUNT) {
    fail(`brief.angles: لازم ${DRAFT_COUNT} زوايا بالظبط (جه ${arr.length})`);
  }
  const angles = arr.map((item, i): Angle => {
    const p = `brief.angles[${i}]`;
    const o = asObject(item, p);
    return {
      id: i + 1,
      title: asLine(o.title, `${p}.title`),
      idea: asLine(o.idea, `${p}.idea`),
    };
  });
  const titles = new Set(angles.map((a) => a.title));
  if (titles.size !== angles.length) {
    fail("brief.angles: في زاويتين بنفس العنوان، لازم يكونوا مختلفين");
  }
  return angles;
}

/** placeholders بتتخزّن دايمًا بين أقواس مربعة. */
function readPlaceholders(v: unknown): string[] {
  return asStringList(v, "brief.placeholders").map((s) => {
    const inner = s.replace(/^\[+/, "").replace(/\]+$/, "").trim();
    return `[${inner}]`;
  });
}

function readBool(v: unknown, path: string): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v !== "boolean") fail(`${path}: لازم true أو false`);
  return v as boolean;
}

export function parseUnderstand(raw: string, allowed: AllowedIds): UnderstandResult {
  return guard<UnderstandResult>("understand_brainstorm", () => {
    const root = asObject(parseModelJson(raw), "الرد");

    if (root.status === "question") {
      const question = asLine(root.question, "question");
      if (question.length > MAX_QUESTION_CHARS) {
        fail(`question: طويل زيادة (${question.length} حرف، الحد ${MAX_QUESTION_CHARS})`);
      }
      return { kind: "question", question };
    }

    if (root.status !== "ready") {
      fail(`status: لازم "question" أو "ready"`);
    }

    const b = asObject(root.brief, "brief");
    const brief: Brief = {
      format: asAllowed(b.format, "brief.format", allowed.formats),
      dialect: asAllowed(b.dialect, "brief.dialect", allowed.dialects),
      mood: readMood(b.mood, allowed.moods),
      length: asAllowed(b.length, "brief.length", allowed.lengths),
      audience: asAllowed(b.audience, "brief.audience", allowed.audiences),
      topic: asLine(b.topic, "brief.topic"),
      facts: asStringList(b.facts, "brief.facts"),
      placeholders: readPlaceholders(b.placeholders),
      assumptions: asStringList(b.assumptions, "brief.assumptions"),
      userAskedRhyme: readBool(b.user_asked_rhyme, "brief.user_asked_rhyme"),
      userAskedRhythm: readBool(b.user_asked_rhythm, "brief.user_asked_rhythm"),
      angles: readAngles(b.angles),
    };
    return { kind: "ready", brief };
  });
}

/* ------------------------------------------------------------------ */
/* الخطوة 2: المسودات                                                  */
/* ------------------------------------------------------------------ */

/**
 * المسودات بتتربط بالزوايا بالترتيب (الأولى للزاوية 1 وهكذا).
 * رقم المسودة وعنوان الزاوية بيجوا من الـbrief مش من الموديل.
 */
export function parseDrafts(raw: string, brief: Brief): Draft[] {
  return guard<Draft[]>("draft", () => {
    const root = asObject(parseModelJson(raw), "الرد");
    const arr = asArray(root.drafts, "drafts");
    const expected = brief.angles.length;
    if (arr.length !== expected) {
      fail(`drafts: لازم ${expected} مسودات بالظبط (جه ${arr.length})`);
    }

    const drafts = arr.map((item, i): Draft => {
      const p = `drafts[${i}]`;
      const o = asObject(item, p);
      const angle = brief.angles[i];
      if (!angle) fail(`${p}: مفيش زاوية مقابلة`);
      return {
        id: (angle as Angle).id,
        angleTitle: (angle as Angle).title,
        title: optionalLine(o.title, `${p}.title`),
        text: asBlock(o.text, `${p}.text`),
      };
    });

    const texts = new Set(drafts.map((d) => squash(d.text)));
    if (texts.size !== drafts.length) {
      fail("drafts: في مسودتين بنفس النص، لازم يكونوا مختلفين");
    }
    return drafts;
  });
}

/* ------------------------------------------------------------------ */
/* الخطوة 3: المحرر                                                    */
/* ------------------------------------------------------------------ */

/**
 * ملاحظات الأسطر اللي الاقتباس بتاعها مش موجود في المسودة بتتشال
 * (الموديل أحيانًا بيلخبط في نص السطر، والملاحظة من غير سطر ملهاش لازمة).
 */
function readLineNotes(v: unknown, path: string, draftText: string): LineNote[] {
  if (v === undefined || v === null) return [];
  const arr = asArray(v, path);
  const hay = squash(draftText);
  const out: LineNote[] = [];
  arr.forEach((item, i) => {
    const o = asObject(item, `${path}[${i}]`);
    const quote = asLine(o.quote, `${path}[${i}].quote`);
    const note = asLine(o.note, `${path}[${i}].note`);
    if (hay.includes(quote)) out.push({ quote, note });
  });
  return out;
}

/** بيرجّع تقرير لكل مسودة، بنفس ترتيب `drafts`. */
export function parseCritique(raw: string, drafts: Draft[]): DraftCritique[] {
  return guard<DraftCritique[]>("critique", () => {
    const root = asObject(parseModelJson(raw), "الرد");
    const arr = asArray(root.critiques, "critiques");
    if (arr.length !== drafts.length) {
      fail(`critiques: لازم ${drafts.length} تقارير بالظبط (جه ${arr.length})`);
    }

    const byId = new Map<number, DraftCritique>();
    arr.forEach((item, i) => {
      const p = `critiques[${i}]`;
      const o = asObject(item, p);
      const draftId = asId(o.draft_id, `${p}.draft_id`);
      const draft = drafts.find((d) => d.id === draftId);
      if (!draft) fail(`${p}.draft_id: ${draftId} مش رقم مسودة موجودة`);
      if (byId.has(draftId)) fail(`${p}.draft_id: ${draftId} متكرر`);

      const so = asObject(o.scores, `${p}.scores`);
      const scores = {} as Scores;
      for (const c of CRITERIA) {
        scores[c] = readScore(so[c], `${p}.scores.${c}`);
      }

      byId.set(draftId, {
        draftId,
        scores,
        strengths: asStringList(o.strengths, `${p}.strengths`),
        weaknesses: asStringList(o.weaknesses, `${p}.weaknesses`),
        lineNotes: readLineNotes(
          o.line_notes,
          `${p}.line_notes`,
          (draft as Draft).text,
        ),
      });
    });

    return drafts.map((d) => {
      const c = byId.get(d.id);
      if (!c) fail(`critiques: مفيش تقرير للمسودة ${d.id}`);
      return c as DraftCritique;
    });
  });
}

/* ------------------------------------------------------------------ */
/* الخطوة 4: إعادة الكتابة                                             */
/* ------------------------------------------------------------------ */

/**
 * النسخ بترجع بترتيب `selectedDraftIds` (الأعلى أولًا) مهما كان ترتيب الموديل.
 * `rank` بيتحسب من الترتيب ده.
 */
export function parseRewrite(
  raw: string,
  drafts: Draft[],
  selectedDraftIds: number[],
): FinalVersion[] {
  return guard<FinalVersion[]>("rewrite", () => {
    const root = asObject(parseModelJson(raw), "الرد");
    const arr = asArray(root.versions, "versions");
    if (arr.length !== selectedDraftIds.length) {
      fail(`versions: لازم ${selectedDraftIds.length} نسخ بالظبط (جه ${arr.length})`);
    }

    const byFrom = new Map<
      number,
      { title: string | null; text: string; note: string | null }
    >();
    arr.forEach((item, i) => {
      const p = `versions[${i}]`;
      const o = asObject(item, p);
      const from = asId(o.from_draft_id, `${p}.from_draft_id`);
      if (!selectedDraftIds.includes(from)) {
        fail(`${p}.from_draft_id: ${from} مش من المسودات المختارة (${selectedDraftIds.join(", ")})`);
      }
      if (byFrom.has(from)) fail(`${p}.from_draft_id: ${from} متكرر`);
      byFrom.set(from, {
        title: optionalLine(o.title, `${p}.title`),
        text: asBlock(o.text, `${p}.text`),
        note: optionalLine(o.note, `${p}.note`),
      });
    });

    const versions = selectedDraftIds.map((id, i): FinalVersion => {
      const v = byFrom.get(id);
      if (!v) fail(`versions: مفيش نسخة من المسودة ${id}`);
      const draft = drafts.find((d) => d.id === id);
      if (!draft) throw new Error(`المسودة ${id} مش موجودة في drafts`);
      const got = v as { title: string | null; text: string; note: string | null };
      return {
        rank: i + 1,
        fromDraftId: id,
        angleTitle: draft.angleTitle,
        title: got.title,
        text: got.text,
        note: got.note,
      };
    });

    const texts = new Set(versions.map((v) => squash(v.text)));
    if (texts.size !== versions.length) {
      fail("versions: النسختين بنفس النص، لازم يكونوا مختلفين");
    }
    return versions;
  });
}

/* ------------------------------------------------------------------ */
/* بدائل سطر                                                           */
/* ------------------------------------------------------------------ */

export function parseAlternatives(raw: string, originalLine: string): string[] {
  return guard<string[]>("line_alternatives", () => {
    const root = asObject(parseModelJson(raw), "الرد");
    const arr = asArray(root.alternatives, "alternatives");
    if (arr.length !== ALTERNATIVES_COUNT) {
      fail(`alternatives: لازم ${ALTERNATIVES_COUNT} بدائل بالظبط (جه ${arr.length})`);
    }

    const original = squash(originalLine);
    const alts = arr.map((item, i) => {
      const p = `alternatives[${i}]`;
      if (typeof item === "string" && /[\r\n]/.test(item.trim())) {
        fail(`${p}: البديل لازم يكون سطر واحد`);
      }
      const s = asLine(item, p);
      if (s === original) fail(`${p}: نفس السطر الأصلي`);
      return s;
    });

    if (new Set(alts).size !== alts.length) {
      fail("alternatives: في بدائل متكررة");
    }
    return alts;
  });
}

/* ------------------------------------------------------------------ */
/* تعديل نسخة كاملة                                                    */
/* ------------------------------------------------------------------ */

export function parseRevise(
  raw: string,
  original: { title: string | null; text: string },
): RevisedText {
  return guard<RevisedText>("revise", () => {
    const root = asObject(parseModelJson(raw), "الرد");
    const title = optionalLine(root.title, "title");
    const text = asBlock(root.text, "text");
    const note = optionalLine(root.note, "note");

    const sameText = squash(text) === squash(original.text);
    const sameTitle = (title ?? "") === (original.title ?? "");
    if (sameText && sameTitle) {
      fail("الموديل رجّع نفس النص من غير أي تعديل");
    }
    return { title, text, note };
  });
}
