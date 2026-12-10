import { useI18n } from "../../i18n";
import { cleanFacilityName, formatINR, formatQty } from "../../lib/utils";
import type { ImpactMetrics } from "../../types/api";
import { Card } from "../ui/Primitives";

export function ReportsSection({ impact }: { impact: ImpactMetrics }) {
  const { t } = useI18n();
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
}
