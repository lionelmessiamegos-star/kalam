"use client";

/*
 * رحلة الكتابة الأساسية (م8): دخول/تسجيل، طلب كتابة بخياراته،
 * تقدم البث الحي خطوة خطوة، سؤال توضيحي لو لزم، ونسختين في الآخر.
 * المنطق النقي في src/lib/journey.ts ونداءات الشبكة في src/lib/api.ts.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  fetchMe,
  fetchLineAlternatives,
  fetchOptions,
  fetchRevise,
  login,
  logout,
  register,
  saveWorkVersion,
  streamWrite,
  type OptionsResponse,
  type PublicUser,
  type WriteBody,
} from "@/lib/api";
import {
  INITIAL_JOURNEY,
  STEP_LABELS,
  STEP_ORDER,
  applyStreamEvent,
  formatCost,
  formatResetTime,
  journeyProgress,
  validateAnswer,
  validateAuthForm,
  validateWriteText,
  type AuthFormErrors,
  type JourneyState,
  type VersionView,
} from "@/lib/journey";
import {
  canRedo,
  canUndo,
  initHistory,
  isTappableLine,
  pushHistory,
  redoHistory,
  replaceLine,
  splitLines,
  undoHistory,
  validateFreeInstruction,
  type VersionHistory,
} from "@/lib/interact";
import {
  Alert,
  Badge,
  Button,
  Card,
  Chip,
  Field,
  Input,
  ProgressBar,
  Spinner,
  Textarea,
} from "@/components/ui";
import { History, RatingBox } from "@/components/history";
import { AdminPanel } from "@/components/admin";
import { AiSettings } from "@/components/ai-settings";

type AuthState =
  | { kind: "checking" }
  | { kind: "guest"; notice?: string }
  | { kind: "user"; user: PublicUser };

interface Selections {
  format?: string;
  dialect?: string;
  mood?: string;
  length?: string;
  audience?: string;
}

export function Journey() {
  const [auth, setAuth] = useState<AuthState>({ kind: "checking" });
  const [options, setOptions] = useState<OptionsResponse | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchMe(controller.signal)
      .then(({ user }) => setAuth({ kind: "user", user }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.isUnauthorized) {
          setAuth({ kind: "guest" });
        } else {
          setAuth({
            kind: "guest",
            notice:
              error instanceof ApiError
                ? error.message
                : "مش قادر أتأكد من جلستك دلوقتي.",
          });
        }
      });
    return () => controller.abort();
  }, []);

  const loadOptions = useCallback(async () => {
    setOptionsError(null);
    try {
      setOptions(await fetchOptions());
    } catch (error) {
      if (error instanceof ApiError && error.isUnauthorized) {
        setAuth({ kind: "guest", notice: "جلستك خلصت، سجّل دخولك تاني." });
        return;
      }
      setOptionsError(
        error instanceof ApiError
          ? error.message
          : "مش قادر أحمّل الخيارات دلوقتي.",
      );
    }
  }, []);

  useEffect(() => {
    if (auth.kind === "user" && options === null && optionsError === null) {
      void loadOptions();
    }
  }, [auth.kind, options, optionsError, loadOptions]);

  if (auth.kind === "checking") {
    return (
      <Card className="journey-card">
        <p className="journey-loading">
          <Spinner label="بنتأكد من جلستك" /> بنجهّز رحلتك…
        </p>
      </Card>
    );
  }

  if (auth.kind === "guest") {
    return (
      <AuthCard
        notice={auth.notice}
        onSignedIn={(user) => setAuth({ kind: "user", user })}
      />
    );
  }

  return (
    <WriteJourney
      user={auth.user}
      options={options}
      optionsError={optionsError}
      onRetryOptions={() => void loadOptions()}
      onSignedOut={(notice) => {
        setOptions(null);
        setOptionsError(null);
        setAuth({ kind: "guest", notice });
      }}
    />
  );
}

/* ------------------------------------------------------------------ */
/* الدخول والتسجيل                                                     */
/* ------------------------------------------------------------------ */

