import { describe, expect, it } from "vitest";

import type { WorkSummaryView } from "../src/lib/api";
import {
  formatWorkDate,
  optionLabel,
  starStates,
  validateRating,
  workDisplayTitle,
  workRequestSnippet,
} from "../src/lib/works";

function summary(overrides: Partial<WorkSummaryView> = {}): WorkSummaryView {
  return {
    id: "w1",
    title: null,
    requestText: "أغنية حزينة عن واحد ساب بلده",
    format: "song",
    dialect: "egyptian",
    mood: "sad",
    length: "medium",
    audience: "general",
    topic: null,
    mock: true,
    saved: false,
    savedAt: null,
    versionCount: 2,
    savedVersionCount: 0,
    bestScore: null,
    costUsd: 0,
    createdAt: "2026-12-17T20:00:00.000Z",
    updatedAt: "2026-12-17T20:00:00.000Z",
    ...overrides,
  };
}

describe("history display helpers", () => {
  it("العنوان بيقع على الموضوع ثم الطلب", () => {
    expect(workDisplayTitle(summary({ title: "يا غربة" }))).toBe("يا غربة");
    expect(workDisplayTitle(summary({ topic: "الغربة" }))).toBe("الغربة");
    expect(workDisplayTitle(summary())).toBe("أغنية حزينة عن واحد ساب بلده");
    expect(
      workRequestSnippet(summary({ requestText: "كلمة ".repeat(40) })).endsWith("…"),
    ).toBe(true);
  });

  it("التاريخ القريب والنجوم والتحقق من التقييم", () => {
    const now = new Date(2026, 11, 17, 22, 0);
    expect(formatWorkDate(new Date(2026, 11, 17, 20, 0).toISOString(), now)).toContain(
      "النهاردة",
    );
    expect(formatWorkDate(new Date(2026, 11, 16, 20, 0).toISOString(), now)).toContain(
      "امبارح",
    );
    expect(formatWorkDate("مش تاريخ", now)).toBe("");
    expect(starStates(3)).toEqual([true, true, true, false, false]);
    expect(starStates(null)).toEqual([false, false, false, false, false]);
    expect(validateRating(5, "تمام")).toBeNull();
    expect(validateRating(0, "")).toBeTruthy();
    expect(validateRating(5, "x".repeat(1001))).toBeTruthy();
  });

  it("اسم الخيار العربي أو المعرّف", () => {
    const items = [{ id: "song", nameAr: "أغنية" }];
    expect(optionLabel(items, "song")).toBe("أغنية");
    expect(optionLabel(items, "rap")).toBe("rap");
    expect(optionLabel(items, null)).toBeNull();
  });
});
