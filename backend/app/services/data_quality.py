"""Data Quality Intelligence service.

Scans inventory batches and consumption history for data integrity problems,
computes a transparent Data Quality Score, flags affected forecasts, and
supports safe audited remediation without silently altering source records.
"""

from __future__ import annotations

import hashlib
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Any

import numpy as np

from app.auth.rbac import AuthenticatedUser
from app.db.connection import get_db
from app.services.audit import record_audit_event


SCORE_FORMULA = (
    "Data Quality Score = max(0, 100 - (critical * 4.5 + high * 2.5 + moderate * 1.2 + low * 0.5)) "
    "across open data quality issues."
)

SEVERITY_PENALTY = {
    "critical": 4.5,
    "high": 2.5,
    "moderate": 1.2,
    "low": 0.5,
}


def _issue_id(key: str) -> str:
    return f"DQ-{hashlib.sha1(key.encode('utf-8')).hexdigest()[:10].upper()}"


def run_data_quality_scan() -> dict[str, Any]:
    """Scan current database state and upsert open data quality issues idempotently."""
    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    today = date.today()
    detected: list[dict[str, Any]] = []

    with db.read_only() as conn:
        batches = conn.execute(
            """
            SELECT b.*, m.generic_name, m.unit AS canonical_unit, f.name AS facility_name
            FROM medicine_batches b
            JOIN medicines m ON b.medicine_id = m.id
            JOIN facilities f ON b.facility_id = f.id
            """
        ).fetchall()

        consumption = conn.execute(
            """
            SELECT c.facility_id, c.medicine_id, c.record_date, c.quantity_consumed,
                   f.name AS facility_name, m.generic_name
            FROM consumption_history c
            JOIN facilities f ON c.facility_id = f.id
            JOIN medicines m ON c.medicine_id = m.id
            ORDER BY c.facility_id, c.medicine_id, c.record_date
            """
        ).fetchall()

        existing_rows = conn.execute("SELECT id, status FROM data_quality_issues").fetchall()
        existing_status = {r["id"]: r["status"] for r in existing_rows}

    # 1. Batch-level checks
    seen_batch_keys: dict[tuple[str, str], list[str]] = defaultdict(list)
    for b in batches:
        b_id = b["id"]
        fac_id = b["facility_id"]
        med_id = b["medicine_id"]

        if b["quantity_available"] < 0:
            key = f"negative_stock:{b_id}"
            detected.append({
                "id": _issue_id(key),
                "issue_type": "negative_inventory",
                "severity": "critical",
                "entity_type": "medicine_batch",
                "entity_id": b_id,
                "facility_id": fac_id,
                "medicine_id": med_id,
                "description": f"Batch {b['batch_number'] or b_id} at {b['facility_name']} has negative stock ({b['quantity_available']}).",
                "suggested_fix": "Audit physical shelf count and apply a verified stock adjustment or quarantine.",
            })

        if not b["batch_number"] or not str(b["batch_number"]).strip():
            key = f"missing_batch_id:{b_id}"
            detected.append({
                "id": _issue_id(key),
                "issue_type": "missing_batch_identifier",
                "severity": "high",
                "entity_type": "medicine_batch",
                "entity_id": b_id,
                "facility_id": fac_id,
                "medicine_id": med_id,
                "description": f"Stock batch {b_id} ({b['generic_name']}) at {b['facility_name']} is missing a traceable batch number.",
                "suggested_fix": "Assign the physical carton batch identifier before dispensing or transferring.",
            })
        else:
            seen_batch_keys[(fac_id, str(b["batch_number"]).strip().upper())].append(b_id)

        if not b["expiry_date"] or not str(b["expiry_date"]).strip():
            key = f"missing_expiry:{b_id}"
            detected.append({
                "id": _issue_id(key),
                "issue_type": "missing_expiry_date",
                "severity": "high",
                "entity_type": "medicine_batch",
                "entity_id": b_id,
                "facility_id": fac_id,
                "medicine_id": med_id,
                "description": f"Batch {b['batch_number'] or b_id} ({b['generic_name']}) at {b['facility_name']} has no recorded expiry date.",
                "suggested_fix": "Verify label expiry date and record it, or quarantine batch pending inspection.",
            })
        else:
            try:
                exp_dt = date.fromisoformat(str(b["expiry_date"]))
                if b["manufacture_date"]:
                    mfg_dt = date.fromisoformat(str(b["manufacture_date"]))
                    if exp_dt <= mfg_dt:
                        key = f"invalid_date_order:{b_id}"
                        detected.append({
                            "id": _issue_id(key),
                            "issue_type": "invalid_date",
                            "severity": "critical",
                            "entity_type": "medicine_batch",
                            "entity_id": b_id,
                            "facility_id": fac_id,
                            "medicine_id": med_id,
                            "description": f"Batch {b['batch_number'] or b_id} expiry ({exp_dt}) precedes manufacture date ({mfg_dt}).",
                            "suggested_fix": "Verify invoice and correct invalid manufacture/expiry date.",
                        })
            except ValueError:
                key = f"unparseable_expiry:{b_id}"
                detected.append({
                    "id": _issue_id(key),
                    "issue_type": "invalid_date",
                    "severity": "critical",
                    "entity_type": "medicine_batch",
                    "entity_id": b_id,
                    "facility_id": fac_id,
                    "medicine_id": med_id,
                    "description": f"Batch {b['batch_number'] or b_id} contains an invalid expiry date format: '{b['expiry_date']}'.",
                    "suggested_fix": "Correct date format to ISO YYYY-MM-DD.",
                })

        if str(b["unit"]).strip().lower() != str(b["canonical_unit"]).strip().lower():
            key = f"unit_mismatch:{b_id}"
            detected.append({
                "id": _issue_id(key),
                "issue_type": "inconsistent_unit",
                "severity": "moderate",
                "entity_type": "medicine_batch",
                "entity_id": b_id,
                "facility_id": fac_id,
                "medicine_id": med_id,
                "description": f"Batch {b['batch_number'] or b_id} uses unit '{b['unit']}' instead of standard '{b['canonical_unit']}'.",
                "suggested_fix": f"Standardize batch unit to '{b['canonical_unit']}' with conversion verification.",
            })

    for (fac_id, bnum), batch_ids in seen_batch_keys.items():
        if len(batch_ids) > 1:
            key = f"duplicate_batch:{fac_id}:{bnum}"
            detected.append({
                "id": _issue_id(key),
                "issue_type": "duplicate_record",
                "severity": "moderate",
                "entity_type": "medicine_batch",
                "entity_id": batch_ids[0],
                "facility_id": fac_id,
                "medicine_id": None,
                "description": f"Duplicate batch code '{bnum}' appears {len(batch_ids)} times at facility {fac_id}.",
                "suggested_fix": "Merge duplicate batch records or differentiate sub-lot codes.",
            })

    # 2. Consumption series checks
    grouped: dict[tuple[str, str], list[tuple[date, float, str, str]]] = defaultdict(list)
    for row in consumption:
        try:
            d = date.fromisoformat(row["record_date"])
        except ValueError:
            continue
        grouped[(row["facility_id"], row["medicine_id"])].append(
            (d, float(row["quantity_consumed"]), row["facility_name"], row["generic_name"])
        )

    for (fac_id, med_id), series in grouped.items():
        series.sort(key=lambda x: x[0])
        fac_name = series[0][2]
        med_name = series[0][3]
        dates = [x[0] for x in series]
        vals = np.array([x[1] for x in series], dtype=float)

        # Missing days inside observed window
        if len(dates) >= 7:
            span_days = (dates[-1] - dates[0]).days + 1
            missing_count = max(0, span_days - len(set(dates)))
            if missing_count >= 2:
                key = f"missing_consumption:{fac_id}:{med_id}"
                detected.append({
                    "id": _issue_id(key),
                    "issue_type": "missing_consumption_history",
                    "severity": "moderate",
                    "entity_type": "consumption_series",
                    "entity_id": f"{fac_id}:{med_id}",
                    "facility_id": fac_id,
                    "medicine_id": med_id,
                    "description": f"{med_name} at {fac_name} has {missing_count} missing consumption reporting days within the last {span_days} days.",
                    "suggested_fix": "Verify dispensing register for unlogged days or approve median imputation.",
                })

        # Unusual consumption spikes (excluding very sparse series)
        if len(vals) >= 14:
            median = float(np.median(vals))
            mad = float(np.median(np.abs(vals - median)))
            robust_scale = max(1.0, 1.4826 * mad)
            max_val = float(np.max(vals))
            if median > 0 and (max_val - median) / robust_scale > 5.0 and max_val > median * 2.8:
                peak_idx = int(np.argmax(vals))
                peak_date = dates[peak_idx]
                if peak_date >= today - timedelta(days=30):
                    key = f"consumption_spike:{fac_id}:{med_id}:{peak_date.isoformat()}"
                    detected.append({
                        "id": _issue_id(key),
                        "issue_type": "unusual_consumption_spike",
                        "severity": "low",
                        "entity_type": "consumption_series",
                        "entity_id": f"{fac_id}:{med_id}",
                        "facility_id": fac_id,
                        "medicine_id": med_id,
                        "description": f"Unusual single-day consumption spike ({max_val:.0f} vs median {median:.1f}) for {med_name} at {fac_name} on {peak_date.isoformat()}.",
                        "suggested_fix": "Confirm whether spike reflects an outbreak/camp event or a data-entry typo.",
                    })

    # Persist detected issues without overwriting already-resolved status
    with db.session(immediate=True) as conn:
        for item in detected:
            prev_status = existing_status.get(item["id"])
            if prev_status in ("resolved", "ignored"):
                continue
            conn.execute(
                """
                INSERT INTO data_quality_issues (
                    id, issue_type, severity, entity_type, entity_id,
                    facility_id, medicine_id, description, suggested_fix, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
                ON CONFLICT(id) DO UPDATE SET
                    description = excluded.description,
                    suggested_fix = excluded.suggested_fix,
                    severity = excluded.severity
                """,
                (
                    item["id"],
                    item["issue_type"],
                    item["severity"],
                    item["entity_type"],
                    item["entity_id"],
                    item["facility_id"],
                    item["medicine_id"],
                    item["description"],
                    item["suggested_fix"],
                    now_iso,
                ),
            )

    return get_data_quality_summary()


