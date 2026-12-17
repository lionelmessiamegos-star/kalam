/*
 * مكونات واجهة أساسية مشتركة (م7).
 * الشكل من components.css والتوكنز؛ هنا السلوك وإمكانية الوصول بس.
 */

import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  block?: boolean;
  large?: boolean;
  loading?: boolean;
}

export function Button({
  variant = "primary",
  block,
  large,
  loading,
  disabled,
  children,
  className,
  ...rest
}: ButtonProps) {
  const classes = [
    "btn",
    `btn-${variant}`,
    block ? "btn-block" : "",
    large ? "btn-lg" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      type="button"
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Card({
  muted,
  children,
  className,
}: {
  muted?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={["card", muted ? "card-muted" : "", className ?? ""]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </section>
  );
}

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="field-hint">{hint}</p>
      ) : null}
    </div>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={["input", props.className ?? ""].filter(Boolean).join(" ")} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={["textarea", props.className ?? ""].filter(Boolean).join(" ")}
    />
  );
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={["select", props.className ?? ""].filter(Boolean).join(" ")} />
  );
}

export function Chip({
  selected,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { selected?: boolean }) {
  return (
    <button
      type="button"
      className="chip"
      aria-pressed={selected ? true : false}
      data-selected={selected ? "true" : undefined}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Badge({
  tone,
  children,
}: {
  tone?: "mock" | "accent" | "gold";
  children: ReactNode;
}) {
  return (
    <span className={["badge", tone ? `badge-${tone}` : ""].filter(Boolean).join(" ")}>
      {children}
    </span>
  );
}

export function Alert({
  tone = "info",
  children,
}: {
  tone?: "error" | "warning" | "success" | "info";
  children: ReactNode;
}) {
  return (
    <div className={`alert alert-${tone}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function Spinner({ label = "بيحمّل…" }: { label?: string }) {
  return (
    <span role="status" aria-label={label}>
      <span className="spinner" aria-hidden="true" />
    </span>
  );
}

export function ProgressBar({
  value,
  label,
}: {
  /** 0..100 */
  value: number;
  label?: string;
}) {
  const clamped = Math.min(100, Math.max(0, value));
  return (
    <div
      className="progress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      aria-label={label}
    >
      <div className="progress-bar" style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <p className="empty-state-title">{title}</p>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}
