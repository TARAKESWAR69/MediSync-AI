import React, { useEffect, useMemo, useState } from "react";
import { CheckCircle2, PackagePlus, Truck } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { apiGet, apiPost } from "../../lib/api";
import { formatFacilityLabel, formatINR, formatQty } from "../../lib/utils";
import type { RiskItem } from "../../types/api";
import { Button, Drawer, SeverityBadge } from "../ui/Primitives";

interface ProcurementRecItem {
  facility_id: string;
  medicine_id: string;
  supplier_id: string;
  supplier_name: string;
  supplier_lead_time_days: number;
  min_order_qty: number;
  suggested_quantity: number;
  estimated_cost_inr: number;
  reason: string;
}

interface ProcurementRecResponse {
  recommendations: ProcurementRecItem[];
}

interface FacilityItem {
  id: string;
  name: string;
  facility_type: string;
  city: string;
  state: string;
}

interface OrderCreateResponse {
  id?: string;
  po_number?: string;
  status?: string;
}

function calculateSuggestedOrderQty(item: RiskItem): number {
  const lead = Math.max(1, item.supplier_lead_time_days || 5);
  const targetDays = lead + 14;
  const targetStock = Math.ceil(item.avg_daily_demand * targetDays + item.safety_stock);
  const netPosition = item.current_stock + (item.open_po_total || 0);
  const rawNeeded = Math.max(
    item.safety_stock * 2 - netPosition,
    targetStock - netPosition,
    50
  );
  return Math.max(10, Math.ceil(rawNeeded / 10) * 10);
}

const FALLBACK_DEPOTS = [
  "Regional Depot — Ghaziabad",
  "Regional Depot — Surat",
  "Regional Depot — Hyderabad",
  "Regional Depot — Howrah",
];

