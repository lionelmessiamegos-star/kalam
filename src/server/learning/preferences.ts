/*
 * التعلّم من ذوق المستخدم (م11).
 *
 * المصادر:
 * - تقييمات النجوم والتعليقات على النسخ (م10).
 * - الحفظ الصريح لنسخة/عمل (إشارة إيجابية أضعف من 5 نجوم).
 * - أحداث التعديل: زر جاهز اتداس، أو طلب حر فيه شكوى مصنّفة.
 *
 * العدّادات في preference_counters بتتعاد حساباتها بالكامل من المصادر
 * دي عند كل تغيير (refreshPreferenceCounters)، بدل الزيادة والنقصان
 * اليدوي اللي بيتلخبط مع تحديث تقييم أو حذف عمل. ملخص الذوق نص عربي
 * قصير حتمي (من غير نداء موديل ولا تكلفة) بيتحقن في برومبتات الكتابة
 * لما الإشارات تكفي، وطلب المستخدم الحالي يفضل أعلى منه دايمًا.
 */

import { randomUUID } from "node:crypto";

import { transaction, type KalamDatabase } from "../db/database";

/* ------------------------------------------------------------------ */
/* تصنيف الشكاوى                                                       */
/* ------------------------------------------------------------------ */

export const COMPLAINT_TAGS = [
  "cliche",
  "forced_rhyme",
  "unnatural_dialect",
  "too_generic",
  "weak_emotion",
  "too_long",
  "too_short",
  "unclear",
  "repetitive",
  "too_formal",
  "too_street",
] as const;

export type ComplaintTag = (typeof COMPLAINT_TAGS)[number];

export const COMPLAINT_LABELS_AR: Record<ComplaintTag, string> = {
  cliche: "كليشيهات ومكرر",
  forced_rhyme: "قافية متكلفة",
  unnatural_dialect: "لهجة مش طبيعية",
  too_generic: "عام ومش مخصوص",
  weak_emotion: "إحساس ضعيف",
  too_long: "طويل زيادة",
  too_short: "قصير زيادة",
  unclear: "مش واضح",
  repetitive: "تكرار",
  too_formal: "فصحى/رسمي زيادة",
  too_street: "شارع/سلانج زيادة",
};

/** توجيه عملي لكل شكوى، بيروح لملخص الذوق اللي الموديل بيقراه. */
const COMPLAINT_GUIDANCE_AR: Record<ComplaintTag, string> = {
  cliche: "تجنّب الكليشيهات والصور المستهلكة، ودوّر على صورة من الحياة اليومية",
  forced_rhyme: "ما تفرضش القافية على حساب المعنى والطبيعية",
  unnatural_dialect: "خلّي اللهجة زي ما بتتقال فعلًا، من غير كلمات مصطنعة",
  too_generic: "خصّص النص بتفاصيل ملموسة بدل الكلام العام",
  weak_emotion: "قوّي صدق الإحساس بالصور والتفاصيل، مش بإعلان الشعور",
  too_long: "اختصر وركّز على أقوى الأسطر",
  too_short: "وسّع بتفاصيل وصور جديدة من غير حشو",
  unclear: "وضّح الفكرة والصور، وقلّل الغموض",
  repetitive: "تجنّب تكرار نفس الفكرة أو الصورة بصياغات قريبة",
  too_formal: "قرّب اللغة من الكلام اليومي وقلّل الرسمية",
  too_street: "قلّل السلانج وخليه على قد عمر المتكلم والموقف",
};

