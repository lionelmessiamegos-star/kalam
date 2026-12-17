import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ContentError,
  DIALECT_SECTIONS,
  FORMAT_SECTIONS,
  REVIEW_SECTION,
  createContentLoader,
  stripComments,
  type Requirement,
} from "../src/server/content/loader";

/* ---------- أدوات مساعدة ---------- */

const FENCE = "`".repeat(3);

type Fields = Record<string, string | null>;

/** null معناها: شيل الحقل من الـfrontmatter */
function frontmatter(defaults: Fields, overrides: Fields): string {
  const fields: Fields = { ...defaults, ...overrides };
  const lines = Object.entries(fields)
    .filter((entry): entry is [string, string] => entry[1] !== null)
    .map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join("\n")}\n---\n`;
}

function formatFm(id: string, overrides: Fields = {}): string {
  return frontmatter(
    {
      format: id,
      name_ar: "تجربة",
      status: "draft",
      reviewer: "",
      last_review: "",
      rhyme: "optional",
      rhythm: "required",
    },
    overrides,
  );
}

function dialectFm(id: string, overrides: Fields = {}): string {
  return frontmatter(
    {
      dialect: id,
      name_ar: "لهجة تجربة",
      status: "draft",
      reviewer: "",
      last_review: "",
    },
    overrides,
  );
}

function body(titles: readonly string[]): string {
  return titles.map((title) => `## ${title}\n\nمحتوى ${title}\n`).join("\n");
}

async function expectContentError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ContentError);
  expect((error as Error).message).toMatch(pattern);
}

const ALL_FORMAT_TITLES = Object.values(FORMAT_SECTIONS);
const ALL_DIALECT_TITLES = Object.values(DIALECT_SECTIONS);

/* ---------- stripComments ---------- */

describe("stripComments", () => {
  it("بيشيل التعليقات اللي في سطر واحد وفي كذا سطر", () => {
    const text = "قبل <!-- سطر واحد --> بعد\n<!--\nكذا\nسطر\n-->\nآخر";
    const out = stripComments(text);
    expect(out).not.toContain("<!--");
    expect(out).not.toContain("كذا");
    expect(out).toContain("قبل");
    expect(out).toContain("بعد");
    expect(out).toContain("آخر");
  });

  it("بيضم الأسطر الفاضية الزيادة اللي بتسيبها التعليقات", () => {
    expect(stripComments("a\n<!-- x -->\n\n\nb")).toBe("a\n\nb");
  });

  it("بيرمي ContentError لو في تعليق مش مقفول", () => {
    expect(() => stripComments("نص <!-- مفتوح", "x.md")).toThrow(ContentError);
    expect(() => stripComments("نص <!-- مفتوح", "x.md")).toThrow(/تعليق/);
  });
});

/* ---------- اللودر على ملفات مؤقتة ---------- */

