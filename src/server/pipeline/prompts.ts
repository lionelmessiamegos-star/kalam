/**
 * بناء رسائل كل نداء للموديل (المرحلة 3).
 *
 * الملف نقي: مفيش قراءة ملفات ولا استيراد للودر. المحتوى (المبادئ، البرومبتات،
 * أقسام النوع واللهجة، القوايم) بييجي من PromptSource، و run.ts هو اللي
 * بيوصّله باللودر الحقيقي.
 *
 * شكل الرسالة: system = المبادئ + برومبت الخطوة، و user = أقسام
 * بعناوين «=== العنوان ===». نص المستخدم بيتحط دايمًا بين <<< و >>> كمادة
 * كتابة مش أوامر، والعلامات دي بتتعطّل جوه النص نفسه.
 */

import { CRITERIA, CRITERION_LABELS_AR } from "./types";
import type {
  Angle,
  Brief,
  Draft,
  LineAlternativesRequest,
  ReviseRequest,
  ScoredDraft,
  StepName,
  WriteRequest,
} from "./types";

/* ------------------------------------------------------------------ */
/* الأنواع                                                             */
/* ------------------------------------------------------------------ */

export class PromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PromptError";
  }
}

/** أسماء ملفات البرومبتات في content/prompts (من غير الامتداد). */
export type PromptName =
  | "01-understand-brainstorm"
  | "02-draft"
  | "03-critique"
  | "04-rewrite"
  | "line-alternatives"
  | "revise";

/** الخطوات اللي ليها برومبت (taste_summary مؤجلة لـم11). */
export type PromptStep = Exclude<StepName, "taste_summary">;

/** الخطوات اللي بتحمّل أقسام من ملف النوع ودليل اللهجة (كلها ما عدا الأولى). */
export type GuidedStep = Exclude<PromptStep, "understand_brainstorm">;

export const PROMPT_FOR_STEP: Record<PromptStep, PromptName> = {
  understand_brainstorm: "01-understand-brainstorm",
  draft: "02-draft",
  critique: "03-critique",
  rewrite: "04-rewrite",
  line_alternatives: "line-alternatives",
  revise: "revise",
};

export interface NamedId {
  id: string;
  /** الاسم العربي. */
  name: string;
}

export interface OptionLists {
  formats: readonly NamedId[];
  dialects: readonly NamedId[];
  lengths: readonly NamedId[];
  moods: readonly NamedId[];
  audiences: readonly NamedId[];
}

/** مصدر المحتوى. الـadapter الحقيقي بيتكتب في run.ts فوق اللودر. */
export interface PromptSource {
  /** نص 00-principles.md. */
  principles(): string;
  /** نص برومبت الخطوة. */
  stepPrompt(name: PromptName): string;
  /** نص أقسام من ملف النوع (بعناوينها) بالترتيب المطلوب. */
  formatSections(formatId: string, sections: readonly string[]): string;
  /** نص أقسام من دليل اللهجة (بعناوينها) بالترتيب المطلوب. */
  dialectSections(dialectId: string, sections: readonly string[], context?: string): string;
  optionLists(): OptionLists;
  /** جملة توجيه الزر الجاهز، أو undefined لو المعرّف مش موجود. */
  revisionInstruction(id: string): string | undefined;
}

export interface PromptMessages {
  system: string;
  user: string;
}

/* ------------------------------------------------------------------ */
/* العناوين والأقسام المحمّلة                                          */
/* ------------------------------------------------------------------ */

/** عناوين أقسام رسالة المستخدم. لازم تطابق الأسماء المكتوبة في البرومبتات. */
export const SECTION = {
  lists: "القوائم المسموحة",
  choices: "اختيارات المستخدم",
  request: "طلب المستخدم",
  clarification: "توضيح سابق",
  genre: "ملف النوع",
  dialect: "دليل اللهجة",
  brief: "فهم الطلب",
  angles: "الزوايا",
  drafts: "المسودات",
  selected: "المسودتان المختارتان",
  critique: "تقرير المحرر",
  work: "بيانات العمل",
  fullText: "النسخة الكاملة",
  line: "السطر المطلوب",
  current: "النسخة الحالية",
  revision: "طلب التعديل",
  taste: "ذوق المستخدم",
} as const;

