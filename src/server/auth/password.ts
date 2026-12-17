import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/**
 * تشفير كلمات السر بـscrypt (مدمجة في Node).
 * الشكل المخزّن: scrypt$N$r$p$salt$hash (salt وhash بـbase64).
 * المعاملات متخزنة مع الهاش، فنقدر نقوّيها بعدين ونعرف مين محتاج إعادة تشفير.
 */

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export interface PasswordParams {
  N: number;
  r: number;
  p: number;
}

/**
 * معاملات OWASP الحالية لـscrypt (N=2^17, r=8, p=1): حوالي 128MB
 * ذاكرة للهاش الواحد و~0.5 ثانية على الجهاز الحالي. الاختبارات
 * بتستخدم قيم أصغر، والهاشات القديمة (N=65536) بتتعاد بعد دخول ناجح.
 */
export const DEFAULT_PASSWORD_PARAMS: PasswordParams = { N: 131072, r: 8, p: 1 };

const FORMAT = "scrypt";
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const MIN_SALT_BYTES = 8;
const MIN_KEY_BYTES = 16;
const MAX_KEY_BYTES = 128;

/**
 * حدود لأي معاملات بنقراها من القاعدة، عشان هاش تالف/متلاعب فيه
 * ما يستهلكش ذاكرة بلا حد. السقف الكلي N*r*p ما يعدّيش الافتراضي.
 */
const LIMITS = { minN: 1024, maxN: 131072, maxR: 8, maxP: 4 };
const MAX_WORK = DEFAULT_PASSWORD_PARAMS.N * DEFAULT_PASSWORD_PARAMS.r;

/** خطأ انشغال: طابور التشفير مليان (بيتحول 429 في طبقة HTTP). */
export class PasswordBusyError extends Error {
  constructor() {
    super("خدمة الدخول مشغولة دلوقتي. جرّب تاني بعد شوية.");
    this.name = "PasswordBusyError";
  }
}

export class PasswordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasswordError";
  }
}

/* ------------------------------------------------------------------ */
/* أدوات                                                               */
/* ------------------------------------------------------------------ */

function normalizePassword(password: string): string {
  return password.normalize("NFKC");
}

function codePoints(text: string): number {
  return Array.from(text).length;
}

function validParams(params: PasswordParams): boolean {
  const { N, r, p } = params;
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0)) return false;
  if (N < LIMITS.minN || N > LIMITS.maxN) return false;
  if ((N & (N - 1)) !== 0) return false; // لازم قوة 2
  if (r > LIMITS.maxR || p > LIMITS.maxP) return false;
  return N * r * p <= MAX_WORK;
}

/**
 * سقف تزامن للتشفير: الهاش الواحد 128MB، وthreadpool بتاع Node
 * بيشغّل 4 بالتوازي افتراضيًا، فمن غير سقف هجوم دخول متوازي ممكن
 * يستهلك ~512MB. اتنين بالتوازي + طابور محدود، والزيادة 429.
 */
const MAX_CONCURRENT_DERIVES = 2;
const MAX_QUEUED_DERIVES = 16;
let activeDerives = 0;
const deriveWaiters: Array<() => void> = [];

async function withDeriveSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeDerives >= MAX_CONCURRENT_DERIVES) {
    if (deriveWaiters.length >= MAX_QUEUED_DERIVES) {
      throw new PasswordBusyError();
    }
    await new Promise<void>((resolve) => deriveWaiters.push(resolve));
  }
  activeDerives++;
  try {
    return await fn();
  } finally {
    activeDerives--;
    deriveWaiters.shift()?.();
  }
}

function derive(
  password: string,
  salt: Buffer,
  params: PasswordParams,
  length: number,
): Promise<Buffer> {
  return withDeriveSlot(
    () =>
      new Promise((resolve, reject) => {
        scrypt(
          password,
          salt,
          length,
          {
            N: params.N,
            r: params.r,
            p: params.p,
            maxmem: 256 * params.N * params.r * params.p,
          },
          (error, key) => (error ? reject(error) : resolve(key)),
        );
      }),
  );
}

