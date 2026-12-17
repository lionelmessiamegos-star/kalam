import { describe, expect, it } from "vitest";
import { createContentLoader, DIALECT_SECTIONS } from "../src/server/content/loader";

const ALL = Object.values(DIALECT_SECTIONS);
const NEW = ["gulf", "levantine", "maghrebi", "msa"] as const;

describe("أدلة اللهجات الجديدة (م14)", () => {
  const real = createContentLoader();

  it.each(NEW)("%s: أقسام كاملة ومسودة معلّمة للمراجعة", async (id) => {
    const doc = await real.loadDialect(id, { sections: ALL });
    expect(doc.meta.dialect).toBe(id);
    expect(doc.meta.status).toBe("draft");
    expect(doc.sections.map((s) => s.title)).toEqual(ALL);
    expect(doc.text).toContain("⚠️");
    const byDefault = await real.loadDialect(id);
    expect(byDefault.text).not.toContain("## نقاط للمراجعة");
    expect(byDefault.text).not.toContain("<!--");
  });

  it("الخيارات: خمس لهجات والمصري هو الافتراضي", async () => {
    const o = await real.loadOptions();
    expect(o.dialects.map((d) => d.id)).toEqual([
      "egyptian", "gulf", "levantine", "maghrebi", "msa",
    ]);
    expect(o.defaultDialect).toBe("egyptian");
  });

  it("المغاربية: مراجعة متحدث أصلي إلزامية مكتوبة في الدليل", async () => {
    const doc = await real.loadDialect("maghrebi", { sections: ALL });
    expect(doc.text).toContain("مراجعة متحدث أصلي إلزامية");
  });
});
