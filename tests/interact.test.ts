import { describe, expect, it } from "vitest";
import {
  canRedo,
  canUndo,
  initHistory,
  isTappableLine,
  pushHistory,
  redoHistory,
  replaceLine,
  splitLines,
  undoHistory,
  validateFreeInstruction,
  type EditableVersion,
} from "../src/lib/interact";

const V: EditableVersion = {
  rank: 1,
  angleTitle: "زاوية",
  title: "عنوان",
  text: "سطر أول\n\nسطر تاني",
  note: null,
};

describe("أسطر النسخة", () => {
  it("التقسيم بيحافظ على الأسطر الفاضية", () => {
    expect(splitLines(V.text)).toEqual(["سطر أول", "", "سطر تاني"]);
  });

  it("الفاضي والقصير مش قابلين للضغط", () => {
    expect(isTappableLine("")).toBe(false);
    expect(isTappableLine("  ")).toBe(false);
    expect(isTappableLine("أ")).toBe(false);
    expect(isTappableLine("سطر حقيقي")).toBe(true);
  });

  it("استبدال سطر بيغيّره هو بس", () => {
    expect(replaceLine(V.text, 2, "سطر جديد")).toBe("سطر أول\n\nسطر جديد");
    expect(replaceLine(V.text, 9, "x")).toBe(V.text);
    expect(replaceLine(V.text, 0, "  ")).toBe(V.text);
  });
});

describe("سجل التراجع", () => {
  it("تراجع وإعادة بيمشوا بالترتيب", () => {
    let h = initHistory(V);
    expect(canUndo(h)).toBe(false);
    h = pushHistory(h, { ...V, text: "نسخة معدّلة" });
    h = pushHistory(h, { ...V, text: "نسخة أخيرة" });
    expect(h.current.text).toBe("نسخة أخيرة");
    h = undoHistory(h);
    expect(h.current.text).toBe("نسخة معدّلة");
    expect(canRedo(h)).toBe(true);
    h = undoHistory(h);
    expect(h.current.text).toBe(V.text);
    expect(canUndo(h)).toBe(false);
    h = redoHistory(h);
    expect(h.current.text).toBe("نسخة معدّلة");
  });

  it("تغيير جديد بعد التراجع بيمسح الإعادة", () => {
    let h = pushHistory(initHistory(V), { ...V, text: "أ" });
    h = undoHistory(h);
    h = pushHistory(h, { ...V, text: "ب" });
    expect(canRedo(h)).toBe(false);
    expect(h.current.text).toBe("ب");
  });

  it("نفس النص ما بيتسجلش مرتين", () => {
    const h = initHistory(V);
    expect(pushHistory(h, { ...V })).toBe(h);
  });
});

describe("طلب التعديل الحر", () => {
  it("الفاضي والطويل بيترفضوا", () => {
    expect(validateFreeInstruction("  ")).not.toBeNull();
    expect(validateFreeInstruction("خ".repeat(1001))).not.toBeNull();
    expect(validateFreeInstruction("خلّيها أحزن")).toBeNull();
  });
});
