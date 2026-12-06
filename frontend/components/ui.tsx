"use client";

import { AnimatePresence, motion } from "framer-motion";
import { AlertOctagon, AlertTriangle, CheckCircle2, CircleDashed, Loader2, Minus, RefreshCw, X, XCircle } from "lucide-react";
import Link from "next/link";
import { ReactNode, useEffect, useId, useRef } from "react";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

// ----------------------------------------------------------------- layout
export function PageHeader({ title, description, actions, meta }: { title: string; description?: ReactNode; actions?: ReactNode; meta?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 max-w-3xl">
        <h1 className="display text-[44px] text-ink max-md:text-[34px]">{title}</h1>
        {description && <p className="mt-3 max-w-2xl text-[14px] leading-relaxed text-ink-2">{description}</p>}
        {meta && <div className="mt-3 flex flex-wrap gap-2">{meta}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Card({ title, subtitle, actions, children, className, bodyClass, id }: {
  title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string; id?: string;
}) {
  return (
    <section id={id} className={cx("rounded-2xl border border-line bg-[linear-gradient(180deg,color-mix(in_oklab,var(--surface)_100%,white_2.5%),var(--surface)_120px)] shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_1px_2px_rgb(0_0_0/0.25)]", className)}>
      {(title || actions) && (
        <div className="flex items-start justify-between gap-3 px-6 pt-5">
          <div className="min-w-0">
            {title && <h2 className="text-[16px] leading-6 font-semibold tracking-[-0.005em] text-ink">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-[13px] leading-snug text-ink-3">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cx(title || actions ? "px-6 pt-4 pb-6" : "p-6", bodyClass)}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "crit" | "warn" | "ok" }) {
  return (
    <div className="rounded-2xl border border-line bg-surface px-4 py-3.5 shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]">
      <div className="text-[12.5px] text-ink-3">{label}</div>
      <div className={cx("num mt-1 text-[22px] leading-7", tone === "crit" ? "text-crit-ink" : tone === "warn" ? "text-warn-ink" : "text-ink")}>{value}</div>
      {hint && <div className="mt-0.5 text-[12px] text-ink-3">{hint}</div>}
    </div>
  );
}

// ----------------------------------------------------------------- buttons
type BtnProps = {
  children: ReactNode; onClick?: () => void; variant?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean; pending?: boolean; type?: "button" | "submit"; icon?: ReactNode; size?: "sm" | "md"; title?: string; href?: string;
};

export function Button({ children, onClick, variant = "secondary", disabled, pending, type = "button", icon, size = "md", title, href }: BtnProps) {
  const cls = cx(
    "inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition-[background-color,border-color,color,transform] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50",
    size === "sm" ? "h-8 px-3 text-[13px]" : "h-9 px-3.5 text-[14px]",
    variant === "primary" && "bg-accent font-semibold text-[var(--accent-ink)] hover:bg-[color-mix(in_oklab,var(--accent)_84%,white)] shadow-[var(--shadow)]",
    variant === "secondary" && "border border-line-strong bg-surface text-ink shadow-[var(--shadow)] hover:bg-surface-2",
    variant === "ghost" && "text-ink-2 hover:bg-surface-2 hover:text-ink",
    variant === "danger" && "border border-[color-mix(in_oklab,var(--crit)_50%,transparent)] text-crit-ink hover:bg-[color-mix(in_oklab,var(--crit)_12%,transparent)]",
  );
  const content = (
    <>
      {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </>
  );
  if (href && !disabled) {
    return (
      <Link href={href} className={cls} title={title}>
        {content}
      </Link>
    );
  }
  return (
    <button type={type} onClick={onClick} disabled={disabled || pending} className={cls} title={title} aria-busy={pending || undefined}>
      {content}
    </button>
  );
}

// ----------------------------------------------------------------- status
const toneClass = {
  ok: "text-ok-ink border-[color-mix(in_oklab,var(--ok)_30%,transparent)] bg-[color-mix(in_oklab,var(--ok)_12%,transparent)]",
  warn: "text-warn-ink border-[color-mix(in_oklab,var(--warn)_30%,transparent)] bg-[color-mix(in_oklab,var(--warn)_11%,transparent)]",
  serious: "text-serious border-[color-mix(in_oklab,var(--serious)_30%,transparent)] bg-[color-mix(in_oklab,var(--serious)_11%,transparent)]",
  crit: "text-crit-ink border-[color-mix(in_oklab,var(--crit)_35%,transparent)] bg-[color-mix(in_oklab,var(--crit)_13%,transparent)]",
  info: "text-accent border-[color-mix(in_oklab,var(--accent)_30%,transparent)] bg-[color-mix(in_oklab,var(--accent)_11%,transparent)]",
  neutral: "text-ink-2 border-line bg-surface-2",
} as const;
type Tone = keyof typeof toneClass;

const STATUS_TONE: Record<string, Tone> = {
  normal: "ok", operational: "ok", completed: "ok", validated: "ok", ready: "ok", ok: "ok", open: "ok", available: "ok", passed: "ok", optimal: "ok", feasible: "ok",
  under_pressure: "warn", strained: "warn", degraded: "serious", slowed: "warn", warning: "warn", draft: "neutral", proposed: "info", awaiting_approval: "info",
  recovering: "info", running: "info", analysing: "info", executing: "info", waiting: "neutral", queued: "neutral", informational: "neutral", idle: "neutral",
  dispatched: "info", transporting: "info", returning: "neutral",
  critical: "crit", failed: "crit", offline: "crit", closed: "crit", rejected: "crit", infeasible: "crit", error: "crit",
};

function StatusIcon({ tone }: { tone: Tone }) {
  const c = "size-3.5 shrink-0";
  if (tone === "ok") return <CheckCircle2 className={c} aria-hidden />;
  if (tone === "warn" || tone === "serious") return <AlertTriangle className={c} aria-hidden />;
  if (tone === "crit") return <AlertOctagon className={c} aria-hidden />;
  if (tone === "info") return <CircleDashed className={c} aria-hidden />;
  return <Minus className={c} aria-hidden />;
}

/** Status is always icon + text, never colour alone. */
export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const tone = STATUS_TONE[status] || "neutral";
  return (
    <span className={cx("inline-flex h-6 items-center gap-1.5 rounded-md border-0 px-2 text-[12px] font-medium whitespace-nowrap", toneClass[tone])}>
      {status === "running" || status === "analysing" ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <StatusIcon tone={tone} />}
      {label || status.replace(/_/g, " ").replace(/^\w/, (m) => m.toUpperCase())}
    </span>
  );
}

export function Tag({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return <span className={cx("inline-flex h-6 items-center rounded-md border-0 px-1.5 text-[12px]", toneClass[tone])}>{children}</span>;
}

export function SwatchDot({ color }: { color: string }) {
  return <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden />;
}

// ----------------------------------------------------------------- states
export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-8 text-ink-3" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden /> {label}…
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-lg border border-[color-mix(in_oklab,var(--crit)_40%,transparent)] bg-[color-mix(in_oklab,var(--crit)_8%,transparent)] px-3 py-2.5 text-[13px] text-[#f3a3a3]">
      <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="flex-1">{message}</div>
      {onRetry && (
        <button onClick={onRetry} className="inline-flex items-center gap-1 text-ink-2 hover:text-ink">
          <RefreshCw className="size-3.5" aria-hidden /> Retry
        </button>
      )}
    </div>
  );
}

export function Notice({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "ok" | "warn" }) {
  return (
    <div className={cx("flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-[13px]", toneClass[tone])}>
      {tone === "ok" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden /> : tone === "warn" ? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> : <CircleDashed className="mt-0.5 size-4 shrink-0" aria-hidden />}
      <div className="flex-1 text-ink-2">{children}</div>
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-line-strong px-5 py-6">
      <div className="font-medium text-ink">{title}</div>
      {children && <div className="max-w-xl text-[13px] text-ink-3">{children}</div>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

// ----------------------------------------------------------------- forms
export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-[13px] font-medium text-ink-2">{label}</label>
      {children}
      {hint && !error && <div className="text-[12px] text-ink-3">{hint}</div>}
      {error && <div className="text-[12px] text-crit-ink">{error}</div>}
    </div>
  );
}

export const inputCls = "h-9 w-full rounded-lg border border-line bg-surface-2 transition-colors hover:border-line-strong px-3 text-[14px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none disabled:opacity-50";

export function Toggle({ checked, onChange, label, id }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; id?: string }) {
  const gen = useId();
  const tid = id || gen;
  return (
    <label htmlFor={tid} className="flex cursor-pointer items-center gap-2.5 text-[13.5px] text-ink-2 hover:text-ink">
      <button
        id={tid} type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
        className={cx("relative inline-block h-5 w-9 shrink-0 rounded-full border transition-colors", checked ? "border-accent bg-accent" : "border-line-strong bg-surface-3")}
      >
        <span aria-hidden className={cx("absolute top-[2px] left-[2px] block size-3.5 rounded-full transition-transform duration-150", checked ? "translate-x-4 bg-[var(--accent-ink)]" : "translate-x-0 bg-ink-2")} />
      </button>
      {label}
    </label>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value} role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
          className={cx("rounded-md px-2.5 py-1 text-[13px] whitespace-nowrap transition-colors", value === o.value ? "bg-surface-3 text-ink shadow-[inset_0_0_0_1px_var(--line-strong)]" : "text-ink-3 hover:text-ink")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ----------------------------------------------------------------- tables
export function Table({ head, children, dense }: { head: ReactNode[]; children: ReactNode; dense?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-[13px]">
        <thead>
          <tr className="border-b border-line text-[12.5px] text-ink-3">
            {head.map((h, i) => (
              <th key={i} scope="col" className={cx("font-normal whitespace-nowrap", dense ? "px-2 py-1.5" : "px-3 py-2.5 first:pl-5 last:pr-5")}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="[&>tr]:border-b [&>tr]:border-line/70 [&>tr:last-child]:border-0 [&_td]:align-top">{children}</tbody>
      </table>
    </div>
  );
}

export function Td({ children, className, num }: { children: ReactNode; className?: string; num?: boolean }) {
  return <td className={cx("px-3 py-2.5 first:pl-5 last:pr-5", num && "num text-right", className)}>{children}</td>;
}

// ----------------------------------------------------------------- overlays
export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    ref.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          ref={ref} tabIndex={-1} role="dialog" aria-label={typeof title === "string" ? title : "Details"}
          initial={{ x: 24, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 24, opacity: 0 }} transition={{ duration: 0.18 }}
          className="flex h-full w-full flex-col border-l border-line bg-surface outline-none"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <h2 className="min-w-0 text-[14px] font-medium text-ink">{title}</h2>
            <button onClick={onClose} className="rounded p-1 text-ink-3 hover:bg-surface-2 hover:text-ink" aria-label="Close details">
              <X className="size-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4">{children}</div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

export function ConfirmDialog({ open, title, body, confirmLabel, onConfirm, onCancel, danger }: {
  open: boolean; title: string; body: ReactNode; confirmLabel: string; onConfirm: () => void; onCancel: () => void; danger?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLButtonElement>("button[data-cancel]")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div
            ref={ref} role="alertdialog" aria-modal aria-labelledby="confirm-title"
            initial={{ y: 8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 8, opacity: 0 }} transition={{ duration: 0.15 }}
            className="w-full max-w-md rounded-xl border border-line bg-surface p-6"
          >
            <h2 id="confirm-title" className="text-[16px] font-medium">{title}</h2>
            <div className="mt-2 text-[14px] text-ink-2">{body}</div>
            <div className="mt-5 flex justify-end gap-2">
              <button data-cancel onClick={onCancel} className="h-9 rounded-md border border-line-strong bg-surface-2 px-3.5 text-[14px] hover:bg-surface-3">Cancel</button>
              <Button variant={danger ? "danger" : "primary"} onClick={onConfirm}>{confirmLabel}</Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function KV({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,auto)_1fr] gap-x-4 gap-y-1.5 text-[13px]">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="num min-w-0 text-right text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Progress({ value, label }: { value: number; label?: string }) {
  return (
    <div className="flex items-center gap-3" role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label || "Progress"}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
        <motion.div className="h-full rounded-full bg-accent" initial={false} animate={{ width: `${Math.max(2, value * 100)}%` }} transition={{ duration: 0.3 }} />
      </div>
      <span className="num w-10 text-right text-[12px] text-ink-3">{Math.round(value * 100)}%</span>
    </div>
  );
}
