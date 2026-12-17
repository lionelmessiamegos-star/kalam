import type { PasswordParams } from "../auth/password";
import { validateSession } from "../auth/sessions";
import type { User } from "../auth/users";
import {
  adminEmailsFromEnv,
  parseAdminEmails,
} from "../auth/admin-emails";
import { getDatabase, type KalamDatabase } from "../db/database";
import {
  getLimitsConfig,
  type LimitsConfig,
} from "../limits/config";
import {
  createPipelineWiring,
  type WiredPipeline,
  type WiringOptions,
} from "../pipeline/wiring";
import { GeminiProvider } from "../ai/providers/gemini";
import {
  encryptionKeyFromEnv,
  getUserAiSecret,
} from "../ai/user-settings";
import {
  AuthRateLimiter,
  type AuthRateLimitRules,
} from "./rate-limit";
import {
  HttpError,
  clearSessionCookie,
  sessionCookie,
  sessionTokenFromRequest,
  unauthorized,
} from "./http";

/**
 * سياق API المشترك (المرحلة 6).
 *
 * كل route handler بياخد نفس الحاجات من هنا بدل ما يفتح قاعدة
 * أو يقرا إعدادات أو يوصّل خط الكتابة بنفسه:
 * - قاعدة البيانات المشتركة (getDatabase).
 * - إعدادات الحدود المخزنة (getLimitsConfig).
 * - توصيل خط الكتابة، بيتبني مرة واحدة ويتخزّن (تحميل المحتوى
 *   من القرص كل طلب غالي ومالوش لازمة).
 * - مصادقة الطلب من كوكي الجلسة، مع هيدر تحديث الكوكي لو
 *   الجلسة اتجددت، أو مسحها لو التوكن بايظ/منتهي.
 *
 * الاختبارات بتمرر قاعدة في الذاكرة وحدود ومصنع خط وهمي،
 * فمفيش ملفات حقيقية ولا نداءات موديل.
 */

export interface ApiContextOptions {
  /** قاعدة جاهزة (للاختبارات). الافتراضي النسخة المشتركة. */
  db?: KalamDatabase;
  /** مسار القاعدة لو مفيش db جاهزة. */
  databasePath?: string;
  /** إعدادات حدود جاهزة (للاختبارات). الافتراضي ملف limits.json. */
  limits?: LimitsConfig;
  /** خيارات توصيل خط الكتابة (محتوى/بيئة/وضع تجريبي). */
  wiringOptions?: WiringOptions;
  /** مصنع خط بديل (للاختبارات). */
  pipelineFactory?: () => Promise<WiredPipeline>;
  /** مصدر الوقت (للاختبارات). */
  now?: () => Date;
  /** معاملات تشفير كلمة السر (للاختبارات). الافتراضي الإنتاجي. */
  hashParams?: PasswordParams;
  /** قواعد حد معدل الدخول/التسجيل (للاختبارات). */
  authRateLimits?: Partial<AuthRateLimitRules>;
  /** تصديق هيدرز البروكسي. الافتراضي من TRUST_PROXY (مقفول). */
  trustProxy?: boolean;
  /** مفتاح تشفير BYOK (للاختبارات). الافتراضي BYOK_ENCRYPTION_KEY. */
  byokEncryptionKey?: Buffer | null;
  /** إيميلات الأدمن التلقائي (للاختبارات). الافتراضي ADMIN_EMAILS. */
  adminEmails?: string | readonly string[];
}

export interface ApiContext {
  readonly db: KalamDatabase;
  readonly limits: LimitsConfig;
  readonly hashParams?: PasswordParams;
  /** حد معدل الحسابات (م13)، نسخة واحدة لكل سياق/عملية. */
  readonly authRateLimiter: AuthRateLimiter;
  now(): Date;
  /** مفتاح تشفير مفاتيح BYOK، أو null لو السيرفر مش مجهّز. */
  readonly byokEncryptionKey: Buffer | null;
  /** إيميلات بتترقّى admin عند التسجيل/الدخول (ADMIN_EMAILS). */
  readonly adminEmails: ReadonlySet<string>;
  /**
   * خط الكتابة الموصّل؛ بيتبني أول مرة بس ويتخزّن بعدها.
   * لو المستخدم حاطط مفتاح Gemini (BYOK) بياخد خط بمفتاحه وموديله،
   * وغير كده الخط الافتراضي (تجريبي).
   */
  getPipeline(userId?: string): Promise<WiredPipeline>;
  /** بينسى خط مستخدم بعد تغيير مفتاحه/موديله. */
  clearUserPipeline(userId: string): void;
}