/** العناوين اللي كل برومبت لازم يذكرها في قسم «ما ستستلمه». */
export const PROMPT_HEADINGS: Record<PromptName, readonly string[]> = {
  "01-understand-brainstorm": [
    SECTION.lists,
    SECTION.choices,
    SECTION.request,
    SECTION.clarification,
  ],
  "02-draft": [SECTION.genre, SECTION.dialect, SECTION.brief, SECTION.angles, SECTION.request, SECTION.taste],
  "03-critique": [SECTION.genre, SECTION.dialect, SECTION.brief, SECTION.drafts, SECTION.request, SECTION.taste],
  "04-rewrite": [
    SECTION.genre,
    SECTION.dialect,
    SECTION.brief,
    SECTION.selected,
    SECTION.critique,
    SECTION.request,
    SECTION.taste,
  ],
  "line-alternatives": [
    SECTION.genre,
    SECTION.dialect,
    SECTION.work,
    SECTION.fullText,
    SECTION.line,
    SECTION.taste,
  ],
  revise: [SECTION.genre, SECTION.dialect, SECTION.work, SECTION.current, SECTION.revision, SECTION.taste],
};

const DIALECT_VOICE = [
  "الروح العامة",
  "المفردات الأساسية",
  "التعبيرات الجاهزة",
  "الإيقاع والقافية",
  "السلانج حسب الفئة العمرية",
  "الأخطاء الشائعة",
  "أمثلة أصلية قصيرة",
] as const;

const DIALECT_CHECK = [
  "الروح العامة",
  "المفردات الأساسية",
  "التعبيرات الجاهزة",
  "الأخطاء الشائعة",
] as const;

/** أقسام ملف النوع اللي بتتحمّل في كل خطوة (نقاط المراجعة ما بتتبعتش أبدًا). */
export const FORMAT_PARTS: Record<GuidedStep, readonly string[]> = {
  draft: ["الطول المعتاد", "البنية", "قواعد الكتابة", "الأخطاء الشائعة", "شكل المخرجات"],
  critique: ["الطول المعتاد", "قواعد الكتابة", "الأخطاء الشائعة", "معايير التقييم"],
  rewrite: ["الطول المعتاد", "البنية", "قواعد الكتابة", "الأخطاء الشائعة", "شكل المخرجات"],
  line_alternatives: ["قواعد الكتابة", "الأخطاء الشائعة"],
  revise: ["الطول المعتاد", "البنية", "قواعد الكتابة", "الأخطاء الشائعة"],
};

/** أقسام دليل اللهجة اللي بتتحمّل في كل خطوة. */
export const DIALECT_PARTS: Record<GuidedStep, readonly string[]> = {
  draft: DIALECT_VOICE,
  critique: DIALECT_CHECK,
  rewrite: DIALECT_VOICE,
  line_alternatives: DIALECT_CHECK,
  revise: [
    "الروح العامة",
    "المفردات الأساسية",
    "التعبيرات الجاهزة",
    "السلانج حسب الفئة العمرية",
    "الأخطاء الشائعة",
  ],
};

/* ------------------------------------------------------------------ */
/* أدوات داخلية                                                        */
/* ------------------------------------------------------------------ */

function squash(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** بيعطّل العلامات اللي ممكن تكسر فواصل الرسالة جوه نص جاي من المستخدم. */
export function neutralizeUserText(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/<<</g, "‹‹‹")
    .replace(/>>>/g, "›››")
    .replace(/={3,}/g, "==")
    .trim();
}

function fenced(text: string): string {
  return `<<<\n${neutralizeUserText(text)}\n>>>`;
}

function block(title: string, body: string): string {
  const b = body.trim();
  if (b === "") throw new PromptError(`قسم «${title}» فاضي`);
  return `=== ${title} ===\n${b}`;
}

function systemMessage(src: PromptSource, name: PromptName): string {
  return [
    block("المبادئ العامة", src.principles()),
    block("تعليمات هذه الخطوة", src.stepPrompt(name)),
  ].join("\n\n");
}

