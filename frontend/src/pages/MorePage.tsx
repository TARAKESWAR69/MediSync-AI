import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  CheckCircle2,
  FileBarChart2,
  FileText,
  Loader2,
  Lock,
  MapPin,
  PackageCheck,
  Settings,
  ShieldCheck,
  ShoppingCart,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { useI18n, type LanguageCode } from "../i18n";
import { apiGet, apiPost, getCachedApiData } from "../lib/api";
import {
  cleanFacilityName,
  formatIndianDate,
  formatIndianDateTime,
  formatINR,
  formatQty,
  humanizeAuditAction,
} from "../lib/utils";
import type { AlertItem, ImpactMetrics, MoreSubSection, NavSection } from "../types/api";
import { NetworkMap, type NetworkLink, type NetworkNode } from "../components/map/NetworkMap";
import { AlertCard } from "../components/ui/AlertCard";
import {
  AlertActionToast,
  buildAlertResolutionToast,
  type AlertResolutionToastData,
} from "../components/ui/AlertActionToast";
import { POReceiptModal, type POReceiptData } from "../components/ui/POReceiptModal";
import {
  Button,
  Card,
  ErrorBanner,
  LoadingState,
} from "../components/ui/Primitives";

interface ProcurementRec {
  facility_id: string;
  facility_name: string;
  facility_city?: string;
  facility_state?: string;
  medicine_id: string;
  medicine_name: string;
  unit: string;
  unit_cost_inr?: number;
  supplier_id?: string;
  supplier_name?: string;
  supplier_lead_time_days?: number;
  current_stock: number;
  recommended_reorder_date: string;
  suggested_quantity: number;
  estimated_cost_inr: number;
  reason: string;
}

interface PurchaseOrderRecord {
  id: string;
  po_number?: string;
  facility_id: string;
  facility_name: string;
  facility_city?: string;
  facility_state?: string;
  medicine_id: string;
  medicine_name: string;
  unit: string;
  quantity_ordered: number;
  unit_cost_inr?: number;
  total_cost_inr?: number;
  supplier_name: string;
  order_date: string;
  lead_time_days?: number;
  expected_delivery_date: string;
  status: string;
  current_stock?: number;
  reason?: string;
  notes?: string;
}

interface ProcurementPayload {
  recommendations: ProcurementRec[];
  open_orders?: PurchaseOrderRecord[];
}

interface PolicyState {
  emergency_auto_approval: boolean;
  auto_approval_max_units: number;
  min_transfer_shelf_life_days: number;
  safety_boundary: string;
}

interface AuditEntry {
  id: string;
  username: string;
  action: string;
  reason: string;
  created_at: string;
}

