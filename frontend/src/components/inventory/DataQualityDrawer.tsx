import React, { useEffect, useState } from "react";
import { CheckCircle2, ShieldCheck, Wrench } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { formatFacilityLabel, formatIndianDate } from "../../lib/utils";
import { Button, Drawer, SeverityBadge, StatusPill } from "../ui/Primitives";

export interface DataQualityIssue {
  id: string;
  issue_type: string;
  severity: string;
  entity_type?: string;
  entity_id?: string;
  facility_id?: string | null;
  medicine_id?: string | null;
  facility_name?: string | null;
  medicine_name?: string | null;
  description: string;
  suggested_fix: string;
  status: string;
  resolved_by?: string | null;
  resolved_at?: string | null;
  created_at?: string | null;
}

export type DqResolutionAction =
  | "acknowledge_and_impute"
  | "set_default_expiry"
  | "assign_batch_tag"
  | "quarantine_batch"
  | "mark_reviewed";

interface QuickResolutionOption {
  label: string;
  action: DqResolutionAction;
  defaultNote: string;
  variant: "primary" | "outline";
}

function getIssueTitle(issueType: string): string {
  const titles: Record<string, string> = {
    missing_consumption_history: "Missing Consumption Reporting",
    unusual_consumption_spike: "Unusual Consumption Spike",
    missing_expiry_date: "Missing Batch Expiry Date",
    missing_batch_identifier: "Missing Batch Identifier",
    negative_inventory: "Negative Inventory Balance",
    invalid_date: "Invalid Date Record",
    inconsistent_unit: "Inconsistent Unit",
    duplicate_record: "Duplicate Record",
  };
  return titles[issueType] || issueType.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function getQuickActions(issueType: string): QuickResolutionOption[] {
  switch (issueType) {
    case "missing_consumption_history":
      return [
        {
          label: "Approve median imputation",
          action: "acknowledge_and_impute",
          defaultNote: "Approved median imputation for missing consumption reporting days",
          variant: "primary",
        },
        {
          label: "Log missing days",
          action: "mark_reviewed",
          defaultNote: "Verified dispensing register and logged missing consumption days",
          variant: "outline",
        },
      ];
    case "unusual_consumption_spike":
      return [
        {
          label: "Confirm outbreak/camp event",
          action: "mark_reviewed",
          defaultNote: "Confirmed single-day spike reflects an outbreak or medical camp event",
          variant: "primary",
        },
        {
          label: "Correct data-entry typo",
          action: "mark_reviewed",
          defaultNote: "Corrected single-day consumption data-entry typo in register",
          variant: "outline",
        },
      ];
    case "missing_expiry_date":
      return [
        {
          label: "Set default expiry (+90 days)",
          action: "set_default_expiry",
          defaultNote: "Assigned default 90-day expiry date pending label update",
          variant: "primary",
        },
        {
          label: "Quarantine batch",
          action: "quarantine_batch",
          defaultNote: "Quarantined batch pending physical expiry label inspection",
          variant: "outline",
        },
      ];
    case "missing_batch_identifier":
      return [
        {
          label: "Assign batch identifier",
          action: "assign_batch_tag",
          defaultNote: "Assigned traceable batch identifier from physical carton",
          variant: "primary",
        },
      ];
    case "negative_inventory":
      return [
        {
          label: "Quarantine negative batch",
          action: "quarantine_batch",
          defaultNote: "Quarantined negative-balance batch for physical stock reconciliation",
          variant: "primary",
        },
      ];
    default:
      return [
        {
          label: "Verify & resolve issue",
          action: "mark_reviewed",
          defaultNote: "Verified and resolved via MediSync AI inventory check",
          variant: "primary",
        },
      ];
  }
}

export function DataQualityDrawer({
  issue,
  onClose,
  onResolve,
}: {
  issue: DataQualityIssue | null;
  onClose: () => void;
  onResolve: (issueId: string, action: DqResolutionAction, note: string) => Promise<void>;
}) {
  const { hasPermission } = useAuth();
  const canResolve = hasPermission("data_quality:resolve");

  const [note, setNote] = useState("");
  const [submittingAction, setSubmittingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!issue) return;
    setNote("");
    setSubmittingAction(null);
    setError(null);
  }, [issue]);

  const quickActions = issue ? getQuickActions(issue.issue_type) : [];

  const handleActionClick = async (opt: QuickResolutionOption) => {
    if (!issue) return;
    setSubmittingAction(opt.label);
    setError(null);
    const trimmed = note.trim();
    const finalNote = trimmed.length >= 4 ? trimmed : opt.defaultNote;
    try {
      await onResolve(issue.id, opt.action, finalNote);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resolve data quality issue.");
    } finally {
      setSubmittingAction(null);
    }
  };

  return (
    <Drawer
      open={Boolean(issue)}
      onClose={onClose}
      maxWidthClass="max-w-lg"
      title={issue ? getIssueTitle(issue.issue_type) : "Data Quality Check"}
      subtitle={
        issue ? (
          <span className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={issue.severity} />
            <StatusPill status={issue.status} />
            {issue.facility_name && <span>· {formatFacilityLabel(issue.facility_name)}</span>}
          </span>
        ) : undefined
      }
    >
      {issue && (
        <div className="space-y-5">
          {/* Affected Entity Context */}
          <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/70 p-4 text-xs">
            <div>
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                Affected Medicine
              </span>
              <span className="mt-1 block text-sm font-semibold text-[var(--text-primary)]">
                {issue.medicine_name || "Network / Batch Record"}
              </span>
            </div>
            <div>
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                Facility
              </span>
              <span className="mt-1 block text-sm font-semibold text-[var(--text-primary)]">
                {issue.facility_name ? formatFacilityLabel(issue.facility_name) : "Network-wide"}
              </span>
            </div>
            {issue.entity_id && (
              <div>
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  Record Reference
                </span>
                <span className="mt-1 block font-mono text-xs text-[var(--text-primary)]">
                  {issue.entity_id}
                </span>
              </div>
            )}
            {issue.created_at && (
              <div>
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  Flagged On
                </span>
                <span className="mt-1 block text-xs text-[var(--text-primary)]">
                  {formatIndianDate(issue.created_at)}
                </span>
              </div>
            )}
          </div>

          {/* Anomaly Description & Suggested Fix */}
          <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)]/40 p-4">
            <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Anomaly Details
            </h4>
            <p className="text-sm leading-relaxed text-[var(--text-primary)]">
              {issue.description}
            </p>
            <div className="flex items-start gap-2 rounded-lg bg-[var(--accent-soft)]/50 px-3 py-2 text-xs text-[var(--text-primary)]">
              <Wrench className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
              <span>
                <strong>Recommended check:</strong> {issue.suggested_fix}
              </span>
            </div>
          </div>

          {issue.status === "open" ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="dq-resolution-note"
                  className="block text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]"
                >
                  Verification Note (optional)
                </label>
                <input
                  id="dq-resolution-note"
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Add audit note (defaults to selected action)"
                  maxLength={300}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3.5 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#D14343]/30 bg-[#FCEAEA] px-3.5 py-2.5 text-xs text-[#B42D2D] dark:bg-red-950/40 dark:text-red-300"
                >
                  {error}
                </div>
              )}

              {!canResolve && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  Your current role has read-only access to data quality checks.
                </p>
              )}

              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  Quick Resolution Actions
                </p>
                <div className="flex flex-wrap gap-2">
                  {quickActions.map((opt) => (
                    <Button
                      key={opt.label}
                      type="button"
                      variant={opt.variant}
                      size="sm"
                      disabled={!canResolve || submittingAction !== null}
                      onClick={() => handleActionClick(opt)}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {submittingAction === opt.label ? "Applying..." : opt.label}
                    </Button>
                  ))}
                  <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                    Cancel
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-[#E9F5EF] px-4 py-3 text-xs text-[#16845B] dark:bg-[#2E7D5B]/20 dark:text-[#6EE7B7]">
              <span className="inline-flex items-center gap-2 font-medium">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                This check has been verified and resolved.
              </span>
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                Close
              </Button>
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}
