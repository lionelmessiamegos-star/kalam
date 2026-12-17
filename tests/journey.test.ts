import { describe, expect, it } from "vitest";
import { createSseParser, type SseMessage } from "../src/lib/api";
import {
  INITIAL_JOURNEY,
  STEP_ORDER,
  applyStreamEvent,
  formatCost,
  formatResetTime,
  journeyProgress,
  validateAnswer,
  validateAuthForm,
  validateWriteText,
  type JourneyState,
} from "../src/lib/journey";

function collect(chunks: string[]): SseMessage[] {
  const messages: SseMessage[] = [];
  const parser = createSseParser((message) => messages.push(message));
  for (const chunk of chunks) parser.feed(chunk);
  parser.end();
  return messages;
}

describe("قارئ SSE في العميل", () => {
  it("بيقرأ أحداث كاملة وبيتجاهل نبضات التعليق", () => {
    const messages = collect([
      ": connected\n\n",
      'event: meta\ndata: {"type":"meta","mock":true}\n\n',
      ": ping\n\n",
      'event: done\ndata: {"type":"done"}\n\n',
    ]);
    expect(messages).toEqual([
      { event: "meta", data: '{"type":"meta","mock":true}' },
      { event: "done", data: '{"type":"done"}' },
    ]);
  });

  it("بيتعامل مع قطع مقسومة في النص ونهايات CRLF", () => {
    const messages = collect([
      "event: step_start\r\nda",
      'ta: {"type":"step_start","step":"draft"}\r\n\r\n',
      "event: brief\ndata: {\"a\":\ndata: 1}\n\n",
    ]);
    expect(messages[0]).toEqual({
      event: "step_start",
      data: '{"type":"step_start","step":"draft"}',
    });
    expect(messages[1].data).toBe('{"a":\n1}');
  });

  it("حدث من غير سطر فاضي أخير بيطلع عند end", () => {
    const messages = collect(['event: error\ndata: {"type":"error"}']);
    expect(messages).toEqual([{ event: "error", data: '{"type":"error"}' }]);
  });
});

function runEvents(events: Record<string, unknown>[]): JourneyState {
  return events.reduce<JourneyState>(
    (state, event) => applyStreamEvent(state, event as never),
    INITIAL_JOURNEY,
  );
}

const DONE_OUTCOME = {
  status: "done",
  brief: {
    format: "song",
    dialect: "egyptian",
    mood: "sad",
    length: "medium",
    audience: "general",
    topic: "أغنية عن الغربة",
    facts: [],
    placeholders: [],
    assumptions: [],
    angles: [{ id: 1, title: "زاوية", idea: "فكرة" }],
  },
  versions: [
    { rank: 1, angleTitle: "زاوية", title: "عنوان", text: "سطر", note: null },
    { rank: 2, angleTitle: "تانية", title: null, text: "سطرين", note: "ملحوظة" },
  ],
  cost: { costUsd: 0, inputTokens: 0, outputTokens: 0, estimated: true },
};

