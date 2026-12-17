import { describe, expect, it } from "vitest";
import {
  DEFAULT_PASSWORD_PARAMS,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PasswordError,
  burnPasswordCheck,
  hashPassword,
  needsRehash,
  validatePassword,
  verifyPassword,
  type PasswordParams,
} from "../src/server/auth/password";

/** معاملات رخيصة للاختبارات بس؛ الافتراضية أتقل بكتير. */
const CHEAP: PasswordParams = { N: 1024, r: 8, p: 1 };
const PASSWORD = "كلمة-سر-طويلة";

describe("validatePassword", () => {
  it("يقبل كلمة سر عادية", () => {
    expect(() => validatePassword(PASSWORD)).not.toThrow();
    expect(() => validatePassword("a".repeat(PASSWORD_MIN_LENGTH))).not.toThrow();
    expect(() => validatePassword("a".repeat(PASSWORD_MAX_LENGTH))).not.toThrow();
  });

  it("يرفض القصيرة والطويلة والفاضية والمسافات بس", () => {
    expect(() => validatePassword("a".repeat(PASSWORD_MIN_LENGTH - 1))).toThrow(PasswordError);
    expect(() => validatePassword("a".repeat(PASSWORD_MAX_LENGTH + 1))).toThrow(PasswordError);
    expect(() => validatePassword("")).toThrow(PasswordError);
    expect(() => validatePassword("        ")).toThrow(PasswordError);
  });

  it("بيعدّ الحروف بـcode points مش bytes (إيموجي)", () => {
    expect(() => validatePassword("🔐".repeat(7))).toThrow(PasswordError);
    expect(() => validatePassword("🔐".repeat(8))).not.toThrow();
  });
});

describe("hashPassword / verifyPassword", () => {
  it("الهاش شكله scrypt$N$r$p$salt$hash والمعاملات متخزنة فيه", async () => {
    const stored = await hashPassword(PASSWORD, CHEAP);
    const parts = stored.split("$");
    expect(parts).toHaveLength(6);
    expect(parts.slice(0, 4)).toEqual(["scrypt", "1024", "8", "1"]);
    expect(Buffer.from(parts[4], "base64")).toHaveLength(16);
    expect(Buffer.from(parts[5], "base64")).toHaveLength(64);
  });

  it("التحقق بينجح مع الصح ويفشل مع الغلط", async () => {
    const stored = await hashPassword(PASSWORD, CHEAP);
    await expect(verifyPassword(PASSWORD, stored)).resolves.toBe(true);
    await expect(verifyPassword("غلط-غلط-غلط", stored)).resolves.toBe(false);
  });

  it("نفس كلمة السر بتدي هاشات مختلفة (salt عشوائي) والاتنين بيتحققوا", async () => {
    const a = await hashPassword(PASSWORD, CHEAP);
    const b = await hashPassword(PASSWORD, CHEAP);
    expect(a).not.toBe(b);
    await expect(verifyPassword(PASSWORD, a)).resolves.toBe(true);
    await expect(verifyPassword(PASSWORD, b)).resolves.toBe(true);
  });

  it("بيطبّع NFKC: الشكل المكافئ بيتحقق", async () => {
    // ﬁ (ligature) بتتطبّع لـ fi
    const stored = await hashPassword("ﬁle-password", CHEAP);
    await expect(verifyPassword("file-password", stored)).resolves.toBe(true);
  });

  it("يرفض معاملات تشفير غير صالحة", async () => {
    await expect(hashPassword(PASSWORD, { N: 1000, r: 8, p: 1 })).rejects.toThrow(PasswordError); // مش قوة 2
    await expect(hashPassword(PASSWORD, { N: 512, r: 8, p: 1 })).rejects.toThrow(PasswordError); // أقل من الحد
    await expect(hashPassword(PASSWORD, { N: 262144, r: 8, p: 1 })).rejects.toThrow(PasswordError); // فوق الحد
    await expect(hashPassword(PASSWORD, { N: 1024, r: 16, p: 1 })).rejects.toThrow(PasswordError);
    await expect(hashPassword(PASSWORD, { N: 1024, r: 8, p: 8 })).rejects.toThrow(PasswordError);
  });

  it("verifyPassword بيرجّع false (مش خطأ) مع هاش تالف أو مدخل تالف", async () => {
    const stored = await hashPassword(PASSWORD, CHEAP);
    await expect(verifyPassword(PASSWORD, "تالف")).resolves.toBe(false);
    await expect(verifyPassword(PASSWORD, "")).resolves.toBe(false);
    await expect(verifyPassword(PASSWORD, "bcrypt$1024$8$1$AAAA$AAAA")).resolves.toBe(false);
    await expect(verifyPassword(PASSWORD, "scrypt$999999999$8$1$AAAA$AAAA")).resolves.toBe(false);
    await expect(verifyPassword(PASSWORD, "scrypt$1024$8$1$مش-base64!$مش-base64!")).resolves.toBe(false);
    await expect(verifyPassword("", stored)).resolves.toBe(false);
    await expect(verifyPassword("a".repeat(PASSWORD_MAX_LENGTH + 1), stored)).resolves.toBe(false);
  });

  it("هاش متلاعب فيه ما بيتحققش", async () => {
    const stored = await hashPassword(PASSWORD, CHEAP);
    const parts = stored.split("$");
    const hash = Buffer.from(parts[5], "base64");
    hash[0] ^= 0xff;
    parts[5] = hash.toString("base64");
    await expect(verifyPassword(PASSWORD, parts.join("$"))).resolves.toBe(false);
  });
});

describe("needsRehash", () => {
  it("true لو المعاملات أضعف من الافتراضي أو الهاش تالف", async () => {
    const cheap = await hashPassword(PASSWORD, CHEAP);
    expect(needsRehash(cheap)).toBe(true);
    expect(needsRehash(cheap, CHEAP)).toBe(false);
    expect(needsRehash("تالف")).toBe(true);
  });

  it("المعاملات الافتراضية N=131072 r=8 p=1 (OWASP)", () => {
    expect(DEFAULT_PASSWORD_PARAMS).toEqual({ N: 131072, r: 8, p: 1 });
  });
});

describe("burnPasswordCheck", () => {
  it("بيخلص من غير خطأ (شغل وهمي لما الإيميل مش موجود)", async () => {
    await expect(burnPasswordCheck("أي-كلمة-سر")).resolves.toBeUndefined();
  });
});
