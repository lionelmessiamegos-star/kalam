import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ScoringConfigError,
  WEIGHT_VALUES,
  buildPolicy,
  parseCriteriaWeights,
  scoreDraft,
  scoreDrafts,
  selectBest,
} from "../src/server/pipeline/scoring";
import type {
  Requirement,
  ScoringPolicy,
  WeightLevel,
} from "../src/server/pipeline/scoring";
import { CRITERIA } from "../src/server/pipeline/types";
import type {
  CriterionId,
  DraftCritique,
  ScoredDraft,
  Scores,
} from "../src/server/pipeline/types";

/* ------------------------------------------------------------------ */
/* أدوات مساعدة                                                        */
/* ------------------------------------------------------------------ */

function configError(fn: () => unknown): ScoringConfigError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ScoringConfigError) return e;
    throw e;
  }
  throw new Error("المفروض الدالة ترمي ScoringConfigError بس ما رمتش");
}

/** الأوزان المرجعية في الاختبارات: عالي، عالي، متوسط، متوسط، منخفض، متوسط. */
function levels(
  over: Partial<Record<CriterionId, WeightLevel>> = {},
): Record<CriterionId, WeightLevel> {
  return {
    originality: "high",
    emotion: "high",
    rhythm: "medium",
    rhyme: "medium",
    dialect: "low",
    fit: "medium",
    ...over,
  };
}

const FULL_ROWS = [
  "| الأصالة | عالي | فكرة جديدة |",
  "| الصدق العاطفي | عالي | إحساس حقيقي |",
  "| الإيقاع | متوسط | انسياب |",
  "| القافية | متوسط | طبيعية |",
  "| اللهجة الطبيعية | منخفض | كلام الناس |",
  "| المناسبة للطلب | متوسط | بيخدم الطلب |",
];

function table(rows: string[]): string {
  return ["| المعيار | الوزن | ما نبحث عنه |", "|---|---|---|", ...rows].join("\n");
}

const ASKED_NONE = { userAskedRhyme: false, userAskedRhythm: false };
const ASKED_BOTH = { userAskedRhyme: true, userAskedRhythm: true };

function policy(skipped: CriterionId[] = []): ScoringPolicy {
  const p = buildPolicy(
    levels(),
    { rhyme: "required", rhythm: "required" },
    ASKED_NONE,
  );
  return { ...p, skipped };
}

const SCORES_95: Scores = {
  originality: 9,
  emotion: 8,
  rhythm: 6,
  rhyme: 4,
  dialect: 10,
  fit: 7,
};

function critique(id: number, scores: Scores): DraftCritique {
  return {
    draftId: id,
    scores,
    strengths: ["قوي"],
    weaknesses: ["ضعيف"],
    lineNotes: [{ quote: "سطر", note: "ملاحظة" }],
  };
}

function flat(n: number): Scores {
  return { originality: n, emotion: n, rhythm: n, rhyme: n, dialect: n, fit: n };
}

/** مسودة مصحّحة جاهزة، من غير المرور بالحساب. */
function sd(id: number, total: number, originality = 5, fit = 5): ScoredDraft {
  return {
    ...critique(id, { ...flat(5), originality, fit }),
    total,
    skipped: [],
  };
}

/* ------------------------------------------------------------------ */
/* parseCriteriaWeights                                                */
/* ------------------------------------------------------------------ */

