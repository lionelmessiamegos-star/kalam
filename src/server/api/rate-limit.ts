import { createHash } from "node:crypto";

/**
 * حد معدل بسيط في ذاكرة العملية (م13)، لحماية تسجيل الدخول والتسجيل
 * من التخمين ومن استنزاف CPU في scrypt.
 *
 * ملاحظات نشر مهمة:
 * - الاستضافة لسه مش محسومة، فالافتراضي إننا ما نصدّقش أي هيدر
 *   X-Forwarded-For / X-Real-IP: أي عميل يقدر يزوّرهم لو وصل للسيرفر
 *   مباشرة، وساعتها الحد يبقى بلا معنى. من غير بروكسي موثوق كل الطلبات
 *   بتتشارك مفتاح "unknown"، والتمييز الأساسي بيبقى بالإيميل.
 * - TRUST_PROXY=1 يتفعّل بس لما يبقى فيه بروكسي معروف قدام التطبيق
 *   بيمسح/بيكتب X-Forwarded-For بنفسه (قرار مرحلة النشر م15).
 * - الذاكرة محلية للعملية: لو النشر بقى أكتر من نسخة، الحد ده لازم
 *   يتنقل لمخزن مشترك أو لطبقة البروكسي.
 */

export interface RateLimitDecision {
  allowed: boolean;
  /** ثواني لحد ما يفضى مكان (0 لو مسموح). */
  retryAfterSeconds: number;
  remaining: number;
}

interface Bucket {
  /** أوقات المحاولات داخل النافذة (ms). */
  hits: number[];
  lastSeen: number;
}

const MAX_BUCKETS = 10_000;

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  /** هل المفتاح وصل للحد؟ من غير ما يسجّل محاولة جديدة. */
  check(
    key: string,
    limit: number,
    windowMs: number,
    nowMs: number = Date.now(),
  ): RateLimitDecision {
    const bucket = this.prune(key, windowMs, nowMs);
    if (!bucket || bucket.hits.length < limit) {
      return {
        allowed: true,
        retryAfterSeconds: 0,
        remaining: limit - (bucket?.hits.length ?? 0),
      };
    }
    const oldest = bucket.hits[0] ?? nowMs;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((oldest + windowMs - nowMs) / 1000),
      ),
      remaining: 0,
    };
  }

  /** بيسجّل محاولة ويرجّع القرار بعد التسجيل. */
  consume(
    key: string,
    limit: number,
    windowMs: number,
    nowMs: number = Date.now(),
  ): RateLimitDecision {
    const before = this.check(key, limit, windowMs, nowMs);
    if (!before.allowed) return before;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      this.evictIfNeeded(nowMs);
      bucket = { hits: [], lastSeen: nowMs };
      this.buckets.set(key, bucket);
    }
    bucket.hits.push(nowMs);
    bucket.lastSeen = nowMs;
    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: Math.max(0, limit - bucket.hits.length),
    };
  }

  /** بيمسح محاولات مفتاح (دخول ناجح مثلًا). */
  clear(key: string): void {
    this.buckets.delete(key);
  }

  get size(): number {
    return this.buckets.size;
  }

  private prune(
    key: string,
    windowMs: number,
    nowMs: number,
  ): Bucket | undefined {
    const bucket = this.buckets.get(key);
    if (!bucket) return undefined;
    const cutoff = nowMs - windowMs;
    bucket.hits = bucket.hits.filter((hit) => hit > cutoff);
    if (bucket.hits.length === 0) {
      this.buckets.delete(key);
      return undefined;
    }
    return bucket;
  }

  private evictIfNeeded(nowMs: number): void {
    if (this.buckets.size < MAX_BUCKETS) return;
    // أقدم مفتاح يتشال الأول؛ الحد ده ضد نمو الذاكرة بلا سقف لو حد
    // بيجرّب إيميلات عشوائية بلا نهاية.
    let oldestKey: string | undefined;
    let oldestSeen = Number.POSITIVE_INFINITY;
    for (const [key, bucket] of this.buckets) {
      if (bucket.lastSeen < oldestSeen) {
        oldestSeen = bucket.lastSeen;
        oldestKey = key;
      }
    }
    if (oldestKey !== undefined) this.buckets.delete(oldestKey);
    void nowMs;
  }
}

/* ------------------------------------------------------------------ */
/* هوية العميل                                                         */
/* ------------------------------------------------------------------ */

