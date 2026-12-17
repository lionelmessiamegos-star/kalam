"use client";

/*
 * لوحة الأدمن (م12): إحصائيات، شكاوى، ومستخدمين مع تعطيل/تفعيل
 * وترقية/تنزيل أدمن. بتظهر بس لو دور المستخدم admin، والسيرفر
 * بيفرض ده تاني في كل روت (requireAdmin).
 */

import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  adminUserAction,
  fetchAdminOverview,
  fetchAdminUsers,
  type AdminAction,
  type AdminStatsView,
  type AdminUserView,
} from "@/lib/api";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Spinner } from "@/components/ui";

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="admin-stat">
      <span className="small muted">{label}</span>
      <strong className="admin-stat-value">{value}</strong>
      {hint ? <span className="small muted">{hint}</span> : null}
    </Card>
  );
}

export function AdminPanel({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [stats, setStats] = useState<AdminStatsView | null>(null);
  const [users, setUsers] = useState<AdminUserView[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; action: AdminAction } | null>(null);

  const fail = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.isUnauthorized) {
        onUnauthorized();
        return;
      }
      setError(caught instanceof ApiError ? caught.message : "مش قادر أحمّل لوحة الأدمن دلوقتي.");
    },
    [onUnauthorized],
  );

  const load = useCallback(
    async (q: string) => {
      try {
        const [overview, list] = await Promise.all([
          fetchAdminOverview(),
          fetchAdminUsers({ q: q || undefined, limit: 20 }),
        ]);
        setStats(overview.stats);
        setUsers(list.users);
        setTotal(list.total);
        setError(null);
      } catch (caught) {
        fail(caught);
      }
    },
    [fail],
  );

  useEffect(() => {
    void load("");
  }, [load]);

  async function act(user: AdminUserView, action: AdminAction) {
    if (confirm?.id !== user.id || confirm.action !== action) {
      setConfirm({ id: user.id, action });
      return;
    }
    setConfirm(null);
    setBusyId(user.id);
    try {
      const { user: updated } = await adminUserAction(user.id, action);
      setUsers((current) => current.map((u) => (u.id === updated.id ? updated : u)));
      void load(query);
    } catch (caught) {
      fail(caught);
    } finally {
      setBusyId(null);
    }
  }

  if (!stats && !error) return <Spinner label="بيحمّل لوحة الأدمن…" />;

  return (
    <div className="admin-panel">
      <h2>لوحة الأدمن</h2>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {stats && !stats.limitsApproved ? (
        <Alert tone="info">
          أرقام حدود الاستخدام لسه مش معتمدة من صاحب المشروع (approved: false) — راجعها قبل النشر.
        </Alert>
      ) : null}

      {stats ? (
        <>
          <div className="admin-stats">
            <Stat label="المستخدمين" value={String(stats.users.total)}
              hint={`${stats.users.admins} أدمن · ${stats.users.disabled} موقوف · +${stats.users.new7d} آخر 7 أيام`} />
            <Stat label="الأعمال" value={String(stats.works.total)}
              hint={`${stats.works.saved} محفوظة · ${stats.works.mock} وضع تجريبي`} />
            <Stat label="التقييمات" value={String(stats.ratings.total)}
              hint={stats.ratings.average == null ? "لسه مفيش" : `متوسط ${stats.ratings.average}/5 · ${stats.ratings.low} منخفضة`} />
            <Stat label="طلبات آخر 24 ساعة" value={String(stats.usage24h.requests)}
              hint={`${stats.usage24h.ok} ناجح · ${stats.usage24h.errors} خطأ · تكلفة تقديرية $${stats.usage24h.costUsd}`} />
            <Stat label="طلبات آخر 7 أيام" value={String(stats.usage7d.requests)}
              hint={`تكلفة تقديرية $${stats.usage7d.costUsd} · توكنز ${stats.usage7d.inputTokens + stats.usage7d.outputTokens}`} />
            <Stat label="أكتر الأنواع" value={stats.byFormat[0]?.format ?? "—"}
              hint={stats.byFormat.map((f) => `${f.format} (${f.works})`).join("، ")} />
          </div>

          <Card className="admin-card">
            <h3>أكتر الشكاوى</h3>
            {stats.complaints.length === 0 ? (
              <p className="muted">لسه مفيش شكاوى متسجلة من التقييمات والتعديلات.</p>
            ) : (
              <ul className="admin-list">
                {stats.complaints.map((c) => (
                  <li key={c.tag}><span>{c.labelAr}</span><Badge>{c.count}</Badge></li>
                ))}
              </ul>
            )}
            {stats.recentLowRatings.length ? (
              <>
                <h4>آخر تقييمات منخفضة</h4>
                <ul className="admin-list">
                  {stats.recentLowRatings.map((r, i) => (
                    <li key={i}>
                      <span>{r.score}/5 · {r.format ?? "—"}{r.comment ? ` — ${r.comment}` : ""}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </Card>
        </>
      ) : null}

      <Card className="admin-card">
        <h3>المستخدمين ({total})</h3>
        <form
          className="history-search"
          onSubmit={(e) => { e.preventDefault(); void load(query.trim()); }}
        >
          <Field label="بحث بالإيميل أو الاسم" htmlFor="admin-q">
            <Input id="admin-q" value={query} onChange={(e) => setQuery(e.target.value)} />
          </Field>
          <Button type="submit" variant="ghost">دوّر</Button>
        </form>
        {users.length === 0 ? (
          <EmptyState title="مفيش مستخدمين مطابقين" />
        ) : (
          <ul className="admin-users">
            {users.map((user) => (
              <li key={user.id} className="admin-user">
                <div className="admin-user-head">
                  <strong>{user.displayName || user.email}</strong>
                  {user.role === "admin" ? <Badge>أدمن</Badge> : null}
                  {user.disabledAt ? <Badge tone="mock">موقوف</Badge> : null}
                </div>
                <span className="small muted">
                  {user.email} · {user.works} عمل · {user.ratings} تقييم ·{" "}
                  {user.usage7d} طلب/7 أيام · ${user.cost7dUsd}
                </span>
                <div className="admin-actions">
                  {user.disabledAt ? (
                    <Button variant="ghost" disabled={busyId === user.id}
                      onClick={() => void act(user, "enable")}>
                      {confirm?.id === user.id && confirm.action === "enable" ? "متأكد؟ فعّل" : "فعّل"}
                    </Button>
                  ) : (
                    <Button variant="ghost" disabled={busyId === user.id}
                      onClick={() => void act(user, "disable")}>
                      {confirm?.id === user.id && confirm.action === "disable" ? "متأكد؟ عطّل" : "عطّل"}
                    </Button>
                  )}
                  {user.role === "admin" ? (
                    <Button variant="ghost" disabled={busyId === user.id}
                      onClick={() => void act(user, "make_user")}>
                      {confirm?.id === user.id && confirm.action === "make_user" ? "متأكد؟ نزّل" : "نزّل من أدمن"}
                    </Button>
                  ) : (
                    <Button variant="ghost" disabled={busyId === user.id}
                      onClick={() => void act(user, "make_admin")}>
                      {confirm?.id === user.id && confirm.action === "make_admin" ? "متأكد؟ رقّي" : "رقّي لأدمن"}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