const COMPLAINT_PATTERNS: Record<ComplaintTag, readonly string[]> = {
  cliche: ["كليشيه", "مستهلك", "سمعتها قبل", "تقليدي", "مبتذل", "cliche", "cliché"],
  forced_rhyme: ["قافية متكلفة", "قافيه متكلفه", "قافية مصطنعة", "متكلف", "قافية وحشة", "قافيه وحشه"],
  unnatural_dialect: [
    "لهجة مش طبيعية",
    "لهجه مش طبيعيه",
    "مش مصري",
    "مش بتتقال",
    "كلمات غريبة",
    "مصطنع",
    "لهجة وحشة",
  ],
  too_generic: ["عام", "مش مخصوص", "أي حد", "generic", "مش شخصي", "سطحي"],
  weak_emotion: ["إحساس ضعيف", "احساس ضعيف", "مش حاسس", "بارد", "مفيش إحساس", "مفيش احساس", "مش مؤثر"],
  too_long: ["طويل", "اختصر", "أقصر", "اقصر", "مطول", "حشو"],
  too_short: ["قصير", "أطول", "اطول", "وسع", "زوّد", "زود"],
  unclear: ["مش واضح", "مش فاهم", "غامض", "ملخبط", "مش مفهوم"],
  repetitive: ["تكرار", "مكرر", "بيكرر", "نفس الكلام", "نفس الفكرة"],
  too_formal: ["فصحى", "رسمي", "متفذلك", "أبسط", "ابسط", "بسيط"],
  too_street: ["سلانج", "شارع زيادة", "شارع زياده", "سوقي", "ألفاظ"],
};

function normalizeArabic(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();
}

/** بيصنّف تعليق/طلب حر لوسوم شكاوى معروفة. من غير تخمين بره القواعد. */
export function classifyComplaints(text: string | null | undefined): ComplaintTag[] {
  if (!text?.trim()) return [];
  const normalized = normalizeArabic(text);
  return COMPLAINT_TAGS.filter((tag) =>
    COMPLAINT_PATTERNS[tag].some((pattern) =>
      normalized.includes(normalizeArabic(pattern)),
    ),
  );
}

/* ------------------------------------------------------------------ */
/* الأنواع                                                             */
/* ------------------------------------------------------------------ */

export interface PreferenceCounter {
  key: string;
  count: number;
}

export interface RankedPreference {
  id: string;
  count: number;
}

export interface RankedComplaint {
  tag: ComplaintTag;
  labelAr: string;
  count: number;
}

export interface LearningProfile {
  enabled: boolean;
  /** عدد الإشارات اللي اتبنى عليها الملخص (تقييمات + حفظ + أحداث). */
  signalCount: number;
  ratingCount: number;
  averageScore: number | null;
  savedCount: number;
  likedFormats: RankedPreference[];
  likedMoods: RankedPreference[];
  likedLengths: RankedPreference[];
  dislikedFormats: RankedPreference[];
  dislikedMoods: RankedPreference[];
  revisionPresets: RankedPreference[];
  complaints: RankedComplaint[];
  counters: PreferenceCounter[];
  /** ملخص قصير جاهز للحقن، أو null لو الإشارات لسه قليلة/التعلّم مقفول. */
  tasteSummary: string | null;
  /** شرح للواجهة ليه مفيش ملخص لسه، أو null لو الملخص جاهز. */
  summaryNote: string | null;
}

interface LearningOptions {
  now?: () => Date;
}

type Row = Record<string, unknown>;

function nowIso(options: LearningOptions): string {
  return (options.now ?? (() => new Date()))().toISOString();
}

function safeId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return /^[a-z][a-z0-9_-]{0,63}$/.test(id) ? id : null;
}

/* ------------------------------------------------------------------ */
/* إعادة حساب العدّادات                                                 */
/* ------------------------------------------------------------------ */

function addDimensionSignals(
  counters: Map<string, number>,
  row: Row,
  polarity: "positive" | "negative",
  weight: number,
): void {
  for (const dimension of ["format", "dialect", "mood", "length", "audience"] as const) {
    const id = safeId(row[dimension]);
    if (!id) continue;
    const key = `${dimension}:${id}:${polarity}`;
    counters.set(key, (counters.get(key) ?? 0) + weight);
  }
}