export function trustProxyFromEnv(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const value = env.TRUST_PROXY?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function plausibleIp(value: string): string | null {
  const candidate = value.trim().replace(/^\[(.*)\]$/, "$1");
  if (!candidate || candidate.length > 45) return null;
  // IPv4 أو IPv6 بشكل عام؛ التحقق الدقيق مش لازم لمفتاح حد معدل،
  // المهم ما نقبلش نصوص عشوائية طويلة كمفاتيح.
  if (/^[0-9.]+$/.test(candidate) || /^[0-9a-fA-F:]+$/.test(candidate)) {
    return candidate.toLowerCase();
  }
  return null;
}

/**
 * مفتاح العميل لحد المعدل. الافتراضي "unknown" للكل (ما بنصدّقش
 * هيدرز التوجيه)، ومع TRUST_PROXY بناخد أول عنوان في X-Forwarded-For
 * (اللي البروكسي الموثوق كتبه) أو X-Real-IP.
 */
export function clientKey(
  request: Request,
  trustProxy: boolean = trustProxyFromEnv(),
): string {
  if (!trustProxy) return "unknown";
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = plausibleIp(forwarded.split(",")[0] ?? "");
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip");
  if (realIp) {
    const parsed = plausibleIp(realIp);
    if (parsed) return parsed;
  }
  return "unknown";
}

/** مفتاح إيميل من غير ما نخزّن الإيميل نفسه في خريطة الحد. */
export function identityKey(email: string): string {
  const normalized = email.trim().toLowerCase();
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 32);
}

/* ------------------------------------------------------------------ */
/* قواعد الحسابات                                                      */
/* ------------------------------------------------------------------ */

export interface AuthRateLimitRules {
  /** فشل دخول لنفس الإيميل+العميل قبل الحظر المؤقت. */
  loginFailures: number;
  loginWindowMs: number;
  /** محاولات دخول إجمالية لنفس العميل (حماية CPU). */
  loginAttemptsPerClient: number;
  loginAttemptWindowMs: number;
  /** محاولات تسجيل لنفس الإيميل+العميل. */
  registerPerIdentity: number;
  /** محاولات تسجيل إجمالية لنفس العميل. */
  registerPerClient: number;
  registerWindowMs: number;
}

export const DEFAULT_AUTH_RATE_LIMITS: AuthRateLimitRules = {
  loginFailures: 10,
  loginWindowMs: 15 * 60 * 1000,
  loginAttemptsPerClient: 60,
  loginAttemptWindowMs: 10 * 60 * 1000,
  registerPerIdentity: 5,
  registerPerClient: 20,
  registerWindowMs: 60 * 60 * 1000,
};

export class AuthRateLimiter {
  private readonly limiter = new RateLimiter();
  private readonly rules: AuthRateLimitRules;
  private readonly trustProxy: boolean;

  constructor(
    rules: Partial<AuthRateLimitRules> = {},
    options: { trustProxy?: boolean } = {},
  ) {
    this.rules = { ...DEFAULT_AUTH_RATE_LIMITS, ...rules };
    this.trustProxy = options.trustProxy ?? trustProxyFromEnv();
  }

  private loginFailureKey(request: Request, email: string): string {
    return `login-fail:${clientKey(request, this.trustProxy)}:${identityKey(email)}`;
  }

  private loginAttemptKey(request: Request): string {
    return `login-attempt:${clientKey(request, this.trustProxy)}`;
  }

  /**
   * قبل أي scrypt: حظر فشل متكرر لنفس الإيميل، وسقف محاولات للعميل.
   * بيرجّع قرار الرفض لو أي حد اتعدّى، وإلا null.
   */
  checkLogin(
    request: Request,
    email: string,
    nowMs: number = Date.now(),
  ): RateLimitDecision | null {
    const failures = this.limiter.check(
      this.loginFailureKey(request, email),
      this.rules.loginFailures,
      this.rules.loginWindowMs,
      nowMs,
    );
    if (!failures.allowed) return failures;
    const attempts = this.limiter.consume(
      this.loginAttemptKey(request),
      this.rules.loginAttemptsPerClient,
      this.rules.loginAttemptWindowMs,
      nowMs,
    );
    return attempts.allowed ? null : attempts;
  }

  recordLoginFailure(
    request: Request,
    email: string,
    nowMs: number = Date.now(),
  ): void {
    this.limiter.consume(
      this.loginFailureKey(request, email),
      this.rules.loginFailures,
      this.rules.loginWindowMs,
      nowMs,
    );
  }

  recordLoginSuccess(request: Request, email: string): void {
    this.limiter.clear(this.loginFailureKey(request, email));
  }

  /** قبل إنشاء الحساب (وscrypt بتاعه). بيرجّع قرار الرفض أو null. */
  checkRegister(
    request: Request,
    email: string,
    nowMs: number = Date.now(),
  ): RateLimitDecision | null {
    const client = clientKey(request, this.trustProxy);
    const identity = this.limiter.consume(
      `register:${client}:${identityKey(email)}`,
      this.rules.registerPerIdentity,
      this.rules.registerWindowMs,
      nowMs,
    );
    if (!identity.allowed) return identity;
    const perClient = this.limiter.consume(
      `register-client:${client}`,
      this.rules.registerPerClient,
      this.rules.registerWindowMs,
      nowMs,
    );
    return perClient.allowed ? null : perClient;
  }
}
