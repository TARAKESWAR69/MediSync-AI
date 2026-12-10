import React, { useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import type { SeverityLevel } from "../../types/api";
import { CapsuleLoader } from "./CapsuleLoader";

export function Card({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      {...props}
      className={cn(
        "rounded-2xl border border-[var(--border-subtle)] bg-white/95 shadow-[0_8px_24px_-12px_rgba(16,52,42,0.08)] dark:border-zinc-800/80 dark:bg-zinc-900/95 dark:shadow-[0_10px_28px_-12px_rgba(0,0,0,0.45)] p-5",
        className
      )}
    >
      {children}
    </div>
  );
}

export function SectionLoadingSkeleton({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="space-y-4 py-3">
      <span className="sr-only">{label}</span>
      <div className="h-7 w-48 animate-pulse rounded-lg bg-[var(--border-subtle)]/60" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="h-20 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
        ))}
      </div>
      <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="h-10 animate-pulse rounded-lg bg-[var(--border-subtle)]/40" />
        ))}
      </div>
    </div>
  );
}

export function Button({
  children,
  variant = "primary",
  size = "md",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "outline" | "danger" | "success" | "ghost";
  size?: "sm" | "md";
}) {
  const variants: Record<string, string> = {
    primary: "bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50",
    secondary: "bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50",
    outline:
      "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] disabled:opacity-50",
    danger: "bg-[#DC4545] text-white hover:bg-[#c33838] disabled:opacity-50",
    success: "bg-[#16845B] text-white hover:bg-[#136d4b] disabled:opacity-50",
    ghost: "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]",
  };
  const sizes = {
    sm: "px-3 py-1.5 text-xs",
    md: "px-4 py-2 text-sm",
  };
  return (
    <button
      {...props}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-xl font-medium transition-colors cursor-pointer disabled:cursor-not-allowed",
        variants[variant],
        sizes[size],
        className
      )}
    >
      {children}
    </button>
  );
}

export function SeverityBadge({ severity }: { severity: SeverityLevel | string }) {
  const { t } = useI18n();
  const map: Record<string, { dot: string; text: string; bg: string; label: string }> = {
    critical: {
      dot: "bg-[#D14343] dark:bg-red-400",
      text: "text-[#B42D2D] dark:text-red-400",
      bg: "border border-transparent bg-[#FCEAEA] dark:border-red-500/30 dark:bg-red-950/60",
      label: t.badges.urgent,
    },
    high: {
      dot: "bg-[#D98B2B] dark:bg-amber-400",
      text: "text-[#9A6012] dark:text-amber-400",
      bg: "border border-transparent bg-[#FDF1DF] dark:border-amber-500/30 dark:bg-amber-950/60",
      label: t.badges.low,
    },
    moderate: {
      dot: "bg-[#4A786F] dark:bg-[#7BB8A8]",
      text: "text-[#355C54] dark:text-[#7BB8A8]",
      bg: "border border-transparent bg-[#E8F0EC] dark:border-[#7BB8A8]/30 dark:bg-[#4A786F]/25",
      label: t.badges.watch,
    },
    low: {
      dot: "bg-[#2E7D5B] dark:bg-emerald-400",
      text: "text-[#2E7D5B] dark:text-[#6EE7B7]",
      bg: "border border-transparent bg-[#E9F5EF] dark:border-emerald-500/30 dark:bg-[#2E7D5B]/20",
      label: t.badges.healthy,
    },
    expired: {
      dot: "bg-[#D14343] dark:bg-red-400",
      text: "text-[#B42D2D] dark:text-red-400",
      bg: "border border-transparent bg-[#FCEAEA] dark:border-red-500/30 dark:bg-red-950/60",
      label: t.badges.expired,
    },
  };
  const s = map[severity] || map.moderate;
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", s.bg, s.text)}>
      <span className={cn("h-1.5 w-1.5 rounded-full", s.dot)} />
      {s.label}
    </span>
  );
}

export function ConfidenceBadge({
  level,
  score,
}: {
  level: "High" | "Medium" | "Low";
  score?: number;
}) {
  const { t } = useI18n();
  const styles: Record<string, string> = {
    High: "border border-transparent text-[#16845B] bg-[#16845B]/10 dark:border-emerald-500/30 dark:bg-[#2E7D5B]/20 dark:text-[#34D399]",
    Medium: "border border-transparent text-[#9A670E] bg-[#FDF1DF] dark:border-amber-500/30 dark:bg-amber-950/60 dark:text-amber-400",
    Low: "border border-transparent text-[var(--text-secondary)] bg-[var(--bg-surface-muted)] dark:border-[var(--border-subtle)]",
  };
  const labels: Record<string, string> = {
    High: t.badges.highReliability,
    Medium: t.badges.mediumReliability,
    Low: t.badges.lowReliability,
  };
  return (
    <span
      title={score !== undefined ? `Reliability score: ${score}/100` : undefined}
      className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium", styles[level])}
    >
      {labels[level] || `${level} reliability`}
    </span>
  );
}