interface ParsedHash {
  params: PasswordParams;
  salt: Buffer;
  hash: Buffer;
}

function decodeBase64(text: string): Buffer | null {
  if (!text) return null;
  const buffer = Buffer.from(text, "base64");
  // بنرفض أي نص مش base64 سليم (Buffer.from بيتساهل)
  return buffer.toString("base64") === text ? buffer : null;
}

function parseHash(stored: string): ParsedHash | null {
  if (typeof stored !== "string") return null;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== FORMAT) return null;
  if (![parts[1], parts[2], parts[3]].every((n) => /^\d+$/.test(n))) return null;
  const params: PasswordParams = {
    N: Number(parts[1]),
    r: Number(parts[2]),
    p: Number(parts[3]),
  };
  if (!validParams(params)) return null;
  const salt = decodeBase64(parts[4]);
  const hash = decodeBase64(parts[5]);
  if (!salt || !hash) return null;
  if (salt.length < MIN_SALT_BYTES) return null;
  if (hash.length < MIN_KEY_BYTES || hash.length > MAX_KEY_BYTES) return null;
  return { params, salt, hash };
}

/* ------------------------------------------------------------------ */
/* الواجهة                                                             */
/* ------------------------------------------------------------------ */

/** بيرمي PasswordError برسالة عربي لو كلمة السر مش مقبولة. */
export function validatePassword(password: string): void {
  if (typeof password !== "string") {
    throw new PasswordError("كلمة السر مطلوبة.");
  }
  const normalized = normalizePassword(password);
  if (!normalized.trim()) {
    throw new PasswordError("كلمة السر مطلوبة.");
  }
  const length = codePoints(normalized);
  if (length < PASSWORD_MIN_LENGTH) {
    throw new PasswordError(`كلمة السر لازم تكون ${PASSWORD_MIN_LENGTH} حروف على الأقل.`);
  }
  if (length > PASSWORD_MAX_LENGTH) {
    throw new PasswordError(`كلمة السر لازم ما تزيدش عن ${PASSWORD_MAX_LENGTH} حرف.`);
  }
}

export async function hashPassword(
  password: string,
  params: PasswordParams = DEFAULT_PASSWORD_PARAMS,
): Promise<string> {
  validatePassword(password);
  if (!validParams(params)) {
    throw new PasswordError("معاملات التشفير غير صالحة.");
  }
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(normalizePassword(password), salt, params, KEY_BYTES);
  return [
    FORMAT,
    params.N,
    params.r,
    params.p,
    salt.toString("base64"),
    hash.toString("base64"),
  ].join("$");
}

/** true لو كلمة السر صح. أي مدخل تالف أو هاش تالف يرجّع false من غير خطأ. */
export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  if (typeof password !== "string") return false;
  const normalized = normalizePassword(password);
  if (!normalized || codePoints(normalized) > PASSWORD_MAX_LENGTH) return false;
  const parsed = parseHash(stored);
  if (!parsed) return false;
  const actual = await derive(normalized, parsed.salt, parsed.params, parsed.hash.length);
  return timingSafeEqual(actual, parsed.hash);
}

/** true لو الهاش تالف أو معاملاته أضعف من المطلوب (يتعاد تشفيره بعد تسجيل دخول ناجح). */
export function needsRehash(
  stored: string,
  target: PasswordParams = DEFAULT_PASSWORD_PARAMS,
): boolean {
  const parsed = parseHash(stored);
  if (!parsed) return true;
  const { N, r, p } = parsed.params;
  return (
    N < target.N ||
    r < target.r ||
    p < target.p ||
    parsed.salt.length < SALT_BYTES ||
    parsed.hash.length < KEY_BYTES
  );
}

let dummyHash: Promise<string> | null = null;

/**
 * بيعمل شغل تشفير بنفس تكلفة التحقق الحقيقي. بيتنادى لما الإيميل مش موجود،
 * عشان وقت الرد ما يكشفش هل الإيميل مسجّل ولا لأ.
 */
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword(randomBytes(18).toString("base64"));
  await verifyPassword(password, await dummyHash);
}
