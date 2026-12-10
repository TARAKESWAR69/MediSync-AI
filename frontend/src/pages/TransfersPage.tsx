import { useEffect, useState } from "react";
import { ArrowRight, CheckCircle2, ChevronDown, ChevronUp, Play, Truck, XCircle } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useI18n } from "../i18n";
import { apiGet, apiPost, getCachedApiData, isApiCacheFresh } from "../lib/api";
import { ACTIVE_TRANSFER_STATUSES, DELIVERABLE_TRANSFER_STATUSES } from "../lib/transferStatuses";
import { evaluateTransferSafety, getStockStatus } from "../lib/inventoryRules";
import {
  cleanFacilityName,
  formatIndianDate,
  formatIndianDateTime,
  formatINR,
  formatQty,
  formatShelfLife,
} from "../lib/utils";
import type { DemoTourFocus, MoreSubSection, RedistributionProposal } from "../types/api";
import {
  Button,
  Card,
  ErrorBanner,
  SectionLoadingSkeleton,
  SeverityBadge,
  StatusPill,
} from "../components/ui/Primitives";

interface ProposalsResponse {
  policy: {
    emergency_auto_approval: boolean;
  };
  items: RedistributionProposal[];
}

interface TransferRecord {
  id: string;
  medicine_name: string;
  unit: string;
  donor_facility_name: string;
  recipient_facility_name: string;
  quantity_transferred: number;
  estimated_value_saved_inr: number;
  executed_at: string;
}

const TRANSFER_ACTIONS = {
  approve: {
    allowedStatuses: new Set(["pending"]),
    nextStatus: "in_transit",
    feedback: "Approving transfer…",
    reason: "Verified donor reserve and dispatched transfer into transit.",
    success: "Transfer approved and dispatched (In Transit). Sender stock reserved; awaiting delivery confirmation.",
  },
  reject: {
    allowedStatuses: new Set(["pending"]),
    nextStatus: "rejected",
    feedback: "Rejecting transfer…",
    reason: "Declined pending alternative replenishment.",
    success: "Transfer proposal declined.",
  },
  complete: {
    allowedStatuses: DELIVERABLE_TRANSFER_STATUSES,
    nextStatus: "completed",
    feedback: "Confirming delivery…",
    reason: "Delivery confirmed at receiving facility.",
    success: "Delivery confirmed. Facility stock, inventory history, and shortage alerts updated.",
  },
} as const;

type TransferAction = keyof typeof TRANSFER_ACTIONS;

