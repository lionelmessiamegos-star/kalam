import { describe, expect, it } from "vitest";

import { CliUsageError, formatOutcome, parseArgs } from "../scripts/write";
import type { PipelineQuestion } from "../src/server/pipeline/types";

describe("write CLI", () => {
  it("parses request, choices, clarification, and flags", () => {
    const parsed = parseArgs([
      "--mock",
      "--json",
      "--format=song",
      "--mood",
      "sad",
      "--clarification-question=لمين؟",
      "--clarification-answer=لأمي",
      "أغنية",
      "عن الغربة",
    ]);

    expect(parsed).toMatchObject({ mock: true, json: true, dryRun: false });
    expect(parsed.request).toEqual({
      text: "أغنية عن الغربة",
      format: "song",
      mood: "sad",
      clarification: { question: "لمين؟", answer: "لأمي" },
    });
  });

  it("rejects unknown flags and incomplete clarification", () => {
    expect(() => parseArgs(["--wat", "طلب"])).toThrow(CliUsageError);
    expect(() => parseArgs(["--clarification-answer=ج", "طلب"])).toThrow(
      "لازم يتبعتوا مع بعض",
    );
    expect(() => parseArgs([])).toThrow("اكتب طلب الكتابة");
  });

  it("formats a question outcome with a rerun hint", () => {
    const outcome: PipelineQuestion = {
      status: "question",
      question: "الأغنية لمين؟",
      steps: [
        {
          step: "understand_brainstorm",
          model: "mock-local",
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0,
          durationMs: 1,
          attempts: 1,
        },
      ],
      cost: { costUsd: 0, inputTokens: 10, outputTokens: 5, estimated: true },
    };

    const text = formatOutcome(outcome, { text: "أغنية" }, true);
    expect(text).toContain("[وضع تجريبي]");
    expect(text).toContain("الأغنية لمين؟");
    expect(text).toContain("--clarification-question='الأغنية لمين؟'");
    expect(text).toContain("التكلفة: $0");
  });
});
