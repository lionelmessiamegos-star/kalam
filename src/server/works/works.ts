/*
 * الأعمال المحفوظة والسجل والتقييم (م10).
 *
 * كل طلب كتابة بيخلص بنسختين بيتسجل هنا تلقائيًا (عمل + نسختين
 * مولّدتين)، فالسجل ما بيضيعش لو المستخدم قفل الصفحة. الحفظ الصريح
 * من الواجهة بياخد لقطة من النسخة الحالية بعد تعديلات المستخدم
 * (بدائل سطر/تعديل) كنسخة جديدة معلّمة محفوظة، ولو النص ما اتغيرش
 * عن نسخة موجودة بنعلّم الموجودة بدل ما نكررها.
 *
 * الملكية بتتفحص في كل دالة: عمل مش بتاع المستخدم = مش موجود (404
 * عند طبقة الـAPI)، عشان ما نكشفش وجود أعمال ناس تانية.
 */

import { randomUUID } from "node:crypto";

import { transaction, type KalamDatabase } from "../db/database";
import type {
  PipelineResult,
  WriteRequest,
} from "../pipeline/types";

export class WorkError extends Error {
  readonly code: "not_found" | "invalid";
  readonly userMessage: string;

  constructor(code: "not_found" | "invalid", message: string) {
    super(message);
    this.name = "WorkError";
    this.code = code;
    this.userMessage = message;
  }
}

export interface WorkVersion {
  id: string;
  rank: number;
  angleTitle: string | null;
  title: string | null;
  text: string;
  note: string | null;
  fromDraftId: number | null;
  source: "generated" | "saved";
  saved: boolean;
  createdAt: string;
  rating: { score: number; comment: string | null } | null;
}

