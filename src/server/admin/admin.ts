import type { KalamDatabase } from "../db/database";
import { COMPLAINT_LABELS_AR, type ComplaintTag } from "../learning/preferences";

/**
 * لوحة الأدمن (م12): إحصائيات، مستخدمين، شكاوى، وإجراءات إدارة.
 *
 * قواعد أمان ثابتة:
 * - الأدمن ما يقدرش يعطّل نفسه ولا ينزّل نفسه من أدمن.
 * - آخر أدمن نشط ما يتعطّلش ولا يتنزّل، عشان ما نقفلش الباب على نفسنا.
 * - الشكاوى أرقام مجمعة + تعليقات تقييم منخفضة حديثة من غير نصوص
 *   الأعمال نفسها.
 */

export class AdminError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "AdminError";
    this.code = code;
    this.status = status;
  }
}

export interface AdminStats {
  users: { total: number; admins: number; disabled: number; new7d: number };
  works: { total: number; saved: number; mock: number };
  ratings: { total: number; average: number | null; low: number };
  usage24h: UsageBucket;
  usage7d: UsageBucket;
  byFormat: { format: string; works: number }[];
  complaints: { tag: string; labelAr: string; count: number }[];
  recentLowRatings: {
    score: number;
    comment: string | null;
    format: string | null;
    dialect: string | null;
    createdAt: string;
  }[];
  limitsApproved: boolean;
}

export interface UsageBucket {
  requests: number;
  ok: number;
  errors: number;
  questions: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

export interface AdminUser {
  id: string;
  email: string;
  displayName: string | null;
  role: "user" | "admin";
  disabledAt: string | null;
  createdAt: string;
  works: number;
  ratings: number;
  usage7d: number;
  cost7dUsd: number;
}

type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v ?? 0);
const round2 = (v: number) => Math.round(v * 100) / 100;

function usageBucket(db: KalamDatabase, sinceIso: string): UsageBucket {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n,
        SUM(CASE WHEN status='ok' THEN 1 ELSE 0 END) AS ok,
        SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) AS errors,
        SUM(CASE WHEN status='question' THEN 1 ELSE 0 END) AS questions,
        COALESCE(SUM(cost_usd),0) AS cost,
        COALESCE(SUM(input_tokens),0) AS inp,
        COALESCE(SUM(output_tokens),0) AS outp
       FROM usage_events WHERE created_at >= ?`,
    )
    .get(sinceIso) as Row;
  return {
    requests: num(row.n),
    ok: num(row.ok),
    errors: num(row.errors),
    questions: num(row.questions),
    costUsd: round2(num(row.cost)),
    inputTokens: num(row.inp),
    outputTokens: num(row.outp),
  };
}

export function getAdminStats(
  db: KalamDatabase,
  options: { now?: () => Date; limitsApproved?: boolean } = {},
): AdminStats {
  const now = (options.now ?? (() => new Date()))();
  const dayAgo = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600_000).toISOString();

  const u = db
    .prepare(
      `SELECT COUNT(*) AS total,
        SUM(CASE WHEN role='admin' THEN 1 ELSE 0 END) AS admins,
        SUM(CASE WHEN disabled_at IS NOT NULL THEN 1 ELSE 0 END) AS disabled,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS new7d
       FROM users`,
    )
    .get(weekAgo) as Row;
  const w = db
    .prepare(
      `SELECT COUNT(*) AS total,
        SUM(CASE WHEN saved_at IS NOT NULL THEN 1 ELSE 0 END) AS saved,
        SUM(CASE WHEN is_mock=1 THEN 1 ELSE 0 END) AS mock
       FROM works`,
    )
    .get() as Row;
  const r = db
    .prepare(
      `SELECT COUNT(*) AS total, AVG(score) AS avg,
        SUM(CASE WHEN score <= 2 THEN 1 ELSE 0 END) AS low
       FROM ratings WHERE score IS NOT NULL`,
    )
    .get() as Row;

  const byFormat = (
    db
      .prepare(
        `SELECT COALESCE(format,'غير محدد') AS format, COUNT(*) AS n
         FROM works GROUP BY format ORDER BY n DESC LIMIT 8`,
      )
      .all() as Row[]
  ).map((row) => ({ format: String(row.format), works: num(row.n) }));

  const complaints = (
    db
      .prepare(
        `SELECT substr(key, 11) AS tag, SUM(count) AS n
         FROM preference_counters WHERE key LIKE 'complaint:%'
         GROUP BY key ORDER BY n DESC LIMIT 11`,
      )
      .all() as Row[]
  ).map((row) => {
    const tag = String(row.tag);
    return {
      tag,
      labelAr: COMPLAINT_LABELS_AR[tag as ComplaintTag] ?? tag,
      count: num(row.n),
    };
  });

  const recentLowRatings = (
    db
      .prepare(
        `SELECT r.score AS score, r.comment AS comment, w.format AS format,
                w.dialect AS dialect, r.created_at AS created_at
         FROM ratings r JOIN works w ON w.id = r.work_id
         WHERE r.score IS NOT NULL AND r.score <= 3
         ORDER BY r.created_at DESC LIMIT 10`,
      )
      .all() as Row[]
  ).map((row) => ({
    score: num(row.score),
    comment: row.comment == null ? null : String(row.comment),
    format: row.format == null ? null : String(row.format),
    dialect: row.dialect == null ? null : String(row.dialect),
    createdAt: String(row.created_at),
  }));

  return {
    users: {
      total: num(u.total),
      admins: num(u.admins),
      disabled: num(u.disabled),
      new7d: num(u.new7d),
    },
    works: { total: num(w.total), saved: num(w.saved), mock: num(w.mock) },
    ratings: {
      total: num(r.total),
      average: r.avg == null ? null : round2(num(r.avg)),
      low: num(r.low),
    },
    usage24h: usageBucket(db, dayAgo),
    usage7d: usageBucket(db, weekAgo),
    byFormat,
    complaints,
    recentLowRatings,
    limitsApproved: options.limitsApproved ?? false,
  };
}

export function listAdminUsers(
  db: KalamDatabase,
  options: { query?: string; limit?: number; offset?: number; now?: () => Date } = {},
): { users: AdminUser[]; total: number } {
  const limit = Math.min(50, Math.max(1, options.limit ?? 20));
  const offset = Math.max(0, options.offset ?? 0);
  const weekAgo = new Date(
    (options.now ?? (() => new Date()))().getTime() - 7 * 24 * 3600_000,
  ).toISOString();
  const q = options.query?.trim();
  const where = q ? "WHERE u.email LIKE ? OR u.display_name LIKE ?" : "";
  const params: string[] = q ? [`%${q}%`, `%${q}%`] : [];

  const total = num(
    (db.prepare(`SELECT COUNT(*) AS n FROM users u ${where}`).get(...params) as Row).n,
  );
  const rows = db
    .prepare(
      `SELECT u.id, u.email, u.display_name, u.role, u.disabled_at, u.created_at,
        (SELECT COUNT(*) FROM works w WHERE w.user_id = u.id) AS works,
        (SELECT COUNT(*) FROM ratings r WHERE r.user_id = u.id) AS ratings,
        (SELECT COUNT(*) FROM usage_events e WHERE e.user_id = u.id AND e.created_at >= ?) AS usage7d,
        (SELECT COALESCE(SUM(cost_usd),0) FROM usage_events e WHERE e.user_id = u.id AND e.created_at >= ?) AS cost7d
       FROM users u ${where}
       ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(weekAgo, weekAgo, ...params, limit, offset) as Row[];

  return {
    total,
    users: rows.map((row) => ({
      id: String(row.id),
      email: String(row.email),
      displayName: row.display_name == null ? null : String(row.display_name),
      role: row.role === "admin" ? "admin" : "user",
      disabledAt: row.disabled_at == null ? null : String(row.disabled_at),
      createdAt: String(row.created_at),
      works: num(row.works),
      ratings: num(row.ratings),
      usage7d: num(row.usage7d),
      cost7dUsd: round2(num(row.cost7d)),
    })),
  };
}