export function TransfersPage({
  horizonDays,
  refreshKey,
  onMutated,
  onOpenMore,
  requestedTab,
  onTabChange,
  demoFocus,
}: {
  horizonDays: number;
  refreshKey: number;
  onMutated: () => void;
  onOpenMore: (sub: MoreSubSection) => void;
  requestedTab?: "queue" | "history";
  onTabChange?: (tab: "queue" | "history") => void;
  demoFocus?: DemoTourFocus | null;
}) {
  const { hasPermission, user } = useAuth();
  const { lang, t } = useI18n();
  const proposalsPath = "/api/redistribution/proposals";
  const transfersPath = "/api/redistribution/transfers";
  const cachedProposals = getCachedApiData<ProposalsResponse>(proposalsPath);
  const cachedTransfers = getCachedApiData<TransferRecord[]>(transfersPath);

  const [data, setData] = useState<ProposalsResponse | null>(() =>
    cachedProposals && Array.isArray(cachedProposals.items) ? cachedProposals : null
  );
  const [transfers, setTransfers] = useState<TransferRecord[]>(() =>
    Array.isArray(cachedTransfers) ? cachedTransfers : []
  );
  const [viewTab, setViewTab] = useState<"queue" | "history">(requestedTab || "queue");

  useEffect(() => {
    if (requestedTab) setViewTab(requestedTab);
  }, [requestedTab]);

  useEffect(() => {
    if (demoFocus && (demoFocus.step === 4 || demoFocus.step === 5)) {
      if (viewTab !== "queue") setViewTab("queue");
    }
  }, [demoFocus?.step]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(
    () => !(cachedProposals && Array.isArray(cachedProposals.items) && Array.isArray(cachedTransfers))
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = () => {
    if (!data) setLoading(true);
    setError(null);
    Promise.all([
      apiGet<ProposalsResponse>(proposalsPath),
      apiGet<TransferRecord[]>(transfersPath),
    ])
      .then(([p, t]) => {
        setData(p.data);
        setTransfers(Array.isArray(t.data) ? t.data : []);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load transfers."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (
      refreshKey === 0 &&
      data &&
      isApiCacheFresh(proposalsPath) &&
      isApiCacheFresh(transfersPath)
    ) {
      return;
    }
    load();
  }, [refreshKey]);

  const handleGenerate = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiPost<{ generated_count: number }>("/api/redistribution/generate", {
        horizon_days: horizonDays,
      });
      setFeedback(`Found ${res.generated_count} new transfer recommendation(s).`);
      onMutated();
    } catch (err) {
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Could not generate transfers.");
    } finally {
      setBusy(false);
    }
  };

  const handleAction = async (id: string, action: TransferAction) => {
    const transition = TRANSFER_ACTIONS[action];
    const currentProposal = data?.items.find((item) => item.id === id);
    if (!currentProposal || !transition.allowedStatuses.has(currentProposal.status)) return;

    setBusy(true);
    const previousData = data;
    setData((current) => current ? {
      ...current,
      items: current.items.map((item) => item.id === id
        ? { ...item, status: transition.nextStatus }
        : item),
    } : current);
    setFeedback(transition.feedback);
    try {
      await apiPost(`/api/redistribution/proposals/${id}/${action}`, { reason: transition.reason });
      setFeedback(transition.success);
      window.dispatchEvent(new CustomEvent("medisync-transfer-mutated", { detail: { proposalId: id, action } }));
      onMutated();
    } catch (err) {
      if (previousData) setData(previousData);
      setFeedback(err instanceof Error ? `Error: ${err.message}` : "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) return <SectionLoadingSkeleton label={t.transfers.loading} />;
  if (error && !data) return <ErrorBanner message={error} onRetry={load} />;

  const rawProposals = (data?.items || []).filter((p) => ACTIVE_TRANSFER_STATUSES.has(p.status));
  const isDemoProposalMatch = (p: RedistributionProposal) =>
    Boolean(
      demoFocus &&
        (demoFocus.step === 4 || demoFocus.step === 5) &&
        ((demoFocus.proposalId && p.id === demoFocus.proposalId) ||
          (p.recipient_facility_id === demoFocus.targetFacilityId &&
            p.medicine_id === demoFocus.targetMedicineId))
    );
  const proposals =
    demoFocus && (demoFocus.step === 4 || demoFocus.step === 5)
      ? [
          ...rawProposals.filter(isDemoProposalMatch),
          ...rawProposals.filter((p) => !isDemoProposalMatch(p)),
        ]
      : rawProposals;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            {t.transfers.title}
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {t.transfers.subtitle}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => onOpenMore("admin")}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent-primary)] cursor-pointer"
          >
            {t.transfers.autoApproval}: <strong>{data?.policy.emergency_auto_approval ? t.common.on : t.common.off}</strong>
          </button>

          {hasPermission("redistribution:create") && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={handleGenerate}>
              <Play className="h-3.5 w-3.5" /> {t.transfers.refreshMatches}
            </Button>
          )}
        </div>
      </div>

      <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
        <button
          onClick={() => {
            setViewTab("queue");
            onTabChange?.("queue");
          }}
          className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${
            viewTab === "queue" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"
          }`}
        >
          {t.transfers.readyToReview} ({proposals.length})
        </button>
        <button
          onClick={() => {
            setViewTab("history");
            onTabChange?.("history");
          }}
          className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold cursor-pointer ${
            viewTab === "history" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"
          }`}
        >
          {t.transfers.completedTab} ({transfers.length})
        </button>
      </div>

      {feedback && (
        <div className="rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-soft)] px-4 py-2.5 text-sm text-[var(--text-primary)]">
          {feedback}
        </div>
      )}

      {viewTab === "queue" && (
        <div className="space-y-3">
          {proposals.length === 0 ? (
            <Card className="p-8 text-center text-sm text-[var(--text-secondary)]">
              {t.transfers.emptyQueue}
            </Card>
          ) : (
            proposals.slice(0, 10).map((p) => {
              const canReview =
                hasPermission("redistribution:approve") ||
                (hasPermission("redistribution:approve_facility") &&
                  (user?.facility_id === p.donor_facility_id ||
                    user?.facility_id === p.recipient_facility_id));
              const canExecute =
                hasPermission("redistribution:execute") ||
                (hasPermission("redistribution:execute_facility") &&
                  (user?.facility_id === p.donor_facility_id ||
                    user?.facility_id === p.recipient_facility_id));
              const isExpanded = expandedId === p.id;
              const senderBeforeStock = p.safety_assessment?.sender.before_stock ?? p.donor_available_before;
              const senderMinReserve =
                p.safety_assessment?.sender.min_reserve ??
                p.safety_assessment?.sender.safety_stock ??
                p.donor_safety_stock;
              const senderEval = evaluateTransferSafety(
                senderBeforeStock,
                p.proposed_quantity,
                senderMinReserve
              );
              const recBeforeStock =
                p.safety_assessment?.receiver.before_stock ?? p.recipient_available_before;
              const recMinReserve =
                p.safety_assessment?.receiver.min_reserve ??
                p.safety_assessment?.receiver.safety_stock ??
                p.recipient_safety_stock ??
                0;
              const recAfterStock = recBeforeStock + p.proposed_quantity;
              const recBeforeStatus = getStockStatus(recBeforeStock, recMinReserve);
              const recAfterStatus = getStockStatus(recAfterStock, recMinReserve);
              const isInTransit = p.status === "in_transit";
              const inTransitQty = p.in_transit_qty ?? p.proposed_quantity;
              const isDemoCard = isDemoProposalMatch(p);

              return (
                <Card
                  key={p.id}
                  data-tour-target={isDemoCard ? "demo-target-transfer-card" : undefined}
                  className={`p-5 space-y-3 transition-all ${
                    isDemoCard ? "ring-2 ring-emerald-500 shadow-lg" : ""
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <StatusPill status={p.status} />
                        {p.recipient_severity && <SeverityBadge severity={p.recipient_severity} />}
                        <span className="text-base font-semibold text-[var(--text-primary)]">
                          {p.medicine_name} · {formatQty(p.proposed_quantity, p.unit)}
                        </span>
                      </div>
                      <p className="flex flex-wrap items-center gap-1.5 text-sm text-[var(--text-primary)]">
                        <span>{cleanFacilityName(p.donor_facility_name)}</span>
                        <ArrowRight className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                        <span className="font-semibold">{cleanFacilityName(p.recipient_facility_name)}</span>
                        <span className="text-xs text-[var(--text-secondary)]">
                          · {p.distance_km} km (~{p.estimated_transport_hours} hrs)
                        </span>
                      </p>
                      <p
                        className={`text-xs font-medium ${
                          senderEval.isSafe
                            ? "text-[#16845B] dark:text-emerald-400"
                            : "text-[#DC2626] dark:text-red-400"
                        }`}
                      >
                        {senderEval.isSafe ? t.transfers.senderSafe : t.transfers.senderUnsafe} (
                        {formatQty(senderEval.minReserve, p.unit)})
                        <span className="font-normal text-[var(--text-secondary)]">
                          {" "}
                          · {formatShelfLife(p.days_to_expiry, lang)}
                          {p.safety_assessment?.logistics && (
                            <>
                              {" "}
                              · {p.safety_assessment.logistics.vehicle_type} (
                              {p.safety_assessment.logistics.vehicle_utilization_pct}% cap)
                            </>
                          )}
                        </span>
                      </p>

                      <div className="grid gap-2 pt-1 sm:grid-cols-2 text-xs">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)]/80 px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--text-secondary)]">
                              Sender Check (Before → After)
                            </span>
                            {isInTransit && (
                              <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#0369A1] dark:text-sky-300">
                                {formatQty(inTransitQty, p.unit)} {t.transfers.inTransitLabel}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 font-medium text-[var(--text-primary)] tabular-nums">
                            {formatQty(senderBeforeStock, p.unit)} →{" "}
                            {formatQty(senderEval.postTransferStock, p.unit)} ({senderEval.beforeStatus} →{" "}
                            {senderEval.afterStatus})
                          </p>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)]/80 px-3 py-2">
                          <span className="font-semibold text-[var(--text-secondary)]">
                            {isInTransit ? "Receiver Stock (Awaiting Delivery)" : "Receiver Check (Before → After)"}
                          </span>
                          {isInTransit ? (
                            <p className="mt-0.5 font-medium text-[var(--text-primary)] tabular-nums">
                              {formatQty(recBeforeStock, p.unit)}{" "}
                              <span className="font-semibold text-[#0369A1] dark:text-sky-300">
                                (+{formatQty(p.proposed_quantity, p.unit)} {t.transfers.incomingLabel})
                              </span>{" "}
                              <span className="text-[var(--text-secondary)]">
                                · {recBeforeStatus} → {recAfterStatus} {t.transfers.onDeliveryLabel}
                              </span>
                            </p>
                          ) : (
                            <p className="mt-0.5 font-medium text-[var(--text-primary)] tabular-nums">
                              {formatQty(recBeforeStock, p.unit)} → {formatQty(recAfterStock, p.unit)} (
                              {recBeforeStatus} → {recAfterStatus})
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setExpandedId(isExpanded ? null : p.id)}>
                        {t.common.details} {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </Button>
                      {TRANSFER_ACTIONS.approve.allowedStatuses.has(p.status) && canReview && (
                        <>
                          <Button
                            size="sm"
                            variant="success"
                            data-tour-target={isDemoCard && demoFocus?.step === 4 ? "demo-target-transfer-action" : undefined}
                            className={isDemoCard && demoFocus?.step === 4 ? "ring-2 ring-emerald-500 ring-offset-1" : undefined}
                            disabled={busy}
                            onClick={() => handleAction(p.id, "approve")}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> {t.common.approve}
                          </Button>
                          <Button size="sm" variant="danger" disabled={busy} onClick={() => handleAction(p.id, "reject")}>
                            <XCircle className="h-3.5 w-3.5" /> {t.common.reject}
                          </Button>
                        </>
                      )}
                      {TRANSFER_ACTIONS.complete.allowedStatuses.has(p.status) && canExecute && (
                        <Button
                          size="sm"
                          variant="primary"
                          data-tour-target={isDemoCard && demoFocus?.step === 5 ? "demo-target-transfer-action" : undefined}
                          className={isDemoCard && demoFocus?.step === 5 ? "ring-2 ring-emerald-500 ring-offset-1" : undefined}
                          disabled={busy}
                          onClick={() => handleAction(p.id, "complete")}
                        >
                          <Truck className="h-3.5 w-3.5" /> {t.common.completeTransfer}
                        </Button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-[var(--border-subtle)] pt-3 text-xs text-[var(--text-secondary)] space-y-1">
                      <p className="text-sm text-[var(--text-primary)]">{p.explanation}</p>
                      <p>
                        {t.transfers.batchLabel} {p.batch_number} ({t.transfers.expiresOn} {formatIndianDate(p.expiry_date)}) · {t.transfers.estTransportCost}{" "}
                        {formatINR(p.estimated_transport_cost_inr, true)}
                      </p>
                    </div>
                  )}
                </Card>
              );
            })
          )}
        </div>
      )}

      {viewTab === "history" && (
        <Card className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)] text-xs font-medium text-[var(--text-secondary)]">
                <tr>
                  <th className="py-3.5 px-5">{t.inventory.colMedicine}</th>
                  <th className="py-3.5 px-5">{t.transfers.colRoute}</th>
                  <th className="py-3.5 px-5">{t.transfers.colQuantity}</th>
                  <th className="py-3.5 px-5">{t.transfers.colValueSaved}</th>
                  <th className="py-3.5 px-5">{t.transfers.colCompletedOn}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {transfers.map((tr) => (
                  <tr key={tr.id}>
                    <td className="py-3.5 px-5 font-semibold">{tr.medicine_name}</td>
                    <td className="py-3.5 px-5 text-[var(--text-secondary)]">
                      {cleanFacilityName(tr.donor_facility_name)} → {cleanFacilityName(tr.recipient_facility_name)}
                    </td>
                    <td className="py-3.5 px-5 font-medium tabular-nums">{formatQty(tr.quantity_transferred, tr.unit)}</td>
                    <td className="py-3.5 px-5 font-medium text-[#16845B] tabular-nums">
                      {formatINR(tr.estimated_value_saved_inr, true)}
                    </td>
                    <td className="py-3.5 px-5 text-xs text-[var(--text-secondary)]">{formatIndianDateTime(tr.executed_at)}</td>
                  </tr>
                ))}
                {transfers.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[var(--text-secondary)]">
                      {t.transfers.emptyHistory}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
