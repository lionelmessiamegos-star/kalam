import { randomUUID } from "node:crypto";

import type { UserRole } from "../auth/users";
import type { KalamDatabase } from "../db/database";
import {
  USAGE_KINDS,
  USAGE_STATUSES,
  type LimitsConfig,
  type UsageKind,
  type UsageMode,
  type UsageStatus,
} from "./config";

/**
 * تسجيل الاستخدام وفحص الحدود (المرحلة 5).
 *
 * النافذة متحركة: آخر windowHours ساعة من دلوقتي، مش يوم تقويمي،
 * فمفيش مشكلة منطقة زمنية، وموعد التجديد = أقدم حدث محسوب + النافذة.
 *
 * - حد عدد الطلبات بيتحسب من countedStatuses بس (افتراضيًا ok):
 *   الخطأ من عندنا وسؤال الموديل ما يتحسبوش على المستخدم.
 * - حد التكلفة (للمستخدم وللتطبيق كله) بيتحسب من كل الحالات،
 *   عشان اللي صرف توكنز يتحاسب حتى لو الطلب اتعطل.
 *
 * الفحص بيحصل قبل النداء والتسجيل بعده بالتكلفة الفعلية/التقديرية.
 * طلبات متزامنة كتير ممكن تتجاوز الحد بحاجة بسيطة (مفيش حجز مسبق)؛
 * مقبول دلوقتي لعملية واحدة، ويراجع في م13 لو بقى فيه ضغط حقيقي.
 */

export interface RecordUsageInput {
  userId: string;
  workId?: string | null;
  kind: UsageKind;
  mode?: UsageMode;
  status: UsageStatus;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** true لو التكلفة تقديرية (الأسعار مش مؤكدة). الافتراضي true. */
  estimated?: boolean;
}

export interface UsageOptions {
  /** مصدر الوقت (للاختبارات). */
  now?: () => Date;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function currentTime(options: UsageOptions): Date {
  return (options.now ?? (() => new Date()))();
}

function nonNegativeFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new UsageError(`${name} لازم يكون رقم صفر أو أكتر.`);
  }
  return value;
}

function nonNegativeInt(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new UsageError(`${name} لازم يكون عدد صحيح صفر أو أكتر.`);
  }
  return value;
}

/** بيسجّل حدث استخدام واحد. بيرجّع معرّفه ووقته. */
export function recordUsage(
  db: KalamDatabase,
  input: RecordUsageInput,
  options: UsageOptions = {},
): { id: string; createdAt: string } {
  if (!USAGE_KINDS.includes(input.kind)) {
    throw new UsageError(`نوع استخدام غير معروف: ${String(input.kind)}`);
  }
  if (!USAGE_STATUSES.includes(input.status)) {
    throw new UsageError(`حالة استخدام غير معروفة: ${String(input.status)}`);
  }
  const mode = input.mode ?? "full";
  if (mode !== "full" && mode !== "fast") {
    throw new UsageError(`وضع غير معروف: ${String(mode)}`);
  }
  const id = randomUUID();
  const createdAt = currentTime(options).toISOString();
  db.prepare(
    `INSERT INTO usage_events
       (id, user_id, work_id, kind, mode, status, units, cost_usd,
        input_tokens, output_tokens, estimated, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.userId,
    input.workId ?? null,
    input.kind,
    mode,
    input.status,
    nonNegativeFinite(input.costUsd ?? 0, "costUsd"),
    nonNegativeInt(input.inputTokens ?? 0, "inputTokens"),
    nonNegativeInt(input.outputTokens ?? 0, "outputTokens"),
    (input.estimated ?? true) ? 1 : 0,
    createdAt,
  );
  return { id, createdAt };
}

/* ------------------------------------------------------------------ */
/* فحص الحد                                                            */
/* ------------------------------------------------------------------ */

export type LimitReason = "kind_limit" | "cost_limit" | "global_cost_limit";

export interface LimitDecision {
  allowed: boolean;
  /** سبب الرفض لو مش مسموح، وإلا null. */
  reason: LimitReason | null;
  kind: UsageKind;
  /** طلبات محسوبة من النوع ده في النافذة / الحد / المتبقي. */
  used: number;
  limit: number;
  remaining: number;
  /** تكلفة المستخدم في النافذة (كل الحالات) وسقفها. */
  costUsedUsd: number;
  costLimitUsd: number;
  /** تكلفة التطبيق كله في النافذة وسقفها. */
  globalCostUsedUsd: number;
  globalCostLimitUsd: number;
  /**
   * أقرب وقت يفضى فيه مكان (ISO UTC) لو مرفوض، وإلا null.
   * null مع الرفض معناها الحد صفر أصلًا ومفيش تجديد جاي.
   */
  resetsAt: string | null;
  windowHours: number;
}

export class LimitExceededError extends Error {
  readonly decision: LimitDecision;
  readonly userMessage: string;

  constructor(decision: LimitDecision) {
    super(`تم تجاوز حد الاستخدام: ${decision.reason ?? "unknown"}`);
    this.name = "LimitExceededError";
    this.decision = decision;
    this.userMessage =
      decision.reason === "global_cost_limit"
        ? "الخدمة وصلت لحدها النهارده. جرّب تاني بعد شوية."
        : "وصلت لحد استخدامك في آخر 24 ساعة. جرّب تاني بعد ما يتجدد الحد.";
  }
}

interface AggRow {
  n?: unknown;
  cost?: unknown;
  oldest?: unknown;
}

function aggregate(
  db: KalamDatabase,
  where: string,
  params: (string | number)[],
): { count: number; cost: number; oldest: string | null } {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(cost_usd), 0) AS cost,
              MIN(created_at) AS oldest
       FROM usage_events WHERE ${where}`,
    )
    .get(...params) as AggRow | undefined;
  return {
    count: Number(row?.n ?? 0),
    cost: Number(row?.cost ?? 0),
    oldest: row?.oldest == null ? null : String(row.oldest),
  };
}