def get_data_quality_summary() -> dict[str, Any]:
    """Return current Data Quality Score, open/resolved counts, and issues."""
    db = get_db()
    with db.read_only() as conn:
        rows = conn.execute(
            """
            SELECT dq.*, f.name AS facility_name, m.generic_name AS medicine_name
            FROM data_quality_issues dq
            LEFT JOIN facilities f ON dq.facility_id = f.id
            LEFT JOIN medicines m ON dq.medicine_id = m.id
            ORDER BY
                CASE dq.status WHEN 'open' THEN 0 ELSE 1 END,
                CASE dq.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'moderate' THEN 2 ELSE 3 END,
                dq.created_at DESC
            """
        ).fetchall()

    issues = [dict(r) for r in rows]
    open_issues = [i for i in issues if i["status"] == "open"]
    penalty = sum(SEVERITY_PENALTY.get(i["severity"], 1.0) for i in open_issues)
    score = max(0.0, round(100.0 - penalty, 1))

    affected_pairs: dict[tuple[str, str], list[str]] = defaultdict(list)
    for i in open_issues:
        if i["facility_id"] and i["medicine_id"]:
            affected_pairs[(i["facility_id"], i["medicine_id"])].append(i["issue_type"])

    by_severity = {"critical": 0, "high": 0, "moderate": 0, "low": 0}
    for i in open_issues:
        by_severity[i["severity"]] = by_severity.get(i["severity"], 0) + 1

    return {
        "score": score,
        "score_formula": SCORE_FORMULA,
        "open_count": len(open_issues),
        "resolved_count": sum(1 for i in issues if i["status"] == "resolved"),
        "by_severity": by_severity,
        "affected_pair_count": len(affected_pairs),
        "issues": issues,
    }


