import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/**
 * لودر المحتوى: بيقرا ملفات content/ (لهجات، أنواع، برومبتات، إعدادات الخيارات).
 * - بيتجاهل الملفات اللي بتبدأ بـ _ أو .
 * - بيشيل تعليقات <!-- --> قبل أي حاجة.
 * - بيحمّل الأقسام المطلوبة بس.
 * - أي مشكلة في المحتوى بترمي ContentError، مفيش تخطي صامت.
 */

export class ContentError extends Error {
  readonly file?: string;

  constructor(message: string, file?: string) {
    super(file ? `${message} (${file})` : message);
    this.name = "ContentError";
    this.file = file;
  }
}

/* ---------- الأنواع والثوابت ---------- */

export type Status = "draft" | "reviewed";
export type Requirement = "required" | "optional" | "none";

export interface DialectMeta {
  dialect: string;
  nameAr: string;
  status: Status;
  reviewer: string;
  lastReview: string;
}

export interface FormatMeta {
  format: string;
  nameAr: string;
  status: Status;
  reviewer: string;
  lastReview: string;
  rhyme: Requirement;
  rhythm: Requirement;
}

export interface Section {
  readonly title: string;
  readonly body: string;
}

export interface LoadedDocument<M> {
  readonly id: string;
  readonly meta: M;
  readonly sections: readonly Section[];
  /** الأقسام المختارة متجمعة، كل قسم بعنوانه `## ` */
  readonly text: string;
}

export interface LoadOptions {
  /** أسماء الأقسام المطلوبة بالظبط. لو اتسابت فاضية: كل الأقسام ما عدا نقاط المراجعة. */
  sections?: readonly string[];
}

/** عنصر اختيار في options.json (نوع، لهجة، طول، مزاج، جمهور) */
export interface OptionItem {
  readonly id: string;
  readonly nameAr: string;
}

/** زر تعديل جاهز: instruction هي اللي بتتبعت للموديل في خطوة revise */
export interface RevisionOption extends OptionItem {
  readonly instruction: string;
}

export interface AppOptions {
  readonly version: number;
  readonly formats: readonly OptionItem[];
  readonly dialects: readonly OptionItem[];
  readonly defaultDialect: string;
  readonly lengths: readonly OptionItem[];
  readonly defaultLength: string;
  readonly moods: readonly OptionItem[];
  readonly audiences: readonly OptionItem[];
  readonly defaultAudience: string;
  readonly revisions: readonly RevisionOption[];
}

export const REVIEW_SECTION = "نقاط للمراجعة";

/** عناوين أقسام ملف اللهجة (لازم تطابق الملفات حرفيًا) */
export const DIALECT_SECTIONS = {
  spirit: "الروح العامة",
  vocabulary: "المفردات الأساسية",
  expressions: "التعبيرات الجاهزة",
  rhythm: "الإيقاع والقافية",
  slang: "السلانج حسب الفئة العمرية",
  mistakes: "الأخطاء الشائعة",
  examples: "أمثلة أصلية قصيرة",
  review: REVIEW_SECTION,
} as const;

/** عناوين أقسام ملف النوع (لازم تطابق الملفات حرفيًا) */
export const FORMAT_SECTIONS = {
  purpose: "الغرض والجمهور",
  length: "الطول المعتاد",
  structure: "البنية",
  rules: "قواعد الكتابة",
  questions: "الأسئلة والافتراضات",
  mistakes: "الأخطاء الشائعة",
  output: "شكل المخرجات",
  criteria: "معايير التقييم",
  review: REVIEW_SECTION,
} as const;

const STATUSES = ["draft", "reviewed"] as const;
const REQUIREMENTS = ["required", "optional", "none"] as const;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
/** معرّفات الخيارات في options.json: بتسمح بالشرطة السفلية (زي more_visual) */
const OPTION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const OPTIONS_VERSION = 1;

/* ---------- دوال التحليل (من غير ملفات) ---------- */