export function createApiContext(options: ApiContextOptions = {}): ApiContext {
  const db = options.db ?? getDatabase({ path: options.databasePath });
  const limits = options.limits ?? getLimitsConfig();
  const now = options.now ?? (() => new Date());
  const factory =
    options.pipelineFactory ??
    (() => createPipelineWiring(options.wiringOptions));

  const byokEncryptionKey =
    options.byokEncryptionKey !== undefined
      ? options.byokEncryptionKey
      : encryptionKeyFromEnv();
  const adminEmails =
    options.adminEmails !== undefined
      ? parseAdminEmails(options.adminEmails)
      : adminEmailsFromEnv();
  let pipeline: Promise<WiredPipeline> | undefined;
  const userPipelines = new Map<string, Promise<WiredPipeline>>();

  function buildDefault(): Promise<WiredPipeline> {
    if (!pipeline) {
      pipeline = factory().catch((error: unknown) => {
        pipeline = undefined;
        throw error;
      });
    }
    return pipeline;
  }

  return {
    db,
    limits,
    byokEncryptionKey,
    adminEmails,
    hashParams: options.hashParams,
    authRateLimiter: new AuthRateLimiter(options.authRateLimits, {
      trustProxy: options.trustProxy,
    }),
    now,
    getPipeline(userId?: string) {
      if (!userId) return buildDefault();
      const secret = getUserAiSecret(db, userId, byokEncryptionKey);
      if (!secret) return buildDefault();
      const cacheKey = `${userId}:${secret.model}:${secret.updatedAt}`;
      let found = userPipelines.get(cacheKey);
      if (!found) {
        found = createPipelineWiring({
          ...options.wiringOptions,
          aiOverride: {
            provider: new GeminiProvider({ apiKey: secret.apiKey }),
            providerName: "gemini",
            modelId: secret.model,
          },
        }).catch((error: unknown) => {
          userPipelines.delete(cacheKey);
          throw error;
        });
        userPipelines.set(cacheKey, found);
      }
      return found;
    },
    clearUserPipeline(userId: string) {
      for (const key of [...userPipelines.keys()]) {
        if (key.startsWith(`${userId}:`)) userPipelines.delete(key);
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* النسخة المشتركة لخادم الويب                                         */
/* ------------------------------------------------------------------ */

// globalThis عشان إعادة تحميل Next في التطوير ما تبنيش سياقين.
const globalCache = globalThis as typeof globalThis & {
  __kalamApiContext?: ApiContext;
};

/** سياق واحد للعملية كلها. */
export function getApiContext(): ApiContext {
  globalCache.__kalamApiContext ??= createApiContext();
  return globalCache.__kalamApiContext;
}

/** بيمسح السياق المخزّن (للاختبارات/إعادة التهيئة). ما بيقفلش القاعدة. */
export function clearApiContextCache(): void {
  globalCache.__kalamApiContext = undefined;
}

/* ------------------------------------------------------------------ */
/* مصادقة الطلب                                                        */
/* ------------------------------------------------------------------ */

export interface RequestAuth {
  /** المستخدم المسجّل، أو null لو مفيش جلسة سارية. */
  user: User | null;
  /** نهاية الجلسة (ISO) لو سارية. */
  expiresAt: string | null;
  /** true لو الجلسة اتجددت في الطلب ده. */
  renewed: boolean;
  /**
   * هيدرز لازم تتحط على الرد: Set-Cookie محدثة لو اتجددت،
   * أو مسح الكوكي لو التوكن اللي وصل بايظ/منتهي/صاحبه موقوف.
   */
  headers: Record<string, string>;
}

/** بيتحقق من كوكي الجلسة في الطلب من غير ما يرمي خطأ. */
export function authenticateRequest(
  request: Request,
  context: ApiContext = getApiContext(),
): RequestAuth {
  const token = sessionTokenFromRequest(request);
  if (!token) {
    return { user: null, expiresAt: null, renewed: false, headers: {} };
  }
  const session = validateSession(context.db, token, { now: context.now });
  if (!session) {
    return {
      user: null,
      expiresAt: null,
      renewed: false,
      headers: { "Set-Cookie": clearSessionCookie() },
    };
  }
  return {
    user: session.user,
    expiresAt: session.expiresAt,
    renewed: session.renewed,
    headers: session.renewed
      ? { "Set-Cookie": sessionCookie(token, session.expiresAt) }
      : {},
  };
}

/** زي authenticateRequest بس بيرمي 401 لو مفيش مستخدم مسجّل. */
export function requireUser(
  request: Request,
  context: ApiContext = getApiContext(),
): RequestAuth & { user: User } {
  const auth = authenticateRequest(request, context);
  if (!auth.user) {
    const error = unauthorized();
    // مسح الكوكي البايظة يطلع مع رد الـ401 نفسه.
    throw new HttpError(error.status, error.userMessage, {
      code: error.code,
      headers: auth.headers,
    });
  }
  return auth as RequestAuth & { user: User };
}

/** بيرمي 401 لو مش مسجّل، و403 لو مسجّل بس مش أدمن. */
export function requireAdmin(
  request: Request,
  context: ApiContext = getApiContext(),
): RequestAuth & { user: User } {
  const auth = requireUser(request, context);
  if (auth.user.role !== "admin") {
    throw new HttpError(403, "الصفحة دي للإدارة بس.", {
      code: "forbidden",
      headers: auth.headers,
    });
  }
  return auth;
}

/** شكل المستخدم اللي يطلع للعميل (من غير حقول داخلية). */
export function publicUser(user: User): {
  id: string;
  email: string;
  displayName: string | null;
  role: User["role"];
  createdAt: string;
} {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    createdAt: user.createdAt,
  };
}

/** بيحط هيدرز المصادقة (تحديث/مسح الكوكي) على رد جاهز. */
export function applyAuthHeaders(response: Response, auth: RequestAuth): Response {
  const entries = Object.entries(auth.headers);
  if (entries.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of entries) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
