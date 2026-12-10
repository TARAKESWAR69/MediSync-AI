"""Role-aware, deduplicated Smart Alerts and Escalation service."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

from app.auth.rbac import AuthenticatedUser
from app.db.connection import get_db
from app.services.audit import record_audit_event
from app.services.data_quality import get_data_quality_summary
from app.services.expiry_rescue import analyze_expiry_rescue
from app.services.redistribution import list_proposals
from app.services.risk_engine import evaluate_network_risk


def _clean_facility_name(name: str) -> str:
    return name.replace(" (Synthetic)", "").strip()


def list_alerts(user: AuthenticatedUser, include_resolved: bool = False) -> list[dict[str, Any]]:
    """Read already-synchronized alerts without running predictive calculations."""
    db = get_db()
    status_clause = "" if include_resolved else "WHERE status IN ('active', 'acknowledged')"
    with db.read_only() as conn:
        rows = conn.execute(
            f"""
            SELECT * FROM alerts
            {status_clause}
            ORDER BY
                CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'moderate' THEN 2 ELSE 3 END,
                created_at DESC
            LIMIT 80
            """
        ).fetchall()

    visible: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        roles = json.loads(item.pop("target_roles_json") or "[]")
        item["target_roles"] = roles
        if user.role not in roles:
            continue
        if user.role == "hospital_admin" and user.facility_id and item["facility_id"] not in (None, user.facility_id):
            continue
        visible.append(item)
    return visible


def sync_and_list_alerts(user: AuthenticatedUser, include_resolved: bool = False) -> list[dict[str, Any]]:
    """Synchronize deduplicated operational alerts and return role-appropriate items."""
    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    risks = evaluate_network_risk(horizon_days=7)
    expiry = analyze_expiry_rescue(within_days=21)
    proposals = list_proposals(status_filter="pending", limit=50)
    dq = get_data_quality_summary()

    candidates: list[dict[str, Any]] = []
    critical_stockout_keys: set[str] = set()
    healthy_pair_keys: set[str] = set()

    for r in risks:
        key = f"stockout:{r['facility_id']}:{r['medicine_id']}"
        if r["severity"] == "critical" and len(critical_stockout_keys) < 15:
            critical_stockout_keys.add(key)
            fac_label = _clean_facility_name(r["facility_name"])
            candidates.append({
                "dedup_key": key,
                "category": "stockout_risk",
                "severity": "critical",
                "facility_id": r["facility_id"],
                "medicine_id": r["medicine_id"],
                "title": f"Critical Stockout Risk: {r['medicine_name']}",
                "message": f"{fac_label} has ~{r['days_remaining']} days left ({r['current_stock']} {r['unit']}) vs {r['supplier_lead_time_days']}d lead time.",
                "target_roles": ["network_admin", "hospital_admin", "pharmacist", "supply_chain_manager"],
            })
        elif r["current_stock"] > r["safety_stock"] and r["severity"] != "critical":
            healthy_pair_keys.add(key)

    for b in expiry["batches"][:8]:
        if b["urgency"] in ("critical", "expired"):
            fac_label = _clean_facility_name(b["facility_name"])
            candidates.append({
                "dedup_key": f"expiry:{b['batch_id']}",
                "category": "expiry_warning",
                "severity": "high",
                "facility_id": b["facility_id"],
                "medicine_id": b["medicine_id"],
                "title": f"Near-Expiry Wastage Risk: {b['medicine_name']}",
                "message": f"Batch {b['batch_number']} at {fac_label} expires in {b['days_to_expiry']} days ({b['at_risk_wastage_units']} units at risk).",
                "target_roles": ["network_admin", "pharmacist", "supply_chain_manager"],
            })

    pending_approval_keys: set[str] = set()
    for p in proposals[:10]:
        app_key = f"approval:{p['id']}"
        pending_approval_keys.add(app_key)
        candidates.append({
            "dedup_key": app_key,
            "category": "pending_approval",
            "severity": "high" if (p.get("recipient_severity") == "critical" or p.get("priority_score", 0) >= 4.0) else "moderate",
            "facility_id": p["recipient_facility_id"],
            "medicine_id": p["medicine_id"],
            "title": f"Pending Transfer Approval ({p['proposed_quantity']} {p['unit']})",
            "message": f"{p['medicine_name']}: {_clean_facility_name(p['donor_facility_name'])} -> {_clean_facility_name(p['recipient_facility_name'])} awaiting authorization.",
            "target_roles": ["network_admin", "hospital_admin", "supply_chain_manager"],
        })

    for issue in dq["issues"][:8]:
        if issue["status"] == "open" and issue["severity"] in ("critical", "high"):
            candidates.append({
                "dedup_key": f"dq:{issue['id']}",
                "category": "data_quality",
                "severity": issue["severity"],
                "facility_id": issue["facility_id"],
                "medicine_id": issue["medicine_id"],
                "title": f"Data Quality Issue: {issue['issue_type'].replace('_', ' ').title()}",
                "message": issue["description"].replace(" (Synthetic)", ""),
                "target_roles": ["network_admin", "pharmacist"],
            })

    with db.session(immediate=True, bump_cache=False) as conn:
        for c in candidates:
            conn.execute(
                """
                INSERT INTO alerts (
                    id, dedup_key, category, severity, facility_id, medicine_id,
                    title, message, target_roles_json, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
                ON CONFLICT(dedup_key) DO UPDATE SET
                    severity = excluded.severity,
                    title = excluded.title,
                    message = excluded.message
                """,
                (
                    f"ALT-{uuid.uuid4().hex[:8].upper()}",
                    c["dedup_key"],
                    c["category"],
                    c["severity"],
                    c["facility_id"],
                    c["medicine_id"],
                    c["title"],
                    c["message"],
                    json.dumps(c["target_roles"]),
                    now_iso,
                ),
            )

        # Auto-resolve stockout alerts that recovered above minimum reserve
        if healthy_pair_keys:
            for hk in healthy_pair_keys:
                conn.execute(
                    """
                    UPDATE alerts
                    SET status = 'resolved', acknowledged_by = 'system:auto_resolve', acknowledged_at = ?
                    WHERE dedup_key = ? AND status IN ('active', 'acknowledged')
                    """,
                    (now_iso, hk),
                )

        # Auto-resolve pending-approval alerts whose proposals are no longer pending
        active_approval_rows = conn.execute(
            "SELECT id, dedup_key FROM alerts WHERE category = 'pending_approval' AND status IN ('active', 'acknowledged')"
        ).fetchall()
        for ar in active_approval_rows:
            if ar["dedup_key"] not in pending_approval_keys:
                conn.execute(
                    """
                    UPDATE alerts
                    SET status = 'resolved', acknowledged_by = 'system:auto_resolve', acknowledged_at = ?
                    WHERE id = ?
                    """,
                    (now_iso, ar["id"]),
                )

    return list_alerts(user, include_resolved=include_resolved)


def update_alert_status(
    alert_id: str,
    new_status: str,
    note: str | None,
    user: AuthenticatedUser,
) -> dict[str, Any]:
    """Acknowledge or resolve an in-app operational alert with audit logging."""
    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    with db.session(immediate=True, bump_cache=False) as conn:
        row = conn.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone()
        if row is None:
            raise ValueError("Alert not found.")
        prev = row["status"]
        conn.execute(
            "UPDATE alerts SET status = ?, acknowledged_by = ?, acknowledged_at = ? WHERE id = ?",
            (new_status, user.username, now_iso, alert_id),
        )
        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action=f"ALERT_{new_status.upper()}",
            entity_type="alert",
            entity_id=alert_id,
            facility_id=row["facility_id"],
            medicine_id=row["medicine_id"],
            previous_state=prev,
            new_state=new_status,
            reason=note or f"Alert marked {new_status} in notification centre.",
        )
    return {"id": alert_id, "status": new_status}


def reevaluate_facility_medicine_alerts(
    facility_id: str,
    medicine_id: str,
    user: AuthenticatedUser,
) -> list[str]:
    """Re-run alert evaluation for a facility-medicine pair and auto-resolve stockout alerts if newStock > minReserve."""
    risks = evaluate_network_risk(horizon_days=7, facility_id=facility_id, medicine_id=medicine_id)
    if not risks:
        return []
    risk = risks[0]
    new_stock = int(risk["current_stock"])
    min_reserve = int(risk["safety_stock"])
    if new_stock <= min_reserve:
        return []

    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    dedup_key = f"stockout:{facility_id}:{medicine_id}"
    resolved_ids: list[str] = []
    with db.session(immediate=True, bump_cache=False) as conn:
        rows = conn.execute(
            """
            SELECT id, status FROM alerts
            WHERE dedup_key = ? AND status IN ('active', 'acknowledged')
            """,
            (dedup_key,),
        ).fetchall()
        for row in rows:
            conn.execute(
                "UPDATE alerts SET status = 'resolved', acknowledged_by = ?, acknowledged_at = ? WHERE id = ?",
                (user.username, now_iso, row["id"]),
            )
            record_audit_event(
                conn,
                user_id=user.id,
                username=user.username,
                role=user.role,
                action="ALERT_RESOLVED",
                entity_type="alert",
                entity_id=row["id"],
                facility_id=facility_id,
                medicine_id=medicine_id,
                previous_state=row["status"],
                new_state="resolved",
                reason=f"Auto-resolved Critical Stockout Risk: stock ({new_stock} {risk['unit']}) now exceeds minimum reserve ({min_reserve} {risk['unit']}).",
            )
            resolved_ids.append(row["id"])
    return resolved_ids