describe("parseCriteriaWeights", () => {
  it("بيقرا جدول عادي", () => {
    expect(parseCriteriaWeights(table(FULL_ROWS))).toEqual(levels());
  });

  it("بيتجاهل صف العنوان والفاصل والكلام برّه الجدول", () => {
    const text =
      "مقدمة قبل الجدول\n\nجدول التقييم:\n" +
      table(FULL_ROWS) +
      "\n\nملاحظة: الأصالة عالي دايمًا.";
    expect(parseCriteriaWeights(text)).toEqual(levels());
  });

  it("بيقبل اسم المعيار ومعاه شرح بعده", () => {
    const rows = FULL_ROWS.map((r, i) => {
      if (i === 0) return "| الأصالة (فكرة جديدة وغير مكررة) | عالي | x |";
      if (i === 4) return "| اللهجة الطبيعية: كلام الناس | منخفض | x |";
      return r;
    });
    expect(parseCriteriaWeights(table(rows))).toEqual(levels());
  });

  it("بيشيل الماركداون والتشكيل وعلامة الترقيم من الخلايا", () => {
    const rows = [
      "| **الأصالة** | **عالي** | x |",
      "| الصدق العاطفي | عالٍ | x |",
      "| الإيقاع | متوسط. | x |",
      "| القافية | `متوسط` | x |",
      "| اللهجة الطبيعية | مُنخفض | x |",
      "| المناسبة للطلب | مرتفع | x |",
    ];
    expect(parseCriteriaWeights(table(rows))).toEqual(levels({ fit: "high" }));
  });

  it("خلية الوزن ممكن تكون في أي عمود بعد الأول", () => {
    const rows = FULL_ROWS.map((r, i) =>
      i === 0 ? "| الأصالة | شرح قصير | عالي |" : r,
    );
    expect(parseCriteriaWeights(table(rows))).toEqual(levels());
  });

  it("بيتحمّل نهايات أسطر CRLF", () => {
    const text = table(FULL_ROWS).replace(/\n/g, "\r\n");
    expect(parseCriteriaWeights(text)).toEqual(levels());
  });

  it("بيرفض لو معيار ناقص", () => {
    const rows = FULL_ROWS.filter((_, i) => i !== 3);
    const e = configError(() => parseCriteriaWeights(table(rows)));
    expect(e.message).toContain("القافية");
    expect(e.message).toContain("مش موجود");
  });

  it("بيرفض القسم الفاضي", () => {
    const e = configError(() => parseCriteriaWeights(""));
    expect(e.message).toContain("الأصالة");
    expect(e.message).toContain("مش موجود");
  });

  it("بيرفض معيار متكرر", () => {
    const rows = [...FULL_ROWS, "| الأصالة | منخفض | x |"];
    const e = configError(() => parseCriteriaWeights(table(rows)));
    expect(e.message).toContain("الأصالة");
    expect(e.message).toContain("متكرر");
  });

  it("بيرفض معيار من غير خلية وزن واضحة", () => {
    const unknown = FULL_ROWS.map((r, i) => (i === 2 ? "| الإيقاع | حرج | x |" : r));
    const e1 = configError(() => parseCriteriaWeights(table(unknown)));
    expect(e1.message).toContain("الإيقاع");
    expect(e1.message).toContain("مفيش خلية وزن واضحة");

    const empty = FULL_ROWS.map((r, i) => (i === 2 ? "| الإيقاع | شرح | |" : r));
    const e2 = configError(() => parseCriteriaWeights(table(empty)));
    expect(e2.message).toContain("مفيش خلية وزن واضحة");
  });

  it("بيرفض صف فيه خليتين وزن", () => {
    const rows = FULL_ROWS.map((r, i) => (i === 2 ? "| الإيقاع | عالي | متوسط |" : r));
    const e = configError(() => parseCriteriaWeights(table(rows)));
    expect(e.message).toContain("الإيقاع");
    expect(e.message).toContain("أكتر من خلية وزن");
  });

  it("الخطأ من نوع ScoringConfigError وبيرث من Error", () => {
    const e = configError(() => parseCriteriaWeights(""));
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("ScoringConfigError");
  });
});

/* ------------------------------------------------------------------ */
/* buildPolicy                                                         */
/* ------------------------------------------------------------------ */

describe("buildPolicy", () => {
  it("أوزان المستويات: عالي 3 ومتوسط 2 ومنخفض 1", () => {
    expect(WEIGHT_VALUES).toEqual({ high: 3, medium: 2, low: 1 });
  });

  it("بيحوّل مستويات الجدول لأوزان رقمية", () => {
    const p = buildPolicy(levels(), { rhyme: "required", rhythm: "required" }, ASKED_NONE);
    expect(p.weights).toEqual({
      originality: 3,
      emotion: 3,
      rhythm: 2,
      rhyme: 2,
      dialect: 1,
      fit: 2,
    });
  });

  it("required: مفيش تخطي مهما كان طلب المستخدم", () => {
    const s = { rhyme: "required", rhythm: "required" } as const;
    expect(buildPolicy(levels(), s, ASKED_NONE).skipped).toEqual([]);
    expect(buildPolicy(levels(), s, ASKED_BOTH).skipped).toEqual([]);
  });

  it("none: بيتخطى دايمًا حتى لو المستخدم طلب، بترتيب المعايير", () => {
    const s = { rhyme: "none", rhythm: "none" } as const;
    expect(buildPolicy(levels(), s, ASKED_BOTH).skipped).toEqual(["rhythm", "rhyme"]);
  });

  it("optional والمستخدم ما طلبش: بيتخطى", () => {
    const s = { rhyme: "optional", rhythm: "optional" } as const;
    expect(buildPolicy(levels(), s, ASKED_NONE).skipped).toEqual(["rhythm", "rhyme"]);
  });

  it("optional والمستخدم طلب: بيتحسب", () => {
    const s = { rhyme: "optional", rhythm: "optional" } as const;
    expect(buildPolicy(levels(), s, ASKED_BOTH).skipped).toEqual([]);
  });

  it("حالات مختلطة: كل واحد على حدة", () => {
    const a = buildPolicy(
      levels(),
      { rhyme: "optional", rhythm: "optional" },
      { userAskedRhyme: true, userAskedRhythm: false },
    );
    expect(a.skipped).toEqual(["rhythm"]);

    const b = buildPolicy(levels(), { rhyme: "none", rhythm: "required" }, ASKED_NONE);
    expect(b.skipped).toEqual(["rhyme"]);
  });
});