export interface WorkSummary {
  id: string;
  title: string | null;
  requestText: string;
  format: string | null;
  dialect: string | null;
  mood: string | null;
  length: string | null;
  audience: string | null;
  topic: string | null;
  mock: boolean;
  saved: boolean;
  savedAt: string | null;
  versionCount: number;
  savedVersionCount: number;
  /** أعلى تقييم ادّاه المستخدم لأي نسخة، أو null. */
  bestScore: number | null;
  costUsd: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkDetail extends WorkSummary {
  brief: Record<string, unknown> | null;
  versions: WorkVersion[];
}

export interface RecordedWork {
  workId: string;
  versions: { id: string; rank: number }[];
}

interface WorkOptions {
  now?: () => Date;
}

function nowIso(options: WorkOptions): string {
  return (options.now ?? (() => new Date()))().toISOString();
}

function notFound(): WorkError {
  return new WorkError("not_found", "العمل ده مش موجود.");
}

/* ------------------------------------------------------------------ */
/* تسجيل نتيجة كتابة في السجل                                          */
/* ------------------------------------------------------------------ */

export function recordCompletedWork(
  db: KalamDatabase,
  userId: string,
  request: WriteRequest,
  outcome: PipelineResult,
  mock: boolean,
  options: WorkOptions = {},
): RecordedWork {
  const at = nowIso(options);
  const workId = randomUUID();
  const brief = outcome.brief;
  const title =
    outcome.versions.find((version) => version.title?.trim())?.title?.trim() ??
    brief.topic?.trim() ??
    null;

  const versions = outcome.versions.map((version) => ({
    id: randomUUID(),
    rank: version.rank,
    version,
  }));

  transaction(db, () => {
    db.prepare(
      `INSERT INTO works
         (id, user_id, title, request_text, format, dialect, mood, length,
          audience, mode, status, brief_json, result_json, cost_usd,
          input_tokens, output_tokens, is_mock, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'done', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      workId,
      userId,
      title,
      request.text,
      brief.format ?? request.format ?? null,
      brief.dialect ?? request.dialect ?? null,
      brief.mood ?? request.mood ?? null,
      brief.length ?? request.length ?? null,
      brief.audience ?? request.audience ?? null,
      outcome.mode,
      JSON.stringify(brief),
      JSON.stringify({
        versions: outcome.versions,
        selectedDraftIds: outcome.selectedDraftIds,
        cost: outcome.cost,
      }),
      outcome.cost.costUsd,
      outcome.cost.inputTokens,
      outcome.cost.outputTokens,
      mock ? 1 : 0,
      at,
      at,
    );
    for (const { id, version } of versions) {
      db.prepare(
        `INSERT INTO work_versions
           (id, work_id, rank, angle_title, title, text, note, from_draft_id,
            source, is_saved, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'generated', 0, ?)`,
      ).run(
        id,
        workId,
        version.rank,
        version.angleTitle ?? null,
        version.title,
        version.text,
        version.note,
        String(version.fromDraftId),
        at,
      );
    }
  });

  return {
    workId,
    versions: versions.map(({ id, rank }) => ({ id, rank })),
  };
}

/* ------------------------------------------------------------------ */
/* القراءة                                                             */
/* ------------------------------------------------------------------ */

type Row = Record<string, unknown>;

function str(row: Row, key: string): string | null {
  const value = row[key];
  return value === null || value === undefined ? null : String(value);
}

function num(row: Row, key: string): number {
  const value = Number(row[key] ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function toSummary(row: Row): WorkSummary {
  let topic: string | null = null;
  const briefJson = str(row, "brief_json");
  if (briefJson) {
    try {
      const brief = JSON.parse(briefJson) as { topic?: unknown };
      topic = typeof brief.topic === "string" ? brief.topic : null;
    } catch {
      topic = null;
    }
  }
  const best = row.best_score;
  return {
    id: String(row.id),
    title: str(row, "title"),
    requestText: String(row.request_text ?? ""),
    format: str(row, "format"),
    dialect: str(row, "dialect"),
    mood: str(row, "mood"),
    length: str(row, "length"),
    audience: str(row, "audience"),
    topic,
    mock: num(row, "is_mock") === 1,
    saved: str(row, "saved_at") !== null,
    savedAt: str(row, "saved_at"),
    versionCount: num(row, "version_count"),
    savedVersionCount: num(row, "saved_version_count"),
    bestScore:
      best === null || best === undefined ? null : Number(best),
    costUsd: num(row, "cost_usd"),
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

const SUMMARY_SELECT = `
  SELECT w.*,
    (SELECT COUNT(*) FROM work_versions v WHERE v.work_id = w.id)
      AS version_count,
    (SELECT COUNT(*) FROM work_versions v
      WHERE v.work_id = w.id AND v.is_saved = 1) AS saved_version_count,
    (SELECT MAX(r.score) FROM ratings r
      WHERE r.work_id = w.id AND r.user_id = w.user_id) AS best_score
  FROM works w`;

export interface ListWorksOptions extends WorkOptions {
  limit?: number;
  offset?: number;
  savedOnly?: boolean;
  query?: string;
}

export function listWorks(
  db: KalamDatabase,
  userId: string,
  options: ListWorksOptions = {},
): { works: WorkSummary[]; total: number } {
  const limit = Math.min(50, Math.max(1, Math.floor(options.limit ?? 20)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const where = ["w.user_id = ?"];
  const params: (string | number)[] = [userId];
  if (options.savedOnly) where.push("w.saved_at IS NOT NULL");
  const query = options.query?.trim();
  if (query) {
    where.push(
      "(w.request_text LIKE ? ESCAPE '\\' OR IFNULL(w.title, '') LIKE ? ESCAPE '\\')",
    );
    const like = `%${query.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    params.push(like, like);
  }
  const whereSql = where.join(" AND ");

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM works w WHERE ${whereSql}`)
    .get(...params) as Row | undefined;
  const rows = db
    .prepare(
      `${SUMMARY_SELECT} WHERE ${whereSql}
       ORDER BY w.created_at DESC, w.rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Row[];

  return { works: rows.map(toSummary), total: num(totalRow ?? {}, "n") };
}

function ownedWorkRow(
  db: KalamDatabase,
  userId: string,
  workId: string,
): Row {
  const row = db
    .prepare(`${SUMMARY_SELECT} WHERE w.id = ? AND w.user_id = ?`)
    .get(workId, userId) as Row | undefined;
  if (!row) throw notFound();
  return row;
}

export function getWork(
  db: KalamDatabase,
  userId: string,
  workId: string,
): WorkDetail {
  const row = ownedWorkRow(db, userId, workId);
  const versionRows = db
    .prepare(
      `SELECT v.*, r.score AS rating_score, r.comment AS rating_comment
       FROM work_versions v
       LEFT JOIN ratings r
         ON r.version_id = v.id AND r.user_id = ?
       WHERE v.work_id = ?
       ORDER BY v.rank ASC, v.created_at ASC`,
    )
    .all(userId, workId) as Row[];

  let brief: Record<string, unknown> | null = null;
  const briefJson = str(row, "brief_json");
  if (briefJson) {
    try {
      const parsed = JSON.parse(briefJson) as unknown;
      brief =
        parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
    } catch {
      brief = null;
    }
  }

  return {
    ...toSummary(row),
    brief,
    versions: versionRows.map((version) => ({
      id: String(version.id),
      rank: num(version, "rank"),
      angleTitle: str(version, "angle_title"),
      title: str(version, "title"),
      text: String(version.text ?? ""),
      note: str(version, "note"),
      fromDraftId:
        version.from_draft_id === null || version.from_draft_id === undefined
          ? null
          : Number(version.from_draft_id),
      source: version.source === "saved" ? "saved" : "generated",
      saved: num(version, "is_saved") === 1,
      createdAt: String(version.created_at ?? ""),
      rating:
        version.rating_score === null || version.rating_score === undefined
          ? null
          : {
              score: Number(version.rating_score),
              comment: str(version, "rating_comment"),
            },
    })),
  };
}

/* ------------------------------------------------------------------ */
/* الحفظ الصريح                                                        */
/* ------------------------------------------------------------------ */

export interface SaveVersionInput {
  title?: string | null;
  text: string;
  note?: string | null;
  angleTitle?: string | null;
}

/**
 * بيحفظ لقطة من نسخة (بعد تعديلات المستخدم غالبًا) وبيعلم العمل محفوظ.
 * نفس النص والعنوان موجودين قبل كده = بنعلّم الموجودة محفوظة وبنرجعها
 * بـcreated=false بدل تكرارها في السجل.
 */
export function saveVersionSnapshot(
  db: KalamDatabase,
  userId: string,
  workId: string,
  input: SaveVersionInput,
  options: WorkOptions = {},
): { version: WorkVersion; created: boolean } {
  ownedWorkRow(db, userId, workId);
  const text = input.text.trim();
  if (!text) throw new WorkError("invalid", "النص فاضي، مفيش حاجة تتحفظ.");
  const title = input.title?.trim() ? input.title.trim() : null;
  const at = nowIso(options);

  const existing = db
    .prepare(
      `SELECT id FROM work_versions
       WHERE work_id = ? AND text = ? AND IFNULL(title, '') = IFNULL(?, '')
       ORDER BY rank ASC LIMIT 1`,
    )
    .get(workId, text, title) as Row | undefined;

  let versionId: string;
  let created = false;
  transaction(db, () => {
    if (existing) {
      versionId = String(existing.id);
      db.prepare("UPDATE work_versions SET is_saved = 1 WHERE id = ?").run(
        versionId,
      );
    } else {
      created = true;
      versionId = randomUUID();
      const rankRow = db
        .prepare(
          "SELECT COALESCE(MAX(rank), 0) + 1 AS next FROM work_versions WHERE work_id = ?",
        )
        .get(workId) as Row;
      db.prepare(
        `INSERT INTO work_versions
           (id, work_id, rank, angle_title, title, text, note, source,
            is_saved, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'saved', 1, ?)`,
      ).run(
        versionId,
        workId,
        num(rankRow, "next"),
        input.angleTitle?.trim() || null,
        title,
        text,
        input.note?.trim() || null,
        at,
      );
    }
    db.prepare(
      `UPDATE works SET saved_at = COALESCE(saved_at, ?), updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(at, at, workId, userId);
  });

  const detail = getWork(db, userId, workId);
  const version = detail.versions.find((item) => item.id === versionId);
  if (!version) throw notFound();
  return { version, created };
}

/** تعليم العمل كله محفوظ/مش محفوظ (اللقطات نفسها بتفضل في السجل). */
export function setWorkSaved(
  db: KalamDatabase,
  userId: string,
  workId: string,
  saved: boolean,
  options: WorkOptions = {},
): WorkSummary {
  ownedWorkRow(db, userId, workId);
  const at = nowIso(options);
  transaction(db, () => {
    db.prepare(
      "UPDATE works SET saved_at = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    ).run(saved ? at : null, at, workId, userId);
    if (!saved) {
      db.prepare(
        "UPDATE work_versions SET is_saved = 0 WHERE work_id = ?",
      ).run(workId);
    }
  });
  return toSummary(ownedWorkRow(db, userId, workId));
}

/* ------------------------------------------------------------------ */
/* التقييم والحذف                                                      */
/* ------------------------------------------------------------------ */

export function rateVersion(
  db: KalamDatabase,
  userId: string,
  workId: string,
  versionId: string,
  score: number,
  comment?: string | null,
  options: WorkOptions = {},
): { score: number; comment: string | null } {
  ownedWorkRow(db, userId, workId);
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    throw new WorkError("invalid", "التقييم لازم يكون من 1 لـ5 نجوم.");
  }
  const version = db
    .prepare("SELECT id FROM work_versions WHERE id = ? AND work_id = ?")
    .get(versionId, workId) as Row | undefined;
  if (!version) throw notFound();

  const cleanComment = comment?.trim() ? comment.trim() : null;
  const at = nowIso(options);
  transaction(db, () => {
    const existing = db
      .prepare(
        `SELECT id FROM ratings
         WHERE user_id = ? AND work_id = ? AND version_id = ?`,
      )
      .get(userId, workId, versionId) as Row | undefined;
    if (existing) {
      db.prepare(
        "UPDATE ratings SET score = ?, comment = ?, updated_at = ? WHERE id = ?",
      ).run(score, cleanComment, at, String(existing.id));
    } else {
      db.prepare(
        `INSERT INTO ratings
           (id, user_id, work_id, version_id, score, comment, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(randomUUID(), userId, workId, versionId, score, cleanComment, at, at);
    }
    db.prepare(
      "UPDATE works SET updated_at = ? WHERE id = ? AND user_id = ?",
    ).run(at, workId, userId);
  });
  return { score, comment: cleanComment };
}

export function deleteWork(
  db: KalamDatabase,
  userId: string,
  workId: string,
): void {
  ownedWorkRow(db, userId, workId);
  // النسخ والتقييمات بتتمسح متسلسلة، وسجل الاستخدام بيحتفظ بالتكلفة
  // من غير ربط بالعمل (ON DELETE SET NULL).
  db.prepare("DELETE FROM works WHERE id = ? AND user_id = ?").run(
    workId,
    userId,
  );
}
