import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  PlusCircle,
  Search,
  Wrench,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useI18n } from "../i18n";
import { apiGet, apiPost, getCachedApiData, isApiCacheFresh } from "../lib/api";
import {
  cleanFacilityName,
  formatFacilityLabel,
  formatIndianDate,
  formatIndianDateTime,
  formatINR,
  formatQty,
  formatShelfLife,
} from "../lib/utils";
import type { DemoTourFocus, NavSection } from "../types/api";
import {
  DataQualityDrawer,
  type DataQualityIssue,
  type DqResolutionAction,
} from "../components/inventory/DataQualityDrawer";
import {
  Button,
  Card,
  Drawer,
  ErrorBanner,
  LoadingState,
  PaginationBar,
  SeverityBadge,
  StatusPill,
} from "../components/ui/Primitives";

const STOCK_STATUS_LABEL: Record<string, string> = {
  Critical: "Critically low",
  Low: "Running low",
  Watch: "Getting low",
  Healthy: "Well stocked",
};

interface BalanceItem {
  facility_id: string;
  facility_name: string;
  city: string;
  medicine_id: string;
  generic_name: string;
  unit: string;
  supplier_name?: string;
  usable_stock: number;
  in_transit_outbound?: number;
  in_transit_inbound?: number;
  shelf_stock?: number;
  usable_before_expiry_stock?: number;
  expiring_excess_stock?: number;
  days_remaining: number;
  stock_status: string;
  expiry_concern: string;
}

interface BatchItem {
  id: string;
  batch_number: string;
  facility_id: string;
  medicine_id: string;
  quantity_available: number;
  unit: string;
  expiry_date: string | null;
  days_to_expiry: number | null;
  is_quarantined?: number;
}

interface ExpiryBatch {
  batch_id: string;
  batch_number: string;
  facility_id: string;
  facility_name: string;
  medicine_id: string;
  medicine_name: string;
  unit: string;
  quantity_available: number;
  avg_daily_demand: number;
  expiry_date: string;
  days_to_expiry: number;
  expected_local_usage_before_expiry: number;
  at_risk_wastage_units: number;
  at_risk_value_inr: number;
  recommended_action: string;
  potential_recipients: {
    facility_id: string;
    facility_name: string;
    distance_km: number;
    feasible_rescue_qty: number;
  }[];
  fefo_explanation: string;
  safety_constraints: string[];
}

interface ExpirySummary {
  within_30_days_count: number;
  within_30_days_value_at_risk_inr: number;
  transferable_batches_count: number;
  batches: ExpiryBatch[];
}

interface MovementItem {
  id: string;
  facility_id: string;
  facility_name: string;
  medicine_id: string;
  medicine_name: string;
  unit?: string;
  batch_id?: string | null;
  batch_number?: string | null;
  movement_type?: string;
  quantity_delta: number;
  previous_qty?: number | null;
  new_qty?: number | null;
  reason?: string | null;
  created_at: string;
}

const MOVEMENT_TYPE_STYLE: Record<string, string> = {
  receipt: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  transfer_in: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  transfer_out: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
  consumption: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  adjustment: "bg-slate-500/10 text-[var(--text-secondary)] border-[var(--border-subtle)]",
  expiry_writeoff: "bg-rose-500/10 text-[#DC4545] border-rose-500/20",
  demo_spike: "bg-rose-500/10 text-[#DC4545] border-rose-500/20",
};

interface DataQualitySummary {
  score: number;
  open_count: number;
  issues: DataQualityIssue[];
}