/* ------------------------------------------------------------------ */
/* scoreDraft وscoreDrafts                                             */
/* ------------------------------------------------------------------ */

describe("scoreDraft", () => {
  it("درجات متساوية بتدّي نفس الرقم", () => {
    expect(scoreDraft(critique(1, flat(7)), policy()).total).toBe(7);
  });

  it("المتوسط الموزون: 95 على 13 = 7.31", () => {
    expect(scoreDraft(critique(1, SCORES_95), policy()).total).toBe(7.31);
  });

  it("تخطي القافية: 87 على 11 = 7.91", () => {
    expect(scoreDraft(critique(1, SCORES_95), policy(["rhyme"])).total).toBe(7.91);
  });

  it("تخطي القافية والإيقاع: 75 على 9 = 8.33", () => {
    const s = scoreDraft(critique(1, SCORES_95), policy(["rhythm", "rhyme"]));
    expect(s.total).toBe(8.33);
  });

  it("بيحافظ على بيانات التقرير، وبينسخ skipped، ومش بيغيّر الأصل", () => {
    const c = critique(3, SCORES_95);
    const p = policy(["rhyme"]);
    const s = scoreDraft(c, p);
    expect(s.draftId).toBe(3);
    expect(s.scores).toEqual(SCORES_95);
    expect(s.strengths).toEqual(["قوي"]);
    expect(s.weaknesses).toEqual(["ضعيف"]);
    expect(s.lineNotes).toEqual(c.lineNotes);
    expect(s.skipped).toEqual(["rhyme"]);
    expect(s.skipped).not.toBe(p.skipped);
    expect("total" in c).toBe(false);
  });

  it("بيرمي خطأ لو مفيش معيار يتحسب", () => {
    const allSkipped = { ...policy(), skipped: [...CRITERIA] };
    expect(() => scoreDraft(critique(1, flat(7)), allSkipped)).toThrow(
      "مفيش حاجة تتحسب",
    );

    const zero = policy();
    for (const id of CRITERIA) zero.weights[id] = 0;
    expect(() => scoreDraft(critique(1, flat(7)), zero)).toThrow("مفيش حاجة تتحسب");
  });

  it("scoreDrafts بترجّع نفس الترتيب والعدد", () => {
    const out = scoreDrafts(
      [critique(2, flat(6)), critique(1, flat(8))],
      policy(),
    );
    expect(out.map((s) => s.draftId)).toEqual([2, 1]);
    expect(out.map((s) => s.total)).toEqual([6, 8]);
  });
});

/* ------------------------------------------------------------------ */
/* selectBest                                                          */
/* ------------------------------------------------------------------ */

describe("selectBest", () => {
  it("بيختار أعلى مسودتين، الأعلى أولًا", () => {
    const list = [sd(1, 6), sd(2, 8.5), sd(3, 7.2), sd(4, 5)];
    expect(selectBest(list)).toEqual([2, 3]);
  });

  it("التساوي في المجموع: الأعلى أصالة يكسب", () => {
    const list = [sd(1, 7, 5, 9), sd(2, 7, 8, 5), sd(3, 6)];
    expect(selectBest(list)).toEqual([2, 1]);
  });

  it("التساوي في المجموع والأصالة: الأعلى مناسبة يكسب", () => {
    const list = [sd(1, 7, 6, 5), sd(2, 7, 6, 9), sd(3, 6)];
    expect(selectBest(list)).toEqual([2, 1]);
  });

  it("التساوي الكامل: الأقل رقمًا يكسب", () => {
    const list = [sd(3, 7), sd(1, 7), sd(2, 7)];
    expect(selectBest(list)).toEqual([1, 2]);
  });

  it("بيحترم عدد المطلوب", () => {
    const list = [sd(1, 6), sd(2, 8.5), sd(3, 7.2), sd(4, 5)];
    expect(selectBest(list, 1)).toEqual([2]);
    expect(selectBest(list, 4)).toEqual([2, 3, 1, 4]);
  });

  it("بيرمي خطأ لو المسودات أقل من المطلوب", () => {
    expect(() => selectBest([sd(1, 7)])).toThrow("مطلوب 2 مسودات بس عندنا 1");
  });

  it("مش بيغيّر ترتيب القايمة الأصلية", () => {
    const list = [sd(1, 5), sd(2, 9), sd(3, 7)];
    selectBest(list);
    expect(list.map((s) => s.draftId)).toEqual([1, 2, 3]);
  });
});