export function OrderReplenishmentDrawer({
  item,
  onClose,
  onOrderSubmitted,
}: {
  item: RiskItem | null;
  onClose: () => void;
  onOrderSubmitted: (item: RiskItem, quantity: number, source: string, poNumber?: string) => void;
}) {
  const { hasPermission } = useAuth();
  const canCreateOrder = hasPermission("procurement:create");

  const [quantity, setQuantity] = useState<string>("");
  const [hasEditedQty, setHasEditedQty] = useState(false);
  const [sourceOption, setSourceOption] = useState<string>("Primary Medical Supplier");
  const [primarySupplierLabel, setPrimarySupplierLabel] = useState<string>("Primary Medical Supplier");
  const [depotOptions, setDepotOptions] = useState<string[]>(FALLBACK_DEPOTS);
  const [leadTimeDays, setLeadTimeDays] = useState<number>(5);
  const [recReason, setRecReason] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!item) return;
    const defaultQty = calculateSuggestedOrderQty(item);
    setQuantity(String(defaultQty));
    setHasEditedQty(false);
    const defaultSup = `Primary Supplier (${item.supplier_lead_time_days || 5}d delivery)`;
    setPrimarySupplierLabel(defaultSup);
    setSourceOption(defaultSup);
    setLeadTimeDays(item.supplier_lead_time_days || 5);
    setRecReason(null);
    setSubmitError(null);

    let cancelled = false;

    apiGet<ProcurementRecResponse>(
      `/api/procurement/recommendations?facility_id=${encodeURIComponent(item.facility_id)}&medicine_id=${encodeURIComponent(item.medicine_id)}`
    )
      .then((res) => {
        if (cancelled) return;
        const match = res.data?.recommendations?.find(
          (r) => r.facility_id === item.facility_id && r.medicine_id === item.medicine_id
        );
        if (match) {
          const supLabel = `${match.supplier_name} (${match.supplier_lead_time_days}d lead time)`;
          setPrimarySupplierLabel(supLabel);
          setSourceOption((prev) => (prev === defaultSup ? supLabel : prev));
          setLeadTimeDays(match.supplier_lead_time_days);
          setRecReason(match.reason);
          setQuantity((prev) => (hasEditedQty ? prev : String(match.suggested_quantity)));
        }
      })
      .catch(() => {
        // Fallback to row-derived defaults
      });

    apiGet<FacilityItem[]>("/api/inventory/facilities")
      .then((res) => {
        if (cancelled || !Array.isArray(res.data)) return;
        const depots = res.data
          .filter((f) => f.facility_type === "Regional Depot" && f.id !== item.facility_id)
          .map((f) => `Regional Depot — ${f.city || f.name}`);
        if (depots.length > 0) {
          setDepotOptions(depots);
        }
      })
      .catch(() => {
        // Keep fallback depots
      });

    return () => {
      cancelled = true;
    };
  }, [item]);

  const sourceChoices = useMemo(() => {
    const set = new Set<string>([primarySupplierLabel, ...depotOptions]);
    return Array.from(set);
  }, [primarySupplierLabel, depotOptions]);

  const numericQty = Math.max(0, Number(quantity) || 0);
  const estimatedCost = item ? numericQty * (item.unit_cost_inr || 0) : 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item) return;
    if (numericQty < 10) {
      setSubmitError("Order quantity must be at least 10 units.");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await apiPost<OrderCreateResponse>("/api/procurement/orders", {
        facility_id: item.facility_id,
        medicine_id: item.medicine_id,
        quantity_ordered: Math.round(numericQty),
        notes: `Replenishment order via ${sourceOption} from Prevent Shortages`,
      });
      onOrderSubmitted(item, Math.round(numericQty), sourceOption, res.po_number || res.id);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to submit replenishment order.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={Boolean(item)}
      onClose={onClose}
      maxWidthClass="max-w-lg"
      title="Order Replenishment"
      subtitle={
        item ? (
          <span className="flex flex-wrap items-center gap-2">
            <span>{item.medicine_name}</span>
            <span>·</span>
            <SeverityBadge severity={item.severity} />
          </span>
        ) : undefined
      }
    >
      {item && (
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/70 p-4 text-xs">
            <div>
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                Medicine Name
              </span>
              <span className="mt-1 block text-sm font-semibold text-[var(--text-primary)]">
                {item.medicine_name}
              </span>
            </div>
            <div>
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                Facility
              </span>
              <span className="mt-1 block text-sm font-semibold text-[var(--text-primary)]">
                {formatFacilityLabel(item.facility_name, item.city)}
              </span>
            </div>
            <div>
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                Current Stock
              </span>
              <span className="mt-1 block text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                {formatQty(item.current_stock, item.unit)}
              </span>
            </div>
            <div>
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                Min Safe Threshold
              </span>
              <span className="mt-1 block text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                {formatQty(item.safety_stock, item.unit)}
              </span>
            </div>
          </div>

          {recReason && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--accent-soft)]/50 px-3.5 py-2.5 text-xs text-[var(--text-primary)]">
              {recReason}
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="replenish-qty-input"
              className="block text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]"
            >
              Suggested Order Quantity ({item.unit})
            </label>
            <input
              id="replenish-qty-input"
              type="number"
              min={10}
              max={100000}
              step={1}
              value={quantity}
              onChange={(e) => {
                setHasEditedQty(true);
                setQuantity(e.target.value);
              }}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3.5 py-2.5 text-sm font-medium tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
              required
            />
            <p className="text-[11px] text-[var(--text-secondary)]">
              Pre-calculated to cover {leadTimeDays}-day lead time + 14-day safety cycle above min safe stock.
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="replenish-source-select"
              className="block text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]"
            >
              Supplier / Source Warehouse
            </label>
            <div className="relative">
              <select
                id="replenish-source-select"
                value={sourceOption}
                onChange={(e) => setSourceOption(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
              >
                {sourceChoices.map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/50 px-4 py-3 text-xs">
            <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
              <Truck className="h-3.5 w-3.5" />
              Est. Delivery: ~{leadTimeDays} days
            </span>
            <span className="font-semibold tabular-nums text-[var(--text-primary)]">
              Est. Cost: {formatINR(estimatedCost, true)}
            </span>
          </div>

          {submitError && (
            <div
              role="alert"
              className="rounded-xl border border-[#D14343]/30 bg-[#FCEAEA] px-3.5 py-2.5 text-xs text-[#B42D2D] dark:bg-red-950/40 dark:text-red-300"
            >
              {submitError}
            </div>
          )}

          {!canCreateOrder && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Your current role has read-only procurement access. Switch to Network Admin or Supply Chain Manager to submit orders.
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border-subtle)] pt-4">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || !canCreateOrder}
            >
              <PackagePlus className="h-4 w-4" />
              {submitting ? "Submitting..." : "Submit Order"}
            </Button>
          </div>
        </form>
      )}
    </Drawer>
  );
}

export function ReplenishmentConfirmationToast({
  message,
  onDismiss,
}: {
  message: string | null;
  onDismiss: () => void;
}) {
  if (!message) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-[120] flex items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-[#16845B] px-4 py-3 text-sm font-medium text-white shadow-xl"
    >
      <CheckCircle2 className="h-4 w-4 shrink-0" />
      <span>{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="ml-2 rounded px-1.5 py-0.5 text-xs text-white/80 hover:bg-white/15 hover:text-white cursor-pointer"
      >
        ×
      </button>
    </div>
  );
}