function normalize(raw: string): string {
  return raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/** بيشيل تعليقات HTML. تعليق مش مقفول = خطأ. */
export function stripComments(text: string, file?: string): string {
  const out = text.replace(/<!--[\s\S]*?-->/g, "");
  if (out.includes("<!--")) {
    throw new ContentError("في تعليق <!-- مش مقفول بـ -->", file);
  }
  return out
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitFrontmatter(
  text: string,
  file: string,
): { meta: Record<string, string>; body: string } {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") {
    throw new ContentError("الملف لازم يبدأ بـ frontmatter بين ---", file);
  }
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (end === -1) {
    throw new ContentError("الـfrontmatter مش مقفول بـ ---", file);
  }
  const meta: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    if (line.trim() === "") continue;
    const m = /^([A-Za-z_]+):[ \t]*(.*)$/.exec(line);
    if (!m) {
      throw new ContentError(`سطر مش مفهوم في الـfrontmatter: ${line}`, file);
    }
    meta[m[1] ?? ""] = (m[2] ?? "").trim();
  }
  return { meta, body: lines.slice(end + 1).join("\n") };
}

/** بيقسم النص على عناوين `## ` (مش `###`) ويتجاهل اللي جوه code fences. */
function parseSections(text: string, file: string): Section[] {
  const sections: Section[] = [];
  const seen = new Set<string>();
  let current: { title: string; lines: string[] } | null = null;
  let inFence = false;

  const close = () => {
    if (!current) return;
    sections.push({ title: current.title, body: current.lines.join("\n").trim() });
  };

  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const heading = inFence ? null : /^## +(\S.*?)\s*$/.exec(line);
    if (heading) {
      close();
      const title = heading[1] ?? "";
      if (seen.has(title)) {
        throw new ContentError(`القسم "${title}" مكرر`, file);
      }
      seen.add(title);
      current = { title, lines: [] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  close();
  return sections;
}

function pickSections(
  all: readonly Section[],
  wanted: readonly string[] | undefined,
  file: string,
): Section[] {
  const byTitle = new Map<string, Section>();
  for (const s of all) byTitle.set(s.title, s);

  const titles = wanted
    ? Array.from(new Set(wanted))
    : all.map((s) => s.title).filter((t) => t !== REVIEW_SECTION);

  if (titles.length === 0) {
    throw new ContentError("مفيش أقسام للتحميل", file);
  }
  return titles.map((title) => {
    const section = byTitle.get(title);
    if (!section) throw new ContentError(`القسم "${title}" مش موجود`, file);
    if (section.body === "") throw new ContentError(`القسم "${title}" فاضي`, file);
    return section;
  });
}

function renderSections(sections: readonly Section[]): string {
  return sections.map((s) => `## ${s.title}\n\n${s.body}`).join("\n\n");
}

/* ---------- فحص الـfrontmatter ---------- */

function requireField(meta: Record<string, string>, key: string, file: string): string {
  const value = meta[key];
  if (value === undefined || value === "") {
    throw new ContentError(`الحقل "${key}" ناقص في الـfrontmatter`, file);
  }
  return value;
}

function oneOf<T extends string>(
  value: string,
  allowed: readonly T[],
  key: string,
  file: string,
): T {
  const found = allowed.find((a) => a === value);
  if (found === undefined) {
    throw new ContentError(
      `قيمة "${value}" غلط في "${key}". المسموح: ${allowed.join(" | ")}`,
      file,
    );
  }
  return found;
}

function readCommonMeta(meta: Record<string, string>, file: string) {
  const status = oneOf(requireField(meta, "status", file), STATUSES, "status", file);
  const reviewer = meta.reviewer ?? "";
  const lastReview = meta.last_review ?? "";
  if (status === "reviewed" && (reviewer === "" || lastReview === "")) {
    throw new ContentError(
      "status: reviewed لازم يكون معاه reviewer و last_review",
      file,
    );
  }
  return { nameAr: requireField(meta, "name_ar", file), status, reviewer, lastReview };
}

function toDialectMeta(meta: Record<string, string>, id: string, file: string): DialectMeta {
  const dialect = requireField(meta, "dialect", file);
  if (dialect !== id) {
    throw new ContentError(`dialect "${dialect}" لازم يطابق اسم الملف "${id}"`, file);
  }
  return { dialect, ...readCommonMeta(meta, file) };
}

function toFormatMeta(meta: Record<string, string>, id: string, file: string): FormatMeta {
  const format = requireField(meta, "format", file);
  if (format !== id) {
    throw new ContentError(`format "${format}" لازم يطابق اسم الملف "${id}"`, file);
  }
  return {
    format,
    ...readCommonMeta(meta, file),
    rhyme: oneOf(requireField(meta, "rhyme", file), REQUIREMENTS, "rhyme", file),
    rhythm: oneOf(requireField(meta, "rhythm", file), REQUIREMENTS, "rhythm", file),
  };
}

function assertId(id: string, kind: string): void {
  if (!ID_PATTERN.test(id)) {
    throw new ContentError(`معرّف ${kind} غير صالح: "${id}"`);
  }
}

/* ---------- فحص options.json ---------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(
  obj: Record<string, unknown>,
  key: string,
  where: string,
  file: string,
): string {
  const value = obj[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ContentError(`الحقل "${key}" لازم يكون نص مش فاضي في ${where}`, file);
  }
  return value.trim();
}

function readList<T extends OptionItem>(
  root: Record<string, unknown>,
  key: string,
  file: string,
  build: (item: Record<string, unknown>, where: string) => T,
): T[] {
  const list = root[key];
  if (!Array.isArray(list) || list.length === 0) {
    throw new ContentError(`"${key}" لازم تكون قايمة مش فاضية`, file);
  }
  const seen = new Set<string>();
  return list.map((item: unknown, index: number) => {
    const where = `${key}[${index}]`;
    if (!isRecord(item)) {
      throw new ContentError(`العنصر ${where} لازم يكون كائن`, file);
    }
    const entry = build(item, where);
    if (!OPTION_ID_PATTERN.test(entry.id)) {
      throw new ContentError(`معرّف غير صالح "${entry.id}" في ${where}`, file);
    }
    if (seen.has(entry.id)) {
      throw new ContentError(`المعرّف "${entry.id}" مكرر في "${key}"`, file);
    }
    seen.add(entry.id);
    return entry;
  });
}

function readItems(root: Record<string, unknown>, key: string, file: string): OptionItem[] {
  return readList(root, key, file, (item, where) => ({
    id: readText(item, "id", where, file),
    nameAr: readText(item, "nameAr", where, file),
  }));
}

function readDefault(
  root: Record<string, unknown>,
  key: string,
  items: readonly OptionItem[],
  file: string,
): string {
  const value = readText(root, key, "الملف", file);
  if (!items.some((item) => item.id === value)) {
    throw new ContentError(`"${key}" قيمته "${value}" مش موجودة في القايمة`, file);
  }
  return value;
}

function parseOptions(raw: string, file: string): AppOptions {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new ContentError(`JSON غير صالح: ${(error as Error).message}`, file);
  }
  if (!isRecord(data)) {
    throw new ContentError("الملف لازم يكون كائن JSON", file);
  }
  if (data.version !== OPTIONS_VERSION) {
    throw new ContentError(`"version" لازم يكون ${OPTIONS_VERSION}`, file);
  }

  const formats = readItems(data, "formats", file);
  const dialects = readItems(data, "dialects", file);
  const lengths = readItems(data, "lengths", file);
  const moods = readItems(data, "moods", file);
  const audiences = readItems(data, "audiences", file);
  const revisions = readList(data, "revisions", file, (item, where): RevisionOption => ({
    id: readText(item, "id", where, file),
    nameAr: readText(item, "nameAr", where, file),
    instruction: readText(item, "instruction", where, file),
  }));

  return {
    version: OPTIONS_VERSION,
    formats,
    dialects,
    defaultDialect: readDefault(data, "defaultDialect", dialects, file),
    lengths,
    defaultLength: readDefault(data, "defaultLength", lengths, file),
    moods,
    audiences,
    defaultAudience: readDefault(data, "defaultAudience", audiences, file),
    revisions,
  };
}

/* ---------- اللودر ---------- */

interface ParsedFile {
  meta: Record<string, string>;
  sections: readonly Section[];
}

export interface ContentLoaderOptions {
  /** مجلد المحتوى. الافتراضي: content/ جوه مجلد المشروع. */
  root?: string;
}

export function createContentLoader(options: ContentLoaderOptions = {}) {
  const root = options.root ?? join(process.cwd(), "content");
  const cache = new Map<string, { mtimeMs: number; value: unknown }>();

  /** بيقرا الملف ويحلله، ويعيد استخدام النتيجة طول ما وقت التعديل ما اتغيرش. */
  async function cached<T>(file: string, parse: (raw: string) => T): Promise<T> {
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(file)).mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ContentError("الملف مش موجود", file);
      }
      throw error;
    }
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === mtimeMs) return hit.value as T;
    const value = parse(normalize(await readFile(file, "utf8")));
    cache.set(file, { mtimeMs, value });
    return value;
  }

  async function listIds(folder: string): Promise<string[]> {
    const dir = join(root, folder);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ContentError("المجلد مش موجود", dir);
      }
      throw error;
    }
    const ids: string[] = [];
    for (const name of names) {
      if (name.startsWith("_") || name.startsWith(".")) continue;
      if (!name.endsWith(".md")) continue;
      const id = name.slice(0, -3);
      if (!ID_PATTERN.test(id)) {
        throw new ContentError(
          "اسم الملف لازم حروف إنجليزي صغيرة وأرقام وشرطة بس",
          join(dir, name),
        );
      }
      ids.push(id);
    }
    return ids.sort();
  }

  async function loadStructured<M>(
    folder: "dialects" | "formats",
    id: string,
    kind: string,
    toMeta: (meta: Record<string, string>, id: string, file: string) => M,
    loadOptions: LoadOptions,
  ): Promise<LoadedDocument<M>> {
    assertId(id, kind);
    const file = join(root, folder, `${id}.md`);
    const parsed = await cached<ParsedFile>(file, (raw) => {
      const { meta, body } = splitFrontmatter(raw, file);
      return { meta, sections: parseSections(stripComments(body, file), file) };
    });
    const meta = toMeta(parsed.meta, id, file);
    const sections = pickSections(parsed.sections, loadOptions.sections, file);
    return { id, meta, sections, text: renderSections(sections) };
  }

  return {
    listDialects: () => listIds("dialects"),
    listFormats: () => listIds("formats"),

    loadDialect: (id: string, loadOptions: LoadOptions = {}) =>
      loadStructured("dialects", id, "لهجة", toDialectMeta, loadOptions),

    /** معجم موسع اختياري `_ <id>-lexicon.md`؛ null لو مش موجود. */
    async loadLexicon(id: string): Promise<readonly Section[] | null> {
      assertId(id, "لهجة");
      const file = join(root, "dialects", `_${id}-lexicon.md`);
      try {
        return await cached<readonly Section[]>(file, (raw) =>
          parseSections(stripComments(normalize(raw), file), file),
        );
      } catch (error) {
        if (error instanceof ContentError && error.message.startsWith("الملف مش موجود")) return null;
        throw error;
      }
    },

    loadFormat: (id: string, loadOptions: LoadOptions = {}) =>
      loadStructured("formats", id, "نوع", toFormatMeta, loadOptions),

    /** برومبت كامل من content/prompts بعد شيل التعليقات (من غير frontmatter). */
    async loadPrompt(name: string): Promise<string> {
      assertId(name, "برومبت");
      const file = join(root, "prompts", `${name}.md`);
      return cached(file, (raw) => {
        const text = stripComments(raw, file);
        if (text === "") throw new ContentError("البرومبت فاضي", file);
        return text;
      });
    },

    /** خيارات التطبيق من content/config/options.json (متحقق منها). */
    async loadOptions(): Promise<AppOptions> {
      const file = join(root, "config", "options.json");
      return cached(file, (raw) => parseOptions(raw, file));
    },
  };
}

export type ContentLoader = ReturnType<typeof createContentLoader>;

let defaultLoader: ContentLoader | undefined;

/** اللودر الافتراضي على مجلد content/ بتاع المشروع. */
export function getContentLoader(): ContentLoader {
  defaultLoader ??= createContentLoader();
  return defaultLoader;
}
