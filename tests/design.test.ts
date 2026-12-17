import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "../src/app/manifest";

const root = join(__dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("توكنز التصميم", () => {
  const tokens = read("src/styles/tokens.css");

  it("فيه متغيرات فاتح وداكن وتفضيل نظام", () => {
    expect(tokens).toContain(":root");
    expect(tokens).toContain('[data-theme="dark"]');
    expect(tokens).toContain("prefers-color-scheme: dark");
    expect(tokens).toContain("prefers-reduced-motion");
  });

  it("المتغيرات الأساسية موجودة في الفاتح والداكن", () => {
    for (const name of ["--bg", "--surface", "--ink", "--accent", "--line", "--danger"]) {
      const occurrences = tokens.split(`${name}:`).length - 1;
      // فاتح + داكن صريح + داكن نظام
      expect(occurrences, name).toBeGreaterThanOrEqual(3);
    }
  });

  it("مفيش ألوان صريحة بره التوكنز في الستايلات", () => {
    for (const file of ["src/styles/globals.css", "src/styles/components.css"]) {
      const css = read(file);
      expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], file).toEqual([]);
    }
  });
});

describe("الخطوط المحلية", () => {
  it("ملفات Plex وNaskh موجودة ومربوطة في الـlayout", () => {
    const fonts = readdirSync(join(root, "src/app/fonts"));
    expect(fonts).toContain("plex-400.woff2");
    expect(fonts).toContain("plex-700.woff2");
    expect(fonts).toContain("naskh-variable.woff2");
    const layout = read("src/app/layout.tsx");
    expect(layout).toContain("next/font/local");
    expect(layout).toContain("--font-plex");
    expect(layout).toContain("--font-naskh");
    expect(layout).not.toContain("next/font/google");
  });
});

describe("PWA", () => {
  it("المانيفست عربي RTL وقابل للتثبيت", () => {
    const m = manifest();
    expect(m.lang).toBe("ar");
    expect(m.dir).toBe("rtl");
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    const sizes = (m.icons ?? []).map((icon) => icon.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect((m.icons ?? []).some((icon) => icon.purpose === "maskable")).toBe(true);
  });

  it("الأيقونات موجودة فعلًا", () => {
    for (const icon of manifest().icons ?? []) {
      expect(existsSync(join(root, "public", icon.src)), icon.src).toBe(true);
    }
    expect(existsSync(join(root, "public/icons/apple-touch-icon.png"))).toBe(true);
  });

  it("السيرفس وركر ما بيكاشش الـAPI وبيقدّم صفحة أوفلاين", () => {
    const sw = read("public/sw.js");
    expect(sw).toContain('startsWith("/api/")');
    expect(sw).toContain("/offline");
    expect(sw).toContain('request.method !== "GET"');
    expect(existsSync(join(root, "src/app/offline/page.tsx"))).toBe(true);
  });
});

describe("المكونات والصفحة", () => {
  it("المكونات الأساسية مصدّرة", () => {
    const ui = read("src/components/ui.tsx");
    for (const name of ["Button", "Card", "Field", "Input", "Textarea", "Chip", "Badge", "Alert"]) {
      expect(ui, name).toContain(`export function ${name}`);
    }
  });

  it("الصفحة الرئيسية بتعرض وضع تجريبي والأنواع التمانية", () => {
    const page = read("src/app/page.tsx");
    expect(page).toContain("وضع تجريبي");
    for (const name of ["أغنية", "راب", "هوك فيديو", "كابشن", "سكريبت", "إعلان", "تهنئة", "شعر"]) {
      expect(page, name).toContain(name);
    }
  });

  it("الـlayout RTL وفيه مبدّل مظهر وتخطي للمحتوى", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).toContain('lang="ar"');
    expect(layout).toContain('dir="rtl"');
    expect(layout).toContain("ThemeToggle");
    expect(layout).toContain("skip-link");
  });
});