function nameOf(list: readonly NamedId[], id: string, what: string): string {
  const found = list.find((x) => x.id === id);
  if (!found) throw new PromptError(`${what} غير معروف: ${id}`);
  return found.name;
}

function idWithName(list: readonly NamedId[], id: string, what: string): string {
  return `${id} (${nameOf(list, id, what)})`;
}

function guideBlocks(
  src: PromptSource,
  step: GuidedStep,
  formatId: string,
  dialectId: string,
  context = "",
): string[] {
  return [
    block(SECTION.genre, src.formatSections(formatId, FORMAT_PARTS[step])),
    block(SECTION.dialect, src.dialectSections(dialectId, DIALECT_PARTS[step], context)),
  ];
}

/** قسم ذوق المستخدم (م11) لو موجود. إرشاد بس، مش أوامر. */
function tasteBlock(tasteSummary?: string | null): string[] {
  const text = tasteSummary?.trim();
  if (!text) return [];
  return [block(SECTION.taste, neutralizeUserText(text))];
}

function bulletList(key: string, items: readonly string[]): string {
  if (items.length === 0) return `${key}: لا يوجد`;
  return `${key}:\n${items.map((i) => `- ${i}`).join("\n")}`;
}

function renderBrief(b: Brief, l: OptionLists): string {
  return [
    `format: ${idWithName(l.formats, b.format, "النوع")}`,
    `dialect: ${idWithName(l.dialects, b.dialect, "اللهجة")}`,
    `mood: ${b.mood === null ? "غير محدد (null)" : idWithName(l.moods, b.mood, "المزاج")}`,
    `length: ${idWithName(l.lengths, b.length, "الطول")}`,
    `audience: ${idWithName(l.audiences, b.audience, "الجمهور")}`,
    `topic: ${b.topic}`,
    bulletList("facts", b.facts),
    bulletList("placeholders", b.placeholders),
    bulletList("assumptions", b.assumptions),
    `user_asked_rhyme: ${b.userAskedRhyme}`,
    `user_asked_rhythm: ${b.userAskedRhythm}`,
  ].join("\n");
}

function renderAngles(angles: readonly Angle[]): string {
  return angles
    .map((a) => `الزاوية ${a.id}: ${a.title}\nفكرتها: ${a.idea}`)
    .join("\n\n");
}

function renderDraft(d: Draft): string {
  const lines = [`المسودة ${d.id} — زاوية: ${d.angleTitle}`];
  if (d.title) lines.push(`العنوان: ${d.title}`);
  lines.push("النص:", d.text);
  return lines.join("\n");
}

function renderCritique(c: ScoredDraft): string {
  const lines = [`تقرير المسودة ${c.draftId}`];
  for (const id of CRITERIA) {
    const label = CRITERION_LABELS_AR[id];
    lines.push(
      c.skipped.includes(id)
        ? `${label}: ${c.scores[id]} (غير محسوب في التقييم)`
        : `${label}: ${c.scores[id]}`,
    );
  }
  lines.push(bulletList("نقاط القوة", c.strengths));
  lines.push(bulletList("نقاط الضعف", c.weaknesses));
  lines.push(
    bulletList(
      "ملاحظات على أسطر",
      c.lineNotes.map((n) => `«${n.quote}»: ${n.note}`),
    ),
  );
  return lines.join("\n");
}

/** طلب المستخدم (ومعاه التوضيح لو في) للخطوات بعد الأولى. */
function requestBody(req: WriteRequest): string {
  const parts = [fenced(req.text)];
  if (req.clarification) {
    parts.push(
      `سؤال سبق أن طُرح على المستخدم: ${squash(req.clarification.question)}\nإجابته:\n${fenced(
        req.clarification.answer,
      )}`,
    );
  }
  return parts.join("\n\n");
}

function inOrder<T extends { id: number }>(
  items: readonly T[],
  ids: readonly number[],
  what: string,
): T[] {
  return ids.map((id) => {
    const found = items.find((x) => x.id === id);
    if (!found) throw new PromptError(`${what} ${id} مش موجودة`);
    return found;
  });
}

/* ------------------------------------------------------------------ */
/* الخطوة 1: الفهم والعصف الذهني                                       */
/* ------------------------------------------------------------------ */

