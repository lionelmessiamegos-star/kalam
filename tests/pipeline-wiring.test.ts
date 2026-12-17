import { describe, expect, it } from "vitest";
import { createPipelineWiring } from "../src/server/pipeline/wiring";
import { runLineAlternatives, runPipeline, runRevise } from "../src/server/pipeline/run";

describe("pipeline wiring (real content, mock provider)", () => {
  it("preloads content and describes mock steps", async () => {
    const wiring = await createPipelineWiring({ env: {} });
    const description = wiring.describe();

    expect(wiring.providerName).toBe("mock");
    expect(wiring.isMock).toBe(true);
    expect(description.steps).toHaveLength(6);
    expect(description.steps.every((step) => step.isMock)).toBe(true);
    expect(wiring.allowed.formats).toContain("song");
    expect(wiring.allowed.dialects).toEqual(["egyptian", "gulf", "levantine", "maghrebi", "msa"]);
    expect(wiring.source.principles()).toContain("## الدور والمهمة");
    expect(wiring.source.formatSections("song", ["البنية"])).toContain("## البنية");
    expect(wiring.source.dialectSections("egyptian", ["الروح العامة"])).toContain(
      "## الروح العامة",
    );
    expect(wiring.source.revisionInstruction("sadder")).toBeTruthy();
  });

  it("previews the first call without sending it", async () => {
    const wiring = await createPipelineWiring({ forceMock: true, env: { AI_PROVIDER: "bad" } });
    const preview = wiring.preview({ text: "أغنية عن الغربة", format: "song" });

    expect(preview.description.isMock).toBe(true);
    expect(preview.firstStep.step).toBe("understand_brainstorm");
    expect(preview.firstStep.messages.user).toContain("أغنية عن الغربة");
    expect(preview.firstStep.estimatedInputTokens).toBeGreaterThan(0);
    expect(preview.firstStep.estimatedMaxCostUsd).toBe(0);
  });

  it("builds scoring policy from the real format file", async () => {
    const wiring = await createPipelineWiring({ env: {} });
    const policy = wiring.policyFor({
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
      angles: [],
    });

    expect(Object.keys(policy.weights)).toHaveLength(6);
    expect(policy.weights.originality).toBeGreaterThan(0);
  });

  it("runs the full mock pipeline, alternatives, and revise", async () => {
    const wiring = await createPipelineWiring({ env: {} });
    const outcome = await runPipeline(wiring, {
      text: "أغنية عن الغربة",
      format: "song",
      dialect: "egyptian",
      mood: "sad",
    });

    expect(outcome.status).toBe("done");
    if (outcome.status === "done") {
      expect(outcome.versions).toHaveLength(2);
      expect(outcome.versions[0]?.title).toContain("وضع تجريبي");
    }
    expect(outcome.steps).toHaveLength(4);
    expect(outcome.cost.costUsd).toBe(0);

    const alternatives = await runLineAlternatives(wiring, {
      format: "song",
      dialect: "egyptian",
      mood: "sad",
      fullText: "سطر أول\nسطر أصلي\nسطر أخير",
      line: "سطر أصلي",
    });
    expect(alternatives.alternatives).toHaveLength(3);

    const revised = await runRevise(wiring, {
      format: "song",
      dialect: "egyptian",
      mood: "sad",
      title: "عنوان",
      text: "نص أصلي",
      instruction: { kind: "preset", id: "sadder" },
    });
    expect(revised.text).toContain("وضع تجريبي");
  });
});

describe("معجم المصرية الموسع", () => {
  it("بيختار مفردات مناسبة من المسودة الجديدة من غير ما يبعت المعجم كله", async () => {
    const wiring = await createPipelineWiring({ env: {} });
    const text = wiring.source.dialectSections("egyptian", ["المفردات الأساسية"], "أغنية عن حرامي سرق قلبي وغرام");
    expect(text).toContain("حرامي");
    expect(text.length).toBeLessThan(20000);
  });
});
