import React, { useEffect, useState } from "react";
import { ArrowRight, Bot, CheckCircle2, Send, Truck, X } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useI18n } from "../i18n";
import { apiGet, apiPost, getCachedApiData, isApiCacheFresh } from "../lib/api";
import { getStockStatus } from "../lib/inventoryRules";
import {
  cleanFacilityName,
  formatIndianDateTime,
  formatQty,
  formatUserFirstName,
  getLocalGreeting,
  humanizeAuditAction,
} from "../lib/utils";
import type {
  DashboardAIBrief,
  DashboardRedistributionItem,
  DashboardRiskSummaryItem,
  DemoTourFocus,
  MoreSubSection,
  NavSection,
} from "../types/api";
import {
  Button,
  Card,
  ErrorBanner,
  PaginationBar,
  SectionLoadingSkeleton,
  StatusPill,
} from "../components/ui/Primitives";
import { CapsuleLoader } from "../components/ui/CapsuleLoader";
import { MarkdownText } from "../components/ui/MarkdownText";

interface OverviewResponse {
  network_health: {
    facilities_monitored: number;
    shortage_alerts: number;
    medicines_needing_attention: number;
    pending_transfers: number;
  };
  facility_health_summary: {
    healthy: number;
    needs_attention: number;
    critical: number;
  };
  priority_actions: {
    id: string;
    severity: string;
    affected_medicine: string;
    affected_facility: string;
    detail: string;
    recommended_action: string;
    target_section: NavSection;
  }[];
  recent_activity: {
    id: string;
    action: string;
    created_at: string;
    medicine_name?: string | null;
    facility_name?: string | null;
  }[];
  shortage_outlook?: {
    immediate_shortages: DashboardRiskSummaryItem[];
    upcoming_shortages: DashboardRiskSummaryItem[];
  };
  low_inventory_summary?: {
    items: DashboardRiskSummaryItem[];
  };
  redistribution_plan?: DashboardRedistributionItem[];
  ai_brief?: DashboardAIBrief;
}

function updateRiskForDeliveredStock(
  item: DashboardRiskSummaryItem,
  move: DashboardRedistributionItem,
  horizonDays: number
): DashboardRiskSummaryItem {
  if (item.facility_id !== move.to_facility_id || item.medicine_id !== move.medicine_id) return item;

  const current_stock = item.current_stock + move.quantity;
  const days_remaining = item.avg_daily_demand > 0 ? current_stock / item.avg_daily_demand : 999;
  let severity: DashboardRiskSummaryItem["severity"];
  if (item.avg_daily_demand === 0 && current_stock === 0) severity = "moderate";
  else if (current_stock <= 0 || (item.avg_daily_demand > 0 && days_remaining <= 2)) severity = "critical";
  else if (item.projected_remaining_stock < 0 && days_remaining <= horizonDays) {
    severity = days_remaining <= 3 ? "critical" : "high";
  } else if (
    current_stock < item.safety_stock ||
    (item.avg_daily_demand > 0 && days_remaining <= Math.max(3.5, item.supplier_lead_time_days * 0.75))
  ) severity = "high";
  else if (item.projected_remaining_stock < item.safety_stock || current_stock < item.reorder_point) severity = "moderate";
  else severity = "low";

  return {
    ...item,
    current_stock,
    days_remaining: Math.round(days_remaining * 10) / 10,
    deficit_to_safety: Math.max(0, item.safety_stock - current_stock),
    severity,
    supply_status: severity === "critical" ? "Critical" : severity === "high" ? "Low" : severity === "moderate" ? "Watch" : "Healthy",
    recommended_action: severity === "critical" || severity === "high" ? "Arrange transfer" : severity === "moderate" ? "Order replenishment" : "Monitor",
  };
}

type TransferMutationAction = "approve" | "reject" | "complete";

const ACTIVE_TRANSFER_STATUSES = new Set(["pending", "approved", "auto_approved", "in_transit"]);