describe("createContentLoader (ملفات مؤقتة)", () => {
  let root: string;
  let loader: ReturnType<typeof createContentLoader>;

  const put = (relative: string, content: string) => writeFile(join(root, relative), content);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kalam-content-"));
    await mkdir(join(root, "dialects"));
    await mkdir(join(root, "formats"));
    await mkdir(join(root, "prompts"));
    loader = createContentLoader({ root });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /* --- الأقسام --- */

  it("الافتراضي: كل الأقسام ما عدا نقاط المراجعة", async () => {
    await put("formats/song.md", formatFm("song") + body(ALL_FORMAT_TITLES));
    const doc = await loader.loadFormat("song");

    expect(doc.sections.map((s) => s.title)).toEqual(
      ALL_FORMAT_TITLES.filter((title) => title !== REVIEW_SECTION),
    );
    expect(doc.meta.nameAr).toBe("تجربة");
    expect(doc.meta.rhyme).toBe("optional");
    expect(doc.meta.rhythm).toBe("required");
    expect(doc.meta.status).toBe("draft");
    expect(doc.text.startsWith("## الغرض والجمهور\n\nمحتوى الغرض والجمهور")).toBe(true);
    expect(doc.text).not.toContain(REVIEW_SECTION);
  });

  it("بيحمّل الأقسام المطلوبة بس وبترتيب الطلب، ويقدر يطلب نقاط المراجعة بالاسم", async () => {
    await put("formats/song.md", formatFm("song") + body(ALL_FORMAT_TITLES));

    const doc = await loader.loadFormat("song", {
      sections: [FORMAT_SECTIONS.rules, FORMAT_SECTIONS.purpose],
    });
    expect(doc.sections.map((s) => s.title)).toEqual(["قواعد الكتابة", "الغرض والجمهور"]);
    expect(doc.text).not.toContain("## البنية");

    const withReview = await loader.loadFormat("song", { sections: [REVIEW_SECTION] });
    expect(withReview.text).toContain("## نقاط للمراجعة");
  });

  it("قسم مطلوب مش موجود: خطأ واضح", async () => {
    await put("formats/song.md", formatFm("song") + body([FORMAT_SECTIONS.purpose]));
    await expectContentError(
      loader.loadFormat("song", { sections: ["البنية"] }),
      /القسم "البنية" مش موجود/,
    );
  });

  it("قسم فاضي: خطأ واضح", async () => {
    await put(
      "formats/song.md",
      formatFm("song") + "## الغرض والجمهور\n\n## البنية\n\nنص\n",
    );
    await expectContentError(loader.loadFormat("song"), /القسم "الغرض والجمهور" فاضي/);
  });

  it("قسم مكرر: خطأ واضح", async () => {
    await put("formats/song.md", formatFm("song") + "## أ\n\nنص\n\n## أ\n\nنص\n");
    await expectContentError(loader.loadFormat("song"), /القسم "أ" مكرر/);
  });

  it("عنوان جوه تعليق ما يتحسبش قسم، والتعليق ما بيوصلش للنص", async () => {
    const content = [
      "## أ",
      "",
      "نص أ",
      "",
      "<!--",
      "## مخفي",
      "تعليق سري",
      "-->",
      "",
      "## ب",
      "",
      "نص ب",
      "",
    ].join("\n");
    await put("formats/song.md", formatFm("song") + content);
    const doc = await loader.loadFormat("song");

    expect(doc.sections.map((s) => s.title)).toEqual(["أ", "ب"]);
    expect(doc.text).not.toContain("مخفي");
    expect(doc.text).not.toContain("تعليق سري");
  });

  it("عنوان جوه code fence ما يتحسبش قسم", async () => {
    const content = ["## أ", "", FENCE, "## جوه الكود", FENCE, "", "نص", ""].join("\n");
    await put("formats/song.md", formatFm("song") + content);
    const doc = await loader.loadFormat("song");

    expect(doc.sections.map((s) => s.title)).toEqual(["أ"]);
    expect(doc.text).toContain("## جوه الكود");
  });

  it("أي نص قبل أول عنوان بعد الـfrontmatter ما بيتحمّلش", async () => {
    await put("formats/song.md", formatFm("song") + "مقدمة مش للموديل\n\n## أ\n\nنص\n");
    const doc = await loader.loadFormat("song");
    expect(doc.text).not.toContain("مقدمة");
    expect(doc.sections).toHaveLength(1);
  });

  it("عنوان ### ما بيقسمش القسم", async () => {
    await put(
      "formats/song.md",
      formatFm("song") + "## أ\n\nنص\n\n### فرعي\n\nتفصيل\n",
    );
    const doc = await loader.loadFormat("song");

    expect(doc.sections).toHaveLength(1);
    expect(doc.sections[0]?.body).toContain("### فرعي");
    expect(doc.sections[0]?.body).toContain("تفصيل");
  });

  /* --- الـfrontmatter --- */

  const frontmatterCases: [string, string, RegExp][] = [
    ["من غير frontmatter", "## أ\n\nنص\n", /يبدأ بـ frontmatter/],
    ["frontmatter مش مقفول", "---\nformat: song\n", /frontmatter مش مقفول/],
    [
      "سطر مش مفهوم في الـfrontmatter",
      "---\nformat: song\nسطر عربي من غير نقطتين\n---\n## أ\n\nنص\n",
      /سطر مش مفهوم/,
    ],
    ["حقل name_ar ناقص", formatFm("song", { name_ar: null }) + "## أ\n\nنص\n", /name_ar/],
    ["status قيمته غلط", formatFm("song", { status: "final" }) + "## أ\n\nنص\n", /status/],
    ["rhyme قيمته غلط", formatFm("song", { rhyme: "maybe" }) + "## أ\n\nنص\n", /rhyme/],
    ["حقل rhythm ناقص", formatFm("song", { rhythm: null }) + "## أ\n\nنص\n", /rhythm/],
    [
      "format مش مطابق لاسم الملف",
      formatFm("rap") + "## أ\n\nنص\n",
      /لازم يطابق/,
    ],
    [
      "reviewed من غير reviewer",
      formatFm("song", { status: "reviewed" }) + "## أ\n\nنص\n",
      /reviewer/,
    ],
  ];

  it.each(frontmatterCases)("frontmatter غلط: %s", async (_label, content, pattern) => {
    await put("formats/song.md", content);
    await expectContentError(loader.loadFormat("song"), pattern);
  });

  it("reviewed مع reviewer و last_review: بيتقبل", async () => {
    await put(
      "formats/song.md",
      formatFm("song", { status: "reviewed", reviewer: "أحمد", last_review: "2025-01-15" }) +
        "## أ\n\nنص\n",
    );
    const doc = await loader.loadFormat("song");
    expect(doc.meta.status).toBe("reviewed");
    expect(doc.meta.reviewer).toBe("أحمد");
    expect(doc.meta.lastReview).toBe("2025-01-15");
  });

  /* --- اللهجات --- */

  it("loadDialect: بيقرا الـmeta والأقسام", async () => {
    await put("dialects/egyptian.md", dialectFm("egyptian") + body(ALL_DIALECT_TITLES));
    const doc = await loader.loadDialect("egyptian");

    expect(doc.meta.dialect).toBe("egyptian");
    expect(doc.meta.nameAr).toBe("لهجة تجربة");
    expect(doc.sections.map((s) => s.title)).toEqual(
      ALL_DIALECT_TITLES.filter((title) => title !== REVIEW_SECTION),
    );
  });

  it("loadDialect: dialect مش مطابق لاسم الملف", async () => {
    await put("dialects/egyptian.md", dialectFm("khaleeji") + "## أ\n\nنص\n");
    await expectContentError(loader.loadDialect("egyptian"), /لازم يطابق/);
  });

  /* --- الملفات والمعرّفات --- */

  it("ملف مش موجود: خطأ واضح", async () => {
    await expectContentError(loader.loadFormat("song"), /الملف مش موجود/);
  });

  it.each(["../etc/passwd", "Song", "_template", "a b", ""])(
    "معرّف غير صالح مرفوض: %j",
    async (id) => {
      await expectContentError(loader.loadFormat(id), /غير صالح/);
    },
  );

  /* --- القوائم --- */

  it("listFormats: بيتجاهل _ و . وغير md، ومرتب أبجديًا", async () => {
    await put("formats/song.md", "");
    await put("formats/rap.md", "");
    await put("formats/_template.md", "");
    await put("formats/.hidden.md", "");
    await put("formats/notes.txt", "");

    expect(await loader.listFormats()).toEqual(["rap", "song"]);
  });

  it("listFormats: اسم ملف مش صالح بيرمي خطأ بدل ما يختفي", async () => {
    await put("formats/song.md", "");
    await put("formats/Bad Name.md", "");
    await expectContentError(loader.listFormats(), /حروف إنجليزي/);
  });

  it("listFormats: مجلد مش موجود", async () => {
    const lost = createContentLoader({ root: join(root, "nope") });
    await expectContentError(lost.listFormats(), /المجلد مش موجود/);
  });

  it("listDialects: بيتجاهل القالب", async () => {
    await put("dialects/egyptian.md", "");
    await put("dialects/gulf.md", "");
    await put("dialects/_template.md", "");

    expect(await loader.listDialects()).toEqual(["egyptian", "gulf"]);
  });

  /* --- التخزين المؤقت --- */

  it("لو وقت التعديل اتغير: بيقرا الملف من جديد", async () => {
    const file = join(root, "formats", "song.md");
    await writeFile(file, formatFm("song") + "## أ\n\nنص قديم\n");
    const first = await loader.loadFormat("song");
    expect(first.text).toContain("نص قديم");

    await writeFile(file, formatFm("song") + "## أ\n\nنص جديد\n");
    await utimes(file, new Date(), new Date(Date.now() + 10_000));
    const second = await loader.loadFormat("song");
    expect(second.text).toContain("نص جديد");
    expect(second.text).not.toContain("نص قديم");
  });

  it("لو وقت التعديل ثابت: بيستخدم النسخة المحفوظة", async () => {
    const file = join(root, "formats", "song.md");
    const fixed = new Date("2024-01-01T00:00:00Z");

    await writeFile(file, formatFm("song") + "## أ\n\nنص قديم\n");
    await utimes(file, fixed, fixed);
    await loader.loadFormat("song");

    await writeFile(file, formatFm("song") + "## أ\n\nنص جديد\n");
    await utimes(file, fixed, fixed);
    const again = await loader.loadFormat("song");
    expect(again.text).toContain("نص قديم");
  });

  /* --- البرومبتات --- */

  it("loadPrompt: بيشيل التعليقات ومن غير frontmatter", async () => {
    await put("prompts/00-principles.md", "<!-- تعليق -->\n\n## مبدأ\n\nنص\n");
    expect(await loader.loadPrompt("00-principles")).toBe("## مبدأ\n\nنص");
  });

  it("loadPrompt: برومبت فاضي بعد شيل التعليقات", async () => {
    await put("prompts/empty.md", "<!-- تعليق بس -->\n");
    await expectContentError(loader.loadPrompt("empty"), /فاضي/);
  });

  it("loadPrompt: برومبت مش موجود", async () => {
    await expectContentError(loader.loadPrompt("missing"), /الملف مش موجود/);
  });
});

