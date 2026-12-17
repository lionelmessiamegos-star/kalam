import { describe, expect, it } from "vitest";
import {
  SchemaError,
  parseAlternatives,
  parseCritique,
  parseDrafts,
  parseModelJson,
  parseRevise,
  parseRewrite,
  parseUnderstand,
} from "../src/server/pipeline/schemas";
import type { AllowedIds } from "../src/server/pipeline/schemas";
import type { Brief, Draft, StepName } from "../src/server/pipeline/types";

/* ------------------------------------------------------------------ */
/* أدوات مساعدة                                                        */
/* ------------------------------------------------------------------ */

type Obj = Record<string, unknown>;

const allowed: AllowedIds = {
  formats: ["song", "rap", "hook", "caption", "script", "ad", "greeting", "poem"],
  dialects: ["egyptian"],
  moods: [
    "sad", "warm", "joyful", "nostalgic", "proud",
    "funny", "calm", "angry", "romantic", "energetic",
  ],
  lengths: ["short", "medium", "long"],
  audiences: ["general", "teens", "youth", "adults", "seniors"],
};

/** بيشغّل الدالة ويرجّع SchemaError، أو يفشل لو ما رمتش. */
function schemaError(fn: () => unknown): SchemaError {
  try {
    fn();
  } catch (e) {
    if (e instanceof SchemaError) return e;
    throw e;
  }
  throw new Error("المفروض الدالة ترمي SchemaError بس ما رمتش");
}

function expectFail(fn: () => unknown, step: StepName, ...fragments: string[]): void {
  const e = schemaError(fn);
  expect(e.step).toBe(step);
  for (const f of fragments) expect(e.message).toContain(f);
}

function rawAngles(): Obj[] {
  return [
    { title: "الرسالة اللي ما اتبعتتش", idea: "كلام اتكتب كتير ومتبعتش" },
    { title: "كوباية الشاي", idea: "تفصيلة صغيرة بتفكّره بيه" },
    { title: "الطريق القديم", idea: "المشي في شارع كنتوا بتمشوا فيه" },
    { title: "مكالمة متأخرة", idea: "رنّة تليفون بعد سنين" },
  ];
}

function rawBrief(over: Obj = {}): Obj {
  return {
    format: "song",
    dialect: "egyptian",
    mood: "nostalgic",
    length: "medium",
    audience: "general",
    topic: "أغنية عن صاحب قديم بعد سنين من البعد",
    facts: ["الصداقة عمرها عشر سنين"],
    placeholders: ["اسم الصاحب"],
    assumptions: ["افترضت إن الجمهور عام"],
    user_asked_rhyme: true,
    user_asked_rhythm: false,
    angles: rawAngles(),
    ...over,
  };
}

function ready(over: Obj = {}): string {
  return JSON.stringify({ status: "ready", brief: rawBrief(over) });
}

function makeBrief(over: Obj = {}): Brief {
  const r = parseUnderstand(ready(over), allowed);
  if (r.kind !== "ready") throw new Error("المفروض الفهم يكون ready");
  return r.brief;
}

function rawDrafts(): Obj[] {
  return [1, 2, 3, 4].map((i) => ({
    title: `عنوان ${i}`,
    text: `سطر أول ${i}\nسطر تاني ${i}`,
  }));
}

function draftsJson(items: Obj[]): string {
  return JSON.stringify({ drafts: items });
}

function makeDrafts(): Draft[] {
  return parseDrafts(draftsJson(rawDrafts()), makeBrief());
}

function rawScores(n: number): Obj {
  return { originality: n, emotion: n, rhythm: n, rhyme: n, dialect: n, fit: n };
}

function rawCrit(id: number | string, over: Obj = {}): Obj {
  return {
    draft_id: id,
    scores: rawScores(7),
    strengths: ["صورة حلوة"],
    weaknesses: ["النهاية ضعيفة"],
    line_notes: [],
    ...over,
  };
}

function four(f: (id: number) => Obj = () => ({})): Obj[] {
  return [1, 2, 3, 4].map((id) => rawCrit(id, f(id)));
}

function critJson(items: Obj[]): string {
  return JSON.stringify({ critiques: items });
}

