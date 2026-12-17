"use client";

/*
 * سجل الأعمال (م10): قائمة أعمال المستخدم مع بحث وفلتر محفوظ،
 * وفتح أي عمل يعرض نسَخه كلها (مولّدة ومحفوظة) مع نسخ وتقييم
 * وحفظ/إلغاء حفظ وحذف. نداءات الشبكة من src/lib/api.ts بس.
 */

import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  deleteWork,
  fetchWork,
  fetchPreferences,
  fetchWorks,
  rateWorkVersion,
  setWorkSaved,
  updatePreferences,
  type LearningProfileView,
  type OptionsResponse,
  type WorkDetailView,
  type WorkSummaryView,
  type WorkVersionView,
} from "@/lib/api";
import {
  RATING_LABELS,
  formatWorkDate,
  optionLabel,
  starStates,
  validateRating,
  workDisplayTitle,
  workRequestSnippet,
} from "@/lib/works";
import {
  Alert,
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  Field,
  Input,
  Spinner,
} from "@/components/ui";

const PAGE_SIZE = 20;


function rankedLabels(
  items: { id: string; count: number }[],
  options: { id: string; nameAr: string }[] | undefined,
): string {
  return items
    .map((item) => `${optionLabel(options, item.id) ?? item.id} (${item.count})`)
    .join("، ");
}

