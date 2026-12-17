import { describe, expect, it } from "vitest";

import type { CompletionRequest } from "../src/server/ai/provider";
import { MockProvider } from "../src/server/ai/providers/mock";
import {
  detectMockStep,
  mockCompletion,
} from "../src/server/pipeline/mock-replies";
import {
  parseAlternatives,
  parseCritique,
  parseDrafts,
  parseRevise,
  parseRewrite,
  parseUnderstand,
  type AllowedIds,
} from "../src/server/pipeline/schemas";
import type { Brief, Draft } from "../src/server/pipeline/types";

const allowed: AllowedIds = {
  formats: ["song", "rap"],
  dialects: ["egyptian"],
  moods: ["sad", "warm"],
  lengths: ["short", "medium", "long"],
  audiences: ["general", "teens"],
};

function request(system: string, user: string): CompletionRequest {
  return {
    model: "mock-local",
    expectJson: true,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };
}

const brief: Brief = {
  format: "song",
  dialect: "egyptian",
  mood: "sad",
  length: "medium",
  audience: "general",
  topic: "الغربة",
  facts: [],
  placeholders: [],
  assumptions: [],
  userAskedRhyme: false,
  userAskedRhythm: false,
  angles: [1, 2, 3, 4].map((id) => ({
    id,
    title: `زاوية ${id}`,
    idea: `فكرة ${id}`,
  })),
};

const drafts: Draft[] = [1, 2, 3, 4].map((id) => ({
  id,
  angleTitle: `زاوية ${id}`,
  title: `عنوان ${id}`,
  text: `نص المسودة ${id}`,
}));

describe("mock-replies", () => {
  it("بيعرّف خطوات الخط من رسالة النظام", () => {
    expect(
      detectMockStep(request("أنت كاتب المسودات في خط الكتابة", "x")),
    ).toBe("draft");
    expect(detectMockStep(request("نظام عام", "x"))).toBeNull();
  });

  it("رد الفهم بيعدّي من parseUnderstand وبيحترم الاختيارات", () => {
    const req = request(
      "أنت الخطوة الأولى في خط الكتابة",
      [
        "=== اختيارات المستخدم ===",
        "النوع (format): rap (راب)",
        "اللهجة (dialect): egyptian (المصرية)",
        "المزاج (mood): warm (دافئ)",
        "الطول (length): short (قصير)",
        "الجمهور (audience): teens (مراهقين)",
        "",
        "=== طلب المستخدم ===",
        "<<<",
        "عايز راب عن الشغل",
        ">>>",
      ].join("\n"),
    );
    const result = mockCompletion("understand_brainstorm", req);
    const parsed = parseUnderstand(result.text, allowed);
    expect(parsed.kind).toBe("ready");
    if (parsed.kind === "ready") {
      expect(parsed.brief.format).toBe("rap");
      expect(parsed.brief.mood).toBe("warm");
      expect(parsed.brief.angles).toHaveLength(4);
    }
    expect(result.usage.inputTokens).toBeGreaterThan(0);
    expect(result.usage.outputTokens).toBeGreaterThan(0);
    expect(result.usage).not.toHaveProperty("promptTokens");
    expect(result.usage).not.toHaveProperty("completionTokens");
  });

  it("ردود المسودات والمحرر وإعادة الكتابة بتعدّي من الـschemas", () => {
    const draftText = mockCompletion(
      "draft",
      request("أنت كاتب المسودات في خط الكتابة", "طلب"),
    ).text;
    expect(parseDrafts(draftText, brief)).toHaveLength(4);

    const critiqueText = mockCompletion(
      "critique",
      request("أنت المحرر الصارم في خط الكتابة", "طلب"),
    ).text;
    expect(parseCritique(critiqueText, drafts)).toHaveLength(4);

    const rewriteText = mockCompletion(
      "rewrite",
      request(
        "أنت كاتب النسخ النهائية في خط الكتابة",
        "=== المسودتان المختارتان ===\nالمسودة 3 — زاوية: ج\nالمسودة 1 — زاوية: أ",
      ),
    ).text;
    const versions = parseRewrite(rewriteText, drafts, [3, 1]);
    expect(versions.map((v) => v.fromDraftId)).toEqual([3, 1]);
  });

  it("بدائل السطر والتعديل بيعدّوا من الـschemas", () => {
    const alternativesText = mockCompletion(
      "line_alternatives",
      request(
        "أنت كاتب البدائل في منصة كلام",
        "=== السطر المطلوب ===\n<<<\nسطر أصلي\n>>>",
      ),
    ).text;
    expect(parseAlternatives(alternativesText, "سطر أصلي")).toHaveLength(3);

    const reviseText = mockCompletion(
      "revise",
      request(
        "أنت محرر التعديلات في منصة كلام",
        "=== النسخة الحالية ===\nالعنوان: عنواني\nالنص:\n<<<\nنص أصلي\n>>>",
      ),
    ).text;
    const revised = parseRevise(reviseText, {
      title: "عنواني",
      text: "نص أصلي",
    });
    expect(revised.text).toContain("نص أصلي");
    expect(revised.text).not.toBe("نص أصلي");
  });

  it("MockProvider بيستخدم ردود الخط ويسيب الرد العام لغيرها", async () => {
    const provider = new MockProvider();
    const pipeline = await provider.complete(
      request("أنت كاتب المسودات في خط الكتابة", "طلب"),
    );
    expect(parseDrafts(pipeline.text, brief)).toHaveLength(4);
    expect(pipeline.usage.inputTokens).toBeGreaterThan(0);
    expect(pipeline.usage.outputTokens).toBeGreaterThan(0);

    const generic = await provider.complete(request("نظام عام", "سلام"));
    expect(JSON.parse(generic.text).mock).toBe(true);
  });
});