function resetFrom(oldest: string | null, windowMs: number): string | null {
  if (!oldest) return null;
  const t = Date.parse(oldest);
  if (!Number.isFinite(t)) return null;
  return new Date(t + windowMs).toISOString();
}

export interface CheckLimitInput {
  userId: string;
  role: UserRole;
  kind: UsageKind;
}

/**
 * بيقرر هل الطلب الجاي مسموح ولا لأ، من غير ما يسجّل حاجة.
 * النداء ده قبل أي نداء للموديل، وrecordUsage بعده.
 */
export function checkLimit(
  db: KalamDatabase,
  config: LimitsConfig,
  input: CheckLimitInput,
  options: UsageOptions = {},
): LimitDecision {
  if (!USAGE_KINDS.includes(input.kind)) {
    throw new UsageError(`نوع استخدام غير معروف: ${String(input.kind)}`);
  }
  const roleLimits = config.roles[input.role];
  if (!roleLimits) {
    throw new UsageError(`دور غير معروف: ${String(input.role)}`);
  }
  const now = currentTime(options);
  const windowMs = config.windowHours * 60 * 60 * 1000;
  const since = new Date(now.getTime() - windowMs).toISOString();
  const placeholders = config.countedStatuses.map(() => "?").join(", ");

  const kindAgg = aggregate(
    db,
    `user_id = ? AND kind = ? AND status IN (${placeholders}) AND created_at > ?`,
    [input.userId, input.kind, ...config.countedStatuses, since],
  );
  const userAgg = aggregate(db, "user_id = ? AND created_at > ?", [
    input.userId,
    since,
  ]);
  const globalAgg = aggregate(db, "created_at > ?", [since]);

  const limit = roleLimits[input.kind];
  const base: LimitDecision = {
    allowed: true,
    reason: null,
    kind: input.kind,
    used: kindAgg.count,
    limit,
    remaining: Math.max(0, limit - kindAgg.count),
    costUsedUsd: userAgg.cost,
    costLimitUsd: roleLimits.costUsd,
    globalCostUsedUsd: globalAgg.cost,
    globalCostLimitUsd: config.global.costUsd,
    resetsAt: null,
    windowHours: config.windowHours,
  };

  if (kindAgg.count >= limit) {
    return {
      ...base,
      allowed: false,
      reason: "kind_limit",
      resetsAt: resetFrom(kindAgg.oldest, windowMs),
    };
  }
  if (userAgg.cost >= roleLimits.costUsd) {
    return {
      ...base,
      allowed: false,
      reason: "cost_limit",
      resetsAt: resetFrom(userAgg.oldest, windowMs),
    };
  }
  if (globalAgg.cost >= config.global.costUsd) {
    return {
      ...base,
      allowed: false,
      reason: "global_cost_limit",
      resetsAt: resetFrom(globalAgg.oldest, windowMs),
    };
  }
  return base;
}

/** زي checkLimit بس بيرمي LimitExceededError لو مرفوض. */
export function assertWithinLimit(
  db: KalamDatabase,
  config: LimitsConfig,
  input: CheckLimitInput,
  options: UsageOptions = {},
): LimitDecision {
  const decision = checkLimit(db, config, input, options);
  if (!decision.allowed) throw new LimitExceededError(decision);
  return decision;
}

/* ------------------------------------------------------------------ */
/* ملخص (للوحة الأدمن بعدين)                                           */
/* ------------------------------------------------------------------ */

export interface UsageSummary {
  windowHours: number;
  since: string;
  byKind: Record<UsageKind, { counted: number; total: number; costUsd: number }>;
  totalCostUsd: number;
  totalEvents: number;
}

/** ملخص استخدام مستخدم في النافذة الحالية. */
export function getUsageSummary(
  db: KalamDatabase,
  config: LimitsConfig,
  userId: string,
  options: UsageOptions = {},
): UsageSummary {
  const now = currentTime(options);
  const since = new Date(
    now.getTime() - config.windowHours * 60 * 60 * 1000,
  ).toISOString();
  const placeholders = config.countedStatuses.map(() => "?").join(", ");
  const byKind = {} as UsageSummary["byKind"];
  let totalCostUsd = 0;
  let totalEvents = 0;
  for (const kind of USAGE_KINDS) {
    const total = aggregate(db, "user_id = ? AND kind = ? AND created_at > ?", [
      userId,
      kind,
      since,
    ]);
    const counted = aggregate(
      db,
      `user_id = ? AND kind = ? AND status IN (${placeholders}) AND created_at > ?`,
      [userId, kind, ...config.countedStatuses, since],
    );
    byKind[kind] = {
      counted: counted.count,
      total: total.count,
      costUsd: total.cost,
    };
    totalCostUsd += total.cost;
    totalEvents += total.count;
  }
  return {
    windowHours: config.windowHours,
    since,
    byKind,
    totalCostUsd,
    totalEvents,
  };
}