function rawVer(from: number, over: Obj = {}): Obj {
  return {
    from_draft_id: from,
    title: `عنوان نهائي ${from}`,
    text: `نسخة نهائية ${from}\nسطر ${from}`,
    note: `حسّنت الخاتمة ${from}`,
    ...over,
  };
}

function versionsJson(items: Obj[]): string {
  return JSON.stringify({ versions: items });
}

function altsJson(items: unknown[]): string {
  return JSON.stringify({ alternatives: items });
}

/* ------------------------------------------------------------------ */
/* parseModelJson                                                      */
/* ------------------------------------------------------------------ */

describe("parseModelJson", () => {
  it("بيفك JSON خام", () => {
    expect(parseModelJson('{"a":1}')).toEqual({ a: 1 });
  });

  it("بيتحمّل سياج ```json", () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("بيتحمّل سياج من غير اسم لغة", () => {
    expect(parseModelJson('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("بيتحمّل كلام قبل الـJSON وبعده", () => {
    expect(parseModelJson('هاك الرد:\n{"a":1}\nيارب يعجبك')).toEqual({ a: 1 });
    expect(parseModelJson('هاك:\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
  });

  it("بيشيل علامة BOM", () => {
    expect(parseModelJson('\uFEFF{"a":1}')).toEqual({ a: 1 });
  });

  it("بيرفض الرد الفاضي", () => {
    expect(() => parseModelJson("")).toThrow("الرد فاضي");
    expect(() => parseModelJson("  \n ")).toThrow("الرد فاضي");
  });

  it("بيرفض الكلام من غير JSON", () => {
    expect(() => parseModelJson("مفيش أي JSON هنا")).toThrow("الرد مش JSON صالح");
  });

  it("بيرفض JSON بأقواس بايظة", () => {
    expect(() => parseModelJson("{مش json}")).toThrow("الرد مش JSON صالح");
    expect(() => parseModelJson('{"a":1')).toThrow("الرد مش JSON صالح");
  });
});

/* ------------------------------------------------------------------ */
/* parseUnderstand                                                     */
/* ------------------------------------------------------------------ */

describe("parseUnderstand", () => {
  it("بيقرأ السؤال وينضّفه", () => {
    const r = parseUnderstand(
      '{"status":"question","question":"  الأغنية   لمين؟ "}',
      allowed,
    );
    expect(r).toEqual({ kind: "question", question: "الأغنية لمين؟" });
  });

  it("بيرفض السؤال الفاضي أو الناقص", () => {
    expectFail(
      () => parseUnderstand('{"status":"question","question":""}', allowed),
      "understand_brainstorm",
      "question: فاضي",
    );
    expectFail(
      () => parseUnderstand('{"status":"question"}', allowed),
      "understand_brainstorm",
      "question",
    );
  });

  it("بيرفض السؤال الطويل", () => {
    const raw = JSON.stringify({ status: "question", question: "س".repeat(301) });
    expectFail(() => parseUnderstand(raw, allowed), "understand_brainstorm", "طويل زيادة");
  });

  it("بيقرأ الفهم الكامل", () => {
    const b = makeBrief();
    expect(b.format).toBe("song");
    expect(b.dialect).toBe("egyptian");
    expect(b.mood).toBe("nostalgic");
    expect(b.length).toBe("medium");
    expect(b.audience).toBe("general");
    expect(b.topic).toBe("أغنية عن صاحب قديم بعد سنين من البعد");
    expect(b.facts).toEqual(["الصداقة عمرها عشر سنين"]);
    expect(b.placeholders).toEqual(["[اسم الصاحب]"]);
    expect(b.assumptions).toEqual(["افترضت إن الجمهور عام"]);
    expect(b.userAskedRhyme).toBe(true);
    expect(b.userAskedRhythm).toBe(false);
    expect(b.angles.map((a) => a.id)).toEqual([1, 2, 3, 4]);
    expect(b.angles[1]?.title).toBe("كوباية الشاي");
  });

  it("بيوحّد الأقواس المربعة في placeholders", () => {
    const b = makeBrief({ placeholders: ["[اسم الشخص]", "[[المكان]]", " التاريخ "] });
    expect(b.placeholders).toEqual(["[اسم الشخص]", "[المكان]", "[التاريخ]"]);
  });

  it("المزاج الفاضي بيبقى null", () => {
    expect(makeBrief({ mood: null }).mood).toBeNull();
    expect(makeBrief({ mood: "none" }).mood).toBeNull();
    expect(makeBrief({ mood: "null" }).mood).toBeNull();
    expect(makeBrief({ mood: "" }).mood).toBeNull();
    expect(makeBrief({ mood: undefined }).mood).toBeNull();
  });

  it("بيرفض مزاج مش من القايمة", () => {
    expectFail(
      () => parseUnderstand(ready({ mood: "furious" }), allowed),
      "understand_brainstorm",
      "brief.mood",
      "مش من القيم المسموحة",
    );
  });

  it("بيرفض نوع ولهجة وطول وجمهور مش من القايمة", () => {
    const cases: Array<[string, string]> = [
      ["format", "novel"],
      ["dialect", "gulf"],
      ["length", "huge"],
      ["audience", "kids"],
    ];
    for (const [field, value] of cases) {
      expectFail(
        () => parseUnderstand(ready({ [field]: value }), allowed),
        "understand_brainstorm",
        `brief.${field}`,
        "مش من القيم المسموحة",
      );
    }
  });

  it("بيرفض status غلط أو ناقص", () => {
    expectFail(
      () => parseUnderstand('{"status":"maybe"}', allowed),
      "understand_brainstorm",
      "status",
    );
    expectFail(
      () => parseUnderstand("{}", allowed),
      "understand_brainstorm",
      "status",
    );
  });

  it("بيرفض brief مش كائن", () => {
    expectFail(
      () => parseUnderstand('{"status":"ready"}', allowed),
      "understand_brainstorm",
      "brief: لازم يكون كائن",
    );
    expectFail(
      () => parseUnderstand('{"status":"ready","brief":[]}', allowed),
      "understand_brainstorm",
      "brief: لازم يكون كائن",
    );
  });

  it("بيرفض عدد زوايا غلط", () => {
    expectFail(
      () => parseUnderstand(ready({ angles: rawAngles().slice(0, 3) }), allowed),
      "understand_brainstorm",
      "لازم 4 زوايا بالظبط (جه 3)",
    );
    expectFail(
      () => parseUnderstand(ready({ angles: "x" }), allowed),
      "understand_brainstorm",
      "brief.angles: لازم يكون قايمة",
    );
  });

  it("بيرفض زاويتين بنفس العنوان", () => {
    const angles = rawAngles().map((a, i) =>
      i === 1 ? { ...a, title: "الرسالة اللي ما اتبعتتش" } : a,
    );
    expectFail(
      () => parseUnderstand(ready({ angles }), allowed),
      "understand_brainstorm",
      "بنفس العنوان",
    );
  });

  it("بيرفض زاوية من غير فكرة", () => {
    const angles = rawAngles().map((a, i) => (i === 1 ? { ...a, idea: undefined } : a));
    expectFail(
      () => parseUnderstand(ready({ angles }), allowed),
      "understand_brainstorm",
      "brief.angles[1].idea",
    );
  });

  it("بيرفض topic ناقص", () => {
    expectFail(
      () => parseUnderstand(ready({ topic: undefined }), allowed),
      "understand_brainstorm",
      "brief.topic",
    );
  });

  it("بيرفض user_asked_* لو مش true أو false", () => {
    expectFail(
      () => parseUnderstand(ready({ user_asked_rhyme: "true" }), allowed),
      "understand_brainstorm",
      "brief.user_asked_rhyme",
      "لازم true أو false",
    );
    expectFail(
      () => parseUnderstand(ready({ user_asked_rhythm: 1 }), allowed),
      "understand_brainstorm",
      "brief.user_asked_rhythm",
      "لازم true أو false",
    );
  });

  it("user_asked_* الناقصة بتبقى false", () => {
    const b = makeBrief({ user_asked_rhyme: undefined, user_asked_rhythm: null });
    expect(b.userAskedRhyme).toBe(false);
    expect(b.userAskedRhythm).toBe(false);
  });

  it("facts وassumptions الناقصة بتبقى قايمة فاضية والعناصر الفاضية بتتشال", () => {
    const b = makeBrief({
      facts: undefined,
      assumptions: ["  افتراض   أول ", "", "   "],
    });
    expect(b.facts).toEqual([]);
    expect(b.assumptions).toEqual(["افتراض أول"]);
    expect(makeBrief({ facts: null }).facts).toEqual([]);
  });

  it("بيرفض عنصر مش نص جوه facts", () => {
    expectFail(
      () => parseUnderstand(ready({ facts: ["تمام", 5] }), allowed),
      "understand_brainstorm",
      "brief.facts[1]: لازم يكون نص",
    );
  });

  it("بيرفض لو الرد كله مش كائن", () => {
    expectFail(
      () => parseUnderstand("[1,2]", allowed),
      "understand_brainstorm",
      "الرد: لازم يكون كائن",
    );
  });

  it("بيرفض JSON بايظ باسم الخطوة", () => {
    expectFail(
      () => parseUnderstand("مش JSON خالص", allowed),
      "understand_brainstorm",
      "مش JSON صالح",
    );
  });

  it("بيقبل الرد جوه سياج ```json", () => {
    const r = parseUnderstand("```json\n" + ready() + "\n```", allowed);
    expect(r.kind).toBe("ready");
  });

  it("بيقص المسافات حوالين القيم المسموحة", () => {
    expect(makeBrief({ format: " song " }).format).toBe("song");
  });
});

/* ------------------------------------------------------------------ */
/* parseDrafts                                                         */
/* ------------------------------------------------------------------ */

describe("parseDrafts", () => {
  it("بيقرأ 4 مسودات وبيربطها بالزوايا", () => {
    const brief = makeBrief();
    const d = parseDrafts(draftsJson(rawDrafts()), brief);
    expect(d).toHaveLength(4);
    expect(d.map((x) => x.id)).toEqual([1, 2, 3, 4]);
    expect(d.map((x) => x.angleTitle)).toEqual(brief.angles.map((a) => a.title));
    expect(d[0]?.title).toBe("عنوان 1");
    expect(d[0]?.text).toBe("سطر أول 1\nسطر تاني 1");
  });

  it("الرقم وعنوان الزاوية بيجوا من الـbrief مش من الموديل", () => {
    const brief = makeBrief();
    const items = rawDrafts().map((d) => ({ ...d, id: 9, angle_title: "غلط" }));
    const out = parseDrafts(draftsJson(items), brief);
    expect(out.map((x) => x.id)).toEqual([1, 2, 3, 4]);
    expect(out[0]?.angleTitle).toBe(brief.angles[0]?.title);
  });

  it("العنوان الناقص أو الفاضي بيبقى null والموجود بيتنضف", () => {
    const items = rawDrafts().map((d, i) => {
      if (i === 0) return { ...d, title: null };
      if (i === 1) return { ...d, title: undefined };
      if (i === 2) return { ...d, title: "   " };
      return { ...d, title: "  عنوان   مرتب " };
    });
    const out = parseDrafts(draftsJson(items), makeBrief());
    expect(out.map((x) => x.title)).toEqual([null, null, null, "عنوان مرتب"]);
  });

  it("بيرفض عدد مسودات غلط", () => {
    expectFail(
      () => parseDrafts(draftsJson(rawDrafts().slice(0, 3)), makeBrief()),
      "draft",
      "لازم 4 مسودات بالظبط (جه 3)",
    );
    expectFail(
      () => parseDrafts(draftsJson([...rawDrafts(), { title: "x", text: "زيادة" }]), makeBrief()),
      "draft",
      "(جه 5)",
    );
  });

  it("بيرفض drafts لو مش قايمة", () => {
    expectFail(
      () => parseDrafts('{"drafts":"x"}', makeBrief()),
      "draft",
      "drafts: لازم يكون قايمة",
    );
  });

  it("بيرفض نص مسودة فاضي", () => {
    const a = rawDrafts().map((d, i) => (i === 2 ? { ...d, text: "" } : d));
    expectFail(() => parseDrafts(draftsJson(a), makeBrief()), "draft", "drafts[2].text: فاضي");
    const b = rawDrafts().map((d, i) => (i === 2 ? { ...d, text: "   " } : d));
    expectFail(() => parseDrafts(draftsJson(b), makeBrief()), "draft", "drafts[2].text: فاضي");
  });

  it("بيرفض نص مسودة مش نص", () => {
    const items = rawDrafts().map((d, i) => (i === 0 ? { ...d, text: 5 } : d));
    expectFail(
      () => parseDrafts(draftsJson(items), makeBrief()),
      "draft",
      "drafts[0].text: لازم يكون نص",
    );
  });

  it("بيرفض مسودتين بنفس النص حتى لو المسافات مختلفة", () => {
    const items = rawDrafts().map((d, i) =>
      i === 1 ? { ...d, text: "سطر أول 1\n\nسطر تاني 1" } : d,
    );
    expectFail(() => parseDrafts(draftsJson(items), makeBrief()), "draft", "بنفس النص");
  });

  it("بيرفض مسودة طويلة زيادة", () => {
    const items = rawDrafts().map((d, i) => (i === 0 ? { ...d, text: "س".repeat(8001) } : d));
    expectFail(() => parseDrafts(draftsJson(items), makeBrief()), "draft", "طويل زيادة");
  });

  it("بيوحّد الأسطر ويشيل المسافات الزيادة", () => {
    const items = rawDrafts().map((d, i) =>
      i === 0 ? { ...d, text: "سطر 1  \r\nسطر 2\n\n\n\nسطر 3" } : d,
    );
    const out = parseDrafts(draftsJson(items), makeBrief());
    expect(out[0]?.text).toBe("سطر 1\nسطر 2\n\nسطر 3");
  });
});

/* ------------------------------------------------------------------ */
/* parseCritique                                                       */
/* ------------------------------------------------------------------ */

describe("parseCritique", () => {
  it("بيرجّع التقارير بترتيب المسودات حتى لو الموديل عكس الترتيب", () => {
    const items = [4, 3, 2, 1].map((id) =>
      rawCrit(id, { scores: { ...rawScores(7), originality: id + 2 } }),
    );
    const out = parseCritique(critJson(items), makeDrafts());
    expect(out.map((c) => c.draftId)).toEqual([1, 2, 3, 4]);
    expect(out.map((c) => c.scores.originality)).toEqual([3, 4, 5, 6]);
  });

  it("بيقبل draft_id كنص رقمي", () => {
    const items = [rawCrit(1), rawCrit("2"), rawCrit(3), rawCrit(4)];
    const out = parseCritique(critJson(items), makeDrafts());
    expect(out.map((c) => c.draftId)).toEqual([1, 2, 3, 4]);
  });

  it("بيقبل درجات كسرية ونصية وحدود النطاق", () => {
    const items = four();
    items[0] = rawCrit(1, {
      scores: { originality: 7.5, emotion: "8", rhythm: "8.5", rhyme: 1, dialect: 10, fit: 5 },
    });
    const out = parseCritique(critJson(items), makeDrafts());
    expect(out[0]?.scores).toEqual({
      originality: 7.5,
      emotion: 8,
      rhythm: 8.5,
      rhyme: 1,
      dialect: 10,
      fit: 5,
    });
  });

  it("بيرفض درجة برّه النطاق 1–10", () => {
    for (const bad of [0, 11, 10.5, -3]) {
      const items = four();
      items[0] = rawCrit(1, { scores: { ...rawScores(7), fit: bad } });
      expectFail(
        () => parseCritique(critJson(items), makeDrafts()),
        "critique",
        "scores.fit",
        "برّه النطاق",
      );
    }
  });

  it("بيرفض درجة ناقصة", () => {
    const items = four();
    items[0] = rawCrit(1, { scores: { ...rawScores(7), rhyme: undefined } });
    expectFail(
      () => parseCritique(critJson(items), makeDrafts()),
      "critique",
      "scores.rhyme",
      "لازم يكون رقم",
    );
  });

  it("بيرفض درجة مش رقم", () => {
    const a = four();
    a[1] = rawCrit(2, { scores: { ...rawScores(7), emotion: "عالي" } });
    expectFail(
      () => parseCritique(critJson(a), makeDrafts()),
      "critique",
      "scores.emotion: لازم يكون رقم",
    );
    const b = four();
    b[1] = rawCrit(2, { scores: { ...rawScores(7), emotion: null } });
    expectFail(
      () => parseCritique(critJson(b), makeDrafts()),
      "critique",
      "scores.emotion: لازم يكون رقم",
    );
  });

  it("بيرفض draft_id مش موجود", () => {
    const items = four();
    items[2] = rawCrit(9);
    expectFail(
      () => parseCritique(critJson(items), makeDrafts()),
      "critique",
      "draft_id",
      "مش رقم مسودة موجودة",
    );
  });

  it("بيرفض draft_id متكرر", () => {
    const items = [rawCrit(1), rawCrit(1), rawCrit(3), rawCrit(4)];
    expectFail(
      () => parseCritique(critJson(items), makeDrafts()),
      "critique",
      "critiques[1].draft_id",
      "متكرر",
    );
  });

  it("بيرفض draft_id مش رقم صحيح", () => {
    for (const bad of ["abc", 1.5, undefined]) {
      const items = four();
      items[0] = rawCrit(1, { draft_id: bad });
      expectFail(
        () => parseCritique(critJson(items), makeDrafts()),
        "critique",
        "لازم يكون رقم صحيح",
      );
    }
  });

  it("بيرفض عدد تقارير غلط", () => {
    expectFail(
      () => parseCritique(critJson(four().slice(0, 3)), makeDrafts()),
      "critique",
      "لازم 4 تقارير بالظبط (جه 3)",
    );
  });

  it("بيرفض scores لو مش كائن", () => {
    const items = four();
    items[0] = rawCrit(1, { scores: "x" });
    expectFail(
      () => parseCritique(critJson(items), makeDrafts()),
      "critique",
      "scores: لازم يكون كائن",
    );
  });

  it("بيشيل ملاحظات الأسطر اللي اقتباسها مش في المسودة وبينضّف الباقي", () => {
    const items = four((id) =>
      id === 2
        ? {
            line_notes: [
              { quote: "سطر أول 2", note: "قوي" },
              { quote: "سطر مش موجود", note: "x" },
              { quote: "  سطر   تاني 2 ", note: "ضعيف" },
            ],
          }
        : {},
    );
    const out = parseCritique(critJson(items), makeDrafts());
    expect(out[1]?.lineNotes).toEqual([
      { quote: "سطر أول 2", note: "قوي" },
      { quote: "سطر تاني 2", note: "ضعيف" },
    ]);
    expect(out[0]?.lineNotes).toEqual([]);
  });

  it("بيرفض ملاحظة سطر ناقصة أو line_notes مش قايمة", () => {
    const a = four();
    a[0] = rawCrit(1, { line_notes: [{ quote: "سطر أول 1" }] });
    expectFail(
      () => parseCritique(critJson(a), makeDrafts()),
      "critique",
      "line_notes[0].note",
    );
    const b = four();
    b[0] = rawCrit(1, { line_notes: "x" });
    expectFail(
      () => parseCritique(critJson(b), makeDrafts()),
      "critique",
      "line_notes: لازم يكون قايمة",
    );
  });

  it("strengths وweaknesses وline_notes الناقصة بتبقى قوايم فاضية", () => {
    const items = four(() => ({
      strengths: undefined,
      weaknesses: undefined,
      line_notes: undefined,
    }));
    const out = parseCritique(critJson(items), makeDrafts());
    expect(out[0]?.strengths).toEqual([]);
    expect(out[0]?.weaknesses).toEqual([]);
    expect(out[0]?.lineNotes).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* parseRewrite                                                        */
/* ------------------------------------------------------------------ */

describe("parseRewrite", () => {
  it("بيرجّع النسخ بترتيب المسودات المختارة مهما كان ترتيب الموديل", () => {
    const d = makeDrafts();
    const v = parseRewrite(versionsJson([rawVer(1), rawVer(3)]), d, [3, 1]);
    expect(v.map((x) => x.fromDraftId)).toEqual([3, 1]);
    expect(v.map((x) => x.rank)).toEqual([1, 2]);
    expect(v[0]?.angleTitle).toBe(d[2]?.angleTitle);
    expect(v[0]?.title).toBe("عنوان نهائي 3");
    expect(v[0]?.text).toBe("نسخة نهائية 3\nسطر 3");
    expect(v[1]?.note).toBe("حسّنت الخاتمة 1");
  });

  it("العنوان والملاحظة الناقصين أو الفاضيين بيبقوا null", () => {
    const v = parseRewrite(
      versionsJson([
        rawVer(1, { title: null, note: undefined }),
        rawVer(3, { title: "", note: "   " }),
      ]),
      makeDrafts(),
      [1, 3],
    );
    expect(v.map((x) => x.title)).toEqual([null, null]);
    expect(v.map((x) => x.note)).toEqual([null, null]);
  });

  it("بيرفض عدد نسخ غلط", () => {
    expectFail(
      () => parseRewrite(versionsJson([rawVer(1)]), makeDrafts(), [1, 3]),
      "rewrite",
      "لازم 2 نسخ بالظبط (جه 1)",
    );
    expectFail(
      () => parseRewrite(versionsJson([rawVer(1), rawVer(3), rawVer(2)]), makeDrafts(), [1, 3]),
      "rewrite",
      "(جه 3)",
    );
  });

  it("بيرفض نسخة من مسودة مش مختارة", () => {
    expectFail(
      () => parseRewrite(versionsJson([rawVer(1), rawVer(2)]), makeDrafts(), [1, 3]),
      "rewrite",
      "from_draft_id",
      "مش من المسودات المختارة",
    );
  });

  it("بيرفض from_draft_id متكرر", () => {
    expectFail(
      () => parseRewrite(versionsJson([rawVer(3), rawVer(3)]), makeDrafts(), [3, 1]),
      "rewrite",
      "versions[1].from_draft_id",
      "متكرر",
    );
  });

  it("بيرفض النسختين بنفس النص", () => {
    expectFail(
      () =>
        parseRewrite(
          versionsJson([rawVer(1, { text: "نفس النص" }), rawVer(3, { text: "نفس  النص" })]),
          makeDrafts(),
          [1, 3],
        ),
      "rewrite",
      "النسختين بنفس النص",
    );
  });

  it("بيرفض نص نسخة فاضي", () => {
    expectFail(
      () => parseRewrite(versionsJson([rawVer(1, { text: "" }), rawVer(3)]), makeDrafts(), [1, 3]),
      "rewrite",
      "versions[0].text: فاضي",
    );
  });

  it("بيرفض versions لو مش قايمة", () => {
    expectFail(
      () => parseRewrite('{"versions":"x"}', makeDrafts(), [1, 3]),
      "rewrite",
      "versions: لازم يكون قايمة",
    );
  });

  it("لو الكود بعت مسودة مختارة مش موجودة بيرمي خطأ عادي مش SchemaError", () => {
    expect(() =>
      parseRewrite(versionsJson([rawVer(3), rawVer(9)]), makeDrafts(), [3, 9]),
    ).toThrow(/مش موجودة في drafts/);
  });
});

/* ------------------------------------------------------------------ */
/* parseAlternatives                                                   */
/* ------------------------------------------------------------------ */

describe("parseAlternatives", () => {
  it("بيرجّع 3 بدائل منضّفة", () => {
    const out = parseAlternatives(
      altsJson(["بديل أول", "  بديل   تاني ", "بديل تالت"]),
      "السطر الأصلي",
    );
    expect(out).toEqual(["بديل أول", "بديل تاني", "بديل تالت"]);
  });

  it("بيرفض عدد بدائل غلط أو alternatives مش قايمة", () => {
    expectFail(
      () => parseAlternatives(altsJson(["أ", "ب"]), "الأصلي"),
      "line_alternatives",
      "لازم 3 بدائل بالظبط (جه 2)",
    );
    expectFail(
      () => parseAlternatives('{"alternatives":"x"}', "الأصلي"),
      "line_alternatives",
      "alternatives: لازم يكون قايمة",
    );
  });

  it("بيرفض بديل هو نفس السطر الأصلي", () => {
    expectFail(
      () => parseAlternatives(altsJson(["بديل", "  السطر   الأصلي ", "بديل تاني"]), "السطر الأصلي"),
      "line_alternatives",
      "نفس السطر الأصلي",
    );
  });

  it("بيرفض بديل من سطرين", () => {
    expectFail(
      () => parseAlternatives(altsJson(["أ", "سطر\nتاني", "ج"]), "الأصلي"),
      "line_alternatives",
      "البديل لازم يكون سطر واحد",
    );
  });

  it("بيرفض بدائل متكررة", () => {
    expectFail(
      () => parseAlternatives(altsJson(["أ", "ب", "  أ "]), "الأصلي"),
      "line_alternatives",
      "بدائل متكررة",
    );
  });

  it("بيرفض بديل فاضي أو مش نص", () => {
    expectFail(
      () => parseAlternatives(altsJson(["أ", "", "ج"]), "الأصلي"),
      "line_alternatives",
      "alternatives[1]: فاضي",
    );
    expectFail(
      () => parseAlternatives(altsJson(["أ", 5, "ج"]), "الأصلي"),
      "line_alternatives",
      "alternatives[1]: لازم يكون نص",
    );
  });
});

/* ------------------------------------------------------------------ */
/* parseRevise                                                         */
/* ------------------------------------------------------------------ */

describe("parseRevise", () => {
  const original = { title: "عنوان قديم", text: "سطر ١\nسطر ٢" };

  it("بيقرأ التعديل العادي", () => {
    const raw = JSON.stringify({
      title: "عنوان جديد",
      text: "سطر ١ معدّل\nسطر ٢ معدّل",
      note: "زودت الحزن",
    });
    expect(parseRevise(raw, original)).toEqual({
      title: "عنوان جديد",
      text: "سطر ١ معدّل\nسطر ٢ معدّل",
      note: "زودت الحزن",
    });
  });

  it("بيرفض لو النص والعنوان زي ما هم", () => {
    const raw = JSON.stringify({ title: "عنوان قديم", text: "سطر ١\nسطر ٢", note: "x" });
    expectFail(
      () => parseRevise(raw, original),
      "revise",
      "نفس النص من غير أي تعديل",
    );
  });

  it("بيرفض لو النص نفسه مع اختلاف مسافات بس", () => {
    const raw = JSON.stringify({ text: "سطر ١   سطر ٢" });
    expectFail(
      () => parseRevise(raw, { title: null, text: "سطر ١\nسطر ٢" }),
      "revise",
      "نفس النص من غير أي تعديل",
    );
  });

  it("بيقبل لو العنوان اتغيّر والنص زي ما هو", () => {
    const raw = JSON.stringify({ title: "عنوان جديد", text: "سطر ١\nسطر ٢" });
    const out = parseRevise(raw, original);
    expect(out.title).toBe("عنوان جديد");
    expect(out.text).toBe("سطر ١\nسطر ٢");
  });

  it("بيرفض text فاضي", () => {
    expectFail(
      () => parseRevise(JSON.stringify({ text: "" }), original),
      "revise",
      "text: فاضي",
    );
  });

  it("العنوان والملاحظة الناقصين بيبقوا null", () => {
    const out = parseRevise(
      JSON.stringify({ text: "نص مختلف تمامًا" }),
      { title: null, text: "سطر ١\nسطر ٢" },
    );
    expect(out.title).toBeNull();
    expect(out.note).toBeNull();
  });

  it("بيرفض الرد لو مش كائن أو مش JSON", () => {
    expectFail(() => parseRevise("[1]", original), "revise", "الرد: لازم يكون كائن");
    expectFail(() => parseRevise("مش json", original), "revise", "مش JSON صالح");
  });
});

/* ------------------------------------------------------------------ */
/* SchemaError                                                         */
/* ------------------------------------------------------------------ */

describe("SchemaError", () => {
  it("فيه اسم الخطوة في الرسالة وفي الحقل step", () => {
    const e = schemaError(() => parseDrafts('{"drafts":[]}', makeBrief()));
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("SchemaError");
    expect(e.step).toBe("draft");
    expect(e.message.startsWith("[draft] ")).toBe(true);
  });
});
