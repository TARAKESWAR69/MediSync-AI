import React, { useEffect, useMemo, useState } from "react";
import { ArrowRight, Bot, FlaskConical, Play, Search, ShieldAlert } from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useAuth } from "../context/AuthContext";
import { useI18n } from "../i18n";
import { apiGet, apiPost, getCachedApiData, isApiCacheFresh } from "../lib/api";
import { formatFacilityLabel, formatIndianDate, formatINR, formatQty } from "../lib/utils";
import type { ActionComparisonResponse, DemoTourFocus, NavSection, RiskItem } from "../types/api";
import { ExplainableDecisionCard } from "../components/cards/ExplainableDecisionCard";
import { MediFlowCopilot } from "../components/copilot/MediFlowCopilot";
import {
  MonitorAnalyticsDrawer,
  type WatchAlertSetting,
} from "../components/shortages/MonitorAnalyticsDrawer";
import {
  OrderReplenishmentDrawer,
  ReplenishmentConfirmationToast,
} from "../components/shortages/OrderReplenishmentDrawer";
import {
  Button,
  Card,
  ConfidenceBadge,
  Drawer,
  ErrorBanner,
  PaginationBar,
  SectionLoadingSkeleton,
  SeverityBadge,
} from "../components/ui/Primitives";

type CrisisPresetId = "dengue_spike" | "supplier_delay" | "road_closure";

interface CrisisPresetConfig {
  id: CrisisPresetId;
  label: string;
  scenarioType: CrisisPresetId;
  multiplier: string;
  durationDays: string;
  defaultRegion?: string;
}

interface ScenarioConfig {
  scenarioType: string;
  region: string;
  multiplier: string;
  durationDays: string;
  activePresetId: CrisisPresetId | null;
}

const CRISIS_PRESETS: readonly CrisisPresetConfig[] = [
  {
    id: "dengue_spike",
    label: "Dengue Spike",
    scenarioType: "dengue_spike",
    multiplier: "2.6",
    durationDays: "2",
    defaultRegion: "South",
  },
  {
    id: "supplier_delay",
    label: "Supplier Delay",
    scenarioType: "supplier_delay",
    multiplier: "1.0",
    durationDays: "6",
  },
  {
    id: "road_closure",
    label: "Road Closure",
    scenarioType: "road_closure",
    multiplier: "1.0",
    durationDays: "4",
    defaultRegion: "South",
  },
];

const OUTBREAK_SCENARIO_TYPES = new Set(["dengue_spike", "demand_surge", "patient_surge"]);

function formatPresetPillLabel(preset: CrisisPresetConfig): string {
  const multNum = Number(preset.multiplier);
  if (multNum > 1) {
    return `${preset.label} (${preset.multiplier}x)`;
  }
  return `${preset.label} (+${preset.durationDays}d)`;
}

interface RadarResponse {
  horizon_days: number;
  total: number;
  items: RiskItem[];
}

interface SimulationResult {
  summary: {
    scenario_type?: string;
    newly_escalated_to_high_critical: number;
    additional_projected_shortage_units?: number;
    baseline_counts?: Record<string, number>;
    simulated_counts?: Record<string, number>;
  };
  changed_items: {
    facility_name: string;
    medicine_name: string;
    baseline_severity: string;
    simulated_severity: string;
    baseline_days_remaining?: number;
    simulated_days_remaining?: number;
  }[];
  live_recommendations?: {
    baseline_transfers_count: number;
    simulated_transfers_count: number;
    simulated_transfers: {
      id: string;
      medicine_name: string;
      unit: string;
      donor_facility_name: string;
      recipient_facility_name: string;
      proposed_quantity: number;
      estimated_transport_hours: number;
    }[];
    recommendation_changes: {
      change_type: string;
      medicine_name: string;
      recipient: string;
      detail: string;
    }[];
    simulated_urgent_actions: {
      facility_name: string;
      medicine_name: string;
      severity: string;
      days_remaining: number;
      suggested_action: string;
    }[];
  };
}