/** ذوق المستخدم المتعلّم: ملخص وشكاوى وتحكم في التعلّم (م11). */
function LearningPanel({
  options,
  onUnauthorized,
}: {
  options: OptionsResponse | null;
  onUnauthorized: () => void;
}) {
  const [profile, setProfile] = useState<LearningProfileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const fail = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.isUnauthorized) {
        onUnauthorized();
        return;
      }
      setError(
        caught instanceof ApiError
          ? caught.message
          : "مش قادر أحمّل ذوقك دلوقتي. جرّب تاني.",
      );
    },
    [onUnauthorized],
  );

  useEffect(() => {
    let cancelled = false;
    fetchPreferences()
      .then(({ profile: next }) => {
        if (!cancelled) setProfile(next);
      })
      .catch((caught: unknown) => {
        if (!cancelled) fail(caught);
      });
    return () => {
      cancelled = true;
    };
  }, [fail]);

  async function update(body: { enabled?: boolean; reset?: boolean }) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { profile: next } = await updatePreferences(body);
      setProfile(next);
      setConfirmReset(false);
    } catch (caught) {
      fail(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="journey-card learning-panel">
      <div className="journey-head">
        <h2>ذوقي اللي اتعلّمناه</h2>
        <p className="muted">
          من تقييماتك وحفظك وتعديلاتك. الملخص ده بيروح للكتابة الجاية
          كإرشاد، وطلبك الحالي دايمًا أعلى منه.
        </p>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {!profile ? (
        error ? null : (
          <p className="journey-loading">
            <Spinner label="بنحمّل ذوقك" /> بنحمّل ذوقك…
          </p>
        )
      ) : (
        <>
          <div className="history-row-badges">
            <Badge tone={profile.enabled ? "accent" : "mock"}>
              {profile.enabled ? "التعلّم شغال" : "التعلّم مقفول"}
            </Badge>
            <Badge>{profile.signalCount} إشارة</Badge>
            <Badge>{profile.ratingCount} تقييم</Badge>
            {profile.averageScore ? (
              <Badge>متوسطك {profile.averageScore}/5</Badge>
            ) : null}
            <Badge>{profile.savedCount} محفوظة</Badge>
          </div>

          {profile.tasteSummary ? (
            <p className="learning-summary">{profile.tasteSummary}</p>
          ) : (
            <p className="muted">{profile.summaryNote}</p>
          )}

          {profile.likedFormats.length || profile.likedMoods.length ? (
            <p className="small">
              <strong>عجبك:</strong>{" "}
              {[
                profile.likedFormats.length
                  ? rankedLabels(profile.likedFormats, options?.formats)
                  : null,
                profile.likedMoods.length
                  ? rankedLabels(profile.likedMoods, options?.moods)
                  : null,
                profile.likedLengths.length
                  ? rankedLabels(profile.likedLengths, options?.lengths)
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}

          {profile.complaints.length ? (
            <div>
              <p className="field-label">أكثر شكاوى بنتجنبها</p>
              <div className="chip-group">
                {profile.complaints.map((item) => (
                  <Chip key={item.tag} selected>
                    {item.labelAr} ({item.count})
                  </Chip>
                ))}
              </div>
            </div>
          ) : null}

          {profile.revisionPresets.length ? (
            <p className="small">
              <strong>تعديلات بتطلبها:</strong>{" "}
              {rankedLabels(profile.revisionPresets, options?.revisions)}
            </p>
          ) : null}

          <div className="version-actions">
            <Button
              variant="secondary"
              loading={busy}
              disabled={busy}
              onClick={() => void update({ enabled: !profile.enabled })}
            >
              {profile.enabled ? "اقفل التعلّم" : "شغّل التعلّم"}
            </Button>
            {confirmReset ? (
              <>
                <Button
                  variant="danger"
                  loading={busy}
                  disabled={busy}
                  onClick={() => void update({ reset: true })}
                >
                  أيوه، صفّر أحداث التعلّم
                </Button>
                <Button variant="ghost" onClick={() => setConfirmReset(false)}>
                  لأ، سيبه
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => setConfirmReset(true)}>
                إعادة ضبط التعلّم
              </Button>
            )}
          </div>
          <p className="small muted">
            إعادة الضبط بتمسح أحداث التعديل والعدّادات، مش أعمالك ولا
            تقييماتك. اقفل التعلّم لو مش عايز الملخص يأثر في الكتابة.
          </p>
        </>
      )}
    </Card>
  );
}

export function History({
  options,
  onUnauthorized,
}: {
  options: OptionsResponse | null;
  onUnauthorized: () => void;
}) {
  const [works, setWorks] = useState<WorkSummaryView[] | null>(null);
  const [total, setTotal] = useState(0);
  const [savedOnly, setSavedOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const fail = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.isUnauthorized) {
        onUnauthorized();
        return;
      }
      setError(
        caught instanceof ApiError
          ? caught.message
          : "مش قادر أحمّل أعمالك دلوقتي. جرّب تاني.",
      );
    },
    [onUnauthorized],
  );

  const load = useCallback(
    async (offset: number) => {
      try {
        const result = await fetchWorks({
          savedOnly,
          query: appliedQuery || undefined,
          limit: PAGE_SIZE,
          offset,
        });
        setTotal(result.total);
        setWorks((current) =>
          offset === 0 ? result.works : [...(current ?? []), ...result.works],
        );
        setError(null);
      } catch (caught) {
        fail(caught);
        if (offset === 0) setWorks([]);
      }
    },
    [savedOnly, appliedQuery, fail],
  );

  useEffect(() => {
    setWorks(null);
    void load(0);
  }, [load]);

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    setAppliedQuery(query.trim());
  }

  async function loadMore() {
    if (!works) return;
    setLoadingMore(true);
    try {
      await load(works.length);
    } finally {
      setLoadingMore(false);
    }
  }

  function patchSummary(updated: WorkSummaryView) {
    setWorks((current) =>
      (current ?? []).map((work) => (work.id === updated.id ? updated : work)),
    );
  }

  function removeSummary(id: string) {
    setWorks((current) => (current ?? []).filter((work) => work.id !== id));
    setTotal((current) => Math.max(0, current - 1));
    if (openId === id) setOpenId(null);
  }

  return (
    <div className="history">
      <LearningPanel options={options} onUnauthorized={onUnauthorized} />
      <Card className="journey-card">
        <div className="journey-head">
          <h2>أعمالي</h2>
          <p className="muted">
            كل طلب كتابة خلص بيتحفظ هنا بنسَخه، واللي تعلّمه محفوظ بيتلاقى
            بسرعة من فلتر «المحفوظة بس».
          </p>
        </div>

        <form className="history-search" onSubmit={submitSearch} noValidate>
          <Field label="دوّر في أعمالك" htmlFor="works-search">
            <Input
              id="works-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="كلمة من الطلب أو العنوان…"
              type="search"
            />
          </Field>
          <Button type="submit" variant="secondary">
            دوّر
          </Button>
        </form>

        <div className="chip-group" role="group" aria-label="فلتر الأعمال">
          <Chip selected={!savedOnly} onClick={() => setSavedOnly(false)}>
            كل الأعمال
          </Chip>
          <Chip selected={savedOnly} onClick={() => setSavedOnly(true)}>
            المحفوظة بس
          </Chip>
        </div>

        {error ? (
          <Alert tone="error">
            {error}{" "}
            <Button variant="ghost" onClick={() => void load(0)}>
              جرّب تاني
            </Button>
          </Alert>
        ) : null}

        {works === null ? (
          <p className="journey-loading">
            <Spinner label="بنحمّل أعمالك" /> بنحمّل أعمالك…
          </p>
        ) : works.length === 0 ? (
          <EmptyState
            title={
              savedOnly || appliedQuery
                ? "مفيش أعمال مطابقة"
                : "لسه مفيش أعمال محفوظة"
            }
          >
            {savedOnly || appliedQuery
              ? "جرّب كلمة تانية أو شيل الفلتر."
              : "اكتب أول طلب من تبويب «كتابة جديدة» وهتلاقيه هنا بنسَخه."}
          </EmptyState>
        ) : (
          <>
            <ul className="history-list">
              {works.map((work) => (
                <li key={work.id}>
                  <WorkRow
                    work={work}
                    options={options}
                    open={openId === work.id}
                    onToggle={() =>
                      setOpenId(openId === work.id ? null : work.id)
                    }
                    onSummaryChange={patchSummary}
                    onDeleted={() => removeSummary(work.id)}
                    onUnauthorized={onUnauthorized}
                  />
                </li>
              ))}
            </ul>
            {works.length < total ? (
              <Button
                variant="secondary"
                block
                loading={loadingMore}
                onClick={() => void loadMore()}
              >
                اعرض أعمال أقدم ({total - works.length} باقي)
              </Button>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

function WorkRow({
  work,
  options,
  open,
  onToggle,
  onSummaryChange,
  onDeleted,
  onUnauthorized,
}: {
  work: WorkSummaryView;
  options: OptionsResponse | null;
  open: boolean;
  onToggle: () => void;
  onSummaryChange: (work: WorkSummaryView) => void;
  onDeleted: () => void;
  onUnauthorized: () => void;
}) {
  const format = optionLabel(options?.formats, work.format);
  const mood = optionLabel(options?.moods, work.mood);

  return (
    <div className="history-item">
      <button
        type="button"
        className="history-row"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="history-row-main">
          <strong>{workDisplayTitle(work)}</strong>
          <span className="small muted">{workRequestSnippet(work)}</span>
          <span className="history-meta small muted">
            {formatWorkDate(work.createdAt)} · {work.versionCount} نسخة
            {work.bestScore ? ` · تقييمك ${work.bestScore}/5` : ""}
          </span>
        </span>
        <span className="history-row-badges">
          {work.saved ? <Badge tone="gold">محفوظ</Badge> : null}
          {format ? <Badge tone="accent">{format}</Badge> : null}
          {mood ? <Badge>{mood}</Badge> : null}
          {work.mock ? <Badge tone="mock">وضع تجريبي</Badge> : null}
          <span aria-hidden="true">{open ? "▴" : "▾"}</span>
        </span>
      </button>

      {open ? (
        <WorkDetailPanel
          workId={work.id}
          onSummaryChange={onSummaryChange}
          onDeleted={onDeleted}
          onUnauthorized={onUnauthorized}
        />
      ) : null}
    </div>
  );
}

function WorkDetailPanel({
  workId,
  onSummaryChange,
  onDeleted,
  onUnauthorized,
}: {
  workId: string;
  onSummaryChange: (work: WorkSummaryView) => void;
  onDeleted: () => void;
  onUnauthorized: () => void;
}) {
  const [detail, setDetail] = useState<WorkDetailView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const fail = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.isUnauthorized) {
        onUnauthorized();
        return;
      }
      setError(
        caught instanceof ApiError
          ? caught.message
          : "حصلت مشكلة غير متوقعة. جرّب تاني.",
      );
    },
    [onUnauthorized],
  );

  useEffect(() => {
    let cancelled = false;
    fetchWork(workId)
      .then(({ work }) => {
        if (!cancelled) setDetail(work);
      })
      .catch((caught: unknown) => {
        if (!cancelled) fail(caught);
      });
    return () => {
      cancelled = true;
    };
  }, [workId, fail]);

  async function toggleSaved() {
    if (!detail || busy) return;
    setBusy("save");
    setError(null);
    try {
      const { work } = await setWorkSaved(workId, !detail.saved);
      setDetail((current) =>
        current
          ? {
              ...current,
              ...work,
              versions: current.versions.map((version) =>
                work.saved ? version : { ...version, saved: false },
              ),
            }
          : current,
      );
      onSummaryChange(work);
    } catch (caught) {
      fail(caught);
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy("delete");
    setError(null);
    try {
      await deleteWork(workId);
      onDeleted();
    } catch (caught) {
      fail(caught);
      setBusy(null);
    }
  }

  async function copy(version: WorkVersionView) {
    try {
      await navigator.clipboard.writeText(version.text);
      setCopiedId(version.id);
    } catch {
      setCopiedId(null);
    }
  }

  if (!detail) {
    return error ? (
      <Alert tone="error">{error}</Alert>
    ) : (
      <p className="journey-loading">
        <Spinner label="بنفتح العمل" /> بنفتح العمل…
      </p>
    );
  }

  return (
    <div className="history-detail">
      <p className="small muted">
        <strong>طلبك:</strong> {detail.requestText}
      </p>
      {error ? <Alert tone="error">{error}</Alert> : null}

      {detail.versions.map((version) => (
        <div key={version.id} className="history-version">
          <div className="version-head">
            <Badge tone="accent">النسخة {version.rank}</Badge>
            {version.angleTitle ? (
              <span className="small muted">{version.angleTitle}</span>
            ) : null}
            {version.source === "saved" ? (
              <Badge tone="gold">لقطة محفوظة</Badge>
            ) : null}
            {version.saved && version.source === "generated" ? (
              <Badge tone="gold">محفوظة</Badge>
            ) : null}
          </div>
          {version.title ? (
            <h4 className="version-title">{version.title}</h4>
          ) : null}
          <p className="creative-text version-text">{version.text}</p>
          {version.note ? <p className="small muted">{version.note}</p> : null}
          <div className="version-actions">
            <Button variant="secondary" onClick={() => void copy(version)}>
              {copiedId === version.id ? "اتنسخت ✓" : "انسخ النسخة"}
            </Button>
          </div>
          <RatingBox
            workId={workId}
            version={version}
            onRated={(rating) => {
              setDetail((current) =>
                current
                  ? {
                      ...current,
                      bestScore: Math.max(current.bestScore ?? 0, rating.score),
                      versions: current.versions.map((item) =>
                        item.id === version.id ? { ...item, rating } : item,
                      ),
                    }
                  : current,
              );
              onSummaryChange({
                ...detail,
                bestScore: Math.max(detail.bestScore ?? 0, rating.score),
              });
            }}
            onUnauthorized={onUnauthorized}
          />
        </div>
      ))}

      <div className="version-actions">
        <Button
          variant="secondary"
          loading={busy === "save"}
          disabled={busy !== null}
          onClick={() => void toggleSaved()}
        >
          {detail.saved ? "شيل من المحفوظة" : "علّم العمل محفوظ"}
        </Button>
        {confirmDelete ? (
          <>
            <Button
              variant="danger"
              loading={busy === "delete"}
              disabled={busy !== null}
              onClick={() => void remove()}
            >
              أيوه، امسح العمل ونسَخه
            </Button>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              لأ، سيبه
            </Button>
          </>
        ) : (
          <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
            امسح العمل
          </Button>
        )}
      </div>
    </div>
  );
}

/** نجوم تقييم نسخة + تعليق اختياري، بيتحفظ بضغطة صريحة. */
export function RatingBox({
  workId,
  version,
  onRated,
  onUnauthorized,
}: {
  workId: string;
  version: { id: string; rating: { score: number; comment: string | null } | null };
  onRated?: (rating: { score: number; comment: string | null }) => void;
  onUnauthorized: () => void;
}) {
  const [score, setScore] = useState(version.rating?.score ?? 0);
  const [comment, setComment] = useState(version.rating?.comment ?? "");
  const [savedScore, setSavedScore] = useState(version.rating?.score ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  async function submit() {
    const invalid = validateRating(score, comment);
    setError(invalid);
    if (invalid || busy) return;
    setBusy(true);
    setJustSaved(false);
    try {
      const { rating } = await rateWorkVersion(
        workId,
        version.id,
        score,
        comment,
      );
      setSavedScore(rating.score);
      setComment(rating.comment ?? "");
      setJustSaved(true);
      onRated?.(rating);
    } catch (caught) {
      if (caught instanceof ApiError && caught.isUnauthorized) {
        onUnauthorized();
        return;
      }
      setError(
        caught instanceof ApiError
          ? caught.message
          : "مش قادر أحفظ التقييم. جرّب تاني.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rating-box">
      <p className="field-label">
        قيّم النسخة دي
        {savedScore ? (
          <span className="muted"> — تقييمك الحالي {savedScore}/5</span>
        ) : null}
      </p>
      <div className="star-row" role="group" aria-label="تقييم بالنجوم">
        {starStates(score).map((filled, index) => {
          const value = index + 1;
          return (
            <button
              key={value}
              type="button"
              className="star-btn"
              data-filled={filled || undefined}
              aria-pressed={score === value}
              aria-label={`${value} نجوم: ${RATING_LABELS[value]}`}
              disabled={busy}
              onClick={() => {
                setScore(value);
                setJustSaved(false);
              }}
            >
              ★
            </button>
          );
        })}
        {score ? (
          <span className="small muted">{RATING_LABELS[score]}</span>
        ) : null}
      </div>
      <Field label="تعليقك (اختياري)" htmlFor={`rating-comment-${version.id}`}>
        <Input
          id={`rating-comment-${version.id}`}
          value={comment}
          onChange={(event) => {
            setComment(event.target.value);
            setJustSaved(false);
          }}
          placeholder="إيه اللي عجبك أو ما عجبكش؟ ده بيعلّم ذوقك بعدين"
          disabled={busy}
        />
      </Field>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="version-actions">
        <Button
          variant="secondary"
          loading={busy}
          disabled={busy || score === 0}
          onClick={() => void submit()}
        >
          {justSaved ? "اتحفظ التقييم ✓" : "احفظ التقييم"}
        </Button>
      </div>
    </div>
  );
}