export function InventoryPage({
  refreshKey,
  onNavigate,
  requestedTab,
  onTabChange,
  demoFocus,
  requestedMedicineFilter,
  onMedicineFilterHandled,
}: {
  refreshKey: number;
  onNavigate: (sec: NavSection) => void;
  requestedTab?: "stock" | "expiry" | "movements" | "quality";
  onTabChange?: (tab: "stock" | "expiry" | "movements" | "quality") => void;
  demoFocus?: DemoTourFocus | null;
  requestedMedicineFilter?: { medicineName: string; facilityName?: string } | null;
  onMedicineFilterHandled?: () => void;
}) {
  const { hasPermission, user } = useAuth();
  const { lang, t } = useI18n();
  const [tab, setTab] = useState<"stock" | "expiry" | "movements" | "quality">(requestedTab || "stock");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 8;

  useEffect(() => {
    if (requestedTab) {
      setTab(requestedTab);
    }
  }, [requestedTab]);

  useEffect(() => {
    if (!requestedMedicineFilter) return;
    setTab("stock");
    setStatusFilter("");
    setSearch(requestedMedicineFilter.medicineName);
    setPage(0);
    onMedicineFilterHandled?.();
  }, [requestedMedicineFilter]);

  const facFilter =
    user?.role === "pharmacist" && user.facility_id
      ? `&facility_id=${encodeURIComponent(user.facility_id)}`
      : "";
  const balancesBasePath = `/api/inventory/balances?limit=80${facFilter}`;
  const expiryPath = `/api/procurement/expiry-rescue?within_days=60`;
  const movementsPath = `/api/inventory/movements?limit=25${facFilter}`;
  const dqPath = `/api/inventory/data-quality`;

  const cachedBal = getCachedApiData<{ items: BalanceItem[] }>(balancesBasePath);
  const cachedExp = getCachedApiData<ExpirySummary>(expiryPath);
  const cachedMov = getCachedApiData<MovementItem[]>(movementsPath);
  const cachedDq = getCachedApiData<DataQualitySummary>(dqPath);

  const [balances, setBalances] = useState<BalanceItem[]>(() =>
    Array.isArray(cachedBal?.items) ? cachedBal.items : []
  );
  const [expiry, setExpiry] = useState<ExpirySummary | null>(() =>
    cachedExp && Array.isArray(cachedExp.batches) ? cachedExp : null
  );
  const [movements, setMovements] = useState<MovementItem[]>(() =>
    Array.isArray(cachedMov) ? cachedMov : []
  );
  const [dq, setDq] = useState<DataQualitySummary | null>(() =>
    cachedDq && Array.isArray(cachedDq.issues) ? cachedDq : null
  );

  const [selectedBalance, setSelectedBalance] = useState<BalanceItem | null>(null);
  const [selectedDqIssue, setSelectedDqIssue] = useState<DataQualityIssue | null>(null);
  const [drawerBatches, setDrawerBatches] = useState<BatchItem[]>([]);
  const [drawerBatchesLoading, setDrawerBatchesLoading] = useState(false);
  const [selectedExpiry, setSelectedExpiry] = useState<ExpiryBatch | null>(null);
  const [stagingRescue, setStagingRescue] = useState(false);
  const [showAdjustForm, setShowAdjustForm] = useState(false);
  const [adjDelta, setAdjDelta] = useState("20");
  const [adjType, setAdjType] = useState<"receipt" | "adjustment" | "consumption">("receipt");
  const [adjReason, setAdjReason] = useState("Vendor Receipt – Central Medical Store");

  const [hasLoaded, setHasLoaded] = useState(() =>
    Boolean(Array.isArray(cachedBal?.items) && cachedExp && Array.isArray(cachedExp.batches))
  );
  const [loading, setLoading] = useState(() =>
    !(Array.isArray(cachedBal?.items) && cachedExp && Array.isArray(cachedExp.batches))
  );
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = () => {
    if (!hasLoaded) setLoading(true);
    setError(null);
    const q = search ? `&search=${encodeURIComponent(search)}` : "";
    const targetExtra =
      demoFocus && (demoFocus.step === 1 || demoFocus.step === 2)
        ? apiGet<{ items: BalanceItem[] }>(
            `/api/inventory/balances?facility_id=${encodeURIComponent(demoFocus.targetFacilityId)}&medicine_id=${encodeURIComponent(demoFocus.targetMedicineId)}`
          ).catch(() => null)
        : Promise.resolve(null);
    Promise.all([
      apiGet<{ items: BalanceItem[] }>(`/api/inventory/balances?limit=80${q}${facFilter}`),
      apiGet<ExpirySummary>(expiryPath),
      apiGet<MovementItem[]>(movementsPath),
      apiGet<DataQualitySummary>(dqPath),
      targetExtra,
    ])
      .then(([b, ex, mv, dqRes, extraBal]) => {
        const baseItems = Array.isArray(b.data?.items) ? b.data.items : [];
        const extraItems = Array.isArray(extraBal?.data?.items) ? extraBal.data.items : [];
        const merged = [...baseItems];
        for (const ei of extraItems) {
          if (!merged.some((x) => x.facility_id === ei.facility_id && x.medicine_id === ei.medicine_id)) {
            merged.push(ei);
          }
        }
        setBalances(merged);
        setExpiry(ex.data);
        setMovements(Array.isArray(mv.data) ? mv.data : []);
        setDq(dqRes.data);
        setHasLoaded(true);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load inventory."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (
      refreshKey === 0 &&
      !search &&
      !demoFocus &&
      hasLoaded &&
      isApiCacheFresh(balancesBasePath) &&
      isApiCacheFresh(expiryPath)
    ) {
      return;
    }
    loadData();
  }, [refreshKey, demoFocus?.step]);

  const submitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBalance) return;
    setFeedback(null);
    try {
      await apiPost("/api/inventory/adjust", {
        facility_id: selectedBalance.facility_id,
        medicine_id: selectedBalance.medicine_id,
        delta: Number(adjDelta),
        movement_type: adjType,
        reason: adjReason,
      });
      setFeedback(`Updated stock for ${selectedBalance.generic_name}.`);
      setShowAdjustForm(false);
      setSelectedBalance(null);
      loadData();
      window.dispatchEvent(new CustomEvent("medisync-data-mutated"));
    } catch (err) {
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Failed to update stock.");
    }
  };

  const handleResolveDq = async (
    issueId: string,
    resolutionAction: DqResolutionAction,
    note: string
  ) => {
    try {
      const updated = await apiPost<DataQualitySummary>(`/api/inventory/data-quality/${issueId}/resolve`, {
        resolution_action: resolutionAction,
        note,
      });
      setDq(updated);
      setSelectedDqIssue(null);
      setFeedback(`Record verified. Completeness score: ${updated.score}/100.`);
      window.dispatchEvent(new CustomEvent("medisync-data-mutated"));
    } catch (err) {
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Could not verify record.");
      throw err;
    }
  };

  useEffect(() => {
    if (!selectedBalance) {
      setDrawerBatches([]);
      setDrawerBatchesLoading(false);
      return;
    }
    setDrawerBatches([]);
    setDrawerBatchesLoading(true);
    let cancelled = false;
    apiGet<{ items: BatchItem[] }>(
      `/api/inventory/batches?facility_id=${encodeURIComponent(selectedBalance.facility_id)}&medicine_id=${encodeURIComponent(selectedBalance.medicine_id)}&limit=50`
    )
      .then((res) => {
        if (!cancelled && Array.isArray(res.data?.items)) {
          setDrawerBatches(res.data.items);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setDrawerBatchesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedBalance]);

  const handleStageExpiryTransfer = async (b: ExpiryBatch) => {
    if (!b.potential_recipients.length) {
      onNavigate("transfers");
      return;
    }
    setStagingRescue(true);
    setFeedback(null);
    try {
      const targetFac = b.potential_recipients[0].facility_id;
      await apiPost("/api/redistribution/generate", {
        horizon_days: 10,
        medicine_id: b.medicine_id,
        facility_id: targetFac,
      });
      setSelectedExpiry(null);
      setFeedback(`Staged FEFO rescue transfer for ${b.medicine_name} (${b.batch_number}).`);
      onNavigate("transfers");
    } catch (err) {
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Could not stage transfer.");
    } finally {
      setStagingRescue(false);
    }
  };

  const filteredBalances = useMemo(() => {
    const q = search.trim().toLowerCase();
    return balances
      .filter((b) => {
        if (statusFilter && b.stock_status.toLowerCase() !== statusFilter) return false;
        if (!q) return true;
        return (
          b.generic_name.toLowerCase().includes(q) ||
          b.facility_name.toLowerCase().includes(q) ||
          b.city.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.days_remaining - b.days_remaining);
  }, [balances, statusFilter, search]);

  useEffect(() => {
    if (!demoFocus) return;
    if (demoFocus.step === 1 || demoFocus.step === 2) {
      if (tab !== "stock") setTab("stock");
      if (search) setSearch("");
      if (statusFilter) setStatusFilter("");
      const idx = filteredBalances.findIndex(
        (b) => b.facility_id === demoFocus.targetFacilityId && b.medicine_id === demoFocus.targetMedicineId
      );
      if (idx >= 0) {
        setPage(Math.floor(idx / PAGE_SIZE));
      }
    }
  }, [demoFocus?.step, demoFocus?.targetFacilityId, demoFocus?.targetMedicineId, filteredBalances.length]);

  const filteredExpiry = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (expiry?.batches || [])
      .filter((b) => {
        if (!q) return true;
        return (
          b.medicine_name.toLowerCase().includes(q) ||
          b.facility_name.toLowerCase().includes(q) ||
          b.batch_number.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.days_to_expiry - b.days_to_expiry);
  }, [expiry, search]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            {tab === "expiry" ? t.inventory.expiryTitle : t.inventory.title}
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {tab === "expiry" ? t.inventory.expirySubtitle : t.inventory.subtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
            <button
              onClick={() => {
                setTab("stock");
                onTabChange?.("stock");
                setPage(0);
              }}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${tab === "stock" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"
                }`}
            >
              {t.inventory.tabStock}
            </button>
            <button
              onClick={() => {
                setTab("expiry");
                onTabChange?.("expiry");
                setPage(0);
              }}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${tab === "expiry" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"
                }`}
            >
              {t.inventory.tabExpiry}
            </button>
          </div>

          <div className="flex items-center gap-3 text-xs font-medium text-[var(--text-secondary)]">
            <button
              onClick={() => {
                setTab("movements");
                onTabChange?.("movements");
              }}
              className={`hover:text-[var(--text-primary)] cursor-pointer ${tab === "movements" ? "text-[var(--accent-text)] underline" : ""}`}
            >
              {t.inventory.tabHistory}
            </button>
            <button
              onClick={() => {
                setTab("quality");
                onTabChange?.("quality");
              }}
              className={`hover:text-[var(--text-primary)] cursor-pointer ${tab === "quality" ? "text-[var(--accent-text)] underline" : ""}`}
            >
              {t.inventory.tabChecks} ({dq?.open_count ?? 0})
            </button>
          </div>
        </div>
      </div>

      {(tab === "stock" || tab === "expiry") && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-[var(--text-secondary)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              onKeyDown={(e) => e.key === "Enter" && loadData()}
              placeholder={t.common.search}
              className="w-64 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pl-9 pr-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
            />
          </div>
          {tab === "stock" && (
            <select
              aria-label="Filter stock status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(0);
              }}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
            >
              <option value="">{t.inventory.allStatuses}</option>
              <option value="critical">{t.badges.urgent}</option>
              <option value="low">{t.badges.low}</option>
              <option value="watch">{t.badges.watch}</option>
              <option value="healthy">{t.badges.healthy}</option>
            </select>
          )}
        </div>
      )}

      {feedback && (
        <div className="rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-soft)] px-4 py-2.5 text-sm text-[var(--text-primary)]">
          {feedback}
        </div>
      )}

      {loading && !hasLoaded && <LoadingState />}
      {error && !hasLoaded && <ErrorBanner message={error} onRetry={loadData} />}

      {/* Stock List */}
      {(hasLoaded || !loading) && tab === "stock" && (
        <Card className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)] text-xs font-medium text-[var(--text-secondary)]">
                <tr>
                  <th scope="col" className="py-3.5 px-5">{t.inventory.colMedicineFacility}</th>
                  <th scope="col" className="py-3.5 px-5">{t.inventory.colAvailable}</th>
                  <th scope="col" className="py-3.5 px-5">{t.inventory.colSupplyLeft}</th>
                  <th scope="col" className="py-3.5 px-5">{t.inventory.colStatus}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredBalances.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((b) => {
                  const sevMap: Record<string, string> = {
                    Critical: "critical",
                    Low: "high",
                    Watch: "moderate",
                    Healthy: "low",
                  };
                  const openRow = () => {
                    setSelectedBalance(b);
                    setShowAdjustForm(false);
                    setAdjType("receipt");
                    setAdjReason(
                      b.supplier_name
                        ? `Vendor Receipt – ${b.supplier_name.replace(" (Synthetic)", "")}`
                        : "Vendor Receipt – Central Medical Store"
                    );
                  };
                  const isDemoSpotlight = Boolean(
                    demoFocus &&
                      (demoFocus.step === 1 || demoFocus.step === 2) &&
                      b.facility_id === demoFocus.targetFacilityId &&
                      b.medicine_id === demoFocus.targetMedicineId
                  );
                  return (
                    <tr
                      key={`${b.facility_id}-${b.medicine_id}`}
                      data-tour-target={isDemoSpotlight ? "demo-target-stock-row" : undefined}
                      tabIndex={0}
                      onClick={openRow}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openRow();
                        }
                      }}
                      className={`cursor-pointer hover:bg-[var(--bg-page)]/60 focus-visible:bg-[var(--accent-soft)] outline-none transition-all ${
                        isDemoSpotlight
                          ? "ring-2 ring-inset ring-emerald-500 bg-emerald-50/75 shadow-lg dark:bg-emerald-950/35"
                          : ""
                      }`}
                    >
                      <td className="py-4 px-5">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {b.generic_name}
                        </span>
                        <span className="block text-xs text-[var(--text-secondary)]">
                          {formatFacilityLabel(b.facility_name, b.city)}
                        </span>
                      </td>
                      <td className="py-4 px-5 font-medium tabular-nums">
                        <span>{formatQty(b.usable_stock, b.unit)}</span>
                        {(b.in_transit_outbound ?? 0) > 0 && (
                          <span className="block text-[11px] font-medium text-[#0369A1] dark:text-sky-300">
                            {formatQty(b.in_transit_outbound ?? 0, b.unit)} in transit (outbound)
                          </span>
                        )}
                        {(b.in_transit_inbound ?? 0) > 0 && (
                          <span className="block text-[11px] font-medium text-[#16845B] dark:text-emerald-400">
                            +{formatQty(b.in_transit_inbound ?? 0, b.unit)} incoming
                          </span>
                        )}
                        {b.expiring_excess_stock !== undefined && b.expiring_excess_stock > 0 && (
                          <span className="block text-[11px] font-normal text-[#9A6012] dark:text-amber-400">
                            {formatQty(b.usable_before_expiry_stock ?? b.usable_stock, b.unit)} usable locally ·{" "}
                            {formatQty(b.expiring_excess_stock, b.unit)} expiring excess
                          </span>
                        )}
                      </td>
                      <td className="py-4 px-5 text-[var(--text-secondary)]">
                        {STOCK_STATUS_LABEL[b.stock_status] || "Well stocked"}
                      </td>
                      <td className="py-4 px-5">
                        <SeverityBadge severity={sevMap[b.stock_status] || "low"} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={page}
            pageSize={PAGE_SIZE}
            total={filteredBalances.length}
            onPageChange={setPage}
          />
        </Card>
      )}

      {/* Expiry & Waste Prevention */}
      {(hasLoaded || !loading) && tab === "expiry" && expiry && (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Card className="p-5">
              <p className="text-xs font-medium text-[var(--text-secondary)]">{t.inventory.expiringWithin30}</p>
              <p className="mt-2 text-3xl font-semibold text-[#C88A2E] dark:text-[#D98C36] tabular-nums">
                {expiry.within_30_days_count}
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs font-medium text-[var(--text-secondary)]">{t.inventory.valueAtRisk}</p>
              <p className="mt-2 text-3xl font-semibold text-[#B84A4A] dark:text-[#D66565] tabular-nums">
                {formatINR(expiry.within_30_days_value_at_risk_inr, true)}
              </p>
            </Card>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-white/95 shadow-[0_8px_24px_-12px_rgba(16,52,42,0.08)] dark:border-zinc-800/80 dark:bg-zinc-900/95 px-5 py-3.5 text-sm">
            <span className="font-medium text-[var(--text-primary)]">
              {expiry.transferable_batches_count}{" "}
              {expiry.transferable_batches_count === 1
                ? t.inventory.transferableBannerSingle
                : t.inventory.transferableBannerPlural}
            </span>
            <Button size="sm" variant="outline" onClick={() => onNavigate("transfers")}>
              {t.inventory.goToTransfers} <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>

          <Card className="p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)] text-xs font-medium text-[var(--text-secondary)]">
                  <tr>
                    <th className="py-3 px-4">{t.inventory.colMedicine}</th>
                    <th className="py-3 px-4">{t.inventory.colFacility}</th>
                    <th className="py-3 px-4">{t.inventory.colBatchNumber}</th>
                    <th className="py-3 px-4">{t.inventory.colExpiryDate}</th>
                    <th className="py-3 px-4">{t.inventory.colDaysRemaining}</th>
                    <th className="py-3 px-4">{t.inventory.colQtyAtRisk}</th>
                    <th className="py-3 px-4">{t.inventory.colEstValue}</th>
                    <th className="py-3 px-4">{t.inventory.colRecommendedAction}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {filteredExpiry.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((b) => (
                    <tr
                      key={b.batch_id}
                      onClick={() => setSelectedExpiry(b)}
                      className="cursor-pointer hover:bg-[var(--bg-page)]/60"
                    >
                      <td className="py-3.5 px-4 font-semibold text-[var(--text-primary)]">
                        {b.medicine_name}
                      </td>
                      <td className="py-3.5 px-4 text-[var(--text-secondary)]">{cleanFacilityName(b.facility_name)}</td>
                      <td className="py-3.5 px-4 font-mono text-xs">{b.batch_number}</td>
                      <td className="py-3.5 px-4 whitespace-nowrap tabular-nums">
                        {formatIndianDate(b.expiry_date)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className={b.days_to_expiry <= 15 ? "font-medium text-[#DC4545]" : "text-[var(--text-secondary)]"}>
                          {formatShelfLife(b.days_to_expiry, lang)}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 tabular-nums">{formatQty(b.at_risk_wastage_units, b.unit)}</td>
                      <td className="py-3.5 px-4 font-medium tabular-nums">
                        {formatINR(b.at_risk_value_inr, true)}
                      </td>
                      <td className="py-3.5 px-4 font-medium text-[var(--accent-primary)]">{b.recommended_action}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={page}
              pageSize={PAGE_SIZE}
              total={filteredExpiry.length}
              hint={t.inventory.selectBatchHint}
              onPageChange={setPage}
            />
          </Card>
        </div>
      )}

      {/* History */}
      {(hasLoaded || !loading) && tab === "movements" && (
        <Card className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)] text-xs font-medium text-[var(--text-secondary)]">
                <tr>
                  <th className="py-3 px-5">{t.inventory.colDate}</th>
                  <th className="py-3 px-5">{t.inventory.colMedicine}</th>
                  <th className="py-3 px-5">{t.inventory.colFacility}</th>
                  <th className="py-3 px-5">{t.inventory.colActivity}</th>
                  <th className="py-3 px-5 text-right">{t.inventory.colChange}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {movements.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 px-5 text-center text-sm text-[var(--text-secondary)]">
                      {t.inventory.noMovements}
                    </td>
                  </tr>
                ) : (
                  movements.slice(0, 12).map((mv) => {
                    const unit = mv.unit || t.inventory.unitsFallback;
                    const delta = Number(mv.quantity_delta ?? 0);
                    const isPositive = delta > 0;
                    const isNegative = delta < 0;
                    const signedQty = `${isPositive ? "+" : isNegative ? "-" : ""}${formatQty(Math.abs(delta), unit)}`;
                    const movementKey = (mv.movement_type || "adjustment") as keyof typeof t.inventory.movementTypes;
                    const typeLabel =
                      t.inventory.movementTypes[movementKey] ??
                      String(mv.movement_type ?? "adjustment").replace(/_/g, " ");
                    const badgeClass =
                      MOVEMENT_TYPE_STYLE[mv.movement_type ?? ""] ?? MOVEMENT_TYPE_STYLE.adjustment;
                    const hasBalanceTransition =
                      typeof mv.previous_qty === "number" && typeof mv.new_qty === "number";

                    const isDemoHistorySpotlight = Boolean(
                      demoFocus &&
                        demoFocus.step === 6 &&
                        mv.medicine_id === demoFocus.targetMedicineId &&
                        mv.facility_id === demoFocus.targetFacilityId &&
                        mv.movement_type === "transfer_in"
                    );

                    return (
                      <tr
                        key={mv.id}
                        data-tour-target={isDemoHistorySpotlight ? "demo-target-history-row" : undefined}
                        className={`hover:bg-[var(--bg-page)]/40 transition-all ${
                          isDemoHistorySpotlight
                            ? "ring-2 ring-inset ring-emerald-500 bg-emerald-50/75 shadow-lg dark:bg-emerald-950/35"
                            : ""
                        }`}
                      >
                        <td className="py-3.5 px-5 text-xs text-[var(--text-secondary)] whitespace-nowrap">
                          {formatIndianDateTime(mv.created_at)}
                        </td>
                        <td className="py-3.5 px-5">
                          <div className="font-medium text-[var(--text-primary)]">{mv.medicine_name}</div>
                          {mv.batch_number && (
                            <div className="mt-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                              {t.inventory.batchPrefix} {mv.batch_number}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-5 text-[var(--text-secondary)]">
                          {cleanFacilityName(mv.facility_name)}
                        </td>
                        <td className="py-3.5 px-5">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeClass}`}
                          >
                            {typeLabel}
                          </span>
                          {mv.reason && (
                            <div className="mt-1 text-xs text-[var(--text-secondary)] max-w-xs">
                              {mv.reason}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div
                            className={`font-semibold tabular-nums ${
                              isPositive
                                ? "text-[#2E7D5B]"
                                : isNegative
                                  ? "text-[#DC4545]"
                                  : "text-[var(--text-primary)]"
                            }`}
                          >
                            {signedQty}
                          </div>
                          {hasBalanceTransition && (
                            <div className="mt-0.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
                              {formatQty(mv.previous_qty as number, unit)} → {formatQty(mv.new_qty as number, unit)}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Record Checks */}
      {(hasLoaded || !loading) && tab === "quality" && dq && (
        <div className="space-y-3">
          {dq.issues.map((issue) => (
            <Card
              key={issue.id}
              tabIndex={0}
              onClick={() => setSelectedDqIssue(issue)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSelectedDqIssue(issue);
                }
              }}
              className="flex flex-wrap items-center justify-between gap-3 cursor-pointer hover:border-[var(--accent-primary)]/40 focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] outline-none transition-colors"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <SeverityBadge severity={issue.severity} />
                  {issue.status === "open" ? (
                    <button
                      type="button"
                      aria-label={`Open resolution drawer for ${issue.issue_type}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedDqIssue(issue);
                      }}
                      className="inline-flex cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] hover:opacity-85"
                    >
                      <StatusPill status={issue.status} />
                    </button>
                  ) : (
                    <StatusPill status={issue.status} />
                  )}
                </div>
                <p className="text-sm font-medium text-[var(--text-primary)]">{issue.description}</p>
                <p className="text-xs text-[var(--text-secondary)]">
                  <Wrench className="mr-1 inline h-3 w-3 text-[var(--accent-primary)]" />
                  {issue.suggested_fix}
                </p>
              </div>
              {issue.status === "open" && hasPermission("data_quality:resolve") && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedDqIssue(issue);
                  }}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> {t.common.fix}
                </Button>
              )}
            </Card>
          ))}
        </div>
      )}

      {/* Stock Item Drawer */}
      <Drawer
        open={Boolean(selectedBalance)}
        onClose={() => setSelectedBalance(null)}
        title={selectedBalance?.generic_name}
        subtitle={selectedBalance ? formatFacilityLabel(selectedBalance.facility_name, selectedBalance.city) : undefined}
      >
        {selectedBalance && (
          <>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl bg-[var(--bg-page)] p-3.5">
                <span className="text-xs text-[var(--text-secondary)]">{t.inventory.available}</span>
                <p className="mt-1 font-semibold tabular-nums">{formatQty(selectedBalance.usable_stock, selectedBalance.unit)}</p>
              </div>
              <div className="rounded-xl bg-[var(--bg-page)] p-3.5">
                <span className="text-xs text-[var(--text-secondary)]">{t.inventory.colStatus}</span>
                <p className="mt-1 font-semibold">
                  {STOCK_STATUS_LABEL[selectedBalance.stock_status] || "Well stocked"}
                </p>
              </div>
            </div>

            {selectedBalance.shelf_stock !== undefined && (
              <div className="grid grid-cols-3 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/70 p-3 text-xs">
                <div>
                  <span className="text-[11px] text-[var(--text-secondary)]">Shelf stock</span>
                  <p className="mt-0.5 font-semibold tabular-nums">
                    {formatQty(selectedBalance.shelf_stock, selectedBalance.unit)}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-[var(--text-secondary)]">Usable before expiry</span>
                  <p className="mt-0.5 font-semibold text-[#16845B] dark:text-emerald-400 tabular-nums">
                    {formatQty(selectedBalance.usable_before_expiry_stock ?? selectedBalance.usable_stock, selectedBalance.unit)}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-[var(--text-secondary)]">Expiring excess</span>
                  <p className="mt-0.5 font-semibold text-[#9A6012] dark:text-amber-400 tabular-nums">
                    {formatQty(selectedBalance.expiring_excess_stock ?? 0, selectedBalance.unit)}
                  </p>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">{t.inventory.batches}</h4>
              {drawerBatchesLoading && drawerBatches.length === 0 && (
                <p className="text-xs text-[var(--text-secondary)] py-2">Loading batch details...</p>
              )}
              {!drawerBatchesLoading && drawerBatches.length === 0 && (
                <p className="rounded-xl border border-dashed border-[var(--border-subtle)] p-3 text-xs text-[var(--text-secondary)]">
                  No active batches recorded for this medicine at this facility.
                </p>
              )}
              {drawerBatches.map((bt) => {
                const isExpired = bt.days_to_expiry !== null && bt.days_to_expiry < 0;
                const isQuarantined = Boolean(bt.is_quarantined);
                return (
                  <div key={bt.id} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] p-3 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="font-semibold">{bt.batch_number || t.inventory.unlabeled}</p>
                        {(isExpired || isQuarantined) && (
                          <span className="rounded-full bg-[#FCEAEA] px-2 py-0.5 text-[10px] font-medium text-[#B42D2D] dark:bg-red-950/60 dark:text-red-400">
                            {isQuarantined ? "Quarantined" : "Expired shelf"}
                          </span>
                        )}
                      </div>
                      <p className="text-[var(--text-secondary)]">
                        {bt.expiry_date ? formatIndianDate(bt.expiry_date) : t.inventory.noExpiry} · {formatShelfLife(bt.days_to_expiry, lang)}
                      </p>
                    </div>
                    <span className="shrink-0 font-semibold tabular-nums">{formatQty(bt.quantity_available, bt.unit)}</span>
                  </div>
                );
              })}
            </div>

            {hasPermission("inventory:write") &&
              (user?.role !== "pharmacist" || !user.facility_id || user.facility_id === selectedBalance.facility_id) && (
                <div className="border-t border-[var(--border-subtle)] pt-4">
                  {!showAdjustForm ? (
                    <Button size="sm" variant="secondary" className="w-full" onClick={() => setShowAdjustForm(true)}>
                      <PlusCircle className="h-3.5 w-3.5" /> {t.inventory.updateStockCount}
                    </Button>
                  ) : (
                    <form onSubmit={submitAdjustment} className="space-y-3 text-xs">
                      <select
                        aria-label="Stock movement type"
                        value={adjType}
                        onChange={(e) => {
                          const nextType = e.target.value as typeof adjType;
                          setAdjType(nextType);
                          if (nextType === "receipt") {
                            setAdjReason(
                              selectedBalance.supplier_name
                                ? `Vendor Receipt – ${selectedBalance.supplier_name.replace(" (Synthetic)", "")}`
                                : "Vendor Receipt – Central Medical Store"
                            );
                          } else if (nextType === "consumption") {
                            setAdjReason("Patient Dispensing – Ward Supply");
                          } else {
                            setAdjReason("Physical Stock Count Adjustment");
                          }
                        }}
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2.5 text-[var(--text-primary)]"
                      >
                        <option value="receipt">{t.inventory.addStock}</option>
                        <option value="adjustment">{t.inventory.adjustment}</option>
                        <option value="consumption">{t.inventory.dispensed}</option>
                      </select>
                      <input type="number" aria-label="Stock quantity change" required value={adjDelta} onChange={(e) => setAdjDelta(e.target.value)} className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2.5 text-[var(--text-primary)]" />
                      <input type="text" aria-label="Adjustment reason" required minLength={4} value={adjReason} onChange={(e) => setAdjReason(e.target.value)} className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2.5 text-[var(--text-primary)]" />
                      <div className="flex gap-2">
                        <Button size="sm" variant="secondary" type="submit">{t.common.save}</Button>
                        <Button size="sm" variant="outline" type="button" onClick={() => setShowAdjustForm(false)}>{t.common.cancel}</Button>
                      </div>
                    </form>
                  )}
                </div>
              )}
          </>
        )}
      </Drawer>

      {/* Expiry Rescue Drawer */}
      <Drawer
        open={Boolean(selectedExpiry)}
        onClose={() => setSelectedExpiry(null)}
        title={t.inventory.batchRescueDetails}
        subtitle={selectedExpiry ? `${selectedExpiry.medicine_name} · ${t.transfers.batchLabel} ${selectedExpiry.batch_number}` : undefined}
      >
        {selectedExpiry && (
          <>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl bg-[var(--bg-page)] p-3">
                <span className="text-[var(--text-secondary)]">{t.inventory.currentStock}</span>
                <p className="mt-1 text-sm font-semibold tabular-nums">{formatQty(selectedExpiry.quantity_available, selectedExpiry.unit)}</p>
              </div>
              <div className="rounded-xl bg-[var(--bg-page)] p-3">
                <span className="text-[var(--text-secondary)]">{t.inventory.dailyUsage}</span>
                <p className="mt-1 text-sm font-semibold tabular-nums">~{Math.round(selectedExpiry.avg_daily_demand)}{t.inventory.perDay}</p>
              </div>
              <div className="rounded-xl bg-[var(--bg-page)] p-3">
                <span className="text-[var(--text-secondary)]">{t.inventory.expectedUsedBeforeExpiry}</span>
                <p className="mt-1 text-sm font-semibold tabular-nums">{formatQty(selectedExpiry.expected_local_usage_before_expiry, selectedExpiry.unit)}</p>
              </div>
              <div className="rounded-xl bg-[var(--bg-page)] p-3">
                <span className="text-[var(--text-secondary)]">{t.inventory.expectedUnusedStock}</span>
                <p className="mt-1 text-sm font-semibold text-[#DC4545] tabular-nums">{formatQty(selectedExpiry.at_risk_wastage_units, selectedExpiry.unit)}</p>
              </div>
            </div>

            <div className="rounded-xl border border-[#DC4545]/25 bg-red-500/10 p-3.5 text-xs dark:border-red-500/30 dark:bg-red-950/50">
              {t.inventory.estLossIfUnused} <strong className="text-[#DC4545] dark:text-red-400">{formatINR(selectedExpiry.at_risk_value_inr, true)}</strong>
            </div>

            <div className="text-xs space-y-1.5">
              <p className="font-semibold text-[var(--text-primary)]">{t.inventory.whyPrioritized}</p>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{selectedExpiry.fefo_explanation}</p>
            </div>

            <div className="text-xs space-y-2">
              <p className="font-semibold text-[var(--text-primary)]">{t.inventory.potentialRecipients}</p>
              {selectedExpiry.potential_recipients.length === 0 ? (
                <p className="text-[var(--text-secondary)]">{t.inventory.noNearbyRecipient}</p>
              ) : (
                selectedExpiry.potential_recipients.map((rec) => (
                  <div key={rec.facility_id} className="flex justify-between rounded-xl bg-[var(--bg-page)] p-3">
                    <span>
                      <strong>{cleanFacilityName(rec.facility_name)}</strong>
                      <span className="block text-[11px] text-[var(--text-secondary)]">{rec.distance_km} {t.inventory.kmAway}</span>
                    </span>
                    <span className="font-semibold text-[#16845B] tabular-nums">
                      {formatQty(rec.feasible_rescue_qty, selectedExpiry.unit)}
                    </span>
                  </div>
                ))
              )}
            </div>

            <div className="flex flex-col gap-2">
              {selectedExpiry.potential_recipients.length > 0 && hasPermission("redistribution:create") && (
                <Button size="sm" variant="primary" disabled={stagingRescue} className="w-full" onClick={() => handleStageExpiryTransfer(selectedExpiry)}>
                  {stagingRescue ? "Staging..." : "Stage FEFO Rescue Transfer"} <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
              <Button size="sm" variant="outline" className="w-full" onClick={() => onNavigate("transfers")}>
                {t.inventory.openTransfersWorkflow} <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </>
        )}
      </Drawer>

      <DataQualityDrawer
        issue={selectedDqIssue}
        onClose={() => setSelectedDqIssue(null)}
        onResolve={handleResolveDq}
      />
    </div>
  );
}
