"use client";

import { useEffect } from "react";

/** بيسجّل السيرفس وركر في الإنتاج بس، عشان التطوير ما يتلخبطش بالكاش. */
export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* من غير سيرفس وركر التطبيق شغال عادي، بس من غير أوفلاين */
    });
  }, []);
  return null;
}
