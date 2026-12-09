"""Non-destructive What-If Simulation Engine.

Tests operational shocks using the actual forecasting and risk calculation
engines without mutating production inventory balances.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

from app.auth.rbac import AuthenticatedUser
from app.db.connection import get_db
from app.models.schemas import SimulationRunRequest
from app.services.audit import record_audit_event
from app.services.redistribution import generate_redistribution_proposals
from app.services.risk_engine import evaluate_network_risk


DENGUE_ESSENTIAL_MEDICINES = {
    "MED-RL-500",
    "MED-NS-500",
    "MED-PARA-500",
    "MED-PARA-PED",
    "MED-ONDA-4",
    "MED-CEFT-1G",
    "MED-DOXY-100",
}


def _build_shock_inputs(
    payload: SimulationRunRequest,
    baseline: list[dict[str, Any]],
) -> tuple[dict[tuple[str, str], float], dict[tuple[str, str], float], int, set[str], set[str]]:
    """Translate user-selected crisis scenario parameters into risk engine overrides."""
    demand_overrides: dict[tuple[str, str], float] = {}
    stock_reductions: dict[tuple[str, str], float] = {}
    extra_lead = payload.extra_lead_time_days

    if payload.scenario_type == "supplier_delay" and extra_lead == 0:
        extra_lead = 5
    elif payload.scenario_type in ("transport_disruption", "road_closure") and extra_lead == 0:
        extra_lead = 4

    blocked_regions: set[str] = set()
    blocked_facilities: set[str] = set()
    if payload.scenario_type == "road_closure":
        if payload.facility_id:
            blocked_facilities.add(payload.facility_id)
        if payload.region:
            blocked_regions.add(payload.region)
        elif not payload.facility_id:
            blocked_regions.add("South")

    for item in baseline:
        fac_match = (not payload.facility_id or item["facility_id"] == payload.facility_id) and (
            not payload.region or item["region"].lower() == payload.region.lower()
        )
        med_match = not payload.medicine_id or item["medicine_id"] == payload.medicine_id
        if payload.scenario_type == "dengue_spike" and not payload.medicine_id:
            med_match = item["medicine_id"] in DENGUE_ESSENTIAL_MEDICINES
        if not (fac_match and med_match):
            continue

        key = (item["facility_id"], item["medicine_id"])
        if payload.scenario_type in ("demand_surge", "dengue_spike", "patient_surge", "regional_demand_increase"):
            demand_overrides[key] = payload.demand_multiplier
        elif payload.scenario_type in ("stock_reduction", "batch_expiry"):
            pct = payload.stock_reduction_pct if payload.stock_reduction_pct > 0 else 0.45
            stock_reductions[key] = pct

    return demand_overrides, stock_reductions, extra_lead, blocked_regions, blocked_facilities


def _build_live_recommendation_diff(
    baseline_transfers: list[dict[str, Any]],
    simulated_transfers: list[dict[str, Any]],
    simulated: list[dict[str, Any]],
    payload: SimulationRunRequest,
) -> dict[str, Any]:
    """Compute live transfer recommendation diffs and fallback urgent purchase actions."""
    base_tr_by_target = {(t["recipient_facility_id"], t["medicine_id"]): t for t in baseline_transfers}
    sim_tr_by_target = {(t["recipient_facility_id"], t["medicine_id"]): t for t in simulated_transfers}
    recommendation_changes: list[dict[str, Any]] = []

    for pair, sim_t in sim_tr_by_target.items():
        base_t = base_tr_by_target.get(pair)
        if base_t is None:
            recommendation_changes.append({
                "change_type": "new_transfer",
                "medicine_name": sim_t["medicine_name"],
                "recipient": sim_t["recipient_facility_name"],
                "detail": (
                    f"New transfer: send {sim_t['proposed_quantity']} {sim_t['unit']} "
                    f"from {sim_t['donor_facility_name'].split(' (')[0]} (~{sim_t['estimated_transport_hours']}h)"
                ),
            })
        elif (
            base_t["donor_facility_id"] != sim_t["donor_facility_id"]
            or abs(int(sim_t["proposed_quantity"]) - int(base_t["proposed_quantity"])) >= 10
        ):
            recommendation_changes.append({
                "change_type": "rerouted_or_scaled",
                "medicine_name": sim_t["medicine_name"],
                "recipient": sim_t["recipient_facility_name"],
                "detail": (
                    f"Updated match: {base_t['donor_facility_name'].split(' (')[0]} ({base_t['proposed_quantity']} {sim_t['unit']}) "
                    f"-> {sim_t['donor_facility_name'].split(' (')[0]} ({sim_t['proposed_quantity']} {sim_t['unit']})"
                ),
            })

    for pair, base_t in base_tr_by_target.items():
        if pair not in sim_tr_by_target:
            reason_txt = (
                "Road corridor blocked — switch to Urgent Supplier PO or Pharmacist-Approved Substitute."
                if payload.scenario_type == "road_closure"
                else "Donor surplus exhausted under stress — Urgent Supplier PO required."
            )
            recommendation_changes.append({
                "change_type": "route_blocked_or_exhausted",
                "medicine_name": base_t["medicine_name"],
                "recipient": base_t["recipient_facility_name"],
                "detail": f"Previously matched from {base_t['donor_facility_name'].split(' (')[0]}. {reason_txt}",
            })

    simulated_urgent_purchases = [
        {
            "facility_id": s["facility_id"],
            "facility_name": s["facility_name"],
            "medicine_id": s["medicine_id"],
            "medicine_name": s["medicine_name"],
            "unit": s["unit"],
            "severity": s["severity"],
            "days_remaining": s["days_remaining"],
            "suggested_action": (
                "Pharmacist substitute / Emergency air-dispatch"
                if payload.scenario_type == "road_closure" and (s["facility_id"], s["medicine_id"]) not in sim_tr_by_target
                else ("Transfer + Urgent PO" if (s["facility_id"], s["medicine_id"]) in sim_tr_by_target else "Urgent Supplier PO")
            ),
        }
        for s in simulated
        if s["severity"] in ("critical", "high") and s["avg_daily_demand"] > 0
    ][:12]

    return {
        "baseline_transfers_count": len(baseline_transfers),
        "simulated_transfers_count": len(simulated_transfers),
        "baseline_transfers": baseline_transfers[:8],
        "simulated_transfers": simulated_transfers[:8],
        "recommendation_changes": recommendation_changes[:12],
        "simulated_urgent_actions": simulated_urgent_purchases,
    }


def run_what_if_simulation(
    payload: SimulationRunRequest,
    user: AuthenticatedUser,
) -> dict[str, Any]:
    """Compare baseline network risk vs simulated shock parameters without altering stock."""
    db = get_db()
    baseline = evaluate_network_risk(horizon_days=payload.horizon_days)
    demand_overrides, stock_reductions, extra_lead, blocked_regions, blocked_facilities = _build_shock_inputs(
        payload, baseline
    )

    simulated = evaluate_network_risk(
        horizon_days=payload.horizon_days,
        demand_overrides=demand_overrides,
        extra_lead_time_days=extra_lead,
        stock_reduction_map=stock_reductions,
    )

    # Re-optimize network transfers live on baseline vs simulated state
    baseline_transfers = generate_redistribution_proposals(
        horizon_days=payload.horizon_days,
        user=user,
        persist=False,
        risk_rows_override=baseline,
    )
    simulated_transfers = generate_redistribution_proposals(
        horizon_days=payload.horizon_days,
        user=user,
        persist=False,
        risk_rows_override=simulated,
        blocked_regions=blocked_regions,
        blocked_facilities=blocked_facilities,
        extra_transit_hours=6.0 if payload.scenario_type == "transport_disruption" else 0.0,
    )
    live_recommendations = _build_live_recommendation_diff(
        baseline_transfers, simulated_transfers, simulated, payload
    )

    base_map = {(r["facility_id"], r["medicine_id"]): r for r in baseline}
    changed_items: list[dict[str, Any]] = []
    newly_at_risk = 0
    additional_deficit_units = 0.0

    for sim in simulated:
        key = (sim["facility_id"], sim["medicine_id"])
        b = base_map.get(key)
        if not b:
            continue
        sev_changed = sim["severity"] != b["severity"]
        proj_delta = round(sim["projected_remaining_stock"] - b["projected_remaining_stock"], 1)
        if sev_changed or abs(proj_delta) >= 5:
            if b["severity"] in ("low", "moderate") and sim["severity"] in ("critical", "high"):
                newly_at_risk += 1
            if sim["projected_remaining_stock"] < 0 and sim["projected_remaining_stock"] < b["projected_remaining_stock"]:
                additional_deficit_units += abs(sim["projected_remaining_stock"] - min(0.0, b["projected_remaining_stock"]))
            changed_items.append({
                "facility_id": sim["facility_id"],
                "facility_name": sim["facility_name"],
                "medicine_id": sim["medicine_id"],
                "medicine_name": sim["medicine_name"],
                "unit": sim["unit"],
                "baseline_severity": b["severity"],
                "simulated_severity": sim["severity"],
                "baseline_days_remaining": b["days_remaining"],
                "simulated_days_remaining": sim["days_remaining"],
                "baseline_projected_stock": b["projected_remaining_stock"],
                "simulated_projected_stock": sim["projected_remaining_stock"],
                "projected_delta": proj_delta,
            })

    severity_rank = {"critical": 0, "high": 1, "moderate": 2, "low": 3}
    changed_items.sort(key=lambda x: (severity_rank[x["simulated_severity"]], x["projected_delta"]))

    base_counts = {"critical": 0, "high": 0, "moderate": 0, "low": 0}
    sim_counts = {"critical": 0, "high": 0, "moderate": 0, "low": 0}
    for r in baseline:
        base_counts[r["severity"]] += 1
    for r in simulated:
        sim_counts[r["severity"]] += 1

    summary = {
        "is_simulated": True,
        "scenario_type": payload.scenario_type,
        "horizon_days": payload.horizon_days,
        "baseline_counts": base_counts,
        "simulated_counts": sim_counts,
        "newly_escalated_to_high_critical": newly_at_risk,
        "additional_projected_shortage_units": round(additional_deficit_units, 1),
        "impacted_pairs_count": len(changed_items),
        "production_inventory_modified": False,
    }

    sim_id = f"SIM-{uuid.uuid4().hex[:8].upper()}"
    if payload.save_report:
        now_iso = datetime.now(timezone.utc).isoformat()
        with db.session(immediate=True, bump_cache=False) as conn:
            conn.execute(
                """
                INSERT INTO simulation_scenarios (id, name, scenario_type, parameters_json, summary_json, created_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    sim_id,
                    payload.name,
                    payload.scenario_type,
                    payload.model_dump_json(),
                    json.dumps(summary),
                    user.username,
                    now_iso,
                ),
            )
            record_audit_event(
                conn,
                user_id=user.id,
                username=user.username,
                role=user.role,
                action="WHAT_IF_SIMULATION_RUN",
                entity_type="simulation_scenario",
                entity_id=sim_id,
                facility_id=payload.facility_id,
                medicine_id=payload.medicine_id,
                new_state=f"{sim_counts['critical']}_critical",
                reason=f"Ran non-destructive what-if scenario '{payload.name}' ({payload.scenario_type}).",
                metadata=summary,
            )

    return {
        "simulation_id": sim_id,
        "name": payload.name,
        "summary": summary,
        "changed_items": changed_items[:40],
        "live_recommendations": live_recommendations,
    }


def list_saved_simulations(limit: int = 20) -> list[dict[str, Any]]:
    """Return previously saved simulation scenario summaries."""
    db = get_db()
    with db.read_only() as conn:
        rows = conn.execute(
            "SELECT * FROM simulation_scenarios ORDER BY created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
    out = []
    for r in rows:
        item = dict(r)
        item["parameters"] = json.loads(item.pop("parameters_json") or "{}")
        item["summary"] = json.loads(item.pop("summary_json") or "{}")
        out.append(item)
    return out
