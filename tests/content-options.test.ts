import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ContentError,
  DIALECT_SECTIONS,
  FORMAT_SECTIONS,
  createContentLoader,
} from "../src/server/content/loader";

/* ---------- أدوات مساعدة ---------- */

type Raw = Record<string, unknown>;
type Mutator = (options: Raw) => void;

function validOptions(): Raw {
  return {
    version: 1,
    formats: [{ id: "song", nameAr: "أغنية" }],
    dialects: [{ id: "egyptian", nameAr: "مصري" }],
    defaultDialect: "egyptian",
    lengths: [
      { id: "short", nameAr: "قصير" },
      { id: "medium", nameAr: "متوسط" },
    ],
    defaultLength: "medium",
    moods: [{ id: "sad", nameAr: "حزين" }],
    audiences: [{ id: "general", nameAr: "عام" }],
    defaultAudience: "general",
    revisions: [
      { id: "more_visual", nameAr: "أكتر صور", instruction: "اجعل النص أغنى بالصور." },
    ],
  };
}

function build(mutate?: Mutator): string {
  const options = validOptions();
  mutate?.(options);
  return JSON.stringify(options);
}

async function expectContentError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ContentError);
  expect((error as Error).message).toMatch(pattern);
}

/* ---------- loadOptions على ملفات مؤقتة ---------- */

describe("loadOptions (ملفات مؤقتة)", () => {
  let root: string;
  let loader: ReturnType<typeof createContentLoader>;

  const putOptions = (content: string) =>
    writeFile(join(root, "config", "options.json"), content);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kalam-options-"));
    await mkdir(join(root, "config"));
    loader = createContentLoader({ root });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("ملف سليم بيتقبل، ومعرّف فيه شرطة سفلية مسموح (more_visual)", async () => {
    await putOptions(build());
    const options = await loader.loadOptions();

    expect(options.version).toBe(1);
    expect(options.formats).toEqual([{ id: "song", nameAr: "أغنية" }]);
    expect(options.defaultDialect).toBe("egyptian");
    expect(options.defaultLength).toBe("medium");
    expect(options.defaultAudience).toBe("general");
    expect(options.revisions[0]?.id).toBe("more_visual");
    expect(options.revisions[0]?.instruction).toBe("اجعل النص أغنى بالصور.");
  });

  it("JSON بايظ: خطأ واضح", async () => {
    await putOptions("{ not json");
    await expectContentError(loader.loadOptions(), /JSON غير صالح/);
  });

  it("JSON مش كائن: خطأ واضح", async () => {
    await putOptions("[]");
    await expectContentError(loader.loadOptions(), /كائن JSON/);
  });

  it("ملف مش موجود: خطأ واضح", async () => {
    await expectContentError(loader.loadOptions(), /الملف مش موجود/);
  });

  const invalidCases: [string, Mutator, RegExp][] = [
    ["version غلط", (o) => void (o.version = 2), /"version" لازم يكون 1/],
    ["قايمة formats ناقصة", (o) => void delete o.formats, /"formats" لازم تكون قايمة/],
    ["قايمة formats فاضية", (o) => void (o.formats = []), /قايمة مش فاضية/],
    ["عنصر مش كائن", (o) => void (o.moods = ["sad"]), /لازم يكون كائن/],
    ["nameAr ناقص", (o) => void (o.lengths = [{ id: "short" }]), /nameAr/],
    [
      "nameAr فاضي",
      (o) => void (o.lengths = [{ id: "short", nameAr: "   " }]),
      /nameAr/,
    ],
    ["id مش نص", (o) => void (o.moods = [{ id: 5, nameAr: "حزين" }]), /الحقل "id"/],
    [
      "معرّف فيه حروف كبيرة ومسافة",
      (o) => void (o.moods = [{ id: "Bad Id", nameAr: "حزين" }]),
      /معرّف غير صالح/,
    ],
    [
      "معرّف مكرر",
      (o) =>
        void (o.moods = [
          { id: "sad", nameAr: "حزين" },
          { id: "sad", nameAr: "حزين تاني" },
        ]),
      /المعرّف "sad" مكرر/,
    ],
    [
      "افتراضي مش في القايمة",
      (o) => void (o.defaultLength = "huge"),
      /مش موجودة في القايمة/,
    ],
    ["افتراضي ناقص", (o) => void delete o.defaultAudience, /defaultAudience/],
    [
      "instruction ناقص في تعديل",
      (o) => void (o.revisions = [{ id: "sadder", nameAr: "أحزن" }]),
      /instruction/,
    ],
    ["قايمة revisions ناقصة", (o) => void delete o.revisions, /"revisions" لازم تكون قايمة/],
  ];

  it.each(invalidCases)("options غلط: %s", async (_label, mutate, pattern) => {
    await putOptions(build(mutate));
    await expectContentError(loader.loadOptions(), pattern);
  });

  it("لو وقت التعديل اتغير: بيقرا الملف من جديد", async () => {
    const file = join(root, "config", "options.json");
    await writeFile(file, build());
    const first = await loader.loadOptions();
    expect(first.moods).toHaveLength(1);

    await writeFile(
      file,
      build((o) => {
        o.moods = [
          { id: "sad", nameAr: "حزين" },
          { id: "calm", nameAr: "هادئ" },
        ];
      }),
    );
    await utimes(file, new Date(), new Date(Date.now() + 10_000));
    const second = await loader.loadOptions();
    expect(second.moods).toHaveLength(2);
  });
});