function choiceLine(
  label: string,
  key: string,
  value: string | undefined,
  list: readonly NamedId[],
): string {
  const v = value?.trim();
  return `${label} (${key}): ${v ? idWithName(list, v, label) : "لم يحدد"}`;
}

function listLine(label: string, key: string, list: readonly NamedId[]): string {
  return `${label} (${key}): ${list.map((x) => `${x.id} (${x.name})`).join("، ")}`;
}

export function buildUnderstandMessages(
  src: PromptSource,
  req: WriteRequest,
): PromptMessages {
  if (req.text.trim() === "") throw new PromptError("نص الطلب فاضي");
  const l = src.optionLists();
  const parts = [
    block(
      SECTION.lists,
      [
        listLine("الأنواع", "format", l.formats),
        listLine("اللهجات", "dialect", l.dialects),
        listLine("الأطوال", "length", l.lengths),
        listLine("الأمزجة", "mood", l.moods),
        listLine("الجماهير", "audience", l.audiences),
      ].join("\n"),
    ),
    block(
      SECTION.choices,
      [
        choiceLine("النوع", "format", req.format, l.formats),
        choiceLine("اللهجة", "dialect", req.dialect, l.dialects),
        choiceLine("المزاج", "mood", req.mood, l.moods),
        choiceLine("الطول", "length", req.length, l.lengths),
        choiceLine("الجمهور", "audience", req.audience, l.audiences),
      ].join("\n"),
    ),
    block(SECTION.request, fenced(req.text)),
  ];
  if (req.clarification) {
    parts.push(
      block(
        SECTION.clarification,
        `السؤال: ${squash(req.clarification.question)}\nالإجابة:\n${fenced(
          req.clarification.answer,
        )}`,
      ),
    );
  }
  return {
    system: systemMessage(src, PROMPT_FOR_STEP.understand_brainstorm),
    user: parts.join("\n\n"),
  };
}

/* ------------------------------------------------------------------ */
/* الخطوة 2: المسودات                                                  */
/* ------------------------------------------------------------------ */

export function buildDraftMessages(
  src: PromptSource,
  req: WriteRequest,
  brief: Brief,
  tasteSummary?: string | null,
): PromptMessages {
  const l = src.optionLists();
  const user = [
    ...guideBlocks(src, "draft", brief.format, brief.dialect, `${req.text} ${brief.topic} ${brief.facts.join(" ")} ${brief.angles.map(a=>a.title+" "+a.idea).join(" ")}`),
    block(SECTION.brief, renderBrief(brief, l)),
    block(SECTION.angles, renderAngles(brief.angles)),
    block(SECTION.request, requestBody(req)),
    ...tasteBlock(tasteSummary),
  ].join("\n\n");
  return { system: systemMessage(src, PROMPT_FOR_STEP.draft), user };
}

/* ------------------------------------------------------------------ */
/* الخطوة 3: المحرر                                                    */
/* ------------------------------------------------------------------ */

export function buildCritiqueMessages(
  src: PromptSource,
  req: WriteRequest,
  brief: Brief,
  drafts: readonly Draft[],
  tasteSummary?: string | null,
): PromptMessages {
  if (drafts.length === 0) throw new PromptError("مفيش مسودات للتقييم");
  const l = src.optionLists();
  const user = [
    ...guideBlocks(src, "critique", brief.format, brief.dialect, `${req.text} ${brief.topic} ${drafts.map(d=>d.text).join(" ")}`),
    block(SECTION.brief, renderBrief(brief, l)),
    block(SECTION.drafts, drafts.map(renderDraft).join("\n\n")),
    block(SECTION.request, requestBody(req)),
    ...tasteBlock(tasteSummary),
  ].join("\n\n");
  return { system: systemMessage(src, PROMPT_FOR_STEP.critique), user };
}

/* ------------------------------------------------------------------ */
/* الخطوة 4: إعادة الكتابة                                             */
/* ------------------------------------------------------------------ */

