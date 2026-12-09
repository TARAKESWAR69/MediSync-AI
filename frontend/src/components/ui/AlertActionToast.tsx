import React from "react";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import type { AlertItem, NavSection } from "../../types/api";

export interface AlertResolutionToastData {
  message: string;
  actionLabel: string;
  targetSection: NavSection;
  targetSubTab?: "stock" | "expiry" | "quality";
}

export function buildAlertResolutionToast(alert: AlertItem): AlertResolutionToastData {
  const title = alert.title || "";
  const category = (alert.category || "").toLowerCase();

  if (category === "transfer" || /pending transfer approval/i.test(title)) {
    const qtyMatch = title.match(/\(([^)]+)\)/);
    const qtyPart = qtyMatch ? ` (${qtyMatch[1]})` : "";
    return {
      message: `✓ Transfer approved${qtyPart}. Moved to In-Transit in the Transfers tab.`,
      actionLabel: "View in Transfers",
      targetSection: "transfers",
    };
  }

  if (category === "expiry" || /near-expiry|wastage/i.test(title)) {
    return {
      message: "✓ Wastage risk resolved. Priority redistribution logged in Inventory.",
      actionLabel: "View in Inventory",
      targetSection: "inventory",
      targetSubTab: "expiry",
    };
  }

  if (category === "data_quality" || /data quality/i.test(title)) {
    return {
      message: "✓ Data issue resolved and marked fixed in Inventory > Checks.",
      actionLabel: "View in Checks",
      targetSection: "inventory",
      targetSubTab: "quality",
    };
  }

  return {
    message: "✓ Alert resolved. Network status updated in Prevent Shortages.",
    actionLabel: "View in Prevent Shortages",
    targetSection: "shortages",
  };
}

export function AlertActionToast({
  toast,
  onNavigate,
  onDismiss,
}: {
  toast: AlertResolutionToastData | null;
  onNavigate: (section: NavSection, subTab?: "stock" | "expiry" | "quality") => void;
  onDismiss: () => void;
}) {
  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 left-5 z-[130] flex max-w-md flex-wrap items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-[#16845B] px-4 py-3 text-xs font-medium text-white shadow-2xl"
    >
      <CheckCircle2 className="h-4 w-4 shrink-0" />
      <span className="flex-1 leading-relaxed">{toast.message}</span>
      <button
        type="button"
        onClick={() => {
          onNavigate(toast.targetSection, toast.targetSubTab);
          onDismiss();
        }}
        className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-xs font-semibold text-white hover:bg-white/25 cursor-pointer"
      >
        {toast.actionLabel} <ArrowRight className="h-3 w-3" />
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss alert notification"
        className="rounded px-1.5 py-0.5 text-xs text-white/80 hover:bg-white/15 hover:text-white cursor-pointer"
      >
        ×
      </button>
    </div>
  );
}