/* ---------- الملف الحقيقي (لازم يتشغل من مجلد المشروع) ---------- */

describe("content/config/options.json الحقيقي", () => {
  const real = createContentLoader();

  it("عدد الخيارات: 8 أنواع، 5 لهجات، 3 أطوال، 10 مزاجات، 5 جمهور، 10 تعديلات", async () => {
    const o = await real.loadOptions();
    expect(o.formats).toHaveLength(8);
    expect(o.dialects).toHaveLength(5);
    expect(o.lengths).toHaveLength(3);
    expect(o.moods).toHaveLength(10);
    expect(o.audiences).toHaveLength(5);
    expect(o.revisions).toHaveLength(10);
  });

  it("معرّفات الأنواع مطابقة لملفات content/formats", async () => {
    const o = await real.loadOptions();
    const fromOptions = o.formats.map((f) => f.id).sort();
    expect(fromOptions).toEqual(await real.listFormats());
  });

  it("معرّفات اللهجات مطابقة لملفات content/dialects", async () => {
    const o = await real.loadOptions();
    const fromOptions = o.dialects.map((d) => d.id).sort();
    expect(fromOptions).toEqual(await real.listDialects());
  });

  it("اسم كل نوع في options.json = name_ar في ملفه", async () => {
    const o = await real.loadOptions();
    for (const item of o.formats) {
      const doc = await real.loadFormat(item.id, { sections: [FORMAT_SECTIONS.purpose] });
      expect(doc.meta.nameAr, `اسم النوع ${item.id}`).toBe(item.nameAr);
    }
  });

  it("اسم كل لهجة في options.json = name_ar في ملفها", async () => {
    const o = await real.loadOptions();
    for (const item of o.dialects) {
      const doc = await real.loadDialect(item.id, { sections: [DIALECT_SECTIONS.spirit] });
      expect(doc.meta.nameAr, `اسم اللهجة ${item.id}`).toBe(item.nameAr);
    }
  });

  it("الافتراضيات: مصري، متوسط، عام", async () => {
    const o = await real.loadOptions();
    expect(o.defaultDialect).toBe("egyptian");
    expect(o.defaultLength).toBe("medium");
    expect(o.defaultAudience).toBe("general");
  });

  it("الأطوال والجمهور بمعرّفاتها المتفق عليها", async () => {
    const o = await real.loadOptions();
    expect(o.lengths.map((l) => l.id)).toEqual(["short", "medium", "long"]);
    expect(o.audiences.map((a) => a.id)).toEqual([
      "general",
      "teens",
      "youth",
      "adults",
      "seniors",
    ]);
  });

  it("أزرار التعديل: الأساسية موجودة وكل واحد له تعليمة حقيقية", async () => {
    const o = await real.loadOptions();
    const names = o.revisions.map((r) => r.nameAr);
    for (const expected of ["أحزن", "أكتر شارع", "أبسط", "أقصر"]) {
      expect(names, `زر ${expected}`).toContain(expected);
    }
    for (const revision of o.revisions) {
      expect(revision.instruction.length, `تعليمة ${revision.id}`).toBeGreaterThan(20);
    }
  });

  it("مفيش حروف تالفة (U+FFFD) في options.json", async () => {
    const text = await readFile(join(process.cwd(), "content", "config", "options.json"), "utf8");
    expect(text.includes("\uFFFD")).toBe(false);
  });
});
