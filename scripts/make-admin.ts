/**
 * تعيين أول أدمن (أو تنزيل أدمن) من سطر الأوامر — مفيش «أول مستخدم
 * أدمن» أوتوماتيك عن قصد.
 *
 *   npm run make-admin -- user@example.com
 *   npm run make-admin -- --demote user@example.com
 */
import { pathToFileURL } from "node:url";
import { makeAdminByEmail } from "../src/server/admin/admin";
import { getDatabase } from "../src/server/db/database";

export function parseMakeAdminArgs(argv: string[]): {
  email: string;
  demote: boolean;
} {
  const demote = argv.includes("--demote");
  const email = argv.find((arg) => !arg.startsWith("--"))?.trim() ?? "";
  if (!email || !email.includes("@")) {
    throw new Error("الاستخدام: npm run make-admin -- [--demote] الإيميل");
  }
  return { email, demote };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { email, demote } = parseMakeAdminArgs(process.argv.slice(2));
    const db = getDatabase();
    const done = makeAdminByEmail(db, email, { demote });
    if (!done) {
      console.error(`مفيش مستخدم بالإيميل ده: ${email}`);
      process.exitCode = 1;
    } else {
      console.log(demote ? `اتنزّل من أدمن: ${email}` : `بقى أدمن: ${email}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