export type AdminAction = "disable" | "enable" | "make_admin" | "make_user";

function activeAdmins(db: KalamDatabase): number {
  return num(
    (
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM users WHERE role='admin' AND disabled_at IS NULL",
        )
        .get() as Row
    ).n,
  );
}

/** إجراء إدارة على مستخدم، مع حماية النفس وآخر أدمن نشط. */
export function applyAdminAction(
  db: KalamDatabase,
  actorId: string,
  targetId: string,
  action: AdminAction,
  options: { now?: () => Date } = {},
): AdminUser {
  const target = db
    .prepare("SELECT id, role, disabled_at FROM users WHERE id = ?")
    .get(targetId) as Row | undefined;
  if (!target) throw new AdminError("not_found", "المستخدم مش موجود.", 404);

  const isAdmin = target.role === "admin";
  const isDisabled = target.disabled_at != null;
  if (actorId === targetId && (action === "disable" || action === "make_user")) {
    throw new AdminError("self_action", "ما تقدرش تعمل كده في حسابك إنت.");
  }
  if (
    isAdmin &&
    !isDisabled &&
    (action === "disable" || action === "make_user") &&
    activeAdmins(db) <= 1
  ) {
    throw new AdminError(
      "last_admin",
      "ده آخر أدمن نشط، عيّن أدمن تاني الأول.",
    );
  }

  const now = (options.now ?? (() => new Date()))().toISOString();
  if (action === "disable") {
    db.prepare("UPDATE users SET disabled_at = ?, updated_at = ? WHERE id = ?").run(
      now, now, targetId,
    );
    // الجلسات الحالية بتترفض فورًا لأن صاحبها موقوف (sessions.ts).
  } else if (action === "enable") {
    db.prepare("UPDATE users SET disabled_at = NULL, updated_at = ? WHERE id = ?").run(
      now, targetId,
    );
  } else if (action === "make_admin") {
    db.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?").run(
      now, targetId,
    );
  } else {
    db.prepare("UPDATE users SET role = 'user', updated_at = ? WHERE id = ?").run(
      now, targetId,
    );
  }

  const { users } = listAdminUsers(db, { limit: 50, now: options.now });
  const updated = users.find((user) => user.id === targetId);
  if (!updated) throw new AdminError("not_found", "المستخدم مش موجود.", 404);
  return updated;
}

/** ترقية بالإيميل من سطر الأوامر (أول أدمن). بيرجع false لو مش موجود. */
export function makeAdminByEmail(
  db: KalamDatabase,
  email: string,
  options: { demote?: boolean; now?: () => Date } = {},
): boolean {
  const row = db
    .prepare("SELECT id, role, disabled_at FROM users WHERE email = ? COLLATE NOCASE")
    .get(email.trim()) as Row | undefined;
  if (!row) return false;
  if (
    options.demote &&
    row.role === "admin" &&
    row.disabled_at == null &&
    activeAdmins(db) <= 1
  ) {
    throw new AdminError("last_admin", "ده آخر أدمن نشط، عيّن أدمن تاني الأول.");
  }
  const now = (options.now ?? (() => new Date()))().toISOString();
  db.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").run(
    options.demote ? "user" : "admin",
    now,
    String(row.id),
  );
  return true;
}
