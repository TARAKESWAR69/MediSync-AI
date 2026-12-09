import React, { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { cleanFacilityName, cn } from "../../lib/utils";
import type { AlertItem } from "../../types/api";
import { Button, SeverityBadge } from "./Primitives";

const DAYS_LEFT_SPLIT_REGEX = /(~?\d+(?:\.\d+)?\s+days?\s+left)/gi;
const DAYS_LEFT_MATCH_REGEX = /^~?\d+(?:\.\d+)?\s+days?\s+left$/i;

function renderHighlightedMessage(message: string, isUrgent: boolean): React.ReactNode {
  const cleaned = cleanFacilityName(message);
  if (!isUrgent) return cleaned;

  const parts = cleaned.split(DAYS_LEFT_SPLIT_REGEX);
  return parts.map((part, idx) =>
    DAYS_LEFT_MATCH_REGEX.test(part) ? (
      <span key={idx} className="font-bold text-[#991B1B] dark:text-red-200">
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export function AlertCard({
  alert,
  onAction,
}: {
  alert: AlertItem;
  onAction: (id: string, status: "acknowledged" | "resolved") => Promise<void> | void;
}) {
  const { t } = useI18n();
  const [busyAction, setBusyAction] = useState<"acknowledged" | "resolved" | null>(null);
  const isUrgent = alert.severity === "critical";
  const isResolved = alert.status === "resolved";
  const isAcknowledged = alert.status === "acknowledged";

  const triggerAction = async (status: "acknowledged" | "resolved") => {
    setBusyAction(status);
    try {
      await onAction(alert.id, status);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className={cn(
        "rounded-xl p-3.5 transition-all duration-500",
        isResolved && "opacity-75",
        isUrgent
          ? "border border-[#FECACA] border-l-4 border-l-[#DC2626] bg-[#FEF2F2] shadow-sm dark:border-red-800/60 dark:border-l-[#DC2626] dark:bg-red-950/35"
          : "border border-[var(--border-subtle)] bg-[var(--bg-page)]"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        {isUrgent ? (
          <span className="inline-flex items-center rounded-full bg-[#DC2626] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#FFFFFF]">
            URGENT
          </span>
        ) : (
          <SeverityBadge severity={alert.severity} />
        )}
        <span
          className={cn(
            "text-[10px] font-semibold uppercase tracking-wide",
            isResolved
              ? "rounded-full bg-emerald-500/15 px-2 py-0.5 font-bold text-emerald-700 dark:text-emerald-300"
              : isUrgent
              ? "text-[#991B1B] dark:text-red-300"
              : "text-[var(--text-secondary)]"
          )}
        >
          {isResolved ? "RESOLVED" : alert.status}
        </span>
      </div>

      <p
        className={cn(
          "mt-2 text-xs font-bold",
          isUrgent ? "text-[#7F1D1D] dark:text-red-100" : "text-[var(--text-primary)]"
        )}
      >
        {alert.title}
      </p>

      <p
        className={cn(
          "mt-1 text-xs leading-relaxed",
          isUrgent ? "text-[#7F1D1D]/90 dark:text-red-200/90" : "text-[var(--text-secondary)]"
        )}
      >
        {renderHighlightedMessage(alert.message, isUrgent)}
      </p>

      {isResolved ? (
        <div className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
          <Check className="h-3 w-3" /> Resolved just now
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={isAcknowledged || busyAction !== null}
            className={
              isAcknowledged
                ? "border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] opacity-80"
                : isUrgent
                ? "border-[#FCA5A5] bg-white text-[#7F1D1D] hover:bg-[#FEE2E2] dark:border-red-700/60 dark:bg-red-950/50 dark:text-red-100"
                : undefined
            }
            onClick={() => triggerAction("acknowledged")}
          >
            {isAcknowledged ? "✓ Acknowledged" : busyAction === "acknowledged" ? "Saving..." : t.header.acknowledge}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={busyAction !== null}
            className={
              isUrgent
                ? "bg-[#991B1B] text-[#FFFFFF] hover:bg-[#7F1D1D] font-semibold shadow-sm dark:bg-[#DC2626] dark:hover:bg-[#B91C1C]"
                : "font-semibold shadow-sm"
            }
            onClick={() => triggerAction("resolved")}
          >
            {busyAction === "resolved" ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Resolving...
              </>
            ) : (
              <>
                <Check className="h-3.5 w-3.5" /> {t.header.resolve}
              </>
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
