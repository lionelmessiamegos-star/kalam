"use client";

/*
 * شاشة مفتاح Gemini الخاص بالمستخدم (BYOK).
 * المفتاح بيتبعت للسيرفر مرة واحدة وبيتشفّر هناك؛ الشاشة عمرها
 * ما بتستلمه تاني، بتعرض آخر 4 حروف بس.
 */

import { useCallback, useEffect, useState } from "react";

import {
  ApiError,
  deleteAiSettings,
  fetchAiSettings,
  saveAiSettings,
  type AiSettingsView,
} from "@/lib/api";
import { Alert, Badge, Button, Card, Field, Input, Select } from "@/components/ui";

export function AiSettings({
  onUnauthorized,
  onChanged,
}: {
  onUnauthorized: () => void;
  onChanged?: () => void;
}) {
  const [settings, setSettings] = useState<AiSettingsView | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("gemini-3.8-flash");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    try {
      const { settings: loaded } = await fetchAiSettings();
      setSettings(loaded);
      setModel(loaded.model);
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) onUnauthorized();
      else setError(err instanceof ApiError ? err.message : "مش قادر أحمّل الإعدادات.");
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (apiKey.trim().length < 20) {
      setError("انسخ مفتاح Gemini كامل من Google AI Studio وحطه هنا.");
      return;
    }
    setBusy(true);
    try {
      const { settings: saved } = await saveAiSettings({
        apiKey: apiKey.trim(),
        model,
      });
      setSettings(saved);
      setApiKey("");
      setNotice("اتحفظ مفتاحك مشفّر. الكتابة الجاية هتشتغل بيه على حسابك.");
      onChanged?.();
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) onUnauthorized();
      else setError(err instanceof ApiError ? err.message : "الحفظ فشل. جرّب تاني.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { settings: cleared } = await deleteAiSettings();
      setSettings(cleared);
      setConfirmDelete(false);
      setNotice("اتمسح مفتاحك. رجعنا للوضع التجريبي.");
      onChanged?.();
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) onUnauthorized();
      else setError(err instanceof ApiError ? err.message : "المسح فشل. جرّب تاني.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="journey-card">
      <div className="journey-head">
        <h2>مفتاح Gemini بتاعك</h2>
        <p className="muted">
          حط مفتاحك من Google AI Studio، والكتابة هتشتغل بيه وتتخصم من
          حسابك انت. المفتاح بيتشفّر على السيرفر ومش بيظهر تاني بعد الحفظ.
          من غير مفتاح، الكتابة بتفضل في الوضع التجريبي.
        </p>
      </div>

      {settings?.configured ? (
        <p>
          <Badge>مفتاح محفوظ</Badge>{" "}
          <span className="muted">
            آخره ••••{settings.keyHint} — الموديل{" "}
            {settings.models.find((m) => m.id === settings.model)?.label ??
              settings.model}
          </span>
        </p>
      ) : (
        <p>
          <Badge tone="mock">وضع تجريبي</Badge>{" "}
          <span className="muted">لسه ما حطيتش مفتاح.</span>
        </p>
      )}

      {settings && !settings.encryptionReady ? (
        <Alert tone="error">
          حفظ المفاتيح لسه مش مجهّز على السيرفر. كلّم صاحب المشروع.
        </Alert>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {notice ? <Alert>{notice}</Alert> : null}

      <form className="journey-form" onSubmit={submit} noValidate>
        <Field
          label={settings?.configured ? "مفتاح جديد (هيبدّل القديم)" : "مفتاح Gemini"}
          htmlFor="gemini-key"
          hint="من aistudio.google.com ← Get API key. ما تشاركش المفتاح مع حد."
        >
          <Input
            id="gemini-key"
            type="password"
            autoComplete="off"
            dir="ltr"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="AIza…"
            disabled={busy}
          />
        </Field>
        <Field label="الموديل" htmlFor="gemini-model">
          <Select
            id="gemini-model"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            disabled={busy}
          >
            {(settings?.models ?? [{ id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" }]).map(
              (item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ),
            )}
          </Select>
        </Field>
        <Button type="submit" loading={busy} block>
          احفظ المفتاح
        </Button>
      </form>

      {settings?.configured ? (
        confirmDelete ? (
          <p>
            متأكد؟ الكتابة هترجع للوضع التجريبي.{" "}
            <Button variant="danger" loading={busy} onClick={() => void remove()}>
              أيوه، امسح
            </Button>{" "}
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              لأ
            </Button>
          </p>
        ) : (
          <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
            امسح مفتاحي
          </Button>
        )
      ) : null}
    </Card>
  );
}