def get_affected_dq_map() -> dict[tuple[str, str], list[str]]:
    """Fast lookup of open DQ issue types per (facility_id, medicine_id)."""
    db = get_db()
    with db.read_only() as conn:
        rows = conn.execute(
            """
            SELECT facility_id, medicine_id, issue_type
            FROM data_quality_issues
            WHERE status = 'open' AND facility_id IS NOT NULL AND medicine_id IS NOT NULL
            """
        ).fetchall()
    result: dict[tuple[str, str], list[str]] = defaultdict(list)
    for r in rows:
        result[(r["facility_id"], r["medicine_id"])].append(r["issue_type"])
    return result


def resolve_data_quality_issue(
    issue_id: str,
    resolution_action: str,
    new_value: str | None,
    note: str,
    user: AuthenticatedUser,
) -> dict[str, Any]:
    """Apply an explicit, audited correction for a data quality issue."""
    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    today = date.today()

    with db.session(immediate=True) as conn:
        issue = conn.execute("SELECT * FROM data_quality_issues WHERE id = ?", (issue_id,)).fetchone()
        if issue is None:
            raise ValueError(f"Data quality issue '{issue_id}' not found.")
        if issue["status"] != "open":
            raise ValueError(f"Issue '{issue_id}' is already {issue['status']}.")

        prev_state = f"status={issue['status']}"
        if resolution_action == "set_default_expiry" and issue["entity_type"] == "medicine_batch":
            target_date = new_value or (today + timedelta(days=90)).isoformat()
            # Validate ISO format
            date.fromisoformat(target_date)
            conn.execute(
                "UPDATE medicine_batches SET expiry_date = ? WHERE id = ?",
                (target_date, issue["entity_id"]),
            )
        elif resolution_action == "assign_batch_tag" and issue["entity_type"] == "medicine_batch":
            tag = (new_value or f"VERIFIED-{issue['entity_id'][-4:]}").strip()
            if not tag:
                raise ValueError("Batch identifier cannot be empty.")
            conn.execute(
                "UPDATE medicine_batches SET batch_number = ? WHERE id = ?",
                (tag, issue["entity_id"]),
            )
        elif resolution_action == "quarantine_batch" and issue["entity_type"] == "medicine_batch":
            conn.execute(
                "UPDATE medicine_batches SET is_quarantined = 1 WHERE id = ?",
                (issue["entity_id"],),
            )
        elif resolution_action == "acknowledge_and_impute" and issue["facility_id"] and issue["medicine_id"]:
            # Fill missing gap days safely with median consumption marked is_missing_imputed=1
            hist = conn.execute(
                """
                SELECT record_date, quantity_consumed FROM consumption_history
                WHERE facility_id = ? AND medicine_id = ? ORDER BY record_date
                """,
                (issue["facility_id"], issue["medicine_id"]),
            ).fetchall()
            if hist:
                med_val = float(np.median([float(h["quantity_consumed"]) for h in hist]))
                existing_dates = {h["record_date"] for h in hist}
                start_dt = date.fromisoformat(hist[0]["record_date"])
                end_dt = date.fromisoformat(hist[-1]["record_date"])
                cur = start_dt
                while cur <= end_dt:
                    iso = cur.isoformat()
                    if iso not in existing_dates:
                        conn.execute(
                            """
                            INSERT INTO consumption_history (facility_id, medicine_id, record_date, quantity_consumed, is_missing_imputed, notes)
                            VALUES (?, ?, ?, ?, 1, ?)
                            """,
                            (issue["facility_id"], issue["medicine_id"], iso, round(med_val, 1), f"Imputed median ({note})"),
                        )
                    cur += timedelta(days=1)

        conn.execute(
            """
            UPDATE data_quality_issues
            SET status = 'resolved', resolved_by = ?, resolved_at = ?
            WHERE id = ?
            """,
            (user.username, now_iso, issue_id),
        )

        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action="DATA_QUALITY_RESOLVED",
            entity_type=issue["entity_type"],
            entity_id=issue["entity_id"],
            facility_id=issue["facility_id"],
            medicine_id=issue["medicine_id"],
            previous_state=prev_state,
            new_state=f"resolved:{resolution_action}",
            reason=note,
            metadata={"issue_id": issue_id, "new_value": new_value},
        )

    return get_data_quality_summary()