export function StatusPill({ status }: { status: string }) {
  const { t } = useI18n();
  const styles: Record<string, string> = {
    pending: "border border-transparent bg-[#FDF1DF] text-[#9A6012] dark:border-amber-500/30 dark:bg-amber-950/60 dark:text-amber-400",
    approved: "border border-transparent bg-[#E8F0EC] text-[#355C54] dark:border-[#7BB8A8]/30 dark:bg-[#4A786F]/25 dark:text-[#7BB8A8]",
    auto_approved: "border border-transparent bg-[#E8F0EC] text-[#355C54] dark:border-[#7BB8A8]/30 dark:bg-[#4A786F]/25 dark:text-[#7BB8A8]",
    in_transit: "border border-sky-500/30 bg-[#E0F2FE] text-[#0369A1] dark:border-sky-400/30 dark:bg-sky-950/60 dark:text-sky-300",
    completed: "border border-transparent bg-[#E9F5EF] text-[#2E7D5B] dark:border-emerald-500/30 dark:bg-[#2E7D5B]/20 dark:text-[#6EE7B7]",
    rejected: "border border-transparent bg-[#FCEAEA] text-[#B42D2D] dark:border-red-500/30 dark:bg-red-950/60 dark:text-red-400",
    open: "border border-transparent bg-[#FDF1DF] text-[#9A6012] dark:border-amber-500/30 dark:bg-amber-950/60 dark:text-amber-400",
    resolved: "border border-transparent bg-[#E9F5EF] text-[#16845B] dark:border-emerald-500/30 dark:bg-[#2E7D5B]/20 dark:text-[#34D399]",
  };
  const labels: Record<string, string> = {
    pending: t.badges.pending,
    approved: t.badges.approved,
    auto_approved: t.badges.autoApproved,
    in_transit: t.badges.inTransit,
    completed: t.badges.completed,
    rejected: t.badges.rejected,
    open: t.badges.open,
    resolved: t.badges.resolved,
  };
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize",
        styles[status] || "border border-transparent bg-[var(--bg-surface-muted)] text-[var(--text-primary)] dark:border-[var(--border-subtle)]"
      )}
    >
      {labels[status] || status.replace(/_/g, " ")}
    </span>
  );
}

export function StatTile({
  label,
  value,
  subtext,
}: {
  label: string;
  value: string | number;
  subtext?: string;
  accentColor?: string;
  icon?: React.ReactNode;
}) {
  return (
    <Card className="p-5">
      <p className="text-xs font-medium text-[var(--text-secondary)]">{label}</p>
      <p className="mt-2 text-3xl font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
        {value}
      </p>
      {subtext && <p className="mt-1 text-xs text-[var(--text-secondary)]">{subtext}</p>}
    </Card>
  );
}

export function LoadingState({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-white/95 shadow-[0_8px_24px_-12px_rgba(16,52,42,0.08)] dark:border-zinc-800/80 dark:bg-zinc-900/95 p-10">
      <CapsuleLoader text={label || t.common.loading} />
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D14343]/30 bg-[#FCEAEA] p-4 text-sm text-[#B42D2D] dark:bg-[#D14343]/15 dark:text-[#FCA5A5]"
    >
      <div className="flex items-center gap-2">
        <AlertCircle className="h-4 w-4 shrink-0" />
        <span>{message}</span>
      </div>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          {t.common.tryAgain}
        </Button>
      )}
    </div>
  );
}

/**
 * Accessible slide-over drawer portaled to document.body so sticky headers never clip it.
 */
export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  maxWidthClass = "max-w-md",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  maxWidthClass?: string;
  children: React.ReactNode;
}) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const content = (
    <div
      className="fixed inset-0 z-[100] flex justify-end bg-black/40"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn(
          "h-full w-full bg-[var(--bg-surface)] p-6 shadow-2xl overflow-y-auto space-y-5 border-l border-[var(--border-subtle)]",
          maxWidthClass
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div className="min-w-0">
            <h3 id={titleId} className="text-lg font-semibold text-[var(--text-primary)]">
              {title}
            </h3>
            {subtitle && (
              <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {subtitle}
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label="Close detail panel"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-page)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}

/**
 * Shared accessible table pagination footer.
 */
export function PaginationBar({
  page,
  pageSize,
  total,
  hint,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  hint?: string;
  onPageChange: (nextPage: number) => void;
}) {
  const { t } = useI18n();
  if (total <= pageSize) return null;
  const start = page * pageSize + 1;
  const end = Math.min((page + 1) * pageSize, total);
  return (
    <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-5 py-3.5 text-xs text-[var(--text-secondary)]">
      <span>
        {start}–{end} {t.common.of} {total}
        {hint ? ` · ${hint}` : ""}
      </span>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={page === 0} onClick={() => onPageChange(page - 1)}>
          {t.common.previous}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={(page + 1) * pageSize >= total}
          onClick={() => onPageChange(page + 1)}
        >
          {t.common.next}
        </Button>
      </div>
    </div>
  );
}
