import { afterEach, describe, expect, it } from "vitest";

import {
  UserError,
  authenticateUser,
  countUsers,
  createUser,
  findUserByEmail,
  getUserById,
  normalizeEmail,
  setUserDisabled,
} from "../src/server/auth/users";
import { openDatabase, type KalamDatabase } from "../src/server/db/database";

const HP = { N: 1024, r: 8, p: 1 };
const opened: KalamDatabase[] = [];

function db(): KalamDatabase {
  const d = openDatabase({ path: ":memory:" });
  opened.push(d);
  return d;
}

afterEach(() => {
  for (const d of opened.splice(0)) {
    try {
      d.close();
    } catch {
      /* اتقفلت */
    }
  }
});

describe("users: الإيميل", () => {
  it("بيطبّع ويرفض الأشكال الغلط", () => {
    expect(normalizeEmail("  Ahmed@Example.COM ")).toBe("ahmed@example.com");
    for (const bad of ["", "no-at", "a@b", ".a@example.com", "a..b@example.com", "a@example", 42]) {
      expect(() => normalizeEmail(bad)).toThrowError(UserError);
    }
  });
});

describe("users: الإنشاء والدخول", () => {
  it("بينشئ ويدخل ويرفض التكرار والغلط", async () => {
    const d = db();
    const user = await createUser(
      d,
      { email: "  Ahmed@Example.COM ", password: "كلمة-سر-طويلة", displayName: " أحمد " },
      { hashParams: HP },
    );
    expect(user.email).toBe("ahmed@example.com");
    expect(user.role).toBe("user");
    expect(user.displayName).toBe("أحمد");
    expect(countUsers(d)).toBe(1);
    expect(findUserByEmail(d, "AHMED@example.com")?.id).toBe(user.id);
    expect(getUserById(d, user.id)?.email).toBe(user.email);
    expect(findUserByEmail(d, "bad")).toBeNull();

    const ok = await authenticateUser(d, "ahmed@example.com", "كلمة-سر-طويلة", { hashParams: HP });
    expect(ok?.id).toBe(user.id);
    expect(await authenticateUser(d, "ahmed@example.com", "غلط-غلط-غلط", { hashParams: HP })).toBeNull();

    await expect(
      createUser(d, { email: "AHMED@example.com", password: "كلمة-سر-طويلة" }, { hashParams: HP }),
    ).rejects.toMatchObject({ code: "email_taken" });
  });

  it("الحساب الموقوف ما يدخلش ويرجع بعد التفعيل", async () => {
    const d = db();
    const user = await createUser(
      d,
      { email: "a@example.com", password: "كلمة-سر-طويلة" },
      { hashParams: HP },
    );
    expect(setUserDisabled(d, user.id, true)).toBe(true);
    expect(await authenticateUser(d, "a@example.com", "كلمة-سر-طويلة", { hashParams: HP })).toBeNull();
    expect(setUserDisabled(d, user.id, false)).toBe(true);
    expect(await authenticateUser(d, "a@example.com", "كلمة-سر-طويلة", { hashParams: HP })).not.toBeNull();
    expect(setUserDisabled(d, "missing", true)).toBe(false);
  });

  it("بيرفض اسم طويل ودور غلط", async () => {
    const d = db();
    await expect(
      createUser(d, { email: "a@example.com", password: "كلمة-سر-طويلة", displayName: "x".repeat(61) }, { hashParams: HP }),
    ).rejects.toMatchObject({ code: "invalid_name" });
    await expect(
      createUser(
        d,
        // @ts-expect-error دور غير صالح قصدًا
        { email: "a@example.com", password: "كلمة-سر-طويلة", role: "root" },
        { hashParams: HP },
      ),
    ).rejects.toMatchObject({ code: "invalid_role" });
  });
});
