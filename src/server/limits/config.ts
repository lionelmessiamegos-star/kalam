import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { UserRole } from "../auth/users";

/**
 * إعدادات حدود الاستخدام (content/config/limits.json).
 * الأرقام بره الكود عشان صاحب المشروع يعدّلها من غير لمس الكود،
 * والتحقق هنا صارم: أي رقم غلط أو مفتاح ناقص/زيادة = خطأ واضح،
 * مش حد بيشتغل بصمت برقم مش مقصود.
 *
 * approved: false معناها الأرقام لسه تخمينية ومحتاجة موافقة صاحب
 * المشروع قبل النشر (بتتعرض في لوحة الأدمن في م12).
 */

export type UsageKind = "write" | "line_alternatives" | "revise";
export type UsageStatus = "ok" | "question" | "error";
export type UsageMode = "full" | "fast";

export const USAGE_KINDS: readonly UsageKind[] = [
  "write",
  "line_alternatives",
  "revise",
];
export const USAGE_STATUSES: readonly UsageStatus[] = [
  "ok",
  "question",
  "error",
];

export interface RoleLimits {
  write: number;
  line_alternatives: number;
  revise: number;
  /** سقف تكلفة المستخدم في النافذة (دولار، تقديري طول ما الأسعار مش مؤكدة). */
  costUsd: number;
}

export interface LimitsConfig {
  version: 1;
  approved: boolean;
  /** طول النافذة المتحركة بالساعات (آخر N ساعة، مش يوم تقويمي). */
  windowHours: number;
  /** الحالات اللي بتتحسب من حد عدد الطلبات. التكلفة بتتحسب من الكل دايمًا. */
  countedStatuses: readonly UsageStatus[];
  roles: Record<UserRole, RoleLimits>;
  global: { costUsd: number };
}

export class LimitsConfigError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = "LimitsConfigError";
  }
}

/* ------------------------------------------------------------------ */
/* التحقق                                                              */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new LimitsConfigError(`مفتاح غير معروف في ${where}: ${key}`);
    }
  }
  for (const key of allowed) {
    if (!(key in obj)) {
      throw new LimitsConfigError(`مفتاح ناقص في ${where}: ${key}`);
    }
  }
}

function positiveNumber(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new LimitsConfigError(`${where} لازم يكون رقم موجب.`);
  }
  return value;
}

function nonNegativeInteger(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new LimitsConfigError(`${where} لازم يكون عدد صحيح صفر أو أكتر.`);
  }
  return value;
}

function parseRoleLimits(value: unknown, role: UserRole): RoleLimits {
  if (!isRecord(value)) {
    throw new LimitsConfigError(`حدود دور ${role} لازم تكون كائن.`);
  }
  checkKeys(value, [...USAGE_KINDS, "costUsd"], `roles.${role}`);
  return {
    write: nonNegativeInteger(value.write, `roles.${role}.write`),
    line_alternatives: nonNegativeInteger(
      value.line_alternatives,
      `roles.${role}.line_alternatives`,
    ),
    revise: nonNegativeInteger(value.revise, `roles.${role}.revise`),
    costUsd: positiveNumber(value.costUsd, `roles.${role}.costUsd`),
  };
}

/** بيتحقق من شكل الإعدادات ويرجّعها مكتوبة الأنواع. أي مشكلة = LimitsConfigError. */
export function parseLimitsConfig(raw: unknown): LimitsConfig {
  if (!isRecord(raw)) {
    throw new LimitsConfigError("إعدادات الحدود لازم تكون كائن JSON.");
  }
  checkKeys(
    raw,
    ["version", "approved", "windowHours", "countedStatuses", "roles", "global"],
    "limits.json",
  );
  if (raw.version !== 1) {
    throw new LimitsConfigError(
      `إصدار إعدادات حدود غير مدعوم: ${String(raw.version)}`,
    );
  }
  if (typeof raw.approved !== "boolean") {
    throw new LimitsConfigError("approved لازم تكون true أو false.");
  }
  const windowHours = positiveNumber(raw.windowHours, "windowHours");
  if (windowHours > 24 * 31) {
    throw new LimitsConfigError("windowHours أكبر من شهر، ده غالبًا غلطة.");
  }
  if (!Array.isArray(raw.countedStatuses) || raw.countedStatuses.length === 0) {
    throw new LimitsConfigError("countedStatuses لازم تكون قائمة غير فاضية.");
  }
  const counted: UsageStatus[] = [];
  for (const status of raw.countedStatuses) {
    if (!USAGE_STATUSES.includes(status as UsageStatus)) {
      throw new LimitsConfigError(`حالة غير معروفة في countedStatuses: ${String(status)}`);
    }
    if (counted.includes(status as UsageStatus)) {
      throw new LimitsConfigError(`حالة مكررة في countedStatuses: ${String(status)}`);
    }
    counted.push(status as UsageStatus);
  }
  if (!isRecord(raw.roles)) {
    throw new LimitsConfigError("roles لازم تكون كائن.");
  }
  checkKeys(raw.roles, ["user", "admin"], "roles");
  if (!isRecord(raw.global)) {
    throw new LimitsConfigError("global لازم تكون كائن.");
  }
  checkKeys(raw.global, ["costUsd"], "global");
  return {
    version: 1,
    approved: raw.approved,
    windowHours,
    countedStatuses: counted,
    roles: {
      user: parseRoleLimits(raw.roles.user, "user"),
      admin: parseRoleLimits(raw.roles.admin, "admin"),
    },
    global: { costUsd: positiveNumber(raw.global.costUsd, "global.costUsd") },
  };
}

/* ------------------------------------------------------------------ */
/* القراءة                                                             */
/* ------------------------------------------------------------------ */

export function defaultLimitsPath(): string {
  return join(process.cwd(), "content", "config", "limits.json");
}

/** بيقرا ملف الحدود من القرص ويتحقق منه. */
export function loadLimitsConfig(path: string = defaultLimitsPath()): LimitsConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new LimitsConfigError(`مش قادر أقرا ملف الحدود: ${path}`, {
      cause: error,
    });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new LimitsConfigError(`ملف الحدود مش JSON سليم: ${path}`, {
      cause: error,
    });
  }
  return parseLimitsConfig(raw);
}

let cached: LimitsConfig | undefined;

/** نسخة مخزنة لخادم الويب (الملف بيتقرا مرة واحدة في العملية). */
export function getLimitsConfig(): LimitsConfig {
  cached ??= loadLimitsConfig();
  return cached;
}
