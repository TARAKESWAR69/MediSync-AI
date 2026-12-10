"""Unified Supply Chain Command Centre (Overview) endpoint."""

from __future__ import annotations

from collections import defaultdict
from typing import Any

from fastapi import APIRouter, Depends, Query

from app.auth.rbac import AuthenticatedUser, require_permission
from app.db.connection import get_db
from app.models.schemas import DashboardAIBriefRequest
from app.services.alerts import sync_and_list_alerts
from app.services.audit import list_audit_events
from app.services.dashboard_ai import (
    build_dashboard_intelligence,
    generate_dashboard_ai_brief,
)
from app.services.data_quality import get_data_quality_summary, run_data_quality_scan
from app.services.expiry_rescue import analyze_expiry_rescue
from app.services.impact import calculate_impact_metrics
from app.services.procurement import get_procurement_recommendations
from app.services.redistribution import get_policy_settings, list_proposals
from app.services.risk_engine import evaluate_network_risk


router = APIRouter(prefix="/api/overview", tags=["Overview"])

_OVERVIEW_CACHE: dict[tuple[str, int, int, str], dict[str, Any]] = {}


def _assemble_overview_payload(
    *, horizon_days: int, user: AuthenticatedUser
) -> dict[str, Any]:
    """Assemble live metrics, shortage outlook, low-inventory status, and redistribution plan."""
    db = get_db()
    scope_key = user.facility_id if (user.role == "hospital_admin" and user.facility_id) else "network"
    cache_key = (str(db.db_path), db.mutation_version, horizon_days, scope_key)
    cached_ov = _OVERVIEW_CACHE.get(cache_key)
    if cached_ov is not None:
        return cached_ov

    with db.read_only() as conn:
        fac_count = conn.execute("SELECT COUNT(*) FROM facilities").fetchone()[0]
        med_count = conn.execute("SELECT COUNT(*) FROM medicines").fetchone()[0]
        demo_row = conn.execute("SELECT is_active, current_step FROM demo_state WHERE id = 1").fetchone()

    risks = evaluate_network_risk(horizon_days=horizon_days)
    # Scope view highlight if hospital_admin
    scoped_risks = (
        [r for r in risks if r["facility_id"] == user.facility_id]
        if user.role == "hospital_admin" and user.facility_id
        else risks
    )

    counts = {"critical": 0, "high": 0, "moderate": 0, "low": 0}
    for r in scoped_risks:
        counts[r["severity"]] += 1

    total_pairs = max(1, len(scoped_risks))
    healthy_ratio = round(((counts["low"] + counts["moderate"] * 0.5) / total_pairs) * 100.0, 1)

    # Facility health breakdown (Healthy / Needs attention / Critical)
    all_facilities_rows = {}
    with db.read_only() as conn:
        for fr in conn.execute("SELECT id, name, facility_type, city, state, region FROM facilities ORDER BY name").fetchall():
            all_facilities_rows[fr["id"]] = dict(fr)

    fac_health_map: dict[str, dict[str, Any]] = {}
    for r in scoped_risks:
        fid = r["facility_id"]
        if fid not in fac_health_map:
            fmeta = all_facilities_rows.get(fid, {})
            fac_health_map[fid] = {
                "facility_id": fid,
                "facility_name": r["facility_name"],
                "facility_type": r["facility_type"],
                "city": r["city"],
                "state": r["state"],
                "region": fmeta.get("region", r["region"]),
                "critical": 0,
                "high": 0,
                "moderate": 0,
                "low": 0,
                "min_days_remaining": r["days_remaining"],
            }
        fac_health_map[fid][r["severity"]] += 1
        fac_health_map[fid]["min_days_remaining"] = min(
            fac_health_map[fid]["min_days_remaining"], r["days_remaining"]
        )

    facility_statuses = []
    fac_status_counts = {"healthy": 0, "needs_attention": 0, "critical": 0}
    for f in fac_health_map.values():
        if f["critical"] > 0:
            st = "critical"
        elif f["high"] > 0:
            st = "needs_attention"
        else:
            st = "healthy"
        fac_status_counts[st] += 1
        facility_statuses.append({**f, "status": st})

    facility_statuses.sort(key=lambda x: (-x["critical"], -x["high"], x["min_days_remaining"]))
    facilities_attention = [f for f in facility_statuses if f["status"] != "healthy"][:8]

    # Surplus availability
    surplus_items = [
        {
            "facility_id": r["facility_id"],
            "facility_name": r["facility_name"],
            "medicine_id": r["medicine_id"],
            "medicine_name": r["medicine_name"],
            "unit": r["unit"],
            "surplus_units": int(r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]),
        }
        for r in risks
        if (r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]) >= 25
    ]
    surplus_items.sort(key=lambda x: -x["surplus_units"])

    # Regional breakdown chart data
    region_stats: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"region": "", "critical": 0, "high": 0, "moderate": 0, "low": 0, "total_stock": 0}
    )
    for r in risks:
        reg = r["region"]
        region_stats[reg]["region"] = reg
        region_stats[reg][r["severity"]] += 1
        region_stats[reg]["total_stock"] += r["current_stock"]

    expiry = analyze_expiry_rescue(within_days=30)
    proposals = list_proposals(limit=30)
    pending_proposals = [p for p in proposals if p["status"] == "pending"]
    procurement = get_procurement_recommendations()
    dq = get_data_quality_summary()
    if not dq["issues"]:
        dq = run_data_quality_scan()
    alerts = sync_and_list_alerts(user)
    impact = calculate_impact_metrics()
    recent_audit = list_audit_events(
        limit=10,
        facility_id=user.facility_id if user.role == "hospital_admin" else None,
    )["items"]
    policy = get_policy_settings()

    # Priority actionable queue (top items with plain-language context)
    priority_actions: list[dict[str, Any]] = []
    for r in scoped_risks[:4]:
        if r["severity"] in ("critical", "high"):
            priority_actions.append({
                "id": f"act-risk-{r['facility_id']}-{r['medicine_id']}",
                "type": "stockout_risk",
                "severity": r["severity"],
                "affected_medicine": r["medicine_name"],
                "affected_facility": r["facility_name"].split(" (")[0],
                "title": f"{r['medicine_name']} is running low at {r['facility_name'].split(' (')[0]}",
                "detail": f"{r['current_stock']} {r['unit']} in stock (minimum safe level: {r['safety_stock']} {r['unit']}).",
                "recommended_action": "Review transfer or order replenishment",
                "target_section": "shortages",
            })
    for p in pending_proposals[:3]:
        priority_actions.append({
            "id": f"act-prop-{p['id']}",
            "type": "pending_approval",
            "severity": "high",
            "affected_medicine": p["medicine_name"],
            "affected_facility": p["recipient_facility_name"].split(" (")[0],
            "title": f"Transfer ready for review: {p['proposed_quantity']} {p['unit']} {p['medicine_name']}",
            "detail": f"Send {p['proposed_quantity']} {p['unit']} from {p['donor_facility_name'].split(' (')[0]} to {p['recipient_facility_name'].split(' (')[0]}.",
            "recommended_action": "Review & approve transfer",
            "target_section": "transfers",
        })
    for b in expiry["batches"][:3]:
        if b["urgency"] in ("critical", "high"):
            priority_actions.append({
                "id": f"act-exp-{b['batch_id']}",
                "type": "expiry_rescue",
                "severity": "high" if b["urgency"] == "critical" else "moderate",
                "affected_medicine": b["medicine_name"],
                "affected_facility": b["facility_name"].split(" (")[0],
                "title": f"{b['medicine_name']} expires in {max(0, b['days_to_expiry'])} days at {b['facility_name'].split(' (')[0]}",
                "detail": f"{b['at_risk_wastage_units']} {b['unit']} may go unused before expiry.",
                "recommended_action": b["recommended_action"],
                "target_section": "inventory",
            })

    medicines_needing_attention = len(
        {r["medicine_id"] for r in scoped_risks if r["severity"] in ("critical", "high")}
        | {b["medicine_id"] for b in expiry["batches"] if b["days_to_expiry"] <= 30}
    )

    dashboard_ai = build_dashboard_intelligence(
        horizon_days=horizon_days,
        user=user,
        scoped_risks=scoped_risks,
        all_risks=risks,
        proposals=proposals,
        expiry=expiry,
        procurement=procurement,
    )

    payload = {
        "horizon_days": horizon_days,
        "role_scope": user.facility_id if user.role == "hospital_admin" else "network",
        "network_health": {
            "health_score": healthy_ratio,
            "facilities_monitored": 1 if (user.role == "hospital_admin" and user.facility_id) else fac_count,
            "total_network_facilities": fac_count,
            "medicines_monitored": med_count,
            "shortage_alerts": counts["critical"] + counts["high"],
            "medicines_needing_attention": medicines_needing_attention,
            # Keep the Overview KPI in sync with the active transfer rows shown
            # in dashboard_ai.redistribution_plan (including live recommendations).
            "pending_transfers": len(dashboard_ai.get("redistribution_plan", [])),
            "risk_counts": counts,
            "near_expiry_batches": expiry["within_30_days_count"],
            "surplus_pairs_available": len(surplus_items),
            "pending_approvals": len(pending_proposals),
            "procurement_alerts": sum(1 for pr in procurement["recommendations"] if pr["priority"] in ("emergency", "urgent")),
            "active_alerts": len(alerts),
            "data_quality_score": dq["score"],
            "emergency_auto_approval": policy["emergency_auto_approval"],
        },
        "facility_health_summary": {
            **fac_status_counts,
            "facilities": facility_statuses,
        },
        "priority_actions": priority_actions[:8],
        "top_critical_risks": [r for r in scoped_risks if r["severity"] in ("critical", "high")][:10],
        "facilities_attention": facilities_attention,
        "top_surplus": surplus_items[:8],
        "regional_conditions": list(region_stats.values()),
        "expiry_summary": {
            "within_30_days_count": expiry["within_30_days_count"],
            "within_30_days_value_at_risk_inr": expiry["within_30_days_value_at_risk_inr"],
            "total_batches_flagged": expiry["total_batches_flagged"],
            "potential_rescuable_units": expiry["potential_rescuable_units"],
            "potential_value_saved_inr": expiry["potential_value_saved_inr"],
        },
        "impact": impact,
        "recent_activity": recent_audit,
        "demo_active": bool(demo_row["is_active"]) if demo_row else False,
        "demo_step": int(demo_row["current_step"]) if demo_row else 0,
        "synthetic_label": "Synthetic Indian Healthcare Network Data (Seed=42) — Decision-Support Prototype",
        **dashboard_ai,
    }
    if len(_OVERVIEW_CACHE) > 24:
        _OVERVIEW_CACHE.clear()
    _OVERVIEW_CACHE[cache_key] = payload
    return payload


@router.get("")
def get_command_centre_overview(
    horizon_days: int = Query(default=7, ge=1, le=14),
    user: AuthenticatedUser = Depends(require_permission("overview:read")),
) -> dict[str, Any]:
    """Return calculated live metrics for the Unified Command Centre."""
    return _assemble_overview_payload(horizon_days=horizon_days, user=user)


@router.post("/ai-brief")
def get_dashboard_ai_brief(
    payload: DashboardAIBriefRequest,
    user: AuthenticatedUser = Depends(require_permission("overview:read")),
) -> dict[str, Any]:
    """Return an AI-synthesized executive dashboard brief grounded in live overview data."""
    overview_data = _assemble_overview_payload(horizon_days=payload.horizon_days, user=user)
    return generate_dashboard_ai_brief(
        horizon_days=payload.horizon_days,
        user=user,
        intelligence=overview_data,
        language=payload.language,
        force_refresh=payload.force_refresh,
    )