function applyTransferToOverview(
  current: OverviewResponse,
  move: DashboardRedistributionItem,
  action: TransferMutationAction,
  horizonDays: number
): OverviewResponse {
  const plan = action === "complete" || action === "reject"
    ? (current.redistribution_plan || []).filter((item) => item.id !== move.id)
    : (current.redistribution_plan || []).map((item) => item.id === move.id ? { ...item, status: "in_transit" as const } : item);
  const riskRows = [
    ...(current.shortage_outlook?.immediate_shortages || []),
    ...(current.shortage_outlook?.upcoming_shortages || []),
    ...(current.low_inventory_summary?.items || []),
  ];
  const seenRiskKeys = new Set<string>();
  const originalShortages = riskRows.filter((item) => {
    const key = `${item.facility_id}-${item.medicine_id}`;
    if (seenRiskKeys.has(key)) return false;
    seenRiskKeys.add(key);
    return true;
  });
  const oldRisk = originalShortages.find((item) => item.facility_id === move.to_facility_id && item.medicine_id === move.medicine_id);
  const shortageRows = originalShortages
    .map((item) => action === "complete" ? updateRiskForDeliveredStock(item, move, horizonDays) : item);
  const immediate = shortageRows.filter((item) => item.severity === "critical" || item.days_remaining <= 2.5);
  const upcoming = shortageRows.filter((item) => !immediate.includes(item) && (item.severity === "high" || item.severity === "moderate" || item.days_remaining <= horizonDays));
  const lowItems = (current.low_inventory_summary?.items || [])
    .map((item) => action === "complete" ? updateRiskForDeliveredStock(item, move, horizonDays) : item)
    .filter((item) => item.severity !== "low" || item.current_stock < item.reorder_point);
  const newRisk = shortageRows.find((item) => item.facility_id === move.to_facility_id && item.medicine_id === move.medicine_id);
  const wasAlerting = Boolean(oldRisk && (oldRisk.severity === "critical" || oldRisk.severity === "high"));
  const isAlerting = action === "complete" && Boolean(newRisk && (newRisk.severity === "critical" || newRisk.severity === "high"));
  const alertDelta = action === "complete" ? Number(wasAlerting) - Number(isAlerting) : 0;

  return {
    ...current,
    network_health: {
      ...current.network_health,
      pending_transfers: action === "reject" || action === "complete"
        ? Math.max(0, current.network_health.pending_transfers - 1)
        : current.network_health.pending_transfers,
      shortage_alerts: Math.max(0, current.network_health.shortage_alerts - alertDelta),
    },
    redistribution_plan: plan,
    shortage_outlook: current.shortage_outlook ? { ...current.shortage_outlook, immediate_shortages: immediate, upcoming_shortages: upcoming } : undefined,
    low_inventory_summary: current.low_inventory_summary ? { ...current.low_inventory_summary, items: lowItems } : undefined,
  };
}