/**
 * بيعيد بناء preference_counters للمستخدم من مصادره الحالية.
 * الوزن: 5 نجوم = 3، 4 نجوم = 2، نجمة = 3 سلبي، نجمتين = 2 سلبي،
 * 3 نجوم محايدة، حفظ نسخة = 2 إيجابي، تعليم عمل محفوظ = 1.
 * الشكاوى من تعليقات التقييم المنخفض/المتوسط وطلبات التعديل الحرة.
 */
export function refreshPreferenceCounters(
  db: KalamDatabase,
  userId: string,
  options: LearningOptions = {},
): PreferenceCounter[] {
  const counters = new Map<string, number>();
  const bump = (key: string, by = 1) =>
    counters.set(key, (counters.get(key) ?? 0) + by);

  const ratings = db
    .prepare(
      `SELECT r.score, r.comment, w.format, w.dialect, w.mood, w.length, w.audience
       FROM ratings r JOIN works w ON w.id = r.work_id
       WHERE r.user_id = ? AND r.score IS NOT NULL`,
    )
    .all(userId) as Row[];
  for (const row of ratings) {
    const score = Number(row.score);
    if (score >= 4) {
      addDimensionSignals(counters, row, "positive", score === 5 ? 3 : 2);
      bump("signal:rating_positive");
    } else if (score <= 2) {
      addDimensionSignals(counters, row, "negative", score === 1 ? 3 : 2);
      bump("signal:rating_negative");
    } else {
      bump("signal:rating_neutral");
    }
    // تعليق على تقييم عالي ممكن يكون مدح، فالشكاوى من 3 نجوم وتحت بس.
    if (score <= 3) {
      for (const tag of classifyComplaints(
        typeof row.comment === "string" ? row.comment : null,
      )) {
        bump(`complaint:${tag}`);
      }
    }
  }

  const savedVersions = db
    .prepare(
      `SELECT w.format, w.dialect, w.mood, w.length, w.audience, COUNT(*) AS n
       FROM work_versions v JOIN works w ON w.id = v.work_id
       WHERE w.user_id = ? AND v.is_saved = 1
       GROUP BY w.format, w.dialect, w.mood, w.length, w.audience`,
    )
    .all(userId) as Row[];
  for (const row of savedVersions) {
    const n = Number(row.n ?? 0);
    addDimensionSignals(counters, row, "positive", n * 2);
    bump("signal:saved_version", n);
  }

  const savedWorks = db
    .prepare(
      `SELECT format, dialect, mood, length, audience, COUNT(*) AS n
       FROM works WHERE user_id = ? AND saved_at IS NOT NULL
       GROUP BY format, dialect, mood, length, audience`,
    )
    .all(userId) as Row[];
  for (const row of savedWorks) {
    const n = Number(row.n ?? 0);
    addDimensionSignals(counters, row, "positive", n);
    bump("signal:saved_work", n);
  }

  const events = db
    .prepare(
      `SELECT kind, key, SUM(weight) AS total, COUNT(*) AS n
       FROM learning_events WHERE user_id = ? GROUP BY kind, key`,
    )
    .all(userId) as Row[];
  for (const row of events) {
    const kind = String(row.kind);
    const rawKey = String(row.key);
    const key =
      safeId(rawKey) ??
      ((COMPLAINT_TAGS as readonly string[]).includes(rawKey) ? rawKey : null);
    if (!key) continue;
    const total = Number(row.total ?? 0);
    if (kind === "revision_preset") bump(`revision:${key}`, total);
    else if (kind === "revision_free") bump(`complaint:${key}`, total);
    else if (kind === "line_alternatives") bump("signal:line_alternatives", total);
  }

  const at = nowIso(options);
  transaction(db, () => {
    db.prepare("DELETE FROM preference_counters WHERE user_id = ?").run(userId);
    const insert = db.prepare(
      `INSERT INTO preference_counters (user_id, key, count, updated_at)
       VALUES (?, ?, ?, ?)`,
    );
    for (const [key, count] of [...counters.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (count > 0) insert.run(userId, key, count, at);
    }
  });

  return [...counters.entries()]
    .filter(([, count]) => count > 0)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/* ------------------------------------------------------------------ */
/* أحداث التعديل                                                       */
/* ------------------------------------------------------------------ */

export function recordRevisionPreset(
  db: KalamDatabase,
  userId: string,
  presetId: string,
  options: LearningOptions = {},
): void {
  const key = safeId(presetId);
  if (!key || !isLearningEnabled(db, userId)) return;
  db.prepare(
    `INSERT INTO learning_events (id, user_id, kind, key, weight, created_at)
     VALUES (?, ?, 'revision_preset', ?, 1, ?)`,
  ).run(randomUUID(), userId, key, nowIso(options));
  refreshPreferenceCounters(db, userId, options);
}

export function recordFreeRevisionComplaints(
  db: KalamDatabase,
  userId: string,
  text: string,
  options: LearningOptions = {},
): ComplaintTag[] {
  const tags = classifyComplaints(text);
  if (tags.length === 0 || !isLearningEnabled(db, userId)) return tags;
  const at = nowIso(options);
  transaction(db, () => {
    const insert = db.prepare(
      `INSERT INTO learning_events (id, user_id, kind, key, weight, created_at)
       VALUES (?, ?, 'revision_free', ?, 1, ?)`,
    );
    for (const tag of tags) insert.run(randomUUID(), userId, tag, at);
  });
  refreshPreferenceCounters(db, userId, options);
  return tags;
}

export function recordLineAlternativesSignal(
  db: KalamDatabase,
  userId: string,
  options: LearningOptions = {},
): void {
  if (!isLearningEnabled(db, userId)) return;
  db.prepare(
    `INSERT INTO learning_events (id, user_id, kind, key, weight, created_at)
     VALUES (?, ?, 'line_alternatives', 'requested', 1, ?)`,
  ).run(randomUUID(), userId, nowIso(options));
  refreshPreferenceCounters(db, userId, options);
}

/* ------------------------------------------------------------------ */
/* الإعدادات وإعادة الضبط                                              */
/* ------------------------------------------------------------------ */

export function isLearningEnabled(db: KalamDatabase, userId: string): boolean {
  const row = db
    .prepare("SELECT enabled FROM user_learning_settings WHERE user_id = ?")
    .get(userId) as Row | undefined;
  return row === undefined ? true : Number(row.enabled) === 1;
}

export function setLearningEnabled(
  db: KalamDatabase,
  userId: string,
  enabled: boolean,
  options: LearningOptions = {},
): LearningProfile {
  db.prepare(
    `INSERT INTO user_learning_settings (user_id, enabled, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled,
       updated_at = excluded.updated_at`,
  ).run(userId, enabled ? 1 : 0, nowIso(options));
  return getLearningProfile(db, userId, options);
}

/**
 * بيمسح أحداث التعلّم والعدّادات. التقييمات والحفظ نفسهم ما بيتمسحوش
 * (دي بيانات المستخدم في أعماله)، لكن من غير أحداث ولو التعلّم مقفول
 * الملخص ما بيتحقنش. لو التعلّم شغال، العدّادات بتتعاد من التقييمات.
 */
export function resetLearning(
  db: KalamDatabase,
  userId: string,
  options: LearningOptions = {},
): LearningProfile {
  transaction(db, () => {
    db.prepare("DELETE FROM learning_events WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM preference_counters WHERE user_id = ?").run(userId);
  });
  return getLearningProfile(db, userId, options);
}

/* ------------------------------------------------------------------ */
/* ملخص الذوق                                                          */
/* ------------------------------------------------------------------ */

const FORMAT_AR: Record<string, string> = {
  song: "الأغاني",
  rap: "الراب",
  hook: "هوكات الفيديو",
  caption: "الكابشن",
  script: "السكريبتات",
  ad: "الإعلانات",
  greeting: "التهنئات",
  poem: "الشعر",
};
const MOOD_AR: Record<string, string> = {
  sad: "الحزين",
  warm: "الدافئ",
  joyful: "المبهج",
  nostalgic: "الحنين",
  proud: "الفخر",
  funny: "الخفيف المرح",
  calm: "الهادئ",
  angry: "الغاضب",
  romantic: "الرومانسي",
  energetic: "الحماسي",
};
const LENGTH_AR: Record<string, string> = {
  short: "القصير",
  medium: "المتوسط",
  long: "الطويل",
};
const REVISION_AR: Record<string, string> = {
  sadder: "أحزن",
  warmer: "أدفأ",
  funnier: "أخف ظلًا",
  streetier: "أكتر شارع",
  simpler: "أبسط",
  shorter: "أقصر",
  longer: "أطول",
  bolder: "أجرأ",
  softer: "أهدأ",
  more_visual: "أكتر صور",
};

function ranked(
  counters: readonly PreferenceCounter[],
  prefix: string,
  suffix: string,
  limit = 3,
): RankedPreference[] {
  return counters
    .filter((item) => item.key.startsWith(prefix) && item.key.endsWith(suffix))
    .map((item) => ({
      id: item.key.slice(prefix.length, item.key.length - suffix.length),
      count: item.count,
    }))
    .filter((item) => item.id !== "")
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .slice(0, limit);
}

function names(
  items: readonly RankedPreference[],
  labels: Record<string, string>,
): string {
  return items.map((item) => labels[item.id] ?? item.id).join(" و");
}

export const MIN_TASTE_SIGNALS = 3;
export const MAX_TASTE_SUMMARY_CHARS = 700;

export function buildTasteSummary(profile: Omit<LearningProfile, "tasteSummary" | "summaryNote">): string | null {
  if (!profile.enabled || profile.signalCount < MIN_TASTE_SIGNALS) return null;
  const lines: string[] = [
    "ذوق المستخدم من تقييماته وحفظه وتعديلاته السابقة (إرشاد فقط؛ طلب المستخدم الحالي والحدود ودليل اللهجة أعلى منه عند التعارض):",
  ];
  const likes: string[] = [];
  if (profile.likedFormats.length) likes.push(`أنواع عجبته: ${names(profile.likedFormats, FORMAT_AR)}`);
  if (profile.likedMoods.length) likes.push(`أمزجة عجبته: ${names(profile.likedMoods, MOOD_AR)}`);
  if (profile.likedLengths.length) likes.push(`طول فضّله: ${names(profile.likedLengths, LENGTH_AR)}`);
  if (likes.length) lines.push(`- ${likes.join("؛ ")}.`);
  const dislikes: string[] = [];
  if (profile.dislikedFormats.length) dislikes.push(`أنواع تقييمها كان واطي: ${names(profile.dislikedFormats, FORMAT_AR)}`);
  if (profile.dislikedMoods.length) dislikes.push(`أمزجة تقييمها كان واطي: ${names(profile.dislikedMoods, MOOD_AR)}`);
  if (dislikes.length) lines.push(`- ${dislikes.join("؛ ")}؛ لو الطلب الحالي طلبها صراحة نفّذ طلبه وحسّن التنفيذ.`);
  if (profile.complaints.length) {
    lines.push(
      `- أكثر شكاوى سابقة: ${profile.complaints.map((item) => item.labelAr).join("، ")}. ${profile.complaints
        .slice(0, 3)
        .map((item) => COMPLAINT_GUIDANCE_AR[item.tag])
        .join("؛ ")}.`,
    );
  }
  if (profile.revisionPresets.length) {
    lines.push(
      `- تعديلات بيطلبها كتير: ${names(profile.revisionPresets, REVISION_AR)}؛ قرّب منها من الأول لو ما تعارضتش مع الطلب.`,
    );
  }
  if (lines.length === 1) return null;
  const summary = lines.join("\n");
  return summary.length <= MAX_TASTE_SUMMARY_CHARS
    ? summary
    : `${summary.slice(0, MAX_TASTE_SUMMARY_CHARS - 1).trimEnd()}…`;
}

export function getLearningProfile(
  db: KalamDatabase,
  userId: string,
  options: LearningOptions = {},
): LearningProfile {
  const enabled = isLearningEnabled(db, userId);
  const counters = refreshPreferenceCounters(db, userId, options);
  const ratingRow = db
    .prepare(
      `SELECT COUNT(*) AS n, AVG(score) AS average
       FROM ratings WHERE user_id = ? AND score IS NOT NULL`,
    )
    .get(userId) as Row;
  const savedRow = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM work_versions v
          JOIN works w ON w.id = v.work_id
          WHERE w.user_id = ? AND v.is_saved = 1)
         +
         (SELECT COUNT(*) FROM works w
          WHERE w.user_id = ? AND w.saved_at IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM work_versions v
              WHERE v.work_id = w.id AND v.is_saved = 1
            )) AS n`,
    )
    .get(userId, userId) as Row;
  const eventRow = db
    .prepare("SELECT COUNT(*) AS n FROM learning_events WHERE user_id = ?")
    .get(userId) as Row;

  const ratingCount = Number(ratingRow.n ?? 0);
  const savedCount = Number(savedRow.n ?? 0);
  const signalCount = ratingCount + savedCount + Number(eventRow.n ?? 0);
  const complaints = counters
    .filter((item) => item.key.startsWith("complaint:"))
    .map((item) => item.key.slice("complaint:".length))
    .filter((tag): tag is ComplaintTag =>
      (COMPLAINT_TAGS as readonly string[]).includes(tag),
    )
    .map((tag) => ({
      tag,
      labelAr: COMPLAINT_LABELS_AR[tag],
      count: counters.find((item) => item.key === `complaint:${tag}`)?.count ?? 0,
    }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, 5);

  const base: Omit<LearningProfile, "tasteSummary" | "summaryNote"> = {
    enabled,
    signalCount,
    ratingCount,
    averageScore:
      ratingRow.average === null || ratingRow.average === undefined
        ? null
        : Math.round(Number(ratingRow.average) * 10) / 10,
    savedCount,
    likedFormats: ranked(counters, "format:", ":positive"),
    likedMoods: ranked(counters, "mood:", ":positive"),
    likedLengths: ranked(counters, "length:", ":positive"),
    dislikedFormats: ranked(counters, "format:", ":negative"),
    dislikedMoods: ranked(counters, "mood:", ":negative"),
    revisionPresets: counters
      .filter((item) => item.key.startsWith("revision:"))
      .map((item) => ({ id: item.key.slice("revision:".length), count: item.count }))
      .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
      .slice(0, 3),
    complaints,
    counters,
  };
  const tasteSummary = buildTasteSummary(base);
  return {
    ...base,
    tasteSummary,
    summaryNote: tasteSummary
      ? null
      : !enabled
        ? "التعلّم مقفول، فمفيش ملخص ذوق بيتحقن في الكتابة."
        : signalCount < MIN_TASTE_SIGNALS
          ? `لسه بنتعلّم ذوقك: قيّم أو احفظ ${MIN_TASTE_SIGNALS - signalCount} كمان عشان الملخص يبدأ يأثر في الكتابة.`
          : "لسه مفيش نمط واضح كفاية من تقييماتك.",
  };
}

/** الملخص الجاهز للحقن في البرومبت، أو null. */
export function getTasteSummary(
  db: KalamDatabase,
  userId: string,
  options: LearningOptions = {},
): string | null {
  return getLearningProfile(db, userId, options).tasteSummary;
}