/* ---------- المحتوى الحقيقي (لازم يتشغل من مجلد المشروع) ---------- */

describe("المحتوى الحقيقي في content/", () => {
  const real = createContentLoader();

  const REAL_FORMATS: Record<string, readonly [Requirement, Requirement]> = {
    ad: ["optional", "optional"],
    caption: ["optional", "optional"],
    greeting: ["optional", "optional"],
    hook: ["optional", "optional"],
    poem: ["required", "required"],
    rap: ["required", "required"],
    script: ["optional", "optional"],
    song: ["required", "required"],
  };

  it("listFormats: التمانية أنواع بالظبط", async () => {
    expect(await real.listFormats()).toEqual([
      "ad",
      "caption",
      "greeting",
      "hook",
      "poem",
      "rap",
      "script",
      "song",
    ]);
  });

  it("listDialects: فيها المصري ومفيهاش القالب", async () => {
    const ids = await real.listDialects();
    expect(ids).toContain("egyptian");
    expect(ids).not.toContain("_template");
  });

  it.each(Object.entries(REAL_FORMATS))(
    "النوع %s: أقسامه كاملة والـmeta مظبوط",
    async (id, [rhyme, rhythm]) => {
      const full = await real.loadFormat(id, { sections: ALL_FORMAT_TITLES });
      expect(full.sections.map((s) => s.title)).toEqual(ALL_FORMAT_TITLES);
      expect(full.meta.format).toBe(id);
      expect(full.meta.rhyme).toBe(rhyme);
      expect(full.meta.rhythm).toBe(rhythm);

      const byDefault = await real.loadFormat(id);
      expect(byDefault.text).not.toContain("## نقاط للمراجعة");
      expect(byDefault.text).not.toContain("<!--");
    },
  );

  it("الدليل المصري: الأقسام التمانية كاملة", async () => {
    const doc = await real.loadDialect("egyptian", { sections: ALL_DIALECT_TITLES });
    expect(doc.meta.dialect).toBe("egyptian");
    expect(doc.sections.map((s) => s.title)).toEqual(ALL_DIALECT_TITLES);
  });

  it("الدليل المصري: الافتراضي من غير نقاط المراجعة ومن غير تعليقات", async () => {
    const doc = await real.loadDialect("egyptian");
    expect(doc.text).not.toContain("## نقاط للمراجعة");
    expect(doc.text).not.toContain("<!--");
  });

  it("المبادئ: التسع أقسام بالترتيب ومن غير تعليقات", async () => {
    const text = await real.loadPrompt("00-principles");
    expect(text).not.toContain("<!--");
    expect(text.match(/^## .+$/gm)).toEqual([
      "## الدور والمهمة",
      "## ترتيب الأولويات",
      "## الأصالة",
      "## الكلام الطبيعي واللهجة",
      "## الصور والإحساس",
      "## عدم الاختلاق",
      "## الحدود",
      "## شكل الرد",
      "## نص المستخدم",
    ]);
  });

  it("القوالب (_template) مش بتتحمّل", async () => {
    await expectContentError(real.loadFormat("_template"), /غير صالح/);
    await expectContentError(real.loadDialect("_template"), /غير صالح/);
  });

  it("مفيش حروف تالفة (U+FFFD) في أي ملف md جوه content/", async () => {
    const dir = join(process.cwd(), "content");
    const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith(".md"));
    expect(files.length).toBeGreaterThanOrEqual(12);

    for (const file of files) {
      const text = await readFile(join(dir, file), "utf8");
      expect(text.includes("\uFFFD"), `حرف تالف في ${file}`).toBe(false);
    }
  });
});