/* ------------------------------------------------------------------ */
/* جداول الأنواع الحقيقية                                              */
/* ------------------------------------------------------------------ */

const FORMATS_DIR = join(process.cwd(), "content", "formats");
const FORMAT_IDS = ["song", "rap", "hook", "caption", "script", "ad", "greeting", "poem"];
const REQUIRED_FORMATS = ["song", "rap", "poem"];

function readFormat(id: string): string {
  return readFileSync(join(FORMATS_DIR, `${id}.md`), "utf8");
}

function section(md: string, heading: string): string {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start === -1) throw new Error(`مفيش قسم "${heading}"`);
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^##\s/.test(line)) break;
    out.push(line);
  }
  return out.join("\n");
}

function frontmatterValue(md: string, key: string): string {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) throw new Error("مفيش frontmatter");
  const line = (m[1] ?? "").split(/\r?\n/).find((l) => l.startsWith(`${key}:`));
  if (!line) throw new Error(`مفيش مفتاح ${key} في الـfrontmatter`);
  return line
    .slice(key.length + 1)
    .replace(/#.*$/, "")
    .trim()
    .replace(/^["']|["']$/g, "");
}

function realLevels(id: string): Record<CriterionId, WeightLevel> {
  return parseCriteriaWeights(section(readFormat(id), "معايير التقييم"));
}

function realPolicy(
  id: string,
  asked: { userAskedRhyme: boolean; userAskedRhythm: boolean },
): ScoringPolicy {
  const md = readFormat(id);
  return buildPolicy(
    realLevels(id),
    {
      rhyme: frontmatterValue(md, "rhyme") as Requirement,
      rhythm: frontmatterValue(md, "rhythm") as Requirement,
    },
    asked,
  );
}

describe("جداول الأنواع الحقيقية", () => {
  it("مجلد الأنواع فيه التمانية المتوقعين بس", () => {
    const ids = readdirSync(FORMATS_DIR)
      .filter((f) => f.endsWith(".md") && !f.startsWith("_"))
      .map((f) => f.slice(0, -3))
      .sort();
    expect(ids).toEqual([...FORMAT_IDS].sort());
  });

  it("جدول كل نوع بيتقرا بستة معايير وأوزان صالحة", () => {
    for (const id of FORMAT_IDS) {
      const lv = realLevels(id);
      for (const c of CRITERIA) {
        expect(["high", "medium", "low"], `${id}/${c}`).toContain(lv[c]);
      }
    }
  });

  it("أوزان الأغنية زي المتفق عليه: القافية والمناسبة متوسطين والباقي عالي", () => {
    expect(realLevels("song")).toEqual({
      originality: "high",
      emotion: "high",
      rhythm: "high",
      rhyme: "medium",
      dialect: "high",
      fit: "medium",
    });
  });

  it("القافية والإيقاع في الـfrontmatter: مطلوبين في الأغنية والراب والشعر واختياريين في الباقي", () => {
    for (const id of FORMAT_IDS) {
      const md = readFormat(id);
      const expected = REQUIRED_FORMATS.includes(id) ? "required" : "optional";
      expect(frontmatterValue(md, "rhyme"), `${id}/rhyme`).toBe(expected);
      expect(frontmatterValue(md, "rhythm"), `${id}/rhythm`).toBe(expected);
    }
  });

  it("السياسة من الملفات الحقيقية: الأغنية بتحسب الكل والهوك بيتخطى لحد ما المستخدم يطلب", () => {
    expect(realPolicy("song", ASKED_NONE).skipped).toEqual([]);
    expect(realPolicy("hook", ASKED_NONE).skipped).toEqual(["rhythm", "rhyme"]);
    expect(realPolicy("hook", ASKED_BOTH).skipped).toEqual([]);
    expect(realPolicy("hook", { userAskedRhyme: true, userAskedRhythm: false }).skipped).toEqual(["rhythm"]);
  });
});
