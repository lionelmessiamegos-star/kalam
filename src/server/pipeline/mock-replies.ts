/**
 * ردود تجريبية لخط الكتابة (المرحلة 3).
 *
 * الهدف إن الخط كله يشتغل ويتختبر من غير مفتاح AI ومن غير شبكة،
 * وكل رد هنا مطابق لشكل JSON اللي schemas.ts بتتحقق منه، وعليه
 * علامة «وضع تجريبي» عشان ما يتقدّمش أبدًا ككتابة حقيقية.
 */

import type {
  CompletionRequest,
  CompletionResult,
  TokenUsage,
} from "../ai/provider";
import type { PromptStep } from "./prompts";
import { ALTERNATIVES_COUNT, DRAFT_COUNT, FINAL_COUNT } from "./types";

export type MockStep = PromptStep;

/** نفس علامة MockProvider، من غير import دائري بين الملفين. */
export const MOCK_REPLY_LABEL = "وضع تجريبي";
const MOCK_LABEL = MOCK_REPLY_LABEL;

const STEP_MARKERS: readonly (readonly [MockStep, readonly string[]])[] = [
  [
    "understand_brainstorm",
    ["01-understand-brainstorm", "أنت الخطوة الأولى في خط الكتابة"],
  ],
  ["draft", ["02-draft", "أنت كاتب المسودات في خط الكتابة"]],
  ["critique", ["03-critique", "أنت المحرر الصارم في خط الكتابة"]],
  ["rewrite", ["04-rewrite", "أنت كاتب النسخ النهائية في خط الكتابة"]],
  ["line_alternatives", ["line-alternatives", "أنت كاتب البدائل في منصة"]],
  ["revise", ["revise.md", "أنت محرر التعديلات في منصة"]],
];

/** يعرّف خطوة الخط من رسالة النظام، أو يرجّع null لطلب مش من الخط. */
export function detectMockStep(request: CompletionRequest): MockStep | null {
  const system = request.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
  for (const [step, markers] of STEP_MARKERS) {
    if (markers.some((marker) => system.includes(marker))) return step;
  }
  return null;
}

function allText(request: CompletionRequest): string {
  return request.messages.map((m) => m.content).join("\n\n");
}

function userText(request: CompletionRequest): string {
  return request.messages
    .filter((m) => m.role === "user")
    .map((m) => m.content)
    .join("\n\n");
}