export function ShortagesPage({
  horizonDays,
  onChangeHorizon,
  refreshKey,
  onNavigate,
  requestedTab,
  onTabChange,
  demoFocus,
  requestedMedicine,
  onMedicineTargetHandled,
}: {
  horizonDays: number;
  onChangeHorizon: (d: number) => void;
  refreshKey: number;
  onNavigate: (sec: NavSection) => void;
  requestedTab?: "predictions" | "copilot" | "simulation";
  onTabChange?: (tab: "predictions" | "copilot" | "simulation") => void;
  demoFocus?: DemoTourFocus | null;
  requestedMedicine?: { medicineId: string; facilityId?: string } | null;
  onMedicineTargetHandled?: () => void;
}) {
  const { hasPermission, user } = useAuth();
  const { t } = useI18n();
  const [tab, setTab] = useState<"predictions" | "copilot" | "simulation">(requestedTab || "predictions");
  const [visitedSubTabs, setVisitedSubTabs] = useState<Set<"predictions" | "copilot" | "simulation">>(
    () => new Set(["predictions", ...(requestedTab ? [requestedTab] : [])])
  );

  useEffect(() => {
    if (!requestedTab) return;
    setTab(requestedTab);
    setVisitedSubTabs((prev) => {
      if (prev.has(requestedTab)) return prev;
      const next = new Set(prev);
      next.add(requestedTab);
      return next;
    });
  }, [requestedTab]);
  const [severityFilter, setSeverityFilter] = useState<string>("");
  const facParam =
    user?.role === "hospital_admin" && user.facility_id
      ? `&facility_id=${encodeURIComponent(user.facility_id)}`
      : "";
  const sevParam = severityFilter ? `&severity=${severityFilter}` : "";
  const radarPath = `/api/intelligence/crisis-radar?horizon_days=${horizonDays}&limit=100${sevParam}${facParam}`;
  const cachedRadar = getCachedApiData<RadarResponse>(radarPath);

  const [radar, setRadar] = useState<RadarResponse | null>(() =>
    cachedRadar && Array.isArray(cachedRadar.items) ? cachedRadar : null
  );
  const [selected, setSelected] = useState<RiskItem | null>(null);
  const [requestedHighlight, setRequestedHighlight] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 8;

  const [loading, setLoading] = useState(() => !(cachedRadar && Array.isArray(cachedRadar.items)));
  const [error, setError] = useState<string | null>(null);

  const initialPreset = CRISIS_PRESETS[0];
  const [scenarioConfig, setScenarioConfig] = useState<ScenarioConfig>({
    scenarioType: initialPreset.scenarioType,
    region: initialPreset.defaultRegion || "South",
    multiplier: initialPreset.multiplier,
    durationDays: initialPreset.durationDays,
    activePresetId: initialPreset.id,
  });
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);

  const [actionComp, setActionComp] = useState<ActionComparisonResponse | null>(null);
  const [actionCompLoading, setActionCompLoading] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);

  const [replenishItem, setReplenishItem] = useState<RiskItem | null>(null);
  const [monitorItem, setMonitorItem] = useState<RiskItem | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [orderedPairs, setOrderedPairs] = useState<Record<string, { poNumber?: string; quantity: number }>>({});
  const [watchAlerts, setWatchAlerts] = useState<Record<string, WatchAlertSetting>>(() => {
    try {
      const raw = localStorage.getItem("medisync_custom_watch_alerts");
      return raw ? (JSON.parse(raw) as Record<string, WatchAlertSetting>) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const handleOrderSubmitted = (
    targetItem: RiskItem,
    quantity: number,
    source: string,
    poNumber?: string
  ) => {
    const key = `${targetItem.facility_id}-${targetItem.medicine_id}`;
    setOrderedPairs((prev) => ({ ...prev, [key]: { poNumber, quantity } }));
    setRadar((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((row) =>
              row.facility_id === targetItem.facility_id && row.medicine_id === targetItem.medicine_id
                ? { ...row, open_po_total: (row.open_po_total || 0) + quantity }
                : row
            ),
          }
        : prev
    );
    setReplenishItem(null);
    const poLabel = poNumber ? ` (${poNumber})` : "";
    setToastMessage(
      `Replenishment order${poLabel} for ${formatQty(quantity, targetItem.unit)} of ${targetItem.medicine_name} submitted via ${source}.`
    );
  };

  const handleWatchAlertChange = (targetItem: RiskItem, enabled: boolean, threshold: number) => {
    const key = `${targetItem.facility_id}-${targetItem.medicine_id}`;
    setWatchAlerts((prev) => {
      const next = { ...prev, [key]: { enabled, threshold } };
      try {
        localStorage.setItem("medisync_custom_watch_alerts", JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
    setToastMessage(
      enabled
        ? `Low-stock watch alert set for ${targetItem.medicine_name} at ${formatQty(threshold, targetItem.unit)}.`
        : `Low-stock watch alert disabled for ${targetItem.medicine_name}.`
    );
  };

  const loadRadar = () => {
    if (!radar) setLoading(true);
    setError(null);
    apiGet<RadarResponse>(radarPath)
      .then((res) => {
        setRadar(res.data);
        setSelected(null);
        setPage(0);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load forecasts."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (refreshKey === 0 && !severityFilter && radar && isApiCacheFresh(radarPath)) {
      return;
    }
    loadRadar();
  }, [horizonDays, severityFilter, refreshKey]);

  useEffect(() => {
    if (!selected) {
      setActionComp(null);
      setActionFeedback(null);
      return;
    }
    setActionCompLoading(true);
    setActionFeedback(null);
    let cancelled = false;
    apiGet<ActionComparisonResponse>(
      `/api/intelligence/action-options?facility_id=${encodeURIComponent(selected.facility_id)}&medicine_id=${encodeURIComponent(selected.medicine_id)}&horizon_days=${horizonDays}`
    )
      .then((res) => {
        if (!cancelled) setActionComp(res.data);
      })
      .catch(() => {
        if (!cancelled) setActionComp(null);
      })
      .finally(() => {
        if (!cancelled) setActionCompLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, horizonDays]);

  const executeSimulation = async (
    typeVal: string,
    regionVal: string,
    multVal: number,
    delayVal: number,
    saveReport: boolean
  ) => {
    setSimRunning(true);
    try {
      const res = await apiPost<SimulationResult>("/api/simulations/run", {
        name: `${typeVal.replace(/_/g, " ")} (${regionVal || "All Regions"})`,
        scenario_type: typeVal,
        region: regionVal || null,
        demand_multiplier: multVal,
        extra_lead_time_days: delayVal,
        stock_reduction_pct: typeVal === "stock_reduction" || typeVal === "batch_expiry" ? 0.45 : 0.0,
        horizon_days: horizonDays,
        save_report: saveReport,
      });
      setSimResult(res);
    } finally {
      setSimRunning(false);
    }
  };

  const handleRunSimulation = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeSimulation(
      scenarioConfig.scenarioType,
      scenarioConfig.region,
      Number(scenarioConfig.multiplier),
      Number(scenarioConfig.durationDays),
      true
    );
  };

  const triggerPreset = async (presetId: CrisisPresetId) => {
    const preset = CRISIS_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const targetRegion = preset.defaultRegion ? scenarioConfig.region || preset.defaultRegion : scenarioConfig.region;
    setScenarioConfig({
      scenarioType: preset.scenarioType,
      region: targetRegion,
      multiplier: preset.multiplier,
      durationDays: preset.durationDays,
      activePresetId: preset.id,
    });
    if (hasPermission("simulations:run")) {
      await executeSimulation(
        preset.scenarioType,
        targetRegion,
        Number(preset.multiplier),
        Number(preset.durationDays),
        false
      );
    }
  };

  const handleStageFromComparison = async (optType: "transfer" | "urgent_purchase") => {
    if (!selected || !actionComp) return;
    setActionFeedback(null);
    try {
      if (optType === "transfer") {
        await apiPost("/api/redistribution/generate", {
          horizon_days: horizonDays,
          medicine_id: selected.medicine_id,
          facility_id: selected.facility_id,
        });
        setActionFeedback(`Staged safe transfer proposal for ${selected.medicine_name}.`);
      } else {
        const poOpt = actionComp.options.find((o) => o.action_type === "urgent_purchase");
        await apiPost("/api/procurement/orders", {
          facility_id: selected.facility_id,
          medicine_id: selected.medicine_id,
          quantity_ordered: Math.max(10, poOpt?.units_covered || 100),
          notes: `Urgent simulated purchase from Shortage Action Comparison (${selected.medicine_name})`,
        });
        setActionFeedback(`Created urgent simulated PO for ${selected.medicine_name}.`);
      }
    } catch (err) {
      setActionFeedback(err instanceof Error ? `Error: ${err.message}` : "Action failed.");
    }
  };

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (radar?.items || []).filter((item) => {
      if (!q) return true;
      return (
        item.medicine_name.toLowerCase().includes(q) ||
        item.facility_name.toLowerCase().includes(q) ||
        item.city.toLowerCase().includes(q)
      );
    });
  }, [radar, search]);

  useEffect(() => {
    if (!demoFocus || demoFocus.step !== 3) return;
    if (tab !== "predictions") setTab("predictions");
    if (search) setSearch("");
    if (severityFilter) setSeverityFilter("");
    const idx = visibleItems.findIndex(
      (item) => item.facility_id === demoFocus.targetFacilityId && item.medicine_id === demoFocus.targetMedicineId
    );
    if (idx >= 0) {
      setPage(Math.floor(idx / PAGE_SIZE));
    }
  }, [demoFocus?.step, demoFocus?.targetFacilityId, demoFocus?.targetMedicineId, visibleItems.length]);

  useEffect(() => {
    if (!requestedMedicine) return;
    const candidates = radar?.items || [];
    const idx = candidates.findIndex((item) => item.medicine_id === requestedMedicine.medicineId &&
      (!requestedMedicine.facilityId || item.facility_id === requestedMedicine.facilityId));
    if (idx < 0) {
      onMedicineTargetHandled?.();
      return;
    }
    setTab("predictions");
    setSearch("");
    setPage(Math.floor(idx / PAGE_SIZE));
    const item = candidates[idx];
    setRequestedHighlight(`${item.facility_id}-${item.medicine_id}`);
    window.setTimeout(() => setRequestedHighlight(null), 4500);
    onMedicineTargetHandled?.();
  }, [requestedMedicine, radar]);

  const chartData =
    selected?.forecast_dates.map((d, idx) => ({
      date: formatIndianDate(d).slice(0, 6),
      expected: Math.round(selected.daily_forecast[idx]),
    })) || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            {t.shortages.title}
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {t.shortages.subtitle}
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
          {[
            { id: "predictions", label: t.shortages.tabAlerts, icon: <ShieldAlert className="h-3.5 w-3.5" /> },
            { id: "copilot", label: t.shortages.tabCopilot, icon: <Bot className="h-3.5 w-3.5" /> },
            { id: "simulation", label: t.shortages.tabSimulation, icon: <FlaskConical className="h-3.5 w-3.5" /> },
          ].map((tItem) => (
            <button
              key={tItem.id}
              onClick={() => {
                const nextTab = tItem.id as typeof tab;
                setVisitedSubTabs((prev) => {
                  if (prev.has(nextTab)) return prev;
                  const next = new Set(prev);
                  next.add(nextTab);
                  return next;
                });
                setTab(nextTab);
                onTabChange?.(nextTab);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${tab === tItem.id ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"
                }`}
            >
              {tItem.icon}
              {tItem.label}
            </button>
          ))}
        </div>
      </div>

      <div className={tab === "predictions" ? "space-y-6" : "hidden"} aria-hidden={tab !== "predictions"}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  aria-label={t.common.search}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(0);
                  }}
                  placeholder={t.common.search}
                  className="w-60 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pl-9 pr-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
                />
              </div>
              <select
                aria-label="Filter severity"
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
              >
                <option value="">{t.shortages.allLevels}</option>
                <option value="critical">{t.badges.urgent}</option>
                <option value="high">{t.badges.low}</option>
                <option value="moderate">{t.badges.watch}</option>
                <option value="low">{t.badges.healthy}</option>
              </select>
            </div>

            <select
              aria-label="Forecast horizon"
              value={horizonDays}
              onChange={(e) => onChangeHorizon(Number(e.target.value))}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm font-medium text-[var(--text-primary)]"
            >
              <option value={1}>{t.shortages.horizon24h}</option>
              <option value={3}>{t.shortages.horizon3d}</option>
              <option value={7}>{t.shortages.horizon7d}</option>
              <option value={10}>{t.shortages.horizon10d}</option>
            </select>
          </div>

          {loading && !radar && <SectionLoadingSkeleton label={t.shortages.loadingRadar} />}
          {error && !radar && <ErrorBanner message={error} onRetry={loadRadar} />}

          {radar && (
            <Card className="p-0 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)] text-xs font-medium text-[var(--text-secondary)]">
                    <tr>
                      <th scope="col" className="py-3.5 px-5">{t.inventory.colMedicineFacility}</th>
                      <th scope="col" className="py-3.5 px-5">{t.shortages.colStockNeed}</th>
                      <th scope="col" className="py-3.5 px-5">{t.shortages.colShortageDate}</th>
                      <th scope="col" className="py-3.5 px-5">{t.common.status}</th>
                      <th scope="col" className="py-3.5 px-5">{t.shortages.colNextStep}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {visibleItems.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((item) => {
                      const isDemoShortageSpotlight = Boolean(
                        demoFocus &&
                          demoFocus.step === 3 &&
                          item.facility_id === demoFocus.targetFacilityId &&
                          item.medicine_id === demoFocus.targetMedicineId
                      );
                      const isRequestedSpotlight = requestedHighlight === `${item.facility_id}-${item.medicine_id}`;
                      return (
                      <tr
                        key={`${item.facility_id}-${item.medicine_id}`}
                        data-tour-target={isDemoShortageSpotlight ? "demo-target-shortage-row" : undefined}
                        tabIndex={0}
                        onClick={() => setSelected(item)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelected(item);
                          }
                        }}
                        className={`cursor-pointer hover:bg-[var(--bg-page)]/60 focus-visible:bg-[var(--accent-soft)] outline-none transition-all ${
                          isDemoShortageSpotlight
                            ? "ring-2 ring-inset ring-emerald-500 bg-emerald-50/75 shadow-lg dark:bg-emerald-950/35"
                            : isRequestedSpotlight ? "ring-2 ring-inset ring-[var(--accent-primary)] bg-[var(--accent-soft)]" : ""
                        }`}
                      >
                        <td className="py-4 px-5">
                          <span className="font-semibold text-[var(--text-primary)]">
                            {item.medicine_name}
                          </span>
                          <span className="block text-xs text-[var(--text-secondary)]">
                            {formatFacilityLabel(item.facility_name, item.city)}
                          </span>
                        </td>
                        <td className="py-4 px-5 tabular-nums">
                          <span className="font-medium">{formatQty(item.current_stock, item.unit)}</span>
                          <span className="block text-xs text-[var(--text-secondary)]">
                            {t.shortages.needsIn}: {formatQty(item.safety_stock, item.unit)}
                          </span>
                        </td>
                        <td className="py-4 px-5 whitespace-nowrap text-[var(--text-secondary)] tabular-nums">
                          {item.current_stock <= 0
                            ? "Out of stock"
                            : item.current_stock < item.safety_stock
                            ? `Short by ${formatQty(item.safety_stock - item.current_stock, item.unit)}`
                            : item.projected_remaining_stock < 0
                            ? `Need ${formatQty(Math.abs(item.projected_remaining_stock), item.unit)}`
                            : t.shortages.adequate}
                        </td>
                        <td className="py-4 px-5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <SeverityBadge severity={item.severity} />
                            {orderedPairs[`${item.facility_id}-${item.medicine_id}`] && (
                              <span className="inline-flex items-center rounded-full bg-[#E9F5EF] px-2 py-0.5 text-[10px] font-semibold text-[#16845B] dark:bg-[#2E7D5B]/20 dark:text-[#6EE7B7]">
                                Order placed
                              </span>
                            )}
                            {watchAlerts[`${item.facility_id}-${item.medicine_id}`]?.enabled && (
                              <span className="inline-flex items-center rounded-full bg-[#E8F0EC] px-2 py-0.5 text-[10px] font-semibold text-[#355C54] dark:bg-[#4A786F]/25 dark:text-[#7BB8A8]">
                                Watch alert
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-4 px-5" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (item.recommended_action === "Arrange transfer") {
                                onNavigate("transfers");
                              } else if (item.recommended_action === "Order replenishment") {
                                setReplenishItem(item);
                              } else {
                                setMonitorItem(item);
                              }
                            }}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-text)] hover:underline cursor-pointer"
                          >
                            {item.recommended_action} <ArrowRight className="h-3.5 w-3.5" />
                          </button>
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
                total={visibleItems.length}
                hint={t.shortages.selectRowHint}
                onPageChange={setPage}
              />
            </Card>
          )}
      </div>

      {(visitedSubTabs.has("copilot") || tab === "copilot") && (
        <div className={tab === "copilot" ? "block" : "hidden"} aria-hidden={tab !== "copilot"}>
          <MediFlowCopilot horizonDays={horizonDays} />
        </div>
      )}

      {(visitedSubTabs.has("simulation") || tab === "simulation") && (
        <div className={tab === "simulation" ? "block" : "hidden"} aria-hidden={tab !== "simulation"}>
        <Card className="p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                {t.shortages.simTitle}
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                {t.shortages.simSubtitle}
              </p>
            </div>
            <span className="rounded-full border border-transparent bg-[#FDF1DF] px-3 py-1 text-xs font-medium text-[#9A670E] dark:border-amber-500/30 dark:bg-amber-950/60 dark:text-amber-400">
              {t.shortages.simBadge}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[var(--text-secondary)]">1-Click Crisis Presets:</span>
            {CRISIS_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                size="sm"
                variant={scenarioConfig.activePresetId === preset.id ? "primary" : "outline"}
                disabled={simRunning || !hasPermission("simulations:run")}
                onClick={() => triggerPreset(preset.id)}
              >
                {formatPresetPillLabel(preset)}
              </Button>
            ))}
            {scenarioConfig.activePresetId === null && (
              <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-page)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                Custom Scenario
              </span>
            )}
          </div>

          <form onSubmit={handleRunSimulation} className="grid gap-3 sm:grid-cols-4">
            <div className="space-y-1">
              <label
                htmlFor="sim-scenario-type"
                className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]"
              >
                Scenario Type
              </label>
              <select
                id="sim-scenario-type"
                aria-label="Scenario Type"
                value={scenarioConfig.scenarioType}
                onChange={(e) =>
                  setScenarioConfig((prev) => ({
                    ...prev,
                    scenarioType: e.target.value,
                    activePresetId: null,
                  }))
                }
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2.5 text-sm text-[var(--text-primary)]"
              >
                <option value="dengue_spike">Dengue Outbreak Spike</option>
                <option value="supplier_delay">{t.shortages.simSupplierDelay}</option>
                <option value="road_closure">Road / Corridor Closure</option>
                <option value="demand_surge">{t.shortages.simDemandSurge}</option>
                <option value="patient_surge">{t.shortages.simPatientSurge}</option>
                <option value="transport_disruption">{t.shortages.simTransportDisruption}</option>
                <option value="batch_expiry">{t.shortages.simBatchExpiry}</option>
                <option value="stock_reduction">{t.shortages.simStockReduction}</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="sim-target-region"
                className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]"
              >
                Target Region
              </label>
              <select
                id="sim-target-region"
                aria-label="Target Region"
                value={scenarioConfig.region}
                onChange={(e) =>
                  setScenarioConfig((prev) => ({
                    ...prev,
                    region: e.target.value,
                  }))
                }
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2.5 text-sm text-[var(--text-primary)]"
              >
                <option value="">{t.shortages.allRegions}</option>
                <option value="South">{t.shortages.regionSouth}</option>
                <option value="North">{t.shortages.regionNorth}</option>
                <option value="East">{t.shortages.regionEast}</option>
                <option value="West">{t.shortages.regionWest}</option>
                <option value="Central">{t.shortages.regionCentral}</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="sim-demand-multiplier"
                className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]"
              >
                Demand Multiplier
              </label>
              <div className="relative">
                <input
                  id="sim-demand-multiplier"
                  type="number"
                  step="0.1"
                  min="0.5"
                  max="5.0"
                  value={scenarioConfig.multiplier}
                  onChange={(e) =>
                    setScenarioConfig((prev) => ({
                      ...prev,
                      multiplier: e.target.value,
                      activePresetId: null,
                    }))
                  }
                  aria-label="Demand Multiplier"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2.5 pr-8 text-sm text-[var(--text-primary)]"
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-semibold text-[var(--text-secondary)]">
                  x
                </span>
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="sim-duration-days"
                className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]"
              >
                {OUTBREAK_SCENARIO_TYPES.has(scenarioConfig.scenarioType) ? "Duration" : "Lead-Time Delay"}
              </label>
              <div className="relative">
                <input
                  id="sim-duration-days"
                  type="number"
                  min="0"
                  max="21"
                  value={scenarioConfig.durationDays}
                  onChange={(e) =>
                    setScenarioConfig((prev) => ({
                      ...prev,
                      durationDays: e.target.value,
                      activePresetId: null,
                    }))
                  }
                  aria-label={
                    OUTBREAK_SCENARIO_TYPES.has(scenarioConfig.scenarioType) ? "Duration" : "Lead-Time Delay"
                  }
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2.5 pr-12 text-sm text-[var(--text-primary)]"
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-semibold text-[var(--text-secondary)]">
                  days
                </span>
              </div>
            </div>

            <div className="sm:col-span-4 flex gap-2">
              <Button type="submit" variant="secondary" size="sm" disabled={simRunning || !hasPermission("simulations:run")}>
                <Play className="h-3.5 w-3.5" /> {simRunning ? t.shortages.testing : t.shortages.runTest}
              </Button>
              {simResult && (
                <Button type="button" variant="outline" size="sm" onClick={() => setSimResult(null)}>
                  {t.common.clear}
                </Button>
              )}
            </div>
          </form>

          {simResult && simResult.summary && (
            <div className="space-y-4">
              <div className="rounded-xl bg-[var(--bg-page)] p-4 text-sm space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">
                    {simResult.summary.newly_escalated_to_high_critical} {t.shortages.simEscalatedSuffix}
                  </p>
                  {simResult.summary.simulated_counts && simResult.summary.baseline_counts && (
                    <span className="text-xs text-[var(--text-secondary)]">
                      Critical: {simResult.summary.baseline_counts.critical} →{" "}
                      <strong className="text-[#D14343]">{simResult.summary.simulated_counts.critical}</strong> · High:{" "}
                      {simResult.summary.baseline_counts.high} →{" "}
                      <strong className="text-[#C88A2E]">{simResult.summary.simulated_counts.high}</strong>
                    </span>
                  )}
                </div>
                {(simResult.changed_items || []).slice(0, 6).map((c, idx) => (
                  <div key={idx} className="flex flex-wrap justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-xs">
                    <span>{c.medicine_name} · {formatFacilityLabel(c.facility_name)}</span>
                    <span>{c.baseline_severity} → <strong>{c.simulated_severity}</strong></span>
                  </div>
                ))}
              </div>

              {simResult.live_recommendations && (
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-4 text-xs space-y-2">
                    <p className="font-semibold text-[var(--text-primary)]">
                      Live Transfer & Route Changes ({simResult.live_recommendations.baseline_transfers_count} →{" "}
                      {simResult.live_recommendations.simulated_transfers_count} active routes)
                    </p>
                    {simResult.live_recommendations.recommendation_changes.length === 0 ? (
                      <p className="text-[var(--text-secondary)]">Existing transfer plan remains resilient under this stress test.</p>
                    ) : (
                      simResult.live_recommendations.recommendation_changes.slice(0, 5).map((rc, i) => (
                        <div key={i} className="border-t border-[var(--border-subtle)] pt-1.5">
                          <span className="font-semibold text-[var(--accent-text)]">{rc.medicine_name}</span>{" "}
                          <span className="text-[var(--text-secondary)]">({formatFacilityLabel(rc.recipient)})</span>
                          <p className="text-[var(--text-primary)]">{rc.detail}</p>
                        </div>
                      ))
                    )}
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] p-4 text-xs space-y-2">
                    <p className="font-semibold text-[var(--text-primary)]">
                      Live Replenishment Priorities Under Crisis
                    </p>
                    {simResult.live_recommendations.simulated_urgent_actions.slice(0, 5).map((ua, i) => (
                      <div key={i} className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-1.5">
                        <span className="min-w-0 truncate">
                          <strong>{ua.medicine_name}</strong> · {formatFacilityLabel(ua.facility_name)}
                        </span>
                        <span className="shrink-0 font-semibold text-[var(--accent-text)]">{ua.suggested_action}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>
        </div>
      )}

      {/* Forecast Detail Drawer */}
      <Drawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        maxWidthClass="max-w-2xl"
        title={selected?.medicine_name}
        subtitle={
          selected ? (
            <span className="flex flex-wrap items-center gap-2">
              <span>{formatFacilityLabel(selected.facility_name, selected.city)}</span>
              <ConfidenceBadge level={selected.confidence_level} score={selected.confidence_score} />
              {selected.censored_demand_corrected && (
                <span className="rounded-full bg-[#FDF1DF] px-2 py-0.5 text-[10px] font-semibold text-[#9A6012] dark:bg-amber-950/60 dark:text-amber-400">
                  Hidden demand corrected
                </span>
              )}
            </span>
          ) : undefined
        }
      >
        {selected && (
          <>
            <p className="text-sm leading-relaxed text-[var(--text-primary)]">
              {selected.current_stock <= 0
                ? `${selected.medicine_name} is currently out of stock at ${formatFacilityLabel(selected.facility_name, selected.city)}.`
                : `${formatQty(selected.current_stock, selected.unit)} in stock at ${formatFacilityLabel(selected.facility_name, selected.city)} (minimum safe level: ${formatQty(selected.safety_stock, selected.unit)}).`}
            </p>

            {selected.censored_demand_corrected && (
              <div className="rounded-xl border border-amber-500/30 bg-[#FDF1DF]/60 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-[var(--text-primary)]">
                <strong>Empty-shelf demand correction:</strong> {selected.censored_days_detected} zero-dispensing day(s) imputed. Naive rate ~{selected.naive_avg_daily_demand?.toFixed(1)}/day → adjusted ~{selected.avg_daily_demand.toFixed(1)}/day.
              </div>
            )}

            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#DFE6DF" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Area type="monotone" dataKey="expected" stroke="#4A786F" fill="#689B90" fillOpacity={0.22} />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            {/* 4-Option Action Comparison */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/60 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Compare Action Options
                </h4>
                {actionFeedback && <span className="text-xs font-medium text-[#16845B]">{actionFeedback}</span>}
              </div>

              {actionCompLoading && (
                <p className="text-xs text-[var(--text-secondary)]">Comparing transfer, urgent purchase, substitute, and wait...</p>
              )}

              {actionComp && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[var(--border-subtle)] text-[var(--text-secondary)]">
                      <tr>
                        <th scope="col" className="py-2 pr-3">Action</th>
                        <th scope="col" className="py-2 pr-3">Arrival Time</th>
                        <th scope="col" className="py-2 pr-3">Est. Cost</th>
                        <th scope="col" className="py-2 pr-3">Remaining Risk</th>
                        <th scope="col" className="py-2">Select</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {actionComp.options.map((opt) => (
                        <tr key={opt.action_type}>
                          <td className="py-2.5 pr-3">
                            <div className="font-semibold text-[var(--text-primary)]">
                              {opt.label}
                              {opt.recommended && (
                                <span className="ml-1.5 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] text-[var(--accent-text)]">
                                  Recommended
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-[var(--text-secondary)]">{opt.source_detail}</p>
                          </td>
                          <td className="py-2.5 pr-3 whitespace-nowrap">{opt.arrival_time_label}</td>
                          <td className="py-2.5 pr-3 whitespace-nowrap tabular-nums">
                            {formatINR(opt.estimated_cost_inr, true)}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span className="font-semibold">{opt.remaining_risk}</span>
                            <span className="block text-[10px] text-[var(--text-secondary)]">{opt.remaining_risk_detail}</span>
                          </td>
                          <td className="py-2.5">
                            {opt.action_type === "transfer" && opt.feasible && hasPermission("redistribution:create") && (
                              <Button size="sm" variant="outline" onClick={() => handleStageFromComparison("transfer")}>
                                Stage
                              </Button>
                            )}
                            {opt.action_type === "urgent_purchase" && hasPermission("procurement:create") && (
                              <Button size="sm" variant="outline" onClick={() => handleStageFromComparison("urgent_purchase")}>
                                Order PO
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <ExplainableDecisionCard item={selected} />
          </>
        )}
      </Drawer>

      {/* Order Replenishment Drawer */}
      <OrderReplenishmentDrawer
        item={replenishItem}
        onClose={() => setReplenishItem(null)}
        onOrderSubmitted={handleOrderSubmitted}
      />

      {/* Monitor Analytics Drawer */}
      <MonitorAnalyticsDrawer
        item={monitorItem}
        watchAlert={
          monitorItem ? watchAlerts[`${monitorItem.facility_id}-${monitorItem.medicine_id}`] : undefined
        }
        onClose={() => setMonitorItem(null)}
        onWatchAlertChange={handleWatchAlertChange}
        onOpenFullForecast={(target) => setSelected(target)}
      />

      <ReplenishmentConfirmationToast
        message={toastMessage}
        onDismiss={() => setToastMessage(null)}
      />
    </div>
  );
}
