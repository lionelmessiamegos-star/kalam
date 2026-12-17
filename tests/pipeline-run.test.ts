import { describe, expect, it } from "vitest";
import { mockReplyText, type MockStep } from "../src/server/pipeline/mock-replies";
import type { PromptSource } from "../src/server/pipeline/prompts";
import {
  runLineAlternatives,
  runPipeline,
  runRevise,
  type PipelineDeps,
} from "../src/server/pipeline/run";
import type { PipelineEvent } from "../src/server/pipeline/types";

const source: PromptSource = {
  principles: () => "مبادئ",
  stepPrompt: (name) => name,
  formatSections: () => "نوع",
  dialectSections: () => "لهجة",
  optionLists: () => ({
    formats: [{ id: "song", name: "أغنية" }],
    dialects: [{ id: "egyptian", name: "المصرية" }],
    lengths: [{ id: "medium", name: "متوسط" }],
    moods: [{ id: "sad", name: "حزين" }],
    audiences: [{ id: "general", name: "عام" }],
  }),
  revisionInstruction: () => "خليه أحزن",
};

function deps(overrides: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    source,
    allowed: {
      formats: ["song"], dialects: ["egyptian"], lengths: ["medium"],
      moods: ["sad"], audiences: ["general"],
    },
    policyFor: () => ({
      weights: { originality: 3, emotion: 3, rhythm: 2, rhyme: 2, dialect: 3, fit: 3 },
      skipped: [],
    }),
    callStep: async (step, messages) => ({
      text: mockReplyText(step as MockStep, {
        model: "mock",
        messages: [
          { role: "system", content: messages.system },
          { role: "user", content: messages.user },
        ],
      }),
      model: "mock", inputTokens: 10, outputTokens: 5, costUsd: 0.01,
    }),
    ...overrides,
  };
}

describe("pipeline run", () => {
  it("runs all steps, selects best, emits events and sums cost", async () => {
    const events: PipelineEvent[] = [];
    const out = await runPipeline(deps(), { text: "أغنية عن الغربة" }, {
      onEvent: (e) => events.push(e),
    });
    expect(out.status).toBe("done");
    if (out.status === "done") {
      expect(out.versions).toHaveLength(2);
      expect(out.selectedDraftIds).toHaveLength(2);
    }
    expect(out.steps).toHaveLength(4);
    expect(out.cost).toMatchObject({ inputTokens: 40, outputTokens: 20, estimated: true });
    expect(events.map((e) => e.type)).toContain("scored");
    expect(events.at(-1)?.type).toBe("done");
  });

  it("stops on question", async () => {
    let calls = 0;
    const out = await runPipeline(deps({
      callStep: async () => {
        calls++;
        return { text: '{"status":"question","question":"لمن؟"}', model: "m", inputTokens: 1, outputTokens: 1, costUsd: 0 };
      },
    }), { text: "تهنئة" });
    expect(out).toMatchObject({ status: "question", question: "لمن؟" });
    expect(calls).toBe(1);
  });

  it("retries schema failures", async () => {
    let attempts = 0;
    const base = deps();
    const out = await runLineAlternatives(deps({
      callStep: async (step, messages, attempt) => {
        attempts++;
        if (attempt === 1) return { text: "مش JSON", model: "m", inputTokens: 1, outputTokens: 1, costUsd: 0 };
        return base.callStep(step, messages, attempt);
      },
    }), { format: "song", dialect: "egyptian", fullText: "سطر\nأصلي", line: "أصلي" });
    expect(out.alternatives).toHaveLength(3);
    expect(attempts).toBe(2);
    expect(out.steps[0].attempts).toBe(2);
  });

  it("runs revise", async () => {
    const out = await runRevise(deps(), {
      format: "song", dialect: "egyptian", text: "نص أصلي", title: "عنوان",
      instruction: { kind: "preset", id: "sadder" },
    });
    expect(out.text).toContain("وضع تجريبي");
    expect(out.steps).toHaveLength(1);
  });
});
