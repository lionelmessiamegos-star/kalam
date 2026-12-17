/* اختيار المظهر: فاتح / داكن / حسب النظام. التخزين محلي في المتصفح بس. */

export type ThemeChoice = "light" | "dark" | "system";

export const THEME_STORAGE_KEY = "kalam-theme";

/** سكريبت صغير بيشتغل قبل أول رسم عشان مفيش وميض لون غلط. */
export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t==="light"||t==="dark"){document.documentElement.dataset.theme=t;}}catch(e){}})();`;

export function readThemeChoice(): ThemeChoice {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    if (value === "light" || value === "dark") return value;
  } catch {
    /* تخزين غير متاح: نرجع للنظام */
  }
  return "system";
}

/** بيطبّق الاختيار على <html> ويحفظه. "system" بيمسح الاختيار الصريح. */
export function applyThemeChoice(choice: ThemeChoice): void {
  const root = document.documentElement;
  try {
    if (choice === "system") {
      localStorage.removeItem(THEME_STORAGE_KEY);
      delete root.dataset.theme;
    } else {
      localStorage.setItem(THEME_STORAGE_KEY, choice);
      root.dataset.theme = choice;
    }
  } catch {
    if (choice === "system") delete root.dataset.theme;
    else root.dataset.theme = choice;
  }
}

/** المظهر الفعلي المعروض دلوقتي (بعد حساب تفضيل النظام). */
export function effectiveTheme(): "light" | "dark" {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "light" || explicit === "dark") return explicit;
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}