export function MorePage({
  activeSub,
  onSelectSub,
  horizonDays,
  onChangeHorizon,
  refreshKey,
  onMutated,
  isSectionActive = true,
  onViewInInventory,
  onNavigateTarget,
}: {
  activeSub: MoreSubSection | null;
  onSelectSub: (sub: MoreSubSection | null) => void;
  horizonDays: number;
  onChangeHorizon: (d: number) => void;
  refreshKey: number;
  onMutated: () => void;
  isSectionActive?: boolean;
  onViewInInventory?: (medicineName: string, facilityName?: string) => void;
  onNavigateTarget?: (sec: NavSection, subTab?: "stock" | "expiry" | "quality") => void;
}) {
  const { hasPermission, user } = useAuth();
  const { dark, toggleDark } = useTheme();
  const { lang, setLang, t } = useI18n();

  const topologyPath = `/api/network/topology?horizon_days=${horizonDays}`;
  const overviewPath = `/api/overview?horizon_days=${horizonDays}`;
  const cachedProc = getCachedApiData<ProcurementPayload>("/api/procurement/recommendations");
  const cachedImpact = getCachedApiData<{ impact?: ImpactMetrics }>(overviewPath)?.impact ?? null;
  const cachedAlerts = getCachedApiData<AlertItem[]>("/api/alerts");
  const cachedTopology = getCachedApiData<{ nodes: NetworkNode[]; links: NetworkLink[] }>(topologyPath);
  const cachedPolicy = getCachedApiData<PolicyState>("/api/admin/settings");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [proc, setProc] = useState<ProcurementPayload | null>(() =>
    cachedProc && Array.isArray(cachedProc.recommendations) ? cachedProc : null
  );
  const [activePoReceipt, setActivePoReceipt] = useState<POReceiptData | null>(null);
  const [busyPoKey, setBusyPoKey] = useState<string | null>(null);
  const [recentlyReceivedMap, setRecentlyReceivedMap] = useState<
    Record<
      string,
      {
        previousStock: number;
        newStock: number;
        unit: string;
        quantityReceived: number;
        medicineName: string;
        facilityName: string;
      }
    >
  >({});
  const [receiveToast, setReceiveToast] = useState<{
    message: string;
    medicineName: string;
    facilityName: string;
  } | null>(null);
  const [alertToast, setAlertToast] = useState<AlertResolutionToastData | null>(null);

  useEffect(() => {
    if (!receiveToast) return;
    const timer = window.setTimeout(() => setReceiveToast(null), 9000);
    return () => window.clearTimeout(timer);
  }, [receiveToast]);

  useEffect(() => {
    if (!alertToast) return;
    const timer = window.setTimeout(() => setAlertToast(null), 8000);
    return () => window.clearTimeout(timer);
  }, [alertToast]);
  const [impact, setImpact] = useState<ImpactMetrics | null>(() => cachedImpact);
  const [alerts, setAlerts] = useState<AlertItem[]>(() => (Array.isArray(cachedAlerts) ? cachedAlerts : []));
  const [alertsLoaded, setAlertsLoaded] = useState(() => Array.isArray(cachedAlerts));
  const [topology, setTopology] = useState<{ nodes: NetworkNode[]; links: NetworkLink[] } | null>(() =>
    cachedTopology && Array.isArray(cachedTopology.nodes) ? cachedTopology : null
  );
  const [selectedNode, setSelectedNode] = useState<NetworkNode | null>(() => {
    if (cachedTopology && Array.isArray(cachedTopology.nodes) && cachedTopology.nodes.length > 0) {
      return cachedTopology.nodes.find((n) => n.critical > 0) || cachedTopology.nodes[0];
    }
    return null;
  });
  const [policy, setPolicy] = useState<PolicyState | null>(() => cachedPolicy ?? null);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [users, setUsers] = useState<Record<string, unknown>[]>([]);
  const [confirmToggle, setConfirmToggle] = useState<boolean | null>(null);
  const [toggleReason, setToggleReason] = useState("Authorized Network Administrator policy update");
  const [capInput, setCapInput] = useState(() =>
    cachedPolicy ? String(cachedPolicy.auto_approval_max_units) : "800"
  );
  const [shelfInput, setShelfInput] = useState(() =>
    cachedPolicy ? String(cachedPolicy.min_transfer_shelf_life_days) : "14"
  );

  const hasSubData =
    (activeSub === "procurement" && Boolean(proc)) ||
    (activeSub === "reports" && Boolean(impact)) ||
    (activeSub === "alerts" && alertsLoaded) ||
    (activeSub === "network" && Boolean(topology)) ||
    (activeSub === "admin" && Boolean(policy)) ||
    activeSub === "settings";

  useEffect(() => {
    if (!activeSub) {
      setLoading(false);
      return;
    }
    if (!hasSubData) setLoading(true);
    setError(null);
    let task: Promise<void> = Promise.resolve();
    if (activeSub === "procurement") {
      task = apiGet<ProcurementPayload>("/api/procurement/recommendations").then((r) =>
        setProc(r.data)
      );
    } else if (activeSub === "reports") {
      task = apiGet<{ impact: ImpactMetrics }>(`/api/overview?horizon_days=${horizonDays}`).then((r) =>
        setImpact(r.data.impact)
      );
    } else if (activeSub === "alerts") {
      task = apiGet<AlertItem[]>("/api/alerts").then((r) => {
        setAlerts(Array.isArray(r.data) ? r.data : []);
        setAlertsLoaded(true);
      });
    } else if (activeSub === "network") {
      task = apiGet<{ nodes: NetworkNode[]; links: NetworkLink[] }>(
        `/api/network/topology?horizon_days=${horizonDays}`
      ).then((r) => {
        setTopology(r.data);
        if (!selectedNode && r.data.nodes.length > 0) {
          setSelectedNode(r.data.nodes.find((n) => n.critical > 0) || r.data.nodes[0]);
        }
      });
    } else if (activeSub === "admin" || activeSub === "settings") {
      const reqs: Promise<void>[] = [
        apiGet<PolicyState>("/api/admin/settings").then((r) => {
          setPolicy(r.data);
          setCapInput(String(r.data.auto_approval_max_units));
          setShelfInput(String(r.data.min_transfer_shelf_life_days));
        }),
      ];
      if (activeSub === "admin" && hasPermission("audit:read")) {
        reqs.push(apiGet<{ items: AuditEntry[] }>("/api/admin/audit?limit=40").then((r) => setAudit(r.data.items)));
      }
      if (activeSub === "admin" && hasPermission("admin:users")) {
        reqs.push(apiGet<Record<string, unknown>[]>("/api/admin/users").then((r) => setUsers(r.data)));
      }
      task = Promise.all(reqs).then(() => {});
    }
    task
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load section."))
      .finally(() => setLoading(false));
  }, [activeSub, horizonDays, refreshKey]);

  const toReceiptData = (po: PurchaseOrderRecord): POReceiptData => {
    const qty = Math.max(1, Number(po.quantity_ordered) || 0);
    const total = Number(po.total_cost_inr) || 0;
    const unitRate = Number(po.unit_cost_inr) || Math.round((total / qty) * 100) / 100;
    return {
      po_number: po.po_number || po.id,
      facility_id: po.facility_id,
      facility_name: po.facility_name,
      facility_city: po.facility_city,
      facility_state: po.facility_state,
      medicine_id: po.medicine_id,
      medicine_name: po.medicine_name,
      unit: po.unit,
      quantity_ordered: po.quantity_ordered,
      unit_cost_inr: unitRate,
      total_cost_inr: total || Math.round(unitRate * qty * 100) / 100,
      supplier_name: po.supplier_name,
      order_date: po.order_date,
      lead_time_days: po.lead_time_days,
      expected_delivery_date: po.expected_delivery_date,
      status: po.status,
      reason: po.reason || po.notes,
    };
  };

  const refreshProcurement = async () => {
    const res = await apiGet<ProcurementPayload>("/api/procurement/recommendations");
    setProc(res.data);
  };

  const handlePlaceOrder = async (rec: ProcurementRec) => {
    const rowKey = `${rec.facility_id}-${rec.medicine_id}`;
    setFeedback(null);
    setBusyPoKey(rowKey);
    try {
      const res = await apiPost<Record<string, unknown>>("/api/procurement/orders", {
        facility_id: rec.facility_id,
        medicine_id: rec.medicine_id,
        quantity_ordered: rec.suggested_quantity,
        notes: rec.reason,
      });
      const poNumber = String(res.po_number || res.po_id || "");
      const leadDays = Number(res.lead_time_days ?? rec.supplier_lead_time_days ?? 0);
      const unitRate = Number(
        res.unit_cost_inr ??
          rec.unit_cost_inr ??
          Math.round((rec.estimated_cost_inr / Math.max(rec.suggested_quantity, 1)) * 100) / 100
      );
      const totalCost = Number(res.total_cost_inr ?? rec.estimated_cost_inr);
      setActivePoReceipt({
        po_number: poNumber,
        facility_id: String(res.facility_id || rec.facility_id),
        facility_name: String(res.facility_name || rec.facility_name),
        facility_city: String(res.facility_city || rec.facility_city || ""),
        facility_state: String(res.facility_state || rec.facility_state || ""),
        medicine_id: String(res.medicine_id || rec.medicine_id),
        medicine_name: String(res.medicine_name || rec.medicine_name),
        unit: String(res.unit || rec.unit),
        quantity_ordered: Number(res.quantity_ordered || rec.suggested_quantity),
        unit_cost_inr: unitRate,
        total_cost_inr: totalCost,
        supplier_name: String(res.supplier_name || rec.supplier_name || "Approved Vendor"),
        order_date: String(res.order_date || rec.recommended_reorder_date),
        lead_time_days: leadDays || undefined,
        expected_delivery_date: String(res.expected_delivery_date || rec.recommended_reorder_date),
        status: String(res.status || "open"),
        reason: String(res.reason || rec.reason),
      });
      setFeedback(
        `Placed purchase order ${poNumber} for ${formatQty(rec.suggested_quantity, rec.unit)} at ${cleanFacilityName(rec.facility_name)}.`
      );
      await refreshProcurement();
      window.dispatchEvent(new Event("medisync-data-mutated"));
      onMutated();
    } catch (err) {
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Order failed.");
    } finally {
      setBusyPoKey(null);
    }
  };

  const handleReceiveShipment = async (po: PurchaseOrderRecord) => {
    const poId = po.po_number || po.id;
    setFeedback(null);
    setBusyPoKey(poId);
    try {
      const [res] = await Promise.all([
        apiPost<{
          po_id: string;
          quantity_received: number;
          previous_stock: number;
          new_stock: number;
          unit: string;
          resolved_alerts?: string[];
        }>(`/api/procurement/orders/${encodeURIComponent(poId)}/receive`, {}),
        new Promise((resolve) => window.setTimeout(resolve, 400)),
      ]);
      const facilityLabel = cleanFacilityName(po.facility_name);
      setRecentlyReceivedMap((prev) => ({
        ...prev,
        [poId]: {
          previousStock: res.previous_stock,
          newStock: res.new_stock,
          unit: res.unit,
          quantityReceived: res.quantity_received,
          medicineName: po.medicine_name,
          facilityName: po.facility_name,
        },
      }));
      setReceiveToast({
        message: `✓ Received ${formatQty(res.quantity_received, res.unit)} for ${res.po_id}. Updated ${po.medicine_name} stock at ${facilityLabel} (${res.previous_stock} → ${res.new_stock}) in Inventory.`,
        medicineName: po.medicine_name,
        facilityName: po.facility_name,
      });
      await refreshProcurement();
      window.dispatchEvent(new Event("medisync-data-mutated"));
      onMutated();
    } catch (err) {
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Shipment receipt failed.");
    } finally {
      setBusyPoKey(null);
    }
  };

  const handleAlertStatus = async (id: string, status: "acknowledged" | "resolved") => {
    const targetAlert = alerts.find((a) => a.id === id);
    if (status === "resolved") {
      await Promise.all([
        apiPost(`/api/alerts/${id}/status`, { status }),
        new Promise((resolve) => window.setTimeout(resolve, 300)),
      ]);
      setAlerts((prev) =>
        prev.map((a) => (a.id === id ? { ...a, status: "resolved" } : a))
      );
      if (targetAlert) {
        setAlertToast(buildAlertResolutionToast(targetAlert));
      }
      window.dispatchEvent(new CustomEvent("medisync-data-mutated"));
      window.setTimeout(() => {
        setAlerts((prev) => prev.filter((a) => a.id !== id));
      }, 1500);
    } else {
      await apiPost(`/api/alerts/${id}/status`, { status });
      setAlerts((prev) =>
        prev.map((a) => (a.id === id ? { ...a, status: "acknowledged" } : a))
      );
      window.dispatchEvent(new CustomEvent("medisync-data-mutated"));
    }
  };

  const submitAutoApprovalToggle = async () => {
    if (confirmToggle === null) return;
    try {
      const res = await apiPost<{ message: string; policy: PolicyState }>("/api/admin/auto-approval", {
        enabled: confirmToggle,
        reason: toggleReason,
      });
      setFeedback(res.message);
      setPolicy(res.policy);
      setConfirmToggle(null);
      onMutated();
    } catch (err) {
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Failed.");
    }
  };

  const saveAdminSettings = async () => {
    try {
      await apiPost(
        "/api/admin/settings",
        {
          auto_approval_max_units: Number(capInput),
          min_transfer_shelf_life_days: Number(shelfInput),
          reason: "Updated network threshold settings",
        },
        "PUT"
      );
      setFeedback("Saved settings.");
    } catch (err) {
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Save failed.");
    }
  };

  const tiles: { id: MoreSubSection; title: string; desc: string; icon: React.ReactNode; show: boolean }[] = [
    { id: "procurement", title: t.moreMenu.procurement, desc: t.moreMenu.procurementDesc, icon: <ShoppingCart className="h-5 w-5 text-[var(--accent-primary)]" />, show: true },
    { id: "reports", title: t.moreMenu.reports, desc: t.moreMenu.reportsDesc, icon: <FileBarChart2 className="h-5 w-5 text-[#16845B]" />, show: user?.role !== "pharmacist" },
    { id: "alerts", title: t.moreMenu.alerts, desc: t.moreMenu.alertsDesc, icon: <Bell className="h-5 w-5 text-[#D99A32]" />, show: true },
    { id: "network", title: t.moreMenu.network, desc: t.moreMenu.networkDesc, icon: <MapPin className="h-5 w-5 text-[var(--accent-primary)]" />, show: true },
    { id: "admin", title: t.moreMenu.admin, desc: t.moreMenu.adminDesc, icon: <ShieldCheck className="h-5 w-5 text-[var(--accent-primary)]" />, show: hasPermission("audit:read") || hasPermission("admin:auto_approval") },
    { id: "settings", title: t.moreMenu.settings, desc: t.moreMenu.settingsDesc, icon: <Settings className="h-5 w-5 text-[var(--text-secondary)]" />, show: true },
  ];

  // Clean 6-Tile Menu Landing View
  if (!activeSub) {
    return (
      <div className="space-y-4">
        <div>
          <h2 className="text-xl font-bold text-[var(--text-primary)]">{t.nav.more}</h2>
          <p className="text-xs text-[var(--text-secondary)]">{t.more.chooseTool}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tiles
            .filter((tile) => tile.show)
            .map((tile) => (
              <button
                key={tile.id}
                onClick={() => onSelectSub(tile.id)}
                className="flex flex-col items-start gap-2 rounded-2xl border border-[var(--border-subtle)] bg-white/95 shadow-[0_8px_24px_-12px_rgba(16,52,42,0.08)] dark:border-zinc-800/80 dark:bg-zinc-900/95 p-5 text-left transition-colors hover:border-[var(--accent-primary)] cursor-pointer"
              >
                <div className="rounded-lg bg-[var(--bg-page)] p-2.5">{tile.icon}</div>
                <h3 className="text-sm font-bold text-[var(--text-primary)]">{tile.title}</h3>
                <p className="text-xs text-[var(--text-secondary)]">{tile.desc}</p>
              </button>
            ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <button
        onClick={() => {
          setFeedback(null);
          onSelectSub(null);
        }}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> {t.common.backTo} {t.nav.more}
      </button>

      {feedback && (
        <div className="rounded-lg border border-[var(--accent-primary)]/40 bg-[var(--accent-soft)] px-3 py-2 text-xs">
          {feedback}
        </div>
      )}

      {loading && !hasSubData && <LoadingState />}
      {error && !hasSubData && <ErrorBanner message={error} />}

      {activeSub === "procurement" && proc && (() => {
        const activeOrders = (proc.open_orders || []).filter((po) => {
          const poNum = po.po_number || po.id;
          return po.status === "open" || po.status === "in_transit" || Boolean(recentlyReceivedMap[poNum]);
        });
        const deliveredOrders = (proc.open_orders || []).filter(
          (po) => po.status === "received" && !recentlyReceivedMap[po.po_number || po.id]
        );
        const canCreate = hasPermission("procurement:create");

        return (
          <div className="space-y-4">
            <Card className="p-0 overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-4 py-3">
                <h3 className="text-sm font-bold text-[var(--text-primary)]">{t.more.procurementTitle}</h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{t.more.procurementSubtitle}</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-secondary)]">
                    <tr>
                      <th scope="col" className="py-3 px-3">{t.inventory.colMedicine}</th>
                      <th scope="col" className="py-3 px-3">{t.inventory.colFacility}</th>
                      <th scope="col" className="py-3 px-3">{t.inventory.currentStock}</th>
                      <th scope="col" className="py-3 px-3">{t.more.orderQty}</th>
                      <th scope="col" className="py-3 px-3">{t.more.unitPrice}</th>
                      <th scope="col" className="py-3 px-3">{t.more.estimatedCost}</th>
                      <th scope="col" className="py-3 px-3">{t.more.leadTime}</th>
                      <th scope="col" className="py-3 px-3">{t.more.reason}</th>
                      <th scope="col" className="py-3 px-3">{t.more.action}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {activeOrders.map((po) => {
                      const poNumber = po.po_number || po.id;
                      const recInfo = recentlyReceivedMap[poNumber];
                      const isJustReceived = Boolean(recInfo);
                      const isReceiving = busyPoKey === poNumber;
                      const unitRate =
                        Number(po.unit_cost_inr) ||
                        Math.round(((Number(po.total_cost_inr) || 0) / Math.max(po.quantity_ordered, 1)) * 100) /
                          100;
                      const totalCost =
                        Number(po.total_cost_inr) || Math.round(unitRate * po.quantity_ordered * 100) / 100;
                      const leadDays = Number(po.lead_time_days) || 0;
                      return (
                        <tr key={poNumber} className="bg-emerald-500/[0.03]">
                          <td className="py-3 px-3 font-semibold">{po.medicine_name}</td>
                          <td className="py-3 px-3">{cleanFacilityName(po.facility_name)}</td>
                          <td className="py-3 px-3">
                            {isJustReceived ? (
                              <div className="inline-block rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-bold text-emerald-700 dark:text-emerald-300 animate-pulse tabular-nums">
                                {formatQty(recInfo.newStock, recInfo.unit)}
                              </div>
                            ) : (
                              <>
                                <div>{formatQty(po.current_stock ?? 0, po.unit)}</div>
                                <span className="mt-1 inline-block rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-semibold text-blue-700 dark:text-blue-300">
                                  +{po.quantity_ordered.toLocaleString("en-IN")} {t.more.onOrderSuffix}
                                </span>
                              </>
                            )}
                          </td>
                          <td className="py-3 px-3 font-bold">{formatQty(po.quantity_ordered, po.unit)}</td>
                          <td className="py-3 px-3 whitespace-nowrap">{formatINR(unitRate, true)}</td>
                          <td className="py-3 px-3 font-semibold">{formatINR(totalCost, true)}</td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div>{leadDays > 0 ? `${leadDays}${t.more.deliverySuffix}` : "—"}</div>
                            <div className="text-[10px] text-[var(--text-secondary)]">
                              ETA {formatIndianDate(po.expected_delivery_date)}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-[var(--text-secondary)]">
                            {po.reason || po.notes || `${po.supplier_name}`}
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex flex-col items-start gap-1.5">
                              <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                                {isJustReceived ? "Received" : t.more.orderedPrefix} • {poNumber}
                              </span>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setActivePoReceipt(toReceiptData(po))}
                                >
                                  <FileText className="h-3 w-3" />
                                  {t.more.viewReceipt}
                                </Button>
                                {isJustReceived ? (
                                  <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                    ✓ Added to Inventory
                                  </span>
                                ) : (
                                  canCreate && (
                                    <Button
                                      size="sm"
                                      variant="primary"
                                      disabled={isReceiving}
                                      onClick={() => handleReceiveShipment(po)}
                                    >
                                      {isReceiving ? (
                                        <>
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                          Receiving...
                                        </>
                                      ) : (
                                        <>
                                          <PackageCheck className="h-3 w-3" />
                                          {t.more.receiveShipment}
                                        </>
                                      )}
                                    </Button>
                                  )
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      );
                    })}

                    {proc.recommendations.slice(0, 12).map((r) => {
                      const rowKey = `${r.facility_id}-${r.medicine_id}`;
                      const unitRate =
                        Number(r.unit_cost_inr) ||
                        Math.round((r.estimated_cost_inr / Math.max(r.suggested_quantity, 1)) * 100) / 100;
                      const leadDays = Number(r.supplier_lead_time_days) || 0;
                      return (
                        <tr key={rowKey}>
                          <td className="py-3 px-3 font-semibold">{r.medicine_name}</td>
                          <td className="py-3 px-3">{cleanFacilityName(r.facility_name)}</td>
                          <td className="py-3 px-3">{formatQty(r.current_stock, r.unit)}</td>
                          <td className="py-3 px-3 font-bold">{formatQty(r.suggested_quantity, r.unit)}</td>
                          <td className="py-3 px-3 whitespace-nowrap">{formatINR(unitRate, true)}</td>
                          <td className="py-3 px-3 font-semibold">{formatINR(r.estimated_cost_inr, true)}</td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div>{leadDays > 0 ? `${leadDays}${t.more.deliverySuffix}` : formatIndianDate(r.recommended_reorder_date)}</div>
                            <div className="text-[10px] text-[var(--text-secondary)]">
                              {formatIndianDate(r.recommended_reorder_date)}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-[var(--text-secondary)]">{r.reason}</td>
                          <td className="py-3 px-3">
                            {canCreate ? (
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={busyPoKey === rowKey}
                                onClick={() => handlePlaceOrder(r)}
                              >
                                {busyPoKey === rowKey ? "..." : t.more.placeOrder}
                              </Button>
                            ) : (
                              <span className="text-[11px] text-[var(--text-secondary)]">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}

                    {activeOrders.length === 0 && proc.recommendations.length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-6 px-3 text-center text-xs text-[var(--text-secondary)]">
                          {t.more.emptyProcurement}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>

            {deliveredOrders.length > 0 && (
              <Card className="p-4">
                <p className="mb-2 text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                  {t.more.deliveredLabel} ({deliveredOrders.length})
                </p>
                <div className="flex flex-wrap gap-2">
                  {deliveredOrders.slice(0, 8).map((po) => {
                    const poNumber = po.po_number || po.id;
                    return (
                      <button
                        key={poNumber}
                        type="button"
                        onClick={() => setActivePoReceipt(toReceiptData(po))}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] hover:border-[var(--accent)]"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        <span className="font-mono font-semibold">{poNumber}</span>
                        <span className="text-[var(--text-secondary)]">
                          · {po.medicine_name} ({formatQty(po.quantity_ordered, po.unit)})
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Card>
            )}
          </div>
        );
      })()}

      {activeSub === "reports" && impact && (() => {
        const netSavings = impact.completed_impact.net_simulated_savings_inr;
        const isNegativeNet = netSavings < 0;
        const breakdownRows = impact.completed_transfers_breakdown || [];
        return (
          <div className="space-y-5">
            <div>
              <h2 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                Savings &amp; Impact
              </h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                Financial value preserved through inter-facility transfers and prevented stockouts.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Card className="p-5 sm:col-span-2 lg:col-span-4">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs text-[var(--text-secondary)]">Net savings from completed workflows</p>
                  {isNegativeNet && (
                    <span className="inline-flex items-center rounded-full bg-[#FCEAEA] px-2 py-0.5 text-[11px] font-semibold text-[#DC2626] dark:bg-red-950/60 dark:text-red-400">
                      Net Cost Impact
                    </span>
                  )}
                </div>
                <p
                  className={`mt-1.5 text-2xl font-bold tabular-nums ${
                    isNegativeNet
                      ? "text-[#DC2626] dark:text-red-400"
                      : "text-[#059669] dark:text-emerald-400"
                  }`}
                >
                  {formatINR(netSavings, true)}
                </p>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">{impact.formulas.net_simulated_savings}</p>
              </Card>
              <Card className="p-5">
                <p className="text-xs text-[var(--text-secondary)]">{t.more.completedTransfers}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums">
                  {impact.completed_impact.simulated_transfers_completed}
                </p>
              </Card>
              <Card className="p-5">
                <p className="text-xs text-[var(--text-secondary)]">{t.more.emergencySpendAvoided}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-[#059669] dark:text-emerald-400">
                  {formatINR(impact.completed_impact.emergency_procurement_premium_avoided_inr, true)}
                </p>
              </Card>
              <Card className="p-5">
                <p className="text-xs text-[var(--text-secondary)]">{t.more.expiryValueRescued}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--accent-text)]">
                  {formatINR(impact.completed_impact.expiry_value_saved_inr, true)}
                </p>
              </Card>
              <Card className="p-5">
                <p className="text-xs text-[var(--text-secondary)]">{t.more.estimatedTransportCost}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums">
                  {formatINR(impact.completed_impact.estimated_transport_cost_inr, true)}
                </p>
              </Card>
            </div>

            <Card className="p-0 overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-5 py-3.5">
                <h3 className="text-sm font-bold text-[var(--text-primary)]">
                  Completed Transfers Breakdown ({breakdownRows.length})
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Itemized value saved and courier transport cost per completed inter-facility transfer.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-secondary)]">
                    <tr>
                      <th scope="col" className="py-3 px-4">Transfer ID</th>
                      <th scope="col" className="py-3 px-4">Medicine &amp; Qty</th>
                      <th scope="col" className="py-3 px-4">Route (From → To)</th>
                      <th scope="col" className="py-3 px-4">Value Saved (Expiry + Emergency)</th>
                      <th scope="col" className="py-3 px-4">Transport Cost</th>
                      <th scope="col" className="py-3 px-4">Net Savings</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {breakdownRows.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 px-4 text-center text-[var(--text-secondary)]">
                          No completed transfers recorded yet.
                        </td>
                      </tr>
                    ) : (
                      breakdownRows.map((row) => {
                        const rowNeg = row.net_savings_inr < 0;
                        return (
                          <tr key={row.transfer_id}>
                            <td className="py-3 px-4 font-mono font-semibold text-[var(--text-primary)] whitespace-nowrap">
                              {row.transfer_id}
                            </td>
                            <td className="py-3 px-4">
                              <span className="font-semibold text-[var(--text-primary)]">{row.medicine_name}</span>
                              <span className="block text-[11px] text-[var(--text-secondary)] tabular-nums">
                                {formatQty(row.quantity_transferred, row.unit)}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-[var(--text-secondary)]">
                              {cleanFacilityName(row.donor_facility_name)} → {cleanFacilityName(row.recipient_facility_name)}
                            </td>
                            <td className="py-3 px-4 tabular-nums">
                              <span className="font-semibold text-[var(--text-primary)]">
                                {formatINR(row.value_saved_inr, true)}
                              </span>
                              <span className="block text-[10px] text-[var(--text-secondary)]">
                                {formatINR(row.expiry_value_saved_inr, true)} + {formatINR(row.emergency_premium_avoided_inr, true)}
                              </span>
                            </td>
                            <td className="py-3 px-4 tabular-nums text-[var(--text-secondary)]">
                              {formatINR(row.transport_cost_inr, true)}
                            </td>
                            <td
                              className={`py-3 px-4 font-bold tabular-nums whitespace-nowrap ${
                                rowNeg
                                  ? "text-[#DC2626] dark:text-red-400"
                                  : "text-[#059669] dark:text-emerald-400"
                              }`}
                            >
                              {formatINR(row.net_savings_inr, true)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        );
      })()}

      {activeSub === "alerts" && (alertsLoaded || !loading) && (
        <Card className="space-y-3">
          <h3 className="text-sm font-bold text-[var(--text-primary)]">
            {t.moreMenu.alerts} ({alerts.filter((a) => a.status !== "resolved").length})
          </h3>
          {alerts.length === 0 ? (
            <p className="py-4 text-center text-xs text-[var(--text-secondary)]">{t.header.noActiveAlerts}</p>
          ) : (
            <div className="space-y-2.5">
              {alerts.map((al) => (
                <AlertCard key={al.id} alert={al} onAction={handleAlertStatus} />
              ))}
            </div>
          )}
        </Card>
      )}

      {activeSub === "network" && topology && (
        <div className="grid gap-4 lg:grid-cols-12">
          <Card className="lg:col-span-8">
            <NetworkMap
              nodes={topology.nodes}
              links={topology.links}
              selectedId={selectedNode?.id || null}
              onSelectFacility={setSelectedNode}
              isActive={isSectionActive && activeSub === "network"}
            />
          </Card>
          <Card className="lg:col-span-4 space-y-2 text-xs">
            {selectedNode ? (
              <>
                <h3 className="text-sm font-bold text-[var(--text-primary)]">{cleanFacilityName(selectedNode.name)}</h3>
                <p className="text-[var(--text-secondary)]">{selectedNode.city}, {selectedNode.state}</p>
                <p>{t.more.dailyPatients}: <strong>{selectedNode.daily_patient_load}</strong></p>
                <p>{t.more.coldChain}: <strong>{selectedNode.has_cold_chain ? t.common.yes : t.common.no}</strong></p>
              </>
            ) : (
              <p className="text-[var(--text-secondary)]">{t.more.selectFacilityMap}</p>
            )}
          </Card>
        </div>
      )}

      {activeSub === "admin" && (Boolean(policy) || !loading) && (
        <div className="space-y-4">
          {policy && (
            <Card className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold">{t.more.autoApprovalPolicy}</h3>
                  <p className="text-xs text-[var(--text-secondary)]">{policy.safety_boundary}</p>
                </div>
                {hasPermission("admin:auto_approval") ? (
                  <Button size="sm" variant={policy.emergency_auto_approval ? "danger" : "secondary"} onClick={() => setConfirmToggle(!policy.emergency_auto_approval)}>
                    {policy.emergency_auto_approval ? t.more.turnOff : t.more.turnOn}
                  </Button>
                ) : (
                  <span className="text-xs text-[var(--text-secondary)]">
                    <Lock className="mr-1 inline h-3.5 w-3.5" /> {t.more.networkAdminOnly}
                  </span>
                )}
              </div>
              {confirmToggle !== null && (
                <div className="rounded-lg border border-[#D99A32] bg-[#D99A32]/10 p-3 space-y-2 text-xs">
                  <p className="font-bold">
                    <AlertTriangle className="mr-1 inline h-4 w-4 text-[#D99A32]" />
                    {t.more.confirmTogglePrefix} {confirmToggle ? t.common.on : t.common.off}?
                  </p>
                  <input type="text" value={toggleReason} onChange={(e) => setToggleReason(e.target.value)} className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-xs text-[var(--text-primary)]" />
                  <div className="flex gap-2">
                    <Button size="sm" variant="primary" onClick={submitAutoApprovalToggle}>
                      <CheckCircle2 className="h-3.5 w-3.5" /> {t.common.confirm}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setConfirmToggle(null)}>
                      {t.common.cancel}
                    </Button>
                  </div>
                </div>
              )}
            </Card>
          )}
          {hasPermission("admin:users") && (
            <Card className="text-xs space-y-1.5">
              <h3 className="text-sm font-bold mb-2">{t.more.teamAccounts}</h3>
              {users.map((u) => (
                <div key={String(u.id)} className="flex justify-between border-b border-[var(--border-subtle)] py-1.5">
                  <span><strong>{String(u.full_name)}</strong> ({String(u.username)})</span>
                  <span className="text-[var(--accent-text)]">{String(u.role_label)}</span>
                </div>
              ))}
            </Card>
          )}
          {hasPermission("audit:read") && (
            <Card className="overflow-x-auto text-xs">
              <h3 className="text-sm font-bold mb-2">{t.more.auditHistory}</h3>
              <table className="w-full text-left">
                <thead className="border-b border-[var(--border-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="py-2 pr-3">{t.inventory.colDate}</th>
                    <th className="py-2 pr-3">{t.more.userCol}</th>
                    <th className="py-2 pr-3">{t.more.actionCol}</th>
                    <th className="py-2">{t.more.reason}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {audit.slice(0, 20).map((ev) => (
                    <tr key={ev.id}>
                      <td className="py-2 pr-3 whitespace-nowrap text-[var(--text-secondary)]">{formatIndianDateTime(ev.created_at)}</td>
                      <td className="py-2 pr-3">{ev.username}</td>
                      <td className="py-2 pr-3">{humanizeAuditAction(ev.action, lang)}</td>
                      <td className="py-2 text-[var(--text-secondary)]">{ev.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </div>
      )}

      {activeSub === "settings" && (Boolean(policy) || !loading) && (
        <Card className="space-y-4 text-xs">
          <h3 className="text-base font-bold text-[var(--text-primary)]">{t.more.settingsTitle}</h3>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="block font-semibold mb-1">{t.more.languageLabel}</label>
              <select
                aria-label="Language"
                value={lang}
                onChange={(e) => setLang(e.target.value as LanguageCode)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-[var(--text-primary)]"
              >
                <option value="en">English</option>
                <option value="hi">हिन्दी (Hindi)</option>
                <option value="te">తెలుగు (Telugu)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{t.more.appearanceLabel}</label>
              <Button size="sm" variant="outline" onClick={toggleDark}>
                {dark ? t.more.switchToLight : t.more.switchToDark}
              </Button>
            </div>
            <div>
              <label className="block font-semibold mb-1">{t.more.forecastWindowLabel}</label>
              <select
                value={horizonDays}
                onChange={(e) => onChangeHorizon(Number(e.target.value))}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-[var(--text-primary)]"
              >
                <option value={1}>{t.more.win24h}</option>
                <option value={3}>{t.more.win3d}</option>
                <option value={7}>{t.more.win7d}</option>
                <option value={10}>{t.more.win10d}</option>
              </select>
            </div>
          </div>

          {hasPermission("admin:settings") && policy && (
            <div className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
              <p className="font-bold">{t.more.transferThresholds}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block mb-1">{t.more.autoApprovalCap}</label>
                  <input type="number" min="50" max="5000" value={capInput} onChange={(e) => setCapInput(e.target.value)} className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-[var(--text-primary)]" />
                </div>
                <div>
                  <label className="block mb-1">{t.more.minShelfLife}</label>
                  <input type="number" min="3" max="90" value={shelfInput} onChange={(e) => setShelfInput(e.target.value)} className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-2 text-[var(--text-primary)]" />
                </div>
              </div>
              <Button size="sm" variant="secondary" onClick={saveAdminSettings}>
                {t.more.saveSettings}
              </Button>
            </div>
          )}
        </Card>
      )}
      <POReceiptModal order={activePoReceipt} onClose={() => setActivePoReceipt(null)} />

      <AlertActionToast
        toast={alertToast}
        onNavigate={(sec, subTab) => {
          if (onNavigateTarget) {
            onNavigateTarget(sec, subTab);
          }
        }}
        onDismiss={() => setAlertToast(null)}
      />

      {receiveToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-[120] flex max-w-md flex-wrap items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-[#16845B] px-4 py-3 text-xs font-medium text-white shadow-2xl"
        >
          <span className="flex-1 leading-relaxed">{receiveToast.message}</span>
          {onViewInInventory && (
            <button
              type="button"
              onClick={() => {
                const { medicineName, facilityName } = receiveToast;
                setReceiveToast(null);
                onViewInInventory(medicineName, facilityName);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-xs font-semibold text-white hover:bg-white/25 cursor-pointer"
            >
              View in Inventory <ArrowRight className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setReceiveToast(null)}
            aria-label="Dismiss notification"
            className="rounded px-1.5 py-0.5 text-xs text-white/80 hover:bg-white/15 hover:text-white cursor-pointer"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