export function OverviewPage({
  horizonDays,
  onNavigate,
  onOpenMore,
  onArrangeTransfers,
  onMutated,
  refreshKey,
  demoFocus,
}: {
  horizonDays: number;
  onChangeHorizon?: (days: number) => void;
  onNavigate: (sec: NavSection) => void;
  onOpenMore: (sub: MoreSubSection) => void;
  onArrangeTransfers: (medicineId: string, facilityId: string) => void;
  onLaunchDemo?: () => void;
  onMutated?: () => void;
  refreshKey: number;
  demoFocus?: DemoTourFocus | null;
}) {
  const { lang, t } = useI18n();
  const { user, hasPermission } = useAuth();
  const overviewPath = `/api/overview?horizon_days=${horizonDays}`;
  const inventoryFacilityFilter =
    user?.role === "pharmacist" && user.facility_id
      ? `&facility_id=${encodeURIComponent(user.facility_id)}`
      : "";
  const inventoryBalancesPath = `/api/inventory/balances?limit=80${inventoryFacilityFilter}`;
  type InventoryStatusRow = Pick<DashboardRiskSummaryItem, "facility_id" | "medicine_id"> & { stock_status: string };
  const getInventoryStatusKey = (item: Pick<DashboardRiskSummaryItem, "facility_id" | "medicine_id">) =>
    `${item.facility_id}-${item.medicine_id}`;
  const cachedInventoryRows = getCachedApiData<{ items: InventoryStatusRow[] }>(inventoryBalancesPath)?.items;
  const [inventoryStatuses, setInventoryStatuses] = useState<Record<string, string>>(() =>
    Object.fromEntries((cachedInventoryRows || []).map((item) => [getInventoryStatusKey(item), item.stock_status]))
  );
  const [inventoryStatusesLoaded, setInventoryStatusesLoaded] = useState(() => Array.isArray(cachedInventoryRows));
  const [data, setData] = useState<OverviewResponse | null>(
    () => getCachedApiData<OverviewResponse>(overviewPath) ?? null
  );
  const [liveBrief, setLiveBrief] = useState<DashboardAIBrief | null>(null);
  const [focusTab, setFocusTab] = useState<"shortages" | "transfers" | "all">("shortages");
  const [focusPage, setFocusPage] = useState(1);
  const selectFocusTab = (tab: typeof focusTab) => {
    setFocusTab(tab);
    setFocusPage(1);
  };
  const [askOpen, setAskOpen] = useState(false);
  const [aiQuestion, setAiQuestion] = useState("");
  const [aiAsking, setAiAsking] = useState(false);
  const [aiAnswer, setAiAnswer] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !getCachedApiData<OverviewResponse>(overviewPath));
  const [error, setError] = useState<string | null>(null);

  const fetchLiveBrief = async () => {
    try {
      const res = await apiPost<DashboardAIBrief>("/api/overview/ai-brief", {
        horizon_days: horizonDays,
        language: lang,
        force_refresh: false,
      });
      if (res && typeof res.verdict_headline === "string" && res.verdict_headline.trim()) {
        setLiveBrief(res);
      }
    } catch {
      // Fall back quietly to deterministic overview brief
    }
  };

  const load = () => {
    setLoading(true);
    setError(null);
    apiGet<OverviewResponse>(overviewPath)
      .then((res) => {
        setData(res.data);
        window.dispatchEvent(new Event("medisync-overview-updated"));
        if (res.data.ai_brief) {
          void fetchLiveBrief();
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load overview."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (refreshKey === 0 && data && isApiCacheFresh(overviewPath)) {
      if (data.ai_brief) void fetchLiveBrief();
      return;
    }
    load();
  }, [horizonDays, refreshKey, lang]);

  useEffect(() => {
    apiGet<{ items: InventoryStatusRow[] }>(inventoryBalancesPath)
      .then((res) => {
        if (!Array.isArray(res.data?.items)) return;
        setInventoryStatuses(Object.fromEntries(
          res.data.items.map((item) => [getInventoryStatusKey(item), item.stock_status])
        ));
        setInventoryStatusesLoaded(true);
      })
      .catch(() => undefined);
  }, [inventoryBalancesPath, refreshKey]);

  useEffect(() => {
    const handleTransferMutation = (event: Event) => {
      const detail = (event as CustomEvent<{ proposalId: string; action: TransferMutationAction }>).detail;
      const move = data?.redistribution_plan?.find((item) => item.id === detail?.proposalId);
      if (!move || !detail) return;
      setData((current) => current ? applyTransferToOverview(current, move, detail.action, horizonDays) : current);
    };
    window.addEventListener("medisync-transfer-mutated", handleTransferMutation);
    return () => window.removeEventListener("medisync-transfer-mutated", handleTransferMutation);
  }, [data, horizonDays]);

  const askAI = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = aiQuestion.trim();
    if (!trimmed) return;
    setAiAsking(true);
    setAiQuestion("");
    try {
      const res = await apiPost<{ answer: string }>("/api/copilot/query", {
        question: trimmed,
        horizon_days: horizonDays,
        history: [],
        language: lang,
      });
      if (res?.answer) setAiAnswer(res.answer);
    } catch (err) {
      setAiAnswer(err instanceof Error ? err.message : "Could not reach MediFlow AI.");
    } finally {
      setAiAsking(false);
    }
  };

  const handleTransferAction = async (move: DashboardRedistributionItem) => {
    if (move.is_persisted && !ACTIVE_TRANSFER_STATUSES.has(move.status)) {
      setFeedback("This transfer is no longer active. Refresh the dashboard to see its latest status.");
      return;
    }
    setBusyId(move.id);
    const previousData = data;
    const action = !move.is_persisted ? "generate" : move.status === "pending" ? "approve" : "complete";
    if (action === "approve" || action === "complete") {
      setData((current) => current ? applyTransferToOverview(current, move, action, horizonDays) : current);
    }
    setFeedback(action === "approve" ? "Approving transfer…" : action === "complete" ? "Confirming delivery…" : "Adding transfer…");
    try {
      if (action === "generate") {
        await apiPost("/api/redistribution/generate", {
          horizon_days: horizonDays,
          medicine_id: move.medicine_id,
          facility_id: move.to_facility_id,
        });
        setFeedback(`Queued ${move.medicine_name} (${move.from_short_name} → ${move.to_short_name}).`);
      } else if (action === "approve") {
        await apiPost(`/api/redistribution/proposals/${move.id}/approve`, {
          reason: "Approved from overview",
        });
        setFeedback(`Approved & dispatched ${move.quantity} ${move.unit} ${move.medicine_name} (In Transit).`);
      } else {
        await apiPost(`/api/redistribution/proposals/${move.id}/complete`, {
          reason: "Delivery confirmed from overview",
        });
        setFeedback(`Delivery confirmed for ${move.quantity} ${move.unit} ${move.medicine_name}.`);
      }
      onMutated?.();
    } catch (err) {
      if (previousData) setData(previousData);
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Action failed.");
    } finally {
      setBusyId(null);
    }
  };

  if (loading && !data) return <SectionLoadingSkeleton label={t.common.loading} />;
  if (error && !data) return <ErrorBanner message={error} onRetry={load} />;
  if (!data) return null;

  const nh = data.network_health;
  const fhs = data.facility_health_summary;
  const totalFac = Math.max(1, fhs.healthy + fhs.needs_attention + fhs.critical);
  const rawGreeting = getLocalGreeting();
  const greeting =
    rawGreeting === "Good morning"
      ? t.overview.greetingMorning
      : rawGreeting === "Good afternoon"
        ? t.overview.greetingAfternoon
        : t.overview.greetingEvening;

  const brief = liveBrief || data.ai_brief;

  const immediateShortages = data.shortage_outlook?.immediate_shortages || [];
  const upcomingShortages = data.shortage_outlook?.upcoming_shortages || [];
  const seenShortageKeys = new Set<string>();
  const rawShortageRows = [...immediateShortages, ...upcomingShortages, ...(data.low_inventory_summary?.items || [])].filter((item) => {
    const k = `${item.facility_id}-${item.medicine_id}`;
    if (seenShortageKeys.has(k)) return false;
    seenShortageKeys.add(k);
    return true;
  });

  const getReservePct = (current: number, minReserve: number): number =>
    minReserve > 0 ? current / minReserve : current <= 0 ? 0 : 999;

  const getStockBadgeTier = (current: number, minReserve: number): "CRITICAL" | "LOW STOCK" => {
    const status = getStockStatus(current, minReserve);
    return status === "CRITICAL" ? "CRITICAL" : "LOW STOCK";
  };
  const getInventoryStatus = (item: DashboardRiskSummaryItem) =>
    inventoryStatuses[getInventoryStatusKey(item)] || item.supply_status;
  const getRiskBadgeTier = (item: DashboardRiskSummaryItem): "CRITICAL" | "LOW STOCK" =>
    getInventoryStatus(item) === "Critical" ? "CRITICAL" : "LOW STOCK";

  const shortageRows = rawShortageRows.filter((item) => {
    const key = getInventoryStatusKey(item);
    if (inventoryStatusesLoaded && !(key in inventoryStatuses)) return false;
    const status = getInventoryStatus(item);
    return status === "Critical" || status === "Low";
  }).sort((a, b) => {
    const tierA = getRiskBadgeTier(a) === "CRITICAL" ? 0 : 1;
    const tierB = getRiskBadgeTier(b) === "CRITICAL" ? 0 : 1;
    if (tierA !== tierB) return tierA - tierB;
    return getReservePct(a.current_stock, a.safety_stock) - getReservePct(b.current_stock, b.safety_stock);
  });

  const activePendingTransfers = (data.redistribution_plan || []).filter((move) =>
    move.is_persisted
      ? ACTIVE_TRANSFER_STATUSES.has(move.status)
      : move.status === "recommended"
  );
  const transferRows = activePendingTransfers;
  const lowStockAlerts = shortageRows;
  const lowStockCount = lowStockAlerts.length;
  const needsUrgent = lowStockCount > 0 || Boolean(brief?.needs_immediate_attention);
  const oneLineAI = brief
    ? `${brief.shortages_now_and_upcoming.replace(/\.$/, "")} — ${brief.redistribution_guidance}`
    : lowStockCount > 0
      ? `${lowStockCount} shortage alert(s) active and ${nh.pending_transfers} transfer(s) ready.`
      : t.overview.allHealthy;
  const kpis = [
    {
      label: t.overview.facilitiesMonitored,
      value: nh.facilities_monitored,
      color: "text-[var(--text-primary)]",
      onClick: () => onOpenMore("network"),
    },
    {
      label: t.overview.shortageAlerts,
      value: lowStockCount,
      color: lowStockCount > 0 ? "text-[#B42D2D] dark:text-[#FCA5A5]" : "text-[#2E7D5B]",
      onClick: () => selectFocusTab("shortages"),
    },
    {
      label: t.overview.medicinesAttention,
      value: nh.medicines_needing_attention,
      color: "text-[#9A6012] dark:text-[#FCD34D]",
      onClick: () => onNavigate("inventory"),
    },
    {
      label: t.overview.pendingTransfers,
      value: nh.pending_transfers,
      color: "text-[var(--accent-text)]",
      onClick: () => selectFocusTab("transfers"),
    },
  ];
  const hasRichLists = lowStockCount > 0 || activePendingTransfers.length > 0;
  const totalCount = lowStockAlerts.length + activePendingTransfers.length;
  const activeAlertTotal = focusTab === "shortages"
    ? lowStockAlerts.length
    : focusTab === "transfers"
      ? activePendingTransfers.length
      : totalCount;
  const activePageCount = Math.max(1, Math.ceil(activeAlertTotal / 6));
  const activePage = Math.min(focusPage, activePageCount);
  const pageStart = (activePage - 1) * 6;

  type UnifiedActionItem =
    | {
        kind: "low_stock";
        key: string;
        tier: "CRITICAL" | "LOW STOCK";
        sortRatio: number;
        item: DashboardRiskSummaryItem;
      }
    | {
        kind: "transfer";
        key: string;
        tier: "CRITICAL" | "LOW STOCK";
        sortRatio: number;
        move: DashboardRedistributionItem;
      };

  const unifiedAllRows: UnifiedActionItem[] = [
    ...shortageRows.map((item) => ({
      kind: "low_stock" as const,
      key: `low-${item.facility_id}-${item.medicine_id}`,
      tier: getRiskBadgeTier(item),
      sortRatio: getReservePct(item.current_stock, item.safety_stock),
      item,
    })),
    ...transferRows.map((move) => {
      const recEval = move.safety_assessment?.receiver;
      const tier: "CRITICAL" | "LOW STOCK" = recEval
        ? getStockBadgeTier(recEval.before_stock, recEval.min_reserve ?? recEval.safety_stock ?? 0)
        : move.recipient_severity === "critical"
          ? "CRITICAL"
          : "LOW STOCK";
      const ratio = recEval && (recEval.min_reserve ?? recEval.safety_stock ?? 0) > 0
        ? recEval.before_stock / (recEval.min_reserve ?? recEval.safety_stock ?? 1)
        : move.recipient_severity === "critical"
          ? 0.5
          : 0.9;
      return {
        kind: "transfer" as const,
        key: `trf-${move.id}`,
        tier,
        sortRatio: ratio,
        move,
      };
    }),
  ].sort((a, b) => {
    const rankA = a.tier === "CRITICAL" ? 0 : 1;
    const rankB = b.tier === "CRITICAL" ? 0 : 1;
    if (rankA !== rankB) return rankA - rankB;
    return a.sortRatio - b.sortRatio;
  });

  const renderTierBadge = (tier: "CRITICAL" | "LOW STOCK") =>
    tier === "CRITICAL" ? (
      <span className="inline-flex items-center rounded-full bg-[#DC2626] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#FFFFFF]">
        {t.overview.badgeCritical}
      </span>
    ) : (
      <span className="inline-flex items-center rounded-full border border-[#F59E0B]/40 bg-[#FEF3C7] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#B45309] dark:border-amber-500/40 dark:bg-amber-950/60 dark:text-amber-300">
        {t.overview.badgeLowStock}
      </span>
    );

  const renderCategoryPill = (kind: "low_stock" | "transfer") =>
    kind === "low_stock" ? (
      <span className="inline-flex items-center rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-[#9A6012] dark:text-amber-300">
        {t.overview.pillLowStock}
      </span>
    ) : (
      <span className="inline-flex items-center rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-[#16845B] dark:text-emerald-300">
        {t.overview.pillTransfer}
      </span>
    );

  const headerMeta =
    focusTab === "shortages"
      ? { title: t.overview.headerLowStockTitle, subtitle: t.overview.headerLowStockSubtitle }
      : focusTab === "transfers"
        ? { title: t.overview.headerTransfersTitle, subtitle: t.overview.headerTransfersSubtitle }
        : { title: t.overview.headerAllTitle, subtitle: t.overview.headerAllSubtitle };

  return (
    <div className="space-y-6">
      {/* Calm Greeting */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            {greeting}
            {user?.full_name ? `, ${formatUserFirstName(user.full_name)}` : ""}
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {t.overview.subheading}
          </p>
        </div>
        <div className="flex items-center justify-end">
          <Button size="sm" variant="ghost" onClick={load} disabled={loading} aria-label={t.common.refresh}>
            {loading && <CapsuleLoader size="sm" />}
            <span>{t.common.refresh}</span>
          </Button>
        </div>
      </div>

      {/* Quiet 1-Line AI Status + Optional Ask AI */}
      <div
        data-testid="ai-command-brief"
        className="rounded-2xl border border-white/60 bg-white/85 backdrop-blur-md shadow-[0_14px_34px_-10px_rgba(16,52,42,0.08)] dark:border-zinc-800/80 dark:bg-zinc-900/85 dark:shadow-[0_14px_34px_-10px_rgba(0,0,0,0.45)] px-4 py-3 space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1 text-xs sm:text-sm">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                needsUrgent ? "bg-[#D14343]" : "bg-[#2E7D5B]"
              }`}
            />
            <p className="text-[var(--text-primary)] truncate sm:whitespace-normal">
              {oneLineAI}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAskOpen((o) => !o)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] cursor-pointer"
          >
            <Bot className="h-3.5 w-3.5" />
            {t.overview.aiAskBtn}
          </button>
        </div>

        {askOpen && (
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
            <form onSubmit={askAI} className="flex gap-2">
              <input
                type="text"
                value={aiQuestion}
                onChange={(e) => setAiQuestion(e.target.value)}
                placeholder={t.overview.aiAskPlaceholder}
                className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 py-1.5 text-xs sm:text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
              />
              <Button type="submit" size="sm" variant="primary" disabled={aiAsking || !aiQuestion.trim()}>
                <Send className="h-3.5 w-3.5" /> {aiAsking ? t.overview.aiRefreshing : t.copilot.askBtn}
              </Button>
            </form>
            {aiAnswer && (
              <div className="flex items-start justify-between gap-2 rounded-lg bg-[var(--bg-page)] px-3 py-2 text-xs text-[var(--text-primary)]">
                <div className="min-w-0 flex-1">
                  <MarkdownText text={aiAnswer} />
                </div>
                <button
                  type="button"
                  aria-label="Close AI answer"
                  onClick={() => setAiAnswer(null)}
                  className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 4 Crisp Minimal KPIs (Clickable) */}
      <div data-tour-target={demoFocus?.step === 1 ? "demo-target-overview-kpis" : undefined} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={k.onClick}
            className="text-left rounded-2xl border border-[var(--border-subtle)] bg-white/95 shadow-[0_8px_24px_-12px_rgba(16,52,42,0.08)] dark:border-zinc-800/80 dark:bg-zinc-900/95 dark:shadow-[0_10px_28px_-12px_rgba(0,0,0,0.45)] p-5 transition-colors hover:border-[var(--accent-primary)] cursor-pointer"
          >
            <p className="text-xs font-medium text-[var(--text-secondary)]">{k.label}</p>
            <p className={`mt-2 text-3xl font-semibold tracking-tight tabular-nums ${k.color}`}>
              {k.value}
            </p>
          </button>
        ))}
      </div>

      {feedback && (
        <div className="rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-soft)] px-4 py-2 text-xs font-medium text-[var(--text-primary)]">
          {feedback}
        </div>
      )}

      {/* Dynamic Action Required / Low Stock Alerts / Pending Stock Transfers */}
      <Card className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              {headerMeta.title}
            </h3>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {headerMeta.subtitle}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-0.5 text-xs">
            {[
              { id: "shortages", label: `${t.overview.actionTabLowStock} (${lowStockCount})` },
              { id: "transfers", label: `${t.overview.actionTabPendingTransfers} (${activePendingTransfers.length})` },
              { id: "all", label: `${t.overview.actionTabAll} (${totalCount})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => selectFocusTab(tab.id as typeof focusTab)}
                className={`rounded-md px-2.5 py-1 font-medium cursor-pointer transition-colors ${
                  focusTab === tab.id
                    ? "bg-[var(--accent-primary)] text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-[var(--border-subtle)]">
          {focusTab === "all" &&
            (hasRichLists ? (
              unifiedAllRows.slice(pageStart, pageStart + 6).map((entry) => {
                if (entry.kind === "low_stock") {
                  const item = entry.item;
                  return (
                    <div
                      key={entry.key}
                      className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 hover:bg-[var(--bg-page)]/50"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {renderTierBadge(entry.tier)}
                          <span className="text-sm font-semibold text-[var(--text-primary)]">
                            {item.medicine_name}
                          </span>
                          <span className="text-sm text-[var(--text-secondary)]">
                            {t.overview.atWord} {item.short_facility_name}
                          </span>
                        </div>
                        <p className="text-sm text-[var(--text-secondary)]">
                          {item.current_stock <= 0
                            ? "Out of stock"
                            : `${formatQty(item.current_stock, item.unit)} ${t.overview.stockOnHand}`}
                          {item.safety_stock > 0
                            ? ` (${t.overview.minReserveLabel}: ${formatQty(item.safety_stock, item.unit)})`
                            : ""}
                        </p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => onArrangeTransfers(item.medicine_id, item.facility_id)}>
                        {item.recommended_action} <ArrowRight className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  );
                }
                const move = entry.move;
                return (
                  <div
                    key={entry.key}
                    className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 hover:bg-[var(--bg-page)]/50"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {renderCategoryPill("transfer")}
                        <StatusPill status={move.status} />
                        <span className="text-sm font-semibold text-[var(--text-primary)]">
                          {move.medicine_name} · {formatQty(move.quantity, move.unit)}
                        </span>
                      </div>
                      <p className="text-sm text-[var(--text-secondary)]">
                        {move.from_short_name} → <strong className="text-[var(--text-primary)]">{move.to_short_name}</strong>
                      </p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => onNavigate("transfers")}>
                      {t.overview.viewAllTransfers} <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                );
              })
            ) : data.priority_actions.length === 0 ? (
              <p className="p-6 text-sm text-[#2E7D5B]">{t.overview.allHealthy}</p>
            ) : (
              data.priority_actions.slice(0, 5).map((act) => (
                <div
                  key={act.id}
                  className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 hover:bg-[var(--bg-page)]/50"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {act.target_section === "transfers"
                        ? renderCategoryPill("transfer")
                        : renderTierBadge(act.severity === "critical" ? "CRITICAL" : "LOW STOCK")}
                      <span className="text-sm font-semibold text-[var(--text-primary)]">
                        {act.affected_medicine}
                      </span>
                      <span className="text-sm text-[var(--text-secondary)]">
                        {t.overview.atWord} {act.affected_facility}
                      </span>
                    </div>
                    <p className="text-sm text-[var(--text-secondary)]">{act.detail}</p>
                  </div>
                  <Button size="sm" variant="primary" onClick={() => onNavigate(act.target_section)}>
                    {act.recommended_action} <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))
            ))}

          {focusTab === "shortages" &&
            (shortageRows.length === 0 ? (
              <p className="p-6 text-sm text-[#2E7D5B]">{t.overview.noImmediateShortages}</p>
            ) : (
              shortageRows.slice(pageStart, pageStart + 6).map((item) => {
                const tier = getRiskBadgeTier(item);
                return (
                  <div
                    key={`${item.facility_id}-${item.medicine_id}`}
                    className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 hover:bg-[var(--bg-page)]/50"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        {renderTierBadge(tier)}
                        <span className="text-sm font-semibold text-[var(--text-primary)]">
                          {item.medicine_name}
                        </span>
                        <span className="text-sm text-[var(--text-secondary)]">
                          {t.overview.atWord} {item.short_facility_name}
                        </span>
                      </div>
                      <p className="text-sm text-[var(--text-secondary)]">
                        {item.current_stock <= 0
                          ? "Out of stock"
                          : `${formatQty(item.current_stock, item.unit)} ${t.overview.stockOnHand}`}
                        {item.safety_stock > 0
                          ? ` (${t.overview.minReserveLabel}: ${formatQty(item.safety_stock, item.unit)})`
                          : ""}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => onArrangeTransfers(item.medicine_id, item.facility_id)}>
                      {item.recommended_action} <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                );
              })
            ))}

          {focusTab === "transfers" &&
            (transferRows.length === 0 ? (
              <p className="p-6 text-sm text-[var(--text-secondary)]">{t.overview.noRedistributionNeeded}</p>
            ) : (
              transferRows.slice(pageStart, pageStart + 6).map((move) => {
                const canReview =
                  hasPermission("redistribution:approve") ||
                  (hasPermission("redistribution:approve_facility") &&
                    (user?.facility_id === move.from_facility_id ||
                      user?.facility_id === move.to_facility_id));
                const canExecute =
                  hasPermission("redistribution:execute") ||
                  (hasPermission("redistribution:execute_facility") &&
                    (user?.facility_id === move.from_facility_id ||
                      user?.facility_id === move.to_facility_id));
                const recEval = move.safety_assessment?.receiver;
                const transferTier: "CRITICAL" | "LOW STOCK" = recEval
                  ? getStockBadgeTier(recEval.before_stock, recEval.min_reserve ?? recEval.safety_stock ?? 0)
                  : move.recipient_severity === "critical"
                    ? "CRITICAL"
                    : "LOW STOCK";

                return (
                  <div
                    key={move.id}
                    className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 hover:bg-[var(--bg-page)]/50"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusPill status={move.status} />
                        <span className="text-sm font-semibold text-[var(--text-primary)]">
                          {move.medicine_name} · {formatQty(move.quantity, move.unit)}
                        </span>
                      </div>
                      <p className="text-sm text-[var(--text-secondary)]">
                        {move.from_short_name} → <strong className="text-[var(--text-primary)]">{move.to_short_name}</strong>
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {!move.is_persisted && hasPermission("redistribution:create") && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busyId !== null}
                          onClick={() => handleTransferAction(move)}
                        >
                          {t.overview.queueMatch}
                        </Button>
                      )}
                      {move.is_persisted && move.status === "pending" && canReview && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busyId !== null}
                          onClick={() => handleTransferAction(move)}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> {t.common.approve}
                        </Button>
                      )}
                      {move.is_persisted && (move.status === "in_transit" || move.status === "approved" || move.status === "auto_approved") && canExecute && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busyId !== null}
                          onClick={() => handleTransferAction(move)}
                        >
                          <Truck className="h-3.5 w-3.5" /> {t.common.completeTransfer}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })
            ))}
        </div>
        {activeAlertTotal > 6 && (
          <PaginationBar
            page={activePage - 1}
            pageSize={6}
            total={activeAlertTotal}
            onPageChange={(page) => setFocusPage(page + 1)}
          />
        )}
      </Card>

      {/* Network Health & Recent Activity */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              {t.overview.networkHealth}
            </h3>
            <button
              onClick={() => onOpenMore("network")}
              className="text-xs font-medium text-[var(--accent-text)] hover:underline cursor-pointer"
            >
              {t.overview.openMap}
            </button>
          </div>

          <p className="-mt-3 text-xs text-[var(--text-secondary)]">
            {t.overview.facilitiesByHealth} · {totalFac} {t.overview.totalFacilities}
          </p>

          <div className="flex items-center gap-8 text-sm">
            <div>
              <span className="text-2xl font-semibold text-[var(--accent-text)] tabular-nums">{fhs.healthy}</span>
              <span className="block text-xs text-[var(--text-secondary)]">{t.overview.healthy}</span>
            </div>
            <div>
              <span className="text-2xl font-semibold text-[#9A6012] dark:text-[#FCD34D] tabular-nums">{fhs.needs_attention}</span>
              <span className="block text-xs text-[var(--text-secondary)]">{t.overview.needsAttention}</span>
            </div>
            <div>
              <span className="text-2xl font-semibold text-[#B42D2D] dark:text-[#FCA5A5] tabular-nums">{fhs.critical}</span>
              <span className="block text-xs text-[var(--text-secondary)]">{t.overview.critical}</span>
            </div>
          </div>

          <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]">
            <div style={{ width: `${(fhs.healthy / totalFac) * 100}%` }} className="bg-[#4A786F]" />
            <div style={{ width: `${(fhs.needs_attention / totalFac) * 100}%` }} className="bg-[#D98B2B]" />
            <div style={{ width: `${(fhs.critical / totalFac) * 100}%` }} className="bg-[#D14343]" />
          </div>
        </Card>

        <Card className="p-6 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            {t.overview.recentActivity}
          </h3>
          <div className="divide-y divide-[var(--border-subtle)]">
            {data.recent_activity.slice(0, 4).map((ev) => (
              <div key={ev.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span className="truncate text-[var(--text-primary)]">
                  {humanizeAuditAction(ev.action, lang)}
                  {ev.medicine_name ? ` · ${ev.medicine_name}` : ""}
                  {ev.facility_name ? ` (${cleanFacilityName(ev.facility_name)})` : ""}
                </span>
                <span className="shrink-0 text-xs text-[var(--text-secondary)] tabular-nums">
                  {formatIndianDateTime(ev.created_at).split(",")[0]}
                </span>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

