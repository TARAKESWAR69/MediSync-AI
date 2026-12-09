import { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Info, ShieldAlert } from "lucide-react";
import { useI18n } from "../../i18n";
import { formatQty } from "../../lib/utils";
import type { RiskItem } from "../../types/api";
import { ConfidenceBadge, SeverityBadge } from "../ui/Primitives";

export function ExplainableDecisionCard({ item }: { item: RiskItem }) {
  const { t } = useI18n();
  const [showTechnical, setShowTechnical] = useState(false);
  const dc = item.decision_card;

  const summaryRows = [
    { label: t.decisionCard.whatIsHappening, value: dc.what_is_happening },
    { label: t.decisionCard.whyThisMatters, value: dc.why_it_matters },
    { label: t.decisionCard.recommendedNextStep, value: dc.recommended_action },
    { label: t.decisionCard.expectedBenefit, value: dc.expected_benefit },
    { label: t.decisionCard.safetyColdChain, value: dc.risks_and_constraints },
    { label: t.decisionCard.ifNoAction, value: dc.if_no_action },
  ];

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[var(--text-primary)]">
              {t.decisionCard.title}
            </h3>
            <SeverityBadge severity={item.severity} />
            <ConfidenceBadge level={item.confidence_level} score={item.confidence_score} />
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {dc.affected_entity}
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-page)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)]">
          <Info className="h-3 w-3 text-[var(--accent-primary)]" />
          {t.decisionCard.advisory}
        </span>
      </div>

      <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {summaryRows.map((r) => (
          <div
            key={r.label}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)]/70 p-2.5"
          >
            <span className="text-xs font-semibold text-[var(--accent-text)]">
              {r.label}
            </span>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-primary)]">
              {r.value}
            </p>
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 text-xs text-[var(--text-secondary)]">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1">
            <ShieldAlert className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            {t.decisionCard.minimumReserve}:{" "}
            <strong className="text-[var(--text-primary)]">
              {formatQty(item.safety_stock, item.unit)}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <AlertTriangle className="h-3.5 w-3.5 text-[#D99A32]" />
            {t.decisionCard.reorderLevel}:{" "}
            <strong className="text-[var(--text-primary)]">
              {formatQty(item.reorder_point, item.unit)}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <CheckCircle2 className="h-3.5 w-3.5 text-[#16845B]" />
            {t.decisionCard.onOrderStock}:{" "}
            <strong className="text-[var(--text-primary)]">
              {formatQty(item.open_po_total, item.unit)}
            </strong>
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowTechnical((s) => !s)}
          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-text)] hover:underline cursor-pointer"
        >
          {showTechnical ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          {showTechnical ? t.decisionCard.hideTech : t.decisionCard.showTech}
        </button>
      </div>

      {showTechnical && (
        <div className="mt-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-page)] p-3 text-xs text-[var(--text-secondary)] space-y-1">
          <p>
            <strong>{t.decisionCard.supportingFigures}:</strong> {dc.supporting_evidence}
          </p>
          <p>
            <strong>{t.decisionCard.reliabilityNotes}:</strong> {dc.confidence_summary}
          </p>
          <p>
            <strong>{t.decisionCard.planningDiagnostics}:</strong> {item.forecast_model}
          </p>
        </div>
      )}
    </div>
  );
}
