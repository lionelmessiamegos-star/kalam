import type { KalamDatabase } from "../db/database";
import { normalizeEmail, type User } from "./users";

/**
 * Bootstrap الأدمن من البيئة: ADMIN_EMAILS قائمة إيميلات مفصولة بفواصل
 * (أو ; أو مسافات/أسطر). أي حساب إيميله في القائمة بيترقّى admin
 * تلقائيًا عند التسجيل وعند كل دخول ناجح، فصاحب المشروع يقدر يعمل
 * حسابه على نسخة منشورة ويبقى أدمن من غير أمر make-admin على السيرفر.
 *
 * القائمة من البيئة بس (مش من العميل)، والمدخلات الغلط بتتتجاهل بدل
 * ما توقّع التطبيق. شيل إيميل من القائمة ما بينزّلش أدمن موجود؛
 * التنزيل من لوحة الأدمن أو make-admin --demote زي ما هو.
 */

/** بيحلّل قيمة ADMIN_EMAILS لمجموعة إيميلات مطبّعة (lowercase). */
export function parseAdminEmails(
  raw: string | readonly string[] | undefined | null,
): ReadonlySet<string> {
  const values =
    raw == null ? [] : typeof raw === "string" ? [raw] : [...raw];
  const emails = new Set<string>();
  for (const value of values) {
    for (const part of String(value).split(/[\s,;]+/)) {
      if (!part) continue;
      try {
        emails.add(normalizeEmail(part));
      } catch {
        /* مدخل غلط في البيئة بيتتجاهل، مش بيمنع الباقي */
      }
    }
  }
  return emails;
}

/** قائمة الأدمن من البيئة الحالية. */
export function adminEmailsFromEnv(
  env: Record<string, string | undefined> = process.env,
): ReadonlySet<string> {
  return parseAdminEmails(env.ADMIN_EMAILS);
}

/** هل الإيميل ده في قائمة الأدمن؟ المقارنة بعد التطبيع (case-insensitive). */
export function isAdminEmail(
  email: string,
  adminEmails: ReadonlySet<string>,
): boolean {
  if (adminEmails.size === 0) return false;
  try {
    return adminEmails.has(normalizeEmail(email));
  } catch {
    return false;
  }
}

/**
 * بيرقّي المستخدم لـadmin لو إيميله في القائمة، ويرجّع النسخة المحدّثة.
 * لو مش في القائمة أو أدمن أصلًا بيرجّع المستخدم زي ما هو من غير كتابة.
 */
export function promoteAdminIfListed(
  db: KalamDatabase,
  user: User,
  adminEmails: ReadonlySet<string>,
  options: { now?: () => Date } = {},
): User {
  if (user.role === "admin" || !isAdminEmail(user.email, adminEmails)) {
    return user;
  }
  const now = (options.now ?? (() => new Date()))().toISOString();
  db.prepare(
    "UPDATE users SET role = 'admin', updated_at = ? WHERE id = ? AND email = ?",
  ).run(now, user.id, user.email);
  return { ...user, role: "admin" };
}