function squash(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** آخر نص محطوط بين <<< و >>> في قسم معيّن، لو موجود. */
function fencedInSection(text: string, section: string): string | null {
  const start = text.indexOf(`=== ${section} ===`);
  if (start === -1) return null;
  const rest = text.slice(start);
  const match = /<<<\n([\s\S]*?)\n>>>/.exec(rest);
  return match?.[1]?.trim() || null;
}

function choice(text: string, key: string, fallback: string): string {
  const patterns = [
    new RegExp(`\\(${key}\\):\\s*([a-z][a-z0-9_]*)\\s*\\(`),
    new RegExp(`^${key}:\\s*([a-z][a-z0-9_]*)\\s*\\(`, "m"),
  ];
  for (const pattern of patterns) {
    const value = pattern.exec(text)?.[1];
    if (value) return value;
  }
  return fallback;
}

function understandReply(request: CompletionRequest): unknown {
  const user = userText(request);
  const asked = fencedInSection(user, "طلب المستخدم") ?? "طلب كتابة";
  const topic = squash(asked).slice(0, 160) || "طلب كتابة";
  const mood = choice(user, "mood", "");
  return {
    status: "ready",
    brief: {
      format: choice(user, "format", "song"),
      dialect: choice(user, "dialect", "egyptian"),
      mood: mood === "" ? null : mood,
      length: choice(user, "length", "medium"),
      audience: choice(user, "audience", "general"),
      topic: `[${MOCK_LABEL}] ${topic}`,
      facts: [],
      placeholders: [],
      assumptions: ["رد تجريبي ثابت لاختبار خط الكتابة."],
      user_asked_rhyme: false,
      user_asked_rhythm: false,
      angles: [
        { title: "زاوية تجريبية أولى", idea: "صورة قريبة من الحياة اليومية." },
        { title: "زاوية تجريبية ثانية", idea: "ذكرى صغيرة تكشف الإحساس." },
        { title: "زاوية تجريبية ثالثة", idea: "حوار قصير بصوت المتكلم." },
        { title: "زاوية تجريبية رابعة", idea: "نهاية مفتوحة على أمل هادئ." },
      ],
    },
  };
}

function draftReply(): unknown {
  const openings = [
    "واقف على باب الحكاية وقلبي بيعدّ الخطاوي",
    "في آخر الليل سمعت صوتك جاي من بعيد",
    "كتبت اسمك على ورقة وخبّيتها في جيبي",
    "الشارع فاضي إلا من ضلّي وذكرياتي",
  ];
  return {
    drafts: Array.from({ length: DRAFT_COUNT }, (_, i) => ({
      title: `[${MOCK_LABEL}] مسودة ${i + 1}`,
      text: [
        openings[i],
        `دي مسودة تجريبية رقم ${i + 1} لاختبار الخط بس`,
        "مش كتابة حقيقية ولا تصلح للنشر",
      ].join("\n"),
    })),
  };
}

function critiqueReply(): unknown {
  const base = [
    [7, 8, 6, 6, 8, 8],
    [6, 7, 7, 6, 7, 7],
    [8, 7, 6, 7, 8, 7],
    [6, 6, 8, 7, 7, 6],
  ];
  return {
    critiques: base.map((scores, i) => ({
      draft_id: i + 1,
      scores: {
        originality: scores[0],
        emotion: scores[1],
        rhythm: scores[2],
        rhyme: scores[3],
        dialect: scores[4],
        fit: scores[5],
      },
      strengths: ["وضوح تجريبي في الفكرة."],
      weaknesses: ["يحتاج كتابة حقيقية بدل النص التجريبي."],
      line_notes: [],
    })),
  };
}

function selectedDraftIds(request: CompletionRequest): number[] {
  const user = userText(request);
  const start = user.indexOf("=== المسودتان المختارتان ===");
  const section = start === -1 ? user : user.slice(start);
  const ids: number[] = [];
  for (const match of section.matchAll(/المسودة\s+(\d+)\s+—/g)) {
    const id = Number(match[1]);
    if (Number.isInteger(id) && !ids.includes(id)) ids.push(id);
    if (ids.length === FINAL_COUNT) break;
  }
  return ids.length === FINAL_COUNT ? ids : [1, 2];
}

function rewriteReply(request: CompletionRequest): unknown {
  return {
    versions: selectedDraftIds(request).map((id, i) => ({
      from_draft_id: id,
      title: `[${MOCK_LABEL}] نسخة ${i + 1}`,
      text: [
        `دي النسخة التجريبية ${i + 1} المبنية على المسودة ${id}`,
        "اتكتبت لاختبار خط الكتابة من أوله لآخره",
        "مش كتابة حقيقية ولا تصلح للنشر",
      ].join("\n"),
      note: "نسخة تجريبية لاختبار إعادة الكتابة.",
    })),
  };
}

function alternativesReply(request: CompletionRequest): unknown {
  const original =
    fencedInSection(userText(request), "السطر المطلوب") ?? "السطر الأصلي";
  const candidates = [
    `[${MOCK_LABEL}] بديل أول للسطر المطلوب`,
    `[${MOCK_LABEL}] بديل ثانٍ بصورة مختلفة`,
    `[${MOCK_LABEL}] بديل ثالث بنبرة أهدى`,
  ].filter((line) => squash(line) !== squash(original));
  while (candidates.length < ALTERNATIVES_COUNT) {
    candidates.push(`[${MOCK_LABEL}] بديل إضافي ${candidates.length + 1}`);
  }
  return { alternatives: candidates.slice(0, ALTERNATIVES_COUNT) };
}

function reviseReply(request: CompletionRequest): unknown {
  const user = userText(request);
  const current = fencedInSection(user, "النسخة الحالية") ?? "نص تجريبي";
  const titleMatch = /العنوان:\s*(.+)/.exec(user);
  const title = titleMatch?.[1]?.trim();
  return {
    title: title && title !== "بلا عنوان" ? title : `[${MOCK_LABEL}] عنوان معدّل`,
    text: `${current}\n[${MOCK_LABEL}] سطر مضاف لإثبات إن التعديل اشتغل.`,
    note: "تعديل تجريبي لاختبار الخط.",
  };
}

/** نص JSON التجريبي المناسب لخطوة معيّنة. */
export function mockReplyText(
  step: MockStep,
  request: CompletionRequest,
): string {
  const reply =
    step === "understand_brainstorm"
      ? understandReply(request)
      : step === "draft"
        ? draftReply()
        : step === "critique"
          ? critiqueReply()
          : step === "rewrite"
            ? rewriteReply(request)
            : step === "line_alternatives"
              ? alternativesReply(request)
              : reviseReply(request);
  return JSON.stringify(reply);
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * نتيجة إكمال تجريبية كاملة.
 * أسماء الاستخدام هي inputTokens/outputTokens زي TokenUsage في provider.ts.
 */
export function mockCompletion(
  step: MockStep,
  request: CompletionRequest,
): CompletionResult {
  const text = mockReplyText(step, request);
  const usage: TokenUsage = {
    inputTokens: estimateTokens(allText(request)),
    outputTokens: estimateTokens(text),
  };
  return {
    text,
    usage,
    model: request.model || "mock-local",
    provider: "mock",
    isMock: true,
  };
}