function AuthCard({
  notice,
  onSignedIn,
}: {
  notice?: string;
  onSignedIn: (user: PublicUser) => void;
}) {
  const [mode, setMode] = useState<"login" | "register">("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [errors, setErrors] = useState<AuthFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const found = validateAuthForm({ email, password, displayName, mode });
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      const { user } =
        mode === "register"
          ? await register({
              email: email.trim(),
              password,
              displayName: displayName.trim() || undefined,
            })
          : await login(email.trim(), password);
      onSignedIn(user);
    } catch (error) {
      setFormError(
        error instanceof ApiError
          ? error.message
          : "حصلت مشكلة غير متوقعة. جرّب تاني.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="journey-card">
      <div className="journey-head">
        <h2>{mode === "register" ? "اعمل حساب وابدأ" : "أهلًا بيك تاني"}</h2>
        <p className="muted">
          حسابك بيحفظ جلستك وحدود استخدامك، والكتابة نفسها من غير ما حد
          يشوف طلباتك.
        </p>
      </div>

      {notice ? <Alert tone="warning">{notice}</Alert> : null}
      {formError ? <Alert tone="error">{formError}</Alert> : null}

      <div className="chip-group" role="group" aria-label="نوع الدخول">
        <Chip selected={mode === "register"} onClick={() => setMode("register")}>
          حساب جديد
        </Chip>
        <Chip selected={mode === "login"} onClick={() => setMode("login")}>
          عندي حساب
        </Chip>
      </div>

      <form className="journey-form" onSubmit={submit} noValidate>
        {mode === "register" ? (
          <Field
            label="اسمك (اختياري)"
            htmlFor="auth-name"
            error={errors.displayName}
          >
            <Input
              id="auth-name"
              autoComplete="name"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="نكتب لك باسم إيه؟"
            />
          </Field>
        ) : null}
        <Field label="الإيميل" htmlFor="auth-email" error={errors.email}>
          <Input
            id="auth-email"
            type="email"
            dir="ltr"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@example.com"
            aria-invalid={errors.email ? true : undefined}
          />
        </Field>
        <Field
          label="كلمة السر"
          htmlFor="auth-password"
          error={errors.password}
          hint={
            mode === "register"
              ? "8 حروف على الأقل، من غير قواعد معقدة."
              : undefined
          }
        >
          <Input
            id="auth-password"
            type="password"
            dir="ltr"
            autoComplete={mode === "register" ? "new-password" : "current-password"}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={errors.password ? true : undefined}
          />
        </Field>
        <Button type="submit" large block loading={busy}>
          {mode === "register" ? "اعمل الحساب وابدأ الكتابة" : "سجّل دخولك"}
        </Button>
      </form>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* رحلة الكتابة                                                        */
/* ------------------------------------------------------------------ */

function WriteJourney({
  user,
  options,
  optionsError,
  onRetryOptions,
  onSignedOut,
}: {
  user: PublicUser;
  options: OptionsResponse | null;
  optionsError: string | null;
  onRetryOptions: () => void;
  onSignedOut: (notice?: string) => void;
}) {
  const [text, setText] = useState("");
  const [textError, setTextError] = useState<string | null>(null);
  const [selections, setSelections] = useState<Selections>({});
  const [journey, setJourney] = useState<JourneyState>(INITIAL_JOURNEY);
  const [limitReset, setLimitReset] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [copiedRank, setCopiedRank] = useState<number | null>(null);
  const [view, setView] = useState<"write" | "history" | "settings" | "admin">("write");
  const abortRef = useRef<AbortController | null>(null);
  const lastBodyRef = useRef<WriteBody | null>(null);

  // القيم الافتراضية أول ما الخيارات توصل.
  useEffect(() => {
    if (!options) return;
    setSelections((current) => ({
      dialect: current.dialect ?? options.defaultDialect,
      length: current.length ?? options.defaultLength,
      audience: current.audience ?? options.defaultAudience,
      format: current.format,
      mood: current.mood,
    }));
  }, [options]);

  const streaming = journey.phase === "streaming";

  const runWrite = useCallback(
    async (body: WriteBody) => {
      lastBodyRef.current = body;
      setLimitReset(null);
      setCopiedRank(null);
      setJourney({ ...INITIAL_JOURNEY, phase: "streaming" });
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        await streamWrite(body, {
          signal: controller.signal,
          onEvent: (event) =>
            setJourney((current) => applyStreamEvent(current, event)),
        });
        setJourney((current) =>
          current.phase === "streaming"
            ? {
                ...current,
                phase: "error",
                currentStep: null,
                errorMessage: "الاتصال قفل قبل ما النتيجة تكمل. جرّب تاني.",
              }
            : current,
        );
      } catch (error) {
        if (controller.signal.aborted) {
          setJourney({
            ...INITIAL_JOURNEY,
            phase: "error",
            errorMessage: "وقّفنا الطلب. تقدر تعدّل وتجرّب تاني.",
          });
          return;
        }
        if (error instanceof ApiError && error.isUnauthorized) {
          onSignedOut("جلستك خلصت، سجّل دخولك تاني عشان تكمل.");
          return;
        }
        if (error instanceof ApiError && error.isLimitExceeded) {
          setLimitReset(formatResetTime(error.resetsAt));
        }
        setJourney({
          ...INITIAL_JOURNEY,
          phase: "error",
          errorMessage:
            error instanceof ApiError
              ? error.message
              : "حصلت مشكلة غير متوقعة. جرّب تاني.",
        });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [onSignedOut],
  );

  function submitWrite(event: React.FormEvent) {
    event.preventDefault();
    const error = validateWriteText(text);
    setTextError(error);
    if (error) return;
    void runWrite({ text: text.trim(), ...selections });
  }

  function submitAnswer(event: React.FormEvent) {
    event.preventDefault();
    const error = validateAnswer(answer);
    setAnswerError(error);
    if (error || !journey.question || !lastBodyRef.current) return;
    void runWrite({
      ...lastBodyRef.current,
      clarification: { question: journey.question, answer: answer.trim() },
    });
    setAnswer("");
  }

  async function signOut() {
    abortRef.current?.abort();
    try {
      await logout();
    } catch {
      // حتى لو النداء فشل، بنرجع لشاشة الدخول.
    }
    onSignedOut();
  }

  async function copyVersion(rank: number, versionText: string) {
    try {
      await navigator.clipboard.writeText(versionText);
      setCopiedRank(rank);
    } catch {
      setCopiedRank(null);
    }
  }

  const outcome = journey.outcome;
  const displayName = user.displayName?.trim() || user.email;

  return (
    <div className="journey">
      <div className="user-bar">
        <span>
          أهلًا، <strong>{displayName}</strong>
        </span>
        <span className="user-bar-actions">
          {options?.mock ? <Badge tone="mock">وضع تجريبي</Badge> : null}
          <Button variant="ghost" onClick={() => void signOut()}>
            تسجيل خروج
          </Button>
        </span>
      </div>

      <div className="chip-group" role="group" aria-label="أقسام كلام">
        <Chip selected={view === "write"} onClick={() => setView("write")}>
          كتابة جديدة
        </Chip>
        <Chip selected={view === "history"} onClick={() => setView("history")}>
          أعمالي
        </Chip>
        <Chip selected={view === "settings"} onClick={() => setView("settings")}>
          مفتاحي
        </Chip>
        {user.role === "admin" ? (
          <Chip selected={view === "admin"} onClick={() => setView("admin")}>
            الأدمن
          </Chip>
        ) : null}
      </div>

      {view === "admin" && user.role === "admin" ? (
        <AdminPanel
          onUnauthorized={() =>
            onSignedOut("جلستك خلصت، سجّل دخولك تاني عشان تكمل.")
          }
        />
      ) : view === "settings" ? (
        <AiSettings
          onUnauthorized={() =>
            onSignedOut("جلستك خلصت، سجّل دخولك تاني عشان تكمل.")
          }
          onChanged={onRetryOptions}
        />
      ) : view === "history" ? (
        <History
          options={options}
          onUnauthorized={() =>
            onSignedOut("جلستك خلصت، سجّل دخولك تاني عشان تكمل.")
          }
        />
      ) : (
        <>
      <Card className="journey-card">
        <div className="journey-head">
          <h2>هتكتب إيه النهاردة؟</h2>
          <p className="muted">
            اكتب طلبك بكلامك، واختار النوع والمزاج لو حابب — أو سيبهم
            وهنستنتجهم من طلبك. هتوصلك نسختين مختلفتين.
          </p>
        </div>

        {optionsError ? (
          <Alert tone="error">
            {optionsError}{" "}
            <Button variant="ghost" onClick={onRetryOptions}>
              جرّب تحميل الخيارات تاني
            </Button>
          </Alert>
        ) : null}

        <form className="journey-form" onSubmit={submitWrite} noValidate>
          <Field
            label="طلب الكتابة"
            htmlFor="write-text"
            error={textError ?? undefined}
            hint="كل ما تحكي تفاصيل حقيقية (مين، فين، إمتى) الكتابة بتطلع شبهك أكتر."
          >
            <Textarea
              id="write-text"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="مثال: عايز أغنية حزينة عن واحد ساب بلده وبيفتكر قهوة أمه…"
              rows={4}
              disabled={streaming}
              aria-invalid={textError ? true : undefined}
            />
          </Field>

          {options ? (
            <>
              <OptionChips
                label="النوع"
                items={options.formats}
                value={selections.format}
                optional
                disabled={streaming}
                onChange={(format) =>
                  setSelections((current) => ({ ...current, format }))
                }
              />
              <OptionChips
                label="المزاج"
                items={options.moods}
                value={selections.mood}
                optional
                disabled={streaming}
                onChange={(mood) =>
                  setSelections((current) => ({ ...current, mood }))
                }
              />
              <div className="journey-options-row">
                <OptionChips
                  label="اللهجة"
                  items={options.dialects}
                  value={selections.dialect}
                  disabled={streaming}
                  onChange={(dialect) =>
                    setSelections((current) => ({ ...current, dialect }))
                  }
                />
                <OptionChips
                  label="الطول"
                  items={options.lengths}
                  value={selections.length}
                  disabled={streaming}
                  onChange={(length) =>
                    setSelections((current) => ({ ...current, length }))
                  }
                />
                <OptionChips
                  label="الجمهور"
                  items={options.audiences}
                  value={selections.audience}
                  disabled={streaming}
                  onChange={(audience) =>
                    setSelections((current) => ({ ...current, audience }))
                  }
                />
              </div>
            </>
          ) : !optionsError ? (
            <p className="journey-loading">
              <Spinner label="بنحمّل الخيارات" /> بنحمّل الخيارات…
            </p>
          ) : null}

          {streaming ? (
            <Button
              variant="secondary"
              large
              block
              onClick={() => abortRef.current?.abort()}
            >
              وقّف الطلب
            </Button>
          ) : (
            <Button type="submit" large block disabled={!options}>
              اكتب لي نسختين
            </Button>
          )}
        </form>
      </Card>

      {journey.phase !== "idle" ? (
        <section aria-live="polite" className="journey-result">
          {streaming ? (
            <Card className="journey-card">
              <div className="journey-head">
                <h3>بنشتغل على طلبك…</h3>
                {journey.mock ? <Badge tone="mock">وضع تجريبي</Badge> : null}
              </div>
              <ProgressBar
                value={journeyProgress(journey)}
                label="تقدم الكتابة"
              />
              <ol className="step-list">
                {STEP_ORDER.map((step) => {
                  const done = journey.completedSteps.includes(step);
                  const current = journey.currentStep === step;
                  return (
                    <li
                      key={step}
                      className="step-item"
                      data-state={done ? "done" : current ? "current" : "todo"}
                    >
                      <span className="step-mark" aria-hidden="true">
                        {done ? "✓" : current ? <Spinner label="" /> : "○"}
                      </span>
                      {STEP_LABELS[step]}
                    </li>
                  );
                })}
              </ol>
              {journey.brief ? (
                <div className="brief-box">
                  <p>
                    <strong>فهمنا طلبك كده:</strong> {journey.brief.topic}
                  </p>
                  <ul className="angle-list">
                    {journey.brief.angles.map((angle) => (
                      <li key={angle.id}>
                        <strong>{angle.title}</strong> — {angle.idea}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Card>
          ) : null}

          {journey.phase === "question" && journey.question ? (
            <Card className="journey-card">
              <div className="journey-head">
                <h3>سؤال واحد قبل ما نكتب</h3>
                <p className="creative-text">{journey.question}</p>
              </div>
              <form className="journey-form" onSubmit={submitAnswer} noValidate>
                <Field
                  label="إجابتك"
                  htmlFor="clarification-answer"
                  error={answerError ?? undefined}
                >
                  <Textarea
                    id="clarification-answer"
                    value={answer}
                    onChange={(event) => setAnswer(event.target.value)}
                    rows={2}
                    autoFocus
                  />
                </Field>
                <Button type="submit" large block>
                  كمّل الكتابة
                </Button>
              </form>
            </Card>
          ) : null}

          {journey.phase === "error" ? (
            <Card className="journey-card">
              <Alert tone="error">
                {journey.errorMessage ?? "حصلت مشكلة. جرّب تاني."}
                {limitReset ? <> {limitReset}</> : null}
              </Alert>
              {lastBodyRef.current ? (
                <Button
                  variant="secondary"
                  block
                  onClick={() => void runWrite(lastBodyRef.current as WriteBody)}
                >
                  جرّب نفس الطلب تاني
                </Button>
              ) : null}
            </Card>
          ) : null}

          {journey.phase === "done" && outcome?.status === "done" ? (
            <>
              <div className="journey-head">
                <h3>نسختين مختلفتين، اختار الأقرب لقلبك</h3>
                <p className="muted small">
                  {formatCost(outcome.cost, journey.mock)}
                </p>
              </div>

              {outcome.brief.assumptions.length > 0 ||
              outcome.brief.placeholders.length > 0 ? (
                <Alert tone="info">
                  {outcome.brief.assumptions.map((item) => (
                    <p key={item}>افترضنا: {item}</p>
                  ))}
                  {outcome.brief.placeholders.length > 0 ? (
                    <p>
                      اللي بين أقواس مربعة ناقص من عندك:{" "}
                      {outcome.brief.placeholders.join("، ")}
                    </p>
                  ) : null}
                </Alert>
              ) : null}

              {journey.saveFailed ? (
                <Alert tone="warning">
                  النتيجة جاهزة، بس ما قدرناش نسجلها في «أعمالي». انسخ اللي
                  يعجبك قبل ما تقفل الصفحة.
                </Alert>
              ) : journey.workId ? (
                <Alert tone="success">
                  اتسجلت في «أعمالي» بنسختيها. احفظ نسخة بعد تعديلك وقيّمها
                  من بطاقتها.
                </Alert>
              ) : null}

              <p className="muted small">
                دوس على أي سطر عشان تشوف 3 بدائل له، أو عدّل النسخة كلها
                من تحتها. أي تغيير تقدر تتراجع عنه.
              </p>
              {outcome.versions.map((version) => (
                <VersionCard
                  key={version.rank}
                  version={version}
                  brief={outcome.brief}
                  revisions={options?.revisions ?? []}
                  workId={journey.workId}
                  versionId={journey.versionIds[version.rank] ?? null}
                  mock={journey.mock}
                  copied={copiedRank === version.rank}
                  onCopy={(text) => void copyVersion(version.rank, text)}
                  onUnauthorized={() =>
                    onSignedOut("جلستك خلصت، سجّل دخولك تاني عشان تكمل.")
                  }
                />
              ))}

              <Button
                variant="ghost"
                block
                onClick={() => {
                  setJourney(INITIAL_JOURNEY);
                  setText("");
                  document
                    .getElementById("write-text")
                    ?.scrollIntoView({ behavior: "smooth", block: "center" });
                }}
              >
                طلب جديد
              </Button>
            </>
          ) : null}
        </section>
      ) : null}
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* بطاقة نسخة قابلة للتفاعل (م9): بدائل سطر وتعديل وتراجع              */
/* ------------------------------------------------------------------ */

function VersionCard({
  version,
  brief,
  revisions,
  workId,
  versionId,
  mock,
  copied,
  onCopy,
  onUnauthorized,
}: {
  version: VersionView;
  brief: { format: string; dialect: string; mood: string | null };
  revisions: { id: string; nameAr: string }[];
  workId: string | null;
  versionId: string | null;
  mock: boolean | null;
  copied: boolean;
  onCopy: (text: string) => void;
  onUnauthorized: () => void;
}) {
  const [history, setHistory] = useState<VersionHistory>(() =>
    initHistory(version),
  );
  const [selectedLine, setSelectedLine] = useState<number | null>(null);
  const [alternatives, setAlternatives] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<"line" | "revise" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [freeText, setFreeText] = useState("");
  const [freeError, setFreeError] = useState<string | null>(null);
  const [savedVersionId, setSavedVersionId] = useState<string | null>(null);
  const [savedText, setSavedText] = useState<string | null>(null);
  const current = history.current;
  const lines = splitLines(current.text);

  function fail(error: unknown) {
    if (error instanceof ApiError && error.isUnauthorized) {
      onUnauthorized();
      return;
    }
    const reset =
      error instanceof ApiError && error.isLimitExceeded
        ? formatResetTime(error.resetsAt)
        : null;
    setError(
      (error instanceof ApiError
        ? error.message
        : "حصلت مشكلة غير متوقعة. جرّب تاني.") +
        (reset ? ` ${reset}` : ""),
    );
  }

  async function tapLine(index: number) {
    if (busy) return;
    if (selectedLine === index) {
      setSelectedLine(null);
      setAlternatives(null);
      return;
    }
    setSelectedLine(index);
    setAlternatives(null);
    setError(null);
    setBusy("line");
    try {
      const result = await fetchLineAlternatives({
        format: brief.format,
        dialect: brief.dialect,
        mood: brief.mood ?? undefined,
        fullText: current.text,
        line: lines[index],
      });
      setAlternatives(result.alternatives);
    } catch (error) {
      fail(error);
      setSelectedLine(null);
    } finally {
      setBusy(null);
    }
  }

  function chooseAlternative(alternative: string) {
    if (selectedLine === null) return;
    setHistory((h) =>
      pushHistory(h, {
        ...h.current,
        text: replaceLine(h.current.text, selectedLine, alternative),
      }),
    );
    setSelectedLine(null);
    setAlternatives(null);
  }

  async function revise(
    instruction: { kind: "preset"; id: string } | { kind: "free"; text: string },
  ) {
    if (busy) return;
    setError(null);
    setBusy("revise");
    try {
      const result = await fetchRevise({
        format: brief.format,
        dialect: brief.dialect,
        mood: brief.mood ?? undefined,
        text: current.text,
        title: current.title,
        instruction,
      });
      setHistory((h) =>
        pushHistory(h, {
          ...h.current,
          title: result.title,
          text: result.text,
          note: result.note ?? h.current.note,
        }),
      );
      setSelectedLine(null);
      setAlternatives(null);
      setFreeText("");
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  }

  function submitFree(event: React.FormEvent) {
    event.preventDefault();
    const found = validateFreeInstruction(freeText);
    setFreeError(found);
    if (found) return;
    void revise({ kind: "free", text: freeText.trim() });
  }

  async function saveSnapshot() {
    if (!workId || busy) return;
    setError(null);
    setBusy("save");
    try {
      const { version: saved } = await saveWorkVersion(workId, {
        title: current.title,
        text: current.text,
        note: current.note,
        angleTitle: current.angleTitle,
      });
      setSavedVersionId(saved.id);
      setSavedText(current.text);
    } catch (caught) {
      fail(caught);
    } finally {
      setBusy(null);
    }
  }

  const ratingVersionId =
    savedText === current.text && savedVersionId
      ? savedVersionId
      : versionId;

  return (
    <Card className="version-card">
      <div className="version-head">
        <Badge tone="accent">النسخة {current.rank}</Badge>
        <span className="small muted">{current.angleTitle}</span>
        {mock ? <Badge tone="mock">وضع تجريبي</Badge> : null}
      </div>
      {current.title ? <h4 className="version-title">{current.title}</h4> : null}

      <div className="creative-text version-text version-lines">
        {lines.map((line, index) =>
          isTappableLine(line) ? (
            <button
              key={index}
              type="button"
              className="version-line"
              data-selected={selectedLine === index || undefined}
              disabled={busy !== null}
              aria-pressed={selectedLine === index}
              aria-label={`بدائل السطر: ${line.trim()}`}
              onClick={() => void tapLine(index)}
            >
              {line}
            </button>
          ) : (
            <span key={index} className="version-line-blank" aria-hidden="true">
              {line || "\u00a0"}
            </span>
          ),
        )}
      </div>

      {busy === "line" ? (
        <p className="journey-loading">
          <Spinner label="بنجهّز البدائل" /> بنجهّز 3 بدائل للسطر…
        </p>
      ) : null}

      {alternatives && selectedLine !== null ? (
        <div className="alternatives-box" aria-live="polite">
          <p className="small muted">
            بدائل للسطر: «{lines[selectedLine]?.trim()}» — دوس على بديل
            عشان يحل محله.
          </p>
          {alternatives.map((alternative, index) => (
            <Button
              key={index}
              variant="secondary"
              block
              className="alternative-btn"
              onClick={() => chooseAlternative(alternative)}
            >
              {alternative}
            </Button>
          ))}
          <Button
            variant="ghost"
            onClick={() => {
              setSelectedLine(null);
              setAlternatives(null);
            }}
          >
            سيب السطر زي ما هو
          </Button>
        </div>
      ) : null}

      {current.note ? <p className="small muted">{current.note}</p> : null}
      {error ? <Alert tone="error">{error}</Alert> : null}

      <div className="revision-bar">
        <p className="field-label">عدّل النسخة كلها</p>
        <div className="chip-group" role="group" aria-label="أزرار التعديل">
          {revisions.map((revision) => (
            <Chip
              key={revision.id}
              disabled={busy !== null}
              onClick={() => void revise({ kind: "preset", id: revision.id })}
            >
              {revision.nameAr}
            </Chip>
          ))}
        </div>
        <form className="revision-free" onSubmit={submitFree} noValidate>
          <Field
            label="أو اكتب طلبك بنفسك"
            htmlFor={`revise-free-${current.rank}`}
            error={freeError ?? undefined}
          >
            <Input
              id={`revise-free-${current.rank}`}
              value={freeText}
              onChange={(event) => setFreeText(event.target.value)}
              placeholder="مثال: خلّي آخر سطر أقوى"
              disabled={busy !== null}
            />
          </Field>
          <Button
            type="submit"
            variant="secondary"
            loading={busy === "revise"}
            disabled={busy !== null}
          >
            عدّل
          </Button>
        </form>
      </div>

      <div className="version-actions">
        <Button
          loading={busy === "save"}
          disabled={busy !== null || !workId}
          onClick={() => void saveSnapshot()}
        >
          {savedText === current.text
            ? "محفوظة في أعمالي ✓"
            : "احفظ النسخة دي"}
        </Button>
        <Button variant="secondary" onClick={() => onCopy(current.text)}>
          {copied ? "اتنسخت ✓" : "انسخ النسخة"}
        </Button>
        <Button
          variant="ghost"
          disabled={!canUndo(history) || busy !== null}
          onClick={() => {
            setHistory(undoHistory);
            setSelectedLine(null);
            setAlternatives(null);
          }}
        >
          تراجع
        </Button>
        <Button
          variant="ghost"
          disabled={!canRedo(history) || busy !== null}
          onClick={() => {
            setHistory(redoHistory);
            setSelectedLine(null);
            setAlternatives(null);
          }}
        >
          إعادة
        </Button>
      </div>

      {workId && ratingVersionId ? (
        <RatingBox
          key={ratingVersionId}
          workId={workId}
          version={{ id: ratingVersionId, rating: null }}
          onUnauthorized={onUnauthorized}
        />
      ) : (
        <p className="small muted">
          الحفظ والتقييم مش متاحين للنسخة دي لأنها ما اتسجلتش في السجل.
        </p>
      )}
    </Card>
  );
}


function OptionChips({
  label,
  items,
  value,
  optional,
  disabled,
  onChange,
}: {
  label: string;
  items: { id: string; nameAr: string }[];
  value?: string;
  optional?: boolean;
  disabled?: boolean;
  onChange: (value: string | undefined) => void;
}) {
  return (
    <fieldset className="option-group" disabled={disabled}>
      <legend className="field-label">
        {label}
        {optional ? <span className="muted"> (اختياري)</span> : null}
      </legend>
      <div className="chip-group">
        {items.map((item) => {
          const selected = value === item.id;
          return (
            <Chip
              key={item.id}
              selected={selected}
              onClick={() =>
                onChange(optional && selected ? undefined : item.id)
              }
            >
              {item.nameAr}
            </Chip>
          );
        })}
      </div>
    </fieldset>
  );
}