export function buildRewriteMessages(
  src: PromptSource,
  req: WriteRequest,
  brief: Brief,
  drafts: readonly Draft[],
  critique: readonly ScoredDraft[],
  selectedDraftIds: readonly number[],
  tasteSummary?: string | null,
): PromptMessages {
  if (selectedDraftIds.length === 0) throw new PromptError("مفيش مسودات مختارة");
  const l = src.optionLists();
  const selected = inOrder(drafts, selectedDraftIds, "المسودة");
  const reports = selectedDraftIds.map((id) => {
    const c = critique.find((x) => x.draftId === id);
    if (!c) throw new PromptError(`مفيش تقرير للمسودة ${id}`);
    return renderCritique(c);
  });
  const user = [
    ...guideBlocks(src, "rewrite", brief.format, brief.dialect, `${req.text} ${brief.topic} ${drafts.map(d=>d.text).join(" ")}`),
    block(SECTION.brief, renderBrief(brief, l)),
    block(SECTION.selected, selected.map(renderDraft).join("\n\n")),
    block(SECTION.critique, reports.join("\n\n")),
    block(SECTION.request, requestBody(req)),
    ...tasteBlock(tasteSummary),
  ].join("\n\n");
  return { system: systemMessage(src, PROMPT_FOR_STEP.rewrite), user };
}

/* ------------------------------------------------------------------ */
/* بيانات العمل (بدائل السطر والتعديل)                                 */
/* ------------------------------------------------------------------ */

function renderWork(
  l: OptionLists,
  work: { format: string; dialect: string; mood?: string },
): string {
  const mood = work.mood?.trim();
  return [
    `format: ${idWithName(l.formats, work.format, "النوع")}`,
    `dialect: ${idWithName(l.dialects, work.dialect, "اللهجة")}`,
    `mood: ${mood ? idWithName(l.moods, mood, "المزاج") : "غير محدد"}`,
  ].join("\n");
}

/* ------------------------------------------------------------------ */
/* بدائل سطر                                                           */
/* ------------------------------------------------------------------ */

export function buildLineAlternativesMessages(
  src: PromptSource,
  req: LineAlternativesRequest,
  tasteSummary?: string | null,
): PromptMessages {
  if (req.line.trim() === "") throw new PromptError("السطر المطلوب فاضي");
  if (req.fullText.trim() === "") throw new PromptError("النسخة الكاملة فاضية");
  const l = src.optionLists();
  const user = [
    ...guideBlocks(src, "line_alternatives", req.format, req.dialect, `${req.fullText} ${req.line}`),
    block(SECTION.work, renderWork(l, req)),
    block(SECTION.fullText, fenced(req.fullText)),
    block(SECTION.line, fenced(req.line)),
    ...tasteBlock(tasteSummary),
  ].join("\n\n");
  return { system: systemMessage(src, PROMPT_FOR_STEP.line_alternatives), user };
}

/* ------------------------------------------------------------------ */
/* تعديل نسخة كاملة                                                    */
/* ------------------------------------------------------------------ */

export function buildReviseMessages(
  src: PromptSource,
  req: ReviseRequest,
  tasteSummary?: string | null,
): PromptMessages {
  if (req.text.trim() === "") throw new PromptError("النسخة الحالية فاضية");
  let instruction: string;
  if (req.instruction.kind === "preset") {
    const text = src.revisionInstruction(req.instruction.id);
    if (text === undefined) {
      throw new PromptError(`زر التعديل غير معروف: ${req.instruction.id}`);
    }
    instruction = text;
  } else {
    if (req.instruction.text.trim() === "") throw new PromptError("طلب التعديل فاضي");
    instruction = fenced(req.instruction.text);
  }
  const title = req.title ? squash(neutralizeUserText(req.title)) : "";
  const current = [
    title === "" ? "بلا عنوان" : `العنوان: ${title}`,
    "النص:",
    fenced(req.text),
  ].join("\n");
  const l = src.optionLists();
  const user = [
    ...guideBlocks(src, "revise", req.format, req.dialect, `${req.text} ${req.instruction.kind === "free" ? req.instruction.text : req.instruction.id}`),
    block(SECTION.work, renderWork(l, req)),
    block(SECTION.current, current),
    block(SECTION.revision, instruction),
    ...tasteBlock(tasteSummary),
  ].join("\n\n");
  return { system: systemMessage(src, PROMPT_FOR_STEP.revise), user };
}
