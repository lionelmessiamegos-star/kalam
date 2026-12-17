"use client";

import { useEffect, useState } from "react";
import {
  applyThemeChoice,
  effectiveTheme,
  readThemeChoice,
  type ThemeChoice,
} from "@/lib/theme";

const LABELS: Record<ThemeChoice, string> = {
  light: "المظهر: فاتح. اضغط للتبديل",
  dark: "المظهر: داكن. اضغط للتبديل",
  system: "المظهر: حسب النظام. اضغط للتبديل",
};

const NEXT: Record<ThemeChoice, ThemeChoice> = {
  system: "light",
  light: "dark",
  dark: "system",
};

export function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>("system");
  const [effective, setEffective] = useState<"light" | "dark">("light");

  useEffect(() => {
    setChoice(readThemeChoice());
    setEffective(effectiveTheme());
  }, []);

  function cycle() {
    const next = NEXT[choice];
    applyThemeChoice(next);
    setChoice(next);
    setEffective(effectiveTheme());
  }

  return (
    <button
      type="button"
      className="icon-btn"
      onClick={cycle}
      aria-label={LABELS[choice]}
      title={LABELS[choice]}
    >
      <span aria-hidden="true">{effective === "dark" ? "☀" : "☾"}</span>
    </button>
  );
}