describe("حالة رحلة الكتابة", () => {
  it("بتمشي من meta لحد done بالخطوات والتقدم", () => {
    let state = runEvents([{ type: "meta", mock: true }, { type: "started" }]);
    expect(state.phase).toBe("streaming");
    expect(state.mock).toBe(true);

    state = applyStreamEvent(state, { type: "step_start", step: "draft" });
    expect(state.currentStep).toBe("draft");
    expect(journeyProgress(state)).toBeGreaterThan(0);

    state = applyStreamEvent(state, {
      type: "brief",
      brief: DONE_OUTCOME.brief,
    });
    expect(state.brief?.topic).toBe("أغنية عن الغربة");

    state = applyStreamEvent(state, { type: "step_done", step: "draft" });
    expect(state.completedSteps).toContain("draft");
    expect(state.currentStep).toBeNull();

    state = applyStreamEvent(state, { type: "done", outcome: DONE_OUTCOME });
    expect(state.phase).toBe("done");
    expect(state.completedSteps).toEqual([...STEP_ORDER]);
    expect(journeyProgress(state)).toBe(100);
    expect(state.outcome?.status).toBe("done");
  });

  it("سؤال التوضيح بيوقف الرحلة على مرحلة question", () => {
    const state = runEvents([
      { type: "meta", mock: false },
      { type: "question", question: "الأغنية لمين؟" },
      {
        type: "done",
        outcome: {
          status: "question",
          question: "الأغنية لمين؟",
          cost: DONE_OUTCOME.cost,
        },
      },
    ]);
    expect(state.phase).toBe("question");
    expect(state.question).toBe("الأغنية لمين؟");
  });

  it("حدث error بيطلع رسالته، وأحداث غريبة بتتتجاهل", () => {
    const before = runEvents([{ type: "meta", mock: true }]);
    expect(applyStreamEvent(before, { type: "banana" })).toBe(before);
    const failed = applyStreamEvent(before, {
      type: "error",
      message: "المزوّد مش بيرد.",
    });
    expect(failed.phase).toBe("error");
    expect(failed.errorMessage).toBe("المزوّد مش بيرد.");
  });

  it("نتيجة done مش مفهومة بتتحول لخطأ واضح", () => {
    const state = runEvents([
      { type: "meta", mock: true },
      { type: "done", outcome: { status: "done", versions: "لأ" } },
    ]);
    expect(state.phase).toBe("error");
  });
});

describe("التحقق من النماذج", () => {
  it("نموذج الحساب: إيميل وكلمة سر", () => {
    expect(
      validateAuthForm({ email: "", password: "", mode: "login" }),
    ).toMatchObject({ email: expect.any(String), password: expect.any(String) });
    expect(
      validateAuthForm({ email: "مش-إيميل", password: "12345678", mode: "login" })
        .email,
    ).toBeTruthy();
    // الدخول ما بيفرضش طول كلمة السر، التسجيل بيفرض 8 على الأقل.
    expect(
      validateAuthForm({ email: "a@b.co", password: "قصيرة", mode: "login" }),
    ).toEqual({});
    expect(
      validateAuthForm({ email: "a@b.co", password: "قصيرة", mode: "register" })
        .password,
    ).toBeTruthy();
    expect(
      validateAuthForm({
        email: "a@b.co",
        password: "كلمة-سر-طويلة",
        displayName: "أحمد",
        mode: "register",
      }),
    ).toEqual({});
  });

  it("طلب الكتابة والإجابة", () => {
    expect(validateWriteText("   ")).toBeTruthy();
    expect(validateWriteText("عايز هوك فيديو")).toBeNull();
    expect(validateWriteText("أ".repeat(4001))).toBeTruthy();
    expect(validateAnswer("")).toBeTruthy();
    expect(validateAnswer("لأمي")).toBeNull();
  });
});

describe("تنسيق التكلفة وموعد التجديد", () => {
  it("التجريبي بيقول مفيش تكلفة، والحقيقي بيقول تقديري", () => {
    expect(formatCost(DONE_OUTCOME.cost, true)).toContain("وضع تجريبي");
    const real = formatCost(
      { costUsd: 0.042, inputTokens: 10, outputTokens: 5, estimated: true },
      false,
    );
    expect(real).toContain("0.042");
    expect(real).toContain("تقديري");
  });

  it("موعد التجديد بصيغة قريبة", () => {
    const now = new Date("2026-12-17T20:00:00Z");
    expect(formatResetTime(null, now)).toBeNull();
    expect(formatResetTime("مش تاريخ", now)).toBeNull();
    expect(formatResetTime("2026-12-17T20:30:00Z", now)).toContain("30 دقيقة");
    expect(formatResetTime("2026-12-17T22:00:00Z", now)).toContain("ساعتين");
    expect(formatResetTime("2026-12-17T19:00:00Z", now)).toContain("دلوقتي");
  });
});
