"""Intelligent FEFO & Equity-Aware Redistribution Optimizer + Emergency Auto-Approval Policy."""

from __future__ import annotations

import json
import math
import uuid
from collections import defaultdict
from datetime import date, datetime, timezone
from typing import Any

from app.auth.rbac import AuthenticatedUser
from app.db.connection import get_db
from app.services.audit import record_audit_event
from app.services.data_quality import get_affected_dq_map
from app.services.inventory_rules import evaluate_transfer_safety, get_stock_status
from app.services.risk_engine import evaluate_network_risk


MAX_COLD_CHAIN_VEHICLE_UNITS = 600
MAX_STANDARD_VEHICLE_UNITS = 1000
MAX_COLD_CHAIN_TRANSIT_HOURS = 18.0
MAX_STANDARD_TRANSIT_HOURS = 36.0
ESSENTIALITY_PRIORITY_WEIGHT = {
    "critical_essential": 3.0,
    "essential": 1.6,
    "supportive": 1.0,
}


ACTIVE_TRANSFER_STATUSES = frozenset({"pending", "approved", "auto_approved", "in_transit"})


def _classify_post_transfer_risk(
    *,
    stock_after: int,
    avg_daily: float,
    safety_stock: int,
    predicted_consumption: float,
    lead_time: int,
    horizon_days: int,
) -> tuple[str, float]:
    """Evaluate stockout severity and days-of-coverage after a proposed transfer."""
    days_after = round(stock_after / avg_daily, 1) if avg_daily > 0 else 999.0
    projected_after = stock_after - predicted_consumption
    if avg_daily == 0 and stock_after == 0:
        return "moderate", days_after
    if stock_after <= 0 or (avg_daily > 0 and days_after <= 2.0):
        return "critical", days_after
    if projected_after < 0 and days_after <= horizon_days:
        return ("critical" if days_after <= 3.0 else "high"), days_after
    if stock_after < safety_stock or (avg_daily > 0 and days_after <= max(3.5, lead_time * 0.75)):
        return "high", days_after
    if projected_after < safety_stock:
        return "moderate", days_after
    return "low", days_after


def assess_transfer_safety(
    *,
    donor_stock_before: int,
    donor_avg_daily: float,
    donor_safety_stock: int,
    donor_predicted_consumption: float,
    donor_lead_time: int,
    donor_severity_before: str,
    recipient_stock_before: int,
    recipient_avg_daily: float,
    recipient_safety_stock: int,
    recipient_predicted_consumption: float,
    recipient_lead_time: int,
    recipient_severity_before: str,
    proposed_qty: int,
    days_to_expiry: int | None,
    transport_hours: float,
    requires_cold_chain: bool,
    cold_chain_ok: bool,
    horizon_days: int = 7,
) -> dict[str, Any]:
    """Run explicit before/after sender & receiver safety check and block shortage-shifting."""
    donor_days_before = round(donor_stock_before / donor_avg_daily, 1) if donor_avg_daily > 0 else 999.0
    rec_days_before = round(recipient_stock_before / recipient_avg_daily, 1) if recipient_avg_daily > 0 else 999.0

    donor_stock_after = max(0, donor_stock_before - proposed_qty)
    rec_stock_after = recipient_stock_before + proposed_qty

    donor_risk_after, donor_days_after = _classify_post_transfer_risk(
        stock_after=donor_stock_after,
        avg_daily=donor_avg_daily,
        safety_stock=donor_safety_stock,
        predicted_consumption=donor_predicted_consumption,
        lead_time=donor_lead_time,
        horizon_days=horizon_days,
    )
    rec_risk_after, rec_days_after = _classify_post_transfer_risk(
        stock_after=rec_stock_after,
        avg_daily=recipient_avg_daily,
        safety_stock=recipient_safety_stock,
        predicted_consumption=recipient_predicted_consumption,
        lead_time=recipient_lead_time,
        horizon_days=horizon_days,
    )

    shortage_shifted = (
        donor_risk_after in ("critical", "high")
        or donor_stock_after < donor_safety_stock
        or (donor_stock_after - donor_predicted_consumption) < donor_safety_stock
    )
    vehicle_capacity = MAX_COLD_CHAIN_VEHICLE_UNITS if requires_cold_chain else MAX_STANDARD_VEHICLE_UNITS
    vehicle_type = "Cold-Chain Refrigerated Van" if requires_cold_chain else "Standard Logistics Van"
    vehicle_ok = 0 < proposed_qty <= vehicle_capacity
    max_hours = MAX_COLD_CHAIN_TRANSIT_HOURS if requires_cold_chain else MAX_STANDARD_TRANSIT_HOURS
    travel_time_ok = transport_hours <= max_hours
    transport_days = math.ceil(transport_hours / 24.0)
    expiry_ok = days_to_expiry is not None and days_to_expiry >= (transport_days + 5)

    passed = (
        not shortage_shifted
        and cold_chain_ok
        and vehicle_ok
        and travel_time_ok
        and expiry_ok
    )

    if shortage_shifted:
        summary = (
            f"REJECTED: Transfer would shift shortage to sender "
            f"(sender drops from {donor_severity_before} to {donor_risk_after}, {donor_stock_after} < safe reserve)."
        )
    elif not passed:
        reasons = []
        if not cold_chain_ok:
            reasons.append("cold-chain missing")
        if not travel_time_ok:
            reasons.append("transit exceeds window")
        if not vehicle_ok:
            reasons.append("exceeds vehicle capacity")
        if not expiry_ok:
            reasons.append("insufficient remaining shelf life")
        summary = f"BLOCKED: Logistics check failed ({', '.join(reasons)})."
    else:
        summary = (
            f"SAFE: Sender remains {donor_risk_after} ({donor_stock_after} units, {donor_days_after}d); "
            f"receiver improves from {recipient_severity_before} to {rec_risk_after} ({rec_stock_after} units, {rec_days_after}d)."
        )

    donor_eval = evaluate_transfer_safety(donor_stock_before, proposed_qty, donor_safety_stock)
    rec_before_status = get_stock_status(recipient_stock_before, recipient_safety_stock)
    rec_after_status = get_stock_status(rec_stock_after, recipient_safety_stock)

    return {
        "passed": passed,
        "shortage_shifted": shortage_shifted,
        "summary": summary,
        "sender": {
            "before_stock": donor_stock_before,
            "after_stock": donor_stock_after,
            "before_days": donor_days_before,
            "after_days": donor_days_after,
            "before_risk": donor_severity_before,
            "after_risk": donor_risk_after,
            "before_status": donor_eval["before_status"],
            "after_status": donor_eval["after_status"],
            "safety_stock": donor_safety_stock,
            "min_reserve": donor_safety_stock,
            "keeps_min_reserve": donor_eval["is_safe"],
        },
        "receiver": {
            "before_stock": recipient_stock_before,
            "after_stock": rec_stock_after,
            "before_days": rec_days_before,
            "after_days": rec_days_after,
            "before_risk": recipient_severity_before,
            "after_risk": rec_risk_after,
            "before_status": rec_before_status,
            "after_status": rec_after_status,
            "safety_stock": recipient_safety_stock,
            "min_reserve": recipient_safety_stock,
        },
        "logistics": {
            "vehicle_type": vehicle_type,
            "vehicle_capacity_units": vehicle_capacity,
            "vehicle_utilization_pct": round((proposed_qty / vehicle_capacity) * 100.0, 1),
            "cold_chain_verified": cold_chain_ok,
            "travel_time_ok": travel_time_ok,
            "vehicle_capacity_ok": vehicle_ok,
            "expiry_ok": expiry_ok,
        },
    }


def assess_pair_transfer_safety(
    donor_risk: dict[str, Any] | None,
    recipient_risk: dict[str, Any] | None,
    *,
    proposed_qty: int,
    days_to_expiry: int | None,
    transport_hours: float,
    cold_chain_ok: bool,
    horizon_days: int = 7,
    requires_cold_chain: bool | None = None,
    donor_stock_fallback: int = 0,
    donor_safety_fallback: int = 0,
    recipient_stock_fallback: int = 0,
) -> dict[str, Any]:
    """Adapter calling assess_transfer_safety directly from donor/recipient risk rows."""
    cold_flag = (
        requires_cold_chain
        if requires_cold_chain is not None
        else bool((recipient_risk or {}).get("requires_cold_chain", False))
    )
    return assess_transfer_safety(
        donor_stock_before=int(donor_risk["current_stock"]) if donor_risk else donor_stock_fallback,
        donor_avg_daily=float(donor_risk["avg_daily_demand"]) if donor_risk else 0.0,
        donor_safety_stock=int(donor_risk["safety_stock"]) if donor_risk else donor_safety_fallback,
        donor_predicted_consumption=float(donor_risk["predicted_consumption"]) if donor_risk else 0.0,
        donor_lead_time=int(donor_risk["supplier_lead_time_days"]) if donor_risk else 4,
        donor_severity_before=str(donor_risk["severity"]) if donor_risk else "low",
        recipient_stock_before=int(recipient_risk["current_stock"]) if recipient_risk else recipient_stock_fallback,
        recipient_avg_daily=float(recipient_risk["avg_daily_demand"]) if recipient_risk else 0.0,
        recipient_safety_stock=int(recipient_risk["safety_stock"]) if recipient_risk else 0,
        recipient_predicted_consumption=float(recipient_risk["predicted_consumption"]) if recipient_risk else 0.0,
        recipient_lead_time=int(recipient_risk["supplier_lead_time_days"]) if recipient_risk else 4,
        recipient_severity_before=str(recipient_risk["severity"]) if recipient_risk else "high",
        proposed_qty=proposed_qty,
        days_to_expiry=days_to_expiry,
        transport_hours=transport_hours,
        requires_cold_chain=cold_flag,
        cold_chain_ok=cold_chain_ok,
        horizon_days=horizon_days,
    )


def _verify_donor_batch_and_reserve(
    conn: Any,
    *,
    batch_id: str,
    donor_facility_id: str,
    medicine_id: str,
    qty: int,
    donor_safety_stock: int,
    batch_err: str,
    reserve_err: str,
) -> tuple[Any, int]:
    """Verify source batch quantity and ensure transfer preserves donor safety stock."""
    donor_batch = conn.execute("SELECT * FROM medicine_batches WHERE id = ?", (batch_id,)).fetchone()
    if donor_batch is None or int(donor_batch["quantity_available"]) < qty:
        raise ValueError(batch_err)

    total_donor = int(
        conn.execute(
            """
            SELECT COALESCE(SUM(quantity_available), 0) AS total
            FROM medicine_batches
            WHERE facility_id = ? AND medicine_id = ? AND is_quarantined = 0
            """,
            (donor_facility_id, medicine_id),
        ).fetchone()["total"]
    )
    if (total_donor - qty) < donor_safety_stock:
        raise ValueError(reserve_err)
    return donor_batch, total_donor


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute great-circle distance in kilometers between two coordinates."""
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a)), 1)


def get_policy_settings() -> dict[str, Any]:
    """Read network redistribution and auto-approval settings from SQLite."""
    db = get_db()
    with db.read_only() as conn:
        rows = conn.execute("SELECT key, value, updated_by, updated_at FROM app_settings").fetchall()
    raw = {r["key"]: dict(r) for r in rows}
    return {
        "emergency_auto_approval": raw.get("emergency_auto_approval", {}).get("value", "false") == "true",
        "auto_approval_max_units": int(raw.get("auto_approval_max_units", {}).get("value", "800")),
        "min_transfer_shelf_life_days": int(raw.get("min_transfer_shelf_life_days", {}).get("value", "14")),
        "forecast_default_horizon": int(raw.get("forecast_default_horizon", {}).get("value", "7")),
        "equity_priority_weight": float(raw.get("equity_priority_weight", {}).get("value", "0.35")),
        "updated_by": raw.get("emergency_auto_approval", {}).get("updated_by", "system"),
        "updated_at": raw.get("emergency_auto_approval", {}).get("updated_at", ""),
    }


def _evaluate_auto_approval(
    *,
    policy_enabled: bool,
    recipient_severity: str,
    donor_post_stock: int,
    donor_safety_stock: int,
    proposed_qty: int,
    donor_surplus: int,
    max_units_cap: int,
    days_to_expiry: int | None,
    transport_hours: float,
    min_shelf_life_days: int,
    cold_chain_ok: bool,
    dq_issues_present: bool,
    conflict_exists: bool,
) -> tuple[bool, list[dict[str, Any]], str]:
    """Check all explicit safety constraints required for Emergency Auto-Approval."""
    transport_days = math.ceil(transport_hours / 24.0)
    checks = [
        {
            "rule": "policy_enabled",
            "passed": policy_enabled,
            "detail": "Emergency Auto-Approval policy must be explicitly enabled by Network Admin.",
        },
        {
            "rule": "urgent_shortage",
            "passed": recipient_severity in ("critical", "high"),
            "detail": f"Recipient severity is '{recipient_severity}' (requires 'critical' or 'high').",
        },
        {
            "rule": "donor_safety_stock_protected",
            "passed": donor_post_stock >= donor_safety_stock,
            "detail": f"Donor remaining stock ({donor_post_stock}) >= safety stock ({donor_safety_stock}).",
        },
        {
            "rule": "within_surplus_and_cap",
            "passed": 0 < proposed_qty <= donor_surplus and proposed_qty <= max_units_cap,
            "detail": f"Proposed qty ({proposed_qty}) <= donor surplus ({donor_surplus}) and policy cap ({max_units_cap}).",
        },
        {
            "rule": "expiry_feasibility",
            "passed": days_to_expiry is not None and days_to_expiry >= (min_shelf_life_days + transport_days),
            "detail": f"Batch expiry ({days_to_expiry}d) >= required shelf life ({min_shelf_life_days + transport_days}d).",
        },
        {
            "rule": "cold_chain_and_batch_validity",
            "passed": cold_chain_ok,
            "detail": "Cold-chain and batch integrity constraints satisfied.",
        },
        {
            "rule": "no_conflicts_or_critical_dq",
            "passed": not conflict_exists and not dq_issues_present,
            "detail": "No conflicting transfer or blocking data quality flags on donor/recipient.",
        },
    ]

    all_ok = all(c["passed"] for c in checks)
    if not policy_enabled:
        summary = "Emergency Auto-Approval is OFF; human authorization required."
    elif all_ok:
        summary = "Auto-approved (simulated workflow): all 7 emergency safety constraints satisfied."
    else:
        failed = [c["rule"] for c in checks if not c["passed"] and c["rule"] != "policy_enabled"]
        summary = f"Held for human review: safety check(s) failed ({', '.join(failed)})."
    return all_ok, checks, summary


def generate_redistribution_proposals(
    *,
    horizon_days: int = 7,
    user: AuthenticatedUser,
    medicine_id: str | None = None,
    facility_id: str | None = None,
    persist: bool = True,
    is_demo_scenario: bool = False,
    risk_rows_override: list[dict[str, Any]] | None = None,
    blocked_regions: set[str] | None = None,
    blocked_facilities: set[str] | None = None,
    extra_transit_hours: float = 0.0,
) -> list[dict[str, Any]]:
    """Run network-wide FEFO, safety-checked, cold-chain, capacity & equity optimization."""
    db = get_db()
    today = date.today()
    now_iso = datetime.now(timezone.utc).isoformat()
    policy = get_policy_settings()
    dq_map = get_affected_dq_map()
    blocked_regions_lc = {r.strip().lower() for r in (blocked_regions or set()) if r}
    blocked_fac_set = set(blocked_facilities or set())

    risk_rows = (
        risk_rows_override
        if risk_rows_override is not None
        else evaluate_network_risk(horizon_days=horizon_days, medicine_id=medicine_id)
    )

    with db.read_only() as conn:
        fac_coords = {
            r["id"]: (float(r["latitude"]), float(r["longitude"]), bool(r["has_cold_chain"]), r["name"], r["region"])
            for r in conn.execute("SELECT id, latitude, longitude, has_cold_chain, name, region FROM facilities").fetchall()
        }
        batch_rows = conn.execute(
            """
            SELECT * FROM medicine_batches
            WHERE is_quarantined = 0 AND quantity_available > 0 AND expiry_date IS NOT NULL
            ORDER BY expiry_date ASC
            """
        ).fetchall()
        active_props = conn.execute(
            """
            SELECT donor_facility_id, recipient_facility_id, medicine_id, batch_id, proposed_quantity, status
            FROM redistribution_proposals
            WHERE status IN ('pending', 'approved', 'auto_approved', 'in_transit')
            """
        ).fetchall()

    existing_pairs = (
        {(p["donor_facility_id"], p["recipient_facility_id"], p["medicine_id"]) for p in active_props}
        if risk_rows_override is None
        else set()
    )
    allocated_from_batch: dict[str, int] = defaultdict(int)
    if risk_rows_override is None:
        for p in active_props:
            if p["status"] != "in_transit":
                allocated_from_batch[p["batch_id"]] += int(p["proposed_quantity"])

    batches_by_fac_med: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for b in batch_rows:
        b_dict = dict(b)
        try:
            exp_d = date.fromisoformat(b_dict["expiry_date"])
            b_dict["days_to_expiry"] = (exp_d - today).days
        except ValueError:
            continue
        if b_dict["days_to_expiry"] <= 2:
            continue
        avail_unreserved = int(b_dict["quantity_available"]) - allocated_from_batch[b_dict["id"]]
        if avail_unreserved > 0:
            b_dict["unreserved_qty"] = avail_unreserved
            batches_by_fac_med[(b_dict["facility_id"], b_dict["medicine_id"])].append(b_dict)

    by_medicine_recipients: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_medicine_donors: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for item in risk_rows:
        med = item["medicine_id"]
        if medicine_id and med != medicine_id:
            continue
        if item["severity"] in ("critical", "high", "moderate"):
            if facility_id and item["facility_id"] != facility_id:
                continue
            deficit = max(
                1,
                math.ceil(max(0.0, -item["projected_remaining_stock"]) + max(0.0, item["safety_stock"] - max(0.0, item["projected_remaining_stock"]))),
            )
            if deficit > 0 and item["avg_daily_demand"] > 0:
                ess_mult = ESSENTIALITY_PRIORITY_WEIGHT.get(item["essentiality"], 1.0)
                urgency = 10.0 / max(0.4, item["days_remaining"])
                equity_boost = 1.0 + policy["equity_priority_weight"] * (item["equity_weight"] - 1.0)
                score = round(urgency * ess_mult * equity_boost, 3)
                by_medicine_recipients[med].append({**item, "needed_qty": deficit, "priority_score": score})

        # Potential donor: strictly retains horizon demand + safety stock (and respects expiring excess)
        surplus = math.floor(item["current_stock"] - item["predicted_consumption"] - item["safety_stock"])
        if surplus >= 15:
            by_medicine_donors[med].append({**item, "remaining_surplus": int(surplus)})

    # Build global candidate arcs across ALL medicines so life-saving items optimize first network-wide
    candidate_arcs: list[tuple[float, dict[str, Any], dict[str, Any], float, float, dict[str, Any], int]] = []
    rejected_shortage_shift_count = 0
    rejected_cold_chain_count = 0
    rejected_road_blocked_count = 0
    rejected_transit_time_count = 0

    for med, recipients in by_medicine_recipients.items():
        donors = by_medicine_donors.get(med, [])
        if not donors:
            continue
        for rec in recipients:
            r_meta = fac_coords.get(rec["facility_id"])
            if not r_meta:
                continue
            r_lat, r_lon, r_cold, _, r_reg = r_meta
            if rec["requires_cold_chain"] and not r_cold:
                rejected_cold_chain_count += 1
                continue
            if rec["facility_id"] in blocked_fac_set or r_reg.lower() in blocked_regions_lc:
                rejected_road_blocked_count += 1
                continue

            for don in donors:
                if don["facility_id"] == rec["facility_id"] or don["remaining_surplus"] < 10:
                    continue
                if (don["facility_id"], rec["facility_id"], med) in existing_pairs:
                    continue
                d_meta = fac_coords.get(don["facility_id"])
                if not d_meta:
                    continue
                d_lat, d_lon, d_cold, _, d_reg = d_meta
                if don["requires_cold_chain"] and not d_cold:
                    rejected_cold_chain_count += 1
                    continue
                if don["facility_id"] in blocked_fac_set or d_reg.lower() in blocked_regions_lc:
                    rejected_road_blocked_count += 1
                    continue

                dist_km = haversine_km(d_lat, d_lon, r_lat, r_lon)
                if dist_km > 1800:
                    continue
                transport_hours = round(dist_km / 48.0 + 1.5 + extra_transit_hours, 1)
                max_hours = MAX_COLD_CHAIN_TRANSIT_HOURS if rec["requires_cold_chain"] else MAX_STANDARD_TRANSIT_HOURS
                if transport_hours > max_hours:
                    rejected_transit_time_count += 1
                    continue

                transport_days = math.ceil(transport_hours / 24.0)
                fefo_batches = [
                    b for b in batches_by_fac_med.get((don["facility_id"], med), [])
                    if b["unreserved_qty"] >= 10 and b["days_to_expiry"] >= (transport_days + 5)
                ]
                if not fefo_batches:
                    continue
                best_batch = fefo_batches[0]

                vehicle_cap = MAX_COLD_CHAIN_VEHICLE_UNITS if rec["requires_cold_chain"] else MAX_STANDARD_VEHICLE_UNITS
                est_qty = min(rec["needed_qty"], don["remaining_surplus"], best_batch["unreserved_qty"], vehicle_cap)
                if est_qty < 10:
                    continue

                safety = assess_pair_transfer_safety(
                    don,
                    rec,
                    proposed_qty=est_qty,
                    days_to_expiry=best_batch["days_to_expiry"],
                    transport_hours=transport_hours,
                    cold_chain_ok=True,
                    horizon_days=horizon_days,
                )
                if safety["shortage_shifted"] or not safety["passed"]:
                    rejected_shortage_shift_count += 1
                    continue

                fefo_bonus = 220.0 if best_batch["days_to_expiry"] <= 45 else 0.0
                global_score = (rec["priority_score"] * 100.0) + fefo_bonus - (dist_km * 0.12)
                candidate_arcs.append((global_score, rec, don, dist_km, transport_hours, best_batch, vehicle_cap, est_qty, safety))

    # Global network-wide allocation sorted by life-saving priority, urgency, equity & FEFO rescue
    candidate_arcs.sort(key=lambda x: (-x[0], x[3]))

    generated: list[dict[str, Any]] = []
    for _, rec, don, dist_km, transport_hours, batch, vehicle_cap, est_qty, est_safety in candidate_arcs:
        if len(generated) >= 25:
            break
        med = rec["medicine_id"]
        if rec["needed_qty"] <= 0 or don["remaining_surplus"] < 10 or batch["unreserved_qty"] < 10:
            continue
        if (don["facility_id"], rec["facility_id"], med) in existing_pairs:
            continue

        qty = min(rec["needed_qty"], don["remaining_surplus"], batch["unreserved_qty"], vehicle_cap)
        if qty < 10:
            continue

        safety = (
            est_safety
            if qty == est_qty
            else assess_pair_transfer_safety(
                don,
                rec,
                proposed_qty=qty,
                days_to_expiry=batch["days_to_expiry"],
                transport_hours=transport_hours,
                cold_chain_ok=True,
                horizon_days=horizon_days,
            )
        )
        if safety["shortage_shifted"] or not safety["passed"]:
            rejected_shortage_shift_count += 1
            continue

        transport_cost = round(min(800.0, max(250.0, 220.0 + dist_km * 0.45 + qty * 0.15)), 2)
        donor_post_stock = int(don["current_stock"] - qty)

        dq_flag = bool(dq_map.get((don["facility_id"], med)) or dq_map.get((rec["facility_id"], med)))
        auto_ok, checks, auto_reason = _evaluate_auto_approval(
            policy_enabled=policy["emergency_auto_approval"],
            recipient_severity=rec["severity"],
            donor_post_stock=donor_post_stock,
            donor_safety_stock=don["safety_stock"],
            proposed_qty=qty,
            donor_surplus=don["remaining_surplus"],
            max_units_cap=policy["auto_approval_max_units"],
            days_to_expiry=batch["days_to_expiry"],
            transport_hours=transport_hours,
            min_shelf_life_days=policy["min_transfer_shelf_life_days"],
            cold_chain_ok=True,
            dq_issues_present=dq_flag,
            conflict_exists=False,
        )

        status = "auto_approved" if auto_ok else "pending"
        prop_id = f"PROP-{uuid.uuid4().hex[:10].upper()}"
        explanation = (
            f"{rec['facility_name']} ({rec['facility_type']}, {rec['essentiality'].replace('_', ' ')}, equity {rec['equity_weight']:.2f}) "
            f"faces {rec['severity']} risk ({rec['days_remaining']}d left). "
            f"{don['facility_name']} holds {don['remaining_surplus']} {rec['unit']} safe surplus "
            f"(remains {safety['sender']['after_risk']} at {safety['sender']['after_stock']} {rec['unit']} after transfer). "
            f"FEFO batch {batch['batch_number']} (expires {batch['days_to_expiry']}d) delivers {qty} {rec['unit']} "
            f"via {safety['logistics']['vehicle_type']} over {dist_km} km (~{transport_hours} hrs)."
        )

        proposal = {
            "id": prop_id,
            "medicine_id": med,
            "medicine_name": rec["medicine_name"],
            "essentiality": rec["essentiality"],
            "requires_cold_chain": bool(rec["requires_cold_chain"]),
            "unit": rec["unit"],
            "donor_facility_id": don["facility_id"],
            "donor_facility_name": don["facility_name"],
            "recipient_facility_id": rec["facility_id"],
            "recipient_facility_name": rec["facility_name"],
            "recipient_severity": rec["severity"],
            "batch_id": batch["id"],
            "batch_number": batch["batch_number"],
            "expiry_date": batch["expiry_date"],
            "days_to_expiry": batch["days_to_expiry"],
            "proposed_quantity": qty,
            "donor_available_before": don["current_stock"],
            "donor_safety_stock": don["safety_stock"],
            "donor_surplus": don["remaining_surplus"],
            "recipient_available_before": rec["current_stock"],
            "recipient_shortage_qty": rec["needed_qty"],
            "distance_km": dist_km,
            "estimated_transport_hours": transport_hours,
            "estimated_transport_cost_inr": transport_cost,
            "priority_score": rec["priority_score"],
            "equity_score": rec["equity_weight"],
            "fefo_rank": 1,
            "explanation": explanation,
            "constraints": checks,
            "safety_assessment": safety,
            "optimization_diagnostics": {
                "rejected_shortage_shifts": rejected_shortage_shift_count,
                "rejected_cold_chain": rejected_cold_chain_count,
                "rejected_road_blocked": rejected_road_blocked_count,
                "rejected_transit_time": rejected_transit_time_count,
            },
            "auto_approval_eligible": auto_ok,
            "auto_approval_reason": auto_reason,
            "status": status,
            "created_by": user.username,
            "created_at": now_iso,
            "is_demo_scenario": is_demo_scenario,
        }
        generated.append(proposal)

        don["remaining_surplus"] -= qty
        don["current_stock"] -= qty
        batch["unreserved_qty"] -= qty
        rec["needed_qty"] -= qty
        existing_pairs.add((don["facility_id"], rec["facility_id"], med))

    if persist and generated:
        with db.session(immediate=True) as conn:
            for p in generated:
                conn.execute(
                    """
                    INSERT INTO redistribution_proposals (
                        id, medicine_id, donor_facility_id, recipient_facility_id, batch_id,
                        proposed_quantity, donor_available_before, donor_safety_stock,
                        recipient_available_before, recipient_shortage_qty, distance_km,
                        estimated_transport_hours, estimated_transport_cost_inr,
                        priority_score, equity_score, fefo_rank, explanation, constraints_json,
                        auto_approval_eligible, auto_approval_reason, status, created_by,
                        reviewed_by, reviewed_at, created_at, is_demo_scenario
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        p["id"], p["medicine_id"], p["donor_facility_id"], p["recipient_facility_id"], p["batch_id"],
                        p["proposed_quantity"], p["donor_available_before"], p["donor_safety_stock"],
                        p["recipient_available_before"], p["recipient_shortage_qty"], p["distance_km"],
                        p["estimated_transport_hours"], p["estimated_transport_cost_inr"],
                        p["priority_score"], p["equity_score"], p["fefo_rank"], p["explanation"], json.dumps(p["constraints"]),
                        1 if p["auto_approval_eligible"] else 0, p["auto_approval_reason"], p["status"], p["created_by"],
                        "policy:emergency_auto_approval" if p["status"] == "auto_approved" else None,
                        now_iso if p["status"] == "auto_approved" else None,
                        now_iso,
                        1 if is_demo_scenario else 0,
                    ),
                )
                if p["status"] == "auto_approved":
                    record_audit_event(
                        conn,
                        user_id="system-policy",
                        username="policy:emergency_auto_approval",
                        role="network_admin",
                        action="PROPOSAL_AUTO_APPROVED",
                        entity_type="redistribution_proposal",
                        entity_id=p["id"],
                        facility_id=p["recipient_facility_id"],
                        medicine_id=p["medicine_id"],
                        quantity=p["proposed_quantity"],
                        previous_state="pending",
                        new_state="auto_approved",
                        reason=p["auto_approval_reason"],
                        was_auto_approved=True,
                        metadata={
                            "policy_state": "ON",
                            "donor_facility_id": p["donor_facility_id"],
                            "checks": p["constraints"],
                        },
                    )

            record_audit_event(
                conn,
                user_id=user.id,
                username=user.username,
                role=user.role,
                action="REDISTRIBUTION_OPTIMIZATION_RUN",
                entity_type="redistribution_batch",
                entity_id=f"OPT-{now_iso[:19]}",
                quantity=len(generated),
                new_state=f"{len(generated)}_proposals",
                reason=f"Generated {len(generated)} FEFO equity-aware redistribution proposal(s) for {horizon_days}-day horizon.",
            )

    return generated


def list_proposals(status_filter: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
    """List redistribution proposals with facility, medicine, and batch details."""
    db = get_db()
    clauses: list[str] = []
    params: list[Any] = []
    if status_filter:
        clauses.append("p.status = ?")
        params.append(status_filter)
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    with db.read_only() as conn:
        rows = conn.execute(
            f"""
            SELECT p.*,
                   m.generic_name AS medicine_name, m.unit, m.unit_cost_inr, m.essentiality, m.requires_cold_chain,
                   df.name AS donor_facility_name, df.city AS donor_city, df.has_cold_chain AS donor_cold,
                   rf.name AS recipient_facility_name, rf.city AS recipient_city, rf.has_cold_chain AS rec_cold,
                   b.batch_number, b.expiry_date
            FROM redistribution_proposals p
            JOIN medicines m ON p.medicine_id = m.id
            JOIN facilities df ON p.donor_facility_id = df.id
            JOIN facilities rf ON p.recipient_facility_id = rf.id
            JOIN medicine_batches b ON p.batch_id = b.id
            {where_sql}
            ORDER BY p.created_at DESC
            LIMIT ?
            """,
            [*params, limit],
        ).fetchall()

    risk_map = {
        (r["facility_id"], r["medicine_id"]): r
        for r in evaluate_network_risk(horizon_days=7)
    }

    results = []
    today = date.today()
    for r in rows:
        item = dict(r)
        try:
            item["constraints"] = json.loads(item.pop("constraints_json") or "[]")
        except json.JSONDecodeError:
            item["constraints"] = []
        item["auto_approval_eligible"] = bool(item["auto_approval_eligible"])
        item["is_demo_scenario"] = bool(item["is_demo_scenario"])
        item["requires_cold_chain"] = bool(item.get("requires_cold_chain"))
        if item["expiry_date"]:
            try:
                item["days_to_expiry"] = (date.fromisoformat(item["expiry_date"]) - today).days
            except ValueError:
                item["days_to_expiry"] = None
        else:
            item["days_to_expiry"] = None

        don_r = risk_map.get((item["donor_facility_id"], item["medicine_id"]))
        rec_r = risk_map.get((item["recipient_facility_id"], item["medicine_id"]))
        # For IN_TRANSIT proposals, donor batch was already deducted at Stage 1 dispatch;
        # avoid double-subtracting proposed_quantity in the before->after preview.
        if item["status"] == "in_transit":
            don_r_assess = (
                {**don_r, "current_stock": int(item["donor_available_before"])}
                if don_r
                else None
            )
            item["in_transit_qty"] = int(item.get("in_transit_qty") or item["proposed_quantity"])
        else:
            don_r_assess = don_r
            item["in_transit_qty"] = 0
        if rec_r:
            item["recipient_safety_stock"] = int(rec_r["safety_stock"])
        else:
            item["recipient_safety_stock"] = 0
        cold_ok = (not item["requires_cold_chain"]) or (bool(item.get("donor_cold")) and bool(item.get("rec_cold")))
        item["safety_assessment"] = assess_pair_transfer_safety(
            don_r_assess,
            rec_r,
            proposed_qty=int(item["proposed_quantity"]),
            days_to_expiry=item["days_to_expiry"],
            transport_hours=float(item["estimated_transport_hours"]),
            cold_chain_ok=cold_ok,
            horizon_days=7,
            requires_cold_chain=item["requires_cold_chain"],
            donor_stock_fallback=int(item["donor_available_before"]),
            donor_safety_fallback=int(item["donor_safety_stock"]),
            recipient_stock_fallback=int(item["recipient_available_before"]),
        )
        results.append(item)
    return results


def get_proposal_safety_check(proposal_id: str) -> dict[str, Any]:
    """Return live donor/receiver before-and-after safety check for a specific proposal."""
    matches = [p for p in list_proposals(limit=250) if p["id"] == proposal_id]
    if not matches:
        raise ValueError("Redistribution proposal not found.")
    p = matches[0]
    return {
        "proposal_id": p["id"],
        "medicine_name": p["medicine_name"],
        "proposed_quantity": p["proposed_quantity"],
        "unit": p["unit"],
        "donor_facility_name": p["donor_facility_name"],
        "recipient_facility_name": p["recipient_facility_name"],
        **p["safety_assessment"],
    }


def _verify_proposal_scope(user: AuthenticatedUser, prop_row: dict[str, Any]) -> None:
    """Enforce facility scoping for Hospital Administrators."""
    if user.role in ("network_admin", "supply_chain_manager"):
        return
    if user.role == "hospital_admin" and user.facility_id in (
        prop_row["donor_facility_id"],
        prop_row["recipient_facility_id"],
    ):
        return
    raise PermissionError("Your role/facility scope is not authorized to authorize this redistribution proposal.")


def review_proposal(
    proposal_id: str,
    decision: str,
    reason: str,
    user: AuthenticatedUser,
) -> dict[str, Any]:
    """Stage 1: Approve (dispatch to IN_TRANSIT & deduct sender stock) or reject a pending proposal."""
    if decision not in ("approved", "rejected"):
        raise ValueError("Decision must be 'approved' or 'rejected'.")

    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    with db.session(immediate=True) as conn:
        prop = conn.execute("SELECT * FROM redistribution_proposals WHERE id = ?", (proposal_id,)).fetchone()
        if prop is None:
            raise ValueError("Redistribution proposal not found.")
        prop_d = dict(prop)
        _verify_proposal_scope(user, prop_d)
        if prop_d["status"] not in ("pending", "auto_approved"):
            raise ValueError(f"Only pending proposals can be reviewed (current status: {prop_d['status']}).")
        if decision == "rejected" and prop_d["status"] != "pending":
            raise ValueError(f"Only pending proposals can be rejected (current status: {prop_d['status']}).")

        qty = int(prop_d["proposed_quantity"])
        prev_status = prop_d["status"]
        if decision == "approved":
            # Stage 1: Verify donor reserve, deduct from Sender available stock, hold in inTransitStock
            donor_batch, total_donor_before = _verify_donor_batch_and_reserve(
                conn,
                batch_id=prop_d["batch_id"],
                donor_facility_id=prop_d["donor_facility_id"],
                medicine_id=prop_d["medicine_id"],
                qty=qty,
                donor_safety_stock=int(prop_d["donor_safety_stock"]),
                batch_err="Donor batch no longer holds sufficient quantity for this transfer.",
                reserve_err="Approval blocked: transfer would drop donor below required safety stock.",
            )
            batch_prev = int(donor_batch["quantity_available"])
            conn.execute(
                "UPDATE medicine_batches SET quantity_available = ? WHERE id = ?",
                (batch_prev - qty, donor_batch["id"]),
            )
            next_status = "in_transit"
            in_transit_val = qty
            conn.execute(
                """
                UPDATE redistribution_proposals
                SET status = ?, in_transit_qty = ?, donor_available_before = ?, reviewed_by = ?, reviewed_at = ?
                WHERE id = ?
                """,
                (next_status, in_transit_val, total_donor_before, user.username, now_iso, proposal_id),
            )
        else:
            next_status = "rejected"
            in_transit_val = 0
            conn.execute(
                """
                UPDATE redistribution_proposals
                SET status = ?, in_transit_qty = 0, reviewed_by = ?, reviewed_at = ?
                WHERE id = ?
                """,
                (next_status, user.username, now_iso, proposal_id),
            )

        # Auto-resolve pending-approval alert for this proposal
        conn.execute(
            """
            UPDATE alerts
            SET status = 'resolved', acknowledged_by = ?, acknowledged_at = ?
            WHERE dedup_key = ? AND status IN ('active', 'acknowledged')
            """,
            (user.username, now_iso, f"approval:{proposal_id}"),
        )

        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action=f"PROPOSAL_{decision.upper()}",
            entity_type="redistribution_proposal",
            entity_id=proposal_id,
            facility_id=prop_d["recipient_facility_id"],
            medicine_id=prop_d["medicine_id"],
            quantity=qty,
            previous_state=prev_status,
            new_state=next_status,
            reason=reason,
            metadata={"donor_facility_id": prop_d["donor_facility_id"], "in_transit_qty": in_transit_val},
        )

    # Return the updated proposal row directly. Rebuilding the entire proposal
    # list here also recalculates network forecasts after the transaction.
    prop_d["status"] = next_status
    prop_d["in_transit_qty"] = in_transit_val
    prop_d["reviewed_by"] = user.username
    prop_d["reviewed_at"] = now_iso
    if decision == "approved":
        prop_d["donor_available_before"] = total_donor_before
    return prop_d


def complete_transfer(proposal_id: str, reason: str, user: AuthenticatedUser) -> dict[str, Any]:
    """Stage 2: Confirm delivery for an in-transit/approved transfer and update receiver stock & alerts."""
    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    today = date.today()
    today_iso = today.isoformat()

    with db.session(immediate=True) as conn:
        prop = conn.execute("SELECT * FROM redistribution_proposals WHERE id = ?", (proposal_id,)).fetchone()
        if prop is None:
            raise ValueError("Redistribution proposal not found.")
        prop_d = dict(prop)
        _verify_proposal_scope(user, prop_d)
        if prop_d["status"] not in ("in_transit", "approved", "auto_approved"):
            raise ValueError(f"Proposal must be in transit or approved before delivery confirmation (status: {prop_d['status']}).")

        qty = int(prop_d["proposed_quantity"])
        if prop_d["status"] == "in_transit":
            # Sender stock was already deducted into in_transit_qty during Stage 1 Approve
            donor_batch = conn.execute("SELECT * FROM medicine_batches WHERE id = ?", (prop_d["batch_id"],)).fetchone()
            if donor_batch is None:
                raise ValueError("Source donor batch record not found.")
            donor_total_before = int(prop_d["donor_available_before"])
            donor_total_after = max(0, donor_total_before - qty)
        else:
            donor_batch, donor_total_before = _verify_donor_batch_and_reserve(
                conn,
                batch_id=prop_d["batch_id"],
                donor_facility_id=prop_d["donor_facility_id"],
                medicine_id=prop_d["medicine_id"],
                qty=qty,
                donor_safety_stock=int(prop_d["donor_safety_stock"]),
                batch_err="Insufficient stock remaining in source donor batch.",
                reserve_err="Execution blocked: transfer would violate donor safety stock.",
            )
            batch_prev = int(donor_batch["quantity_available"])
            conn.execute("UPDATE medicine_batches SET quantity_available = ? WHERE id = ?", (batch_prev - qty, donor_batch["id"]))
            donor_total_after = max(0, donor_total_before - qty)

        med = conn.execute("SELECT unit_cost_inr, unit FROM medicines WHERE id = ?", (prop_d["medicine_id"],)).fetchone()
        unit_cost = float(med["unit_cost_inr"]) if med else 0.0
        donor_fac_row = conn.execute("SELECT name FROM facilities WHERE id = ?", (prop_d["donor_facility_id"],)).fetchone()
        rec_fac_row = conn.execute("SELECT name FROM facilities WHERE id = ?", (prop_d["recipient_facility_id"],)).fetchone()
        donor_fac_name = (donor_fac_row["name"] if donor_fac_row else prop_d["donor_facility_id"]).replace(" (Synthetic)", "")
        rec_fac_name = (rec_fac_row["name"] if rec_fac_row else prop_d["recipient_facility_id"]).replace(" (Synthetic)", "")

        rec_prev_total = int(
            conn.execute(
                """
                SELECT COALESCE(SUM(quantity_available), 0) AS total
                FROM medicine_batches
                WHERE facility_id = ? AND medicine_id = ? AND is_quarantined = 0
                """,
                (prop_d["recipient_facility_id"], prop_d["medicine_id"]),
            ).fetchone()["total"]
        )
        rec_new_total = rec_prev_total + qty

        # 2. Create recipient batch preserving FEFO expiry date
        rec_batch_id = f"BAT-{uuid.uuid4().hex[:8].upper()}"
        rec_batch_num = f"TR-{donor_batch['batch_number']}-{rec_batch_id[-3:]}"
        conn.execute(
            """
            INSERT INTO medicine_batches (
                id, batch_number, facility_id, medicine_id, quantity_available, unit,
                manufacture_date, expiry_date, received_date, source_type, is_quarantined
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'redistribution', 0)
            """,
            (
                rec_batch_id,
                rec_batch_num,
                prop_d["recipient_facility_id"],
                prop_d["medicine_id"],
                qty,
                donor_batch["unit"],
                donor_batch["manufacture_date"],
                donor_batch["expiry_date"],
                today_iso,
            ),
        )

        # 3. Record timestamped stock movements with Batch ID & before -> after facility counts
        conn.execute(
            """
            INSERT INTO stock_movements (
                id, facility_id, medicine_id, batch_id, movement_type,
                quantity_delta, previous_qty, new_qty, reason, performed_by, created_at
            ) VALUES (?, ?, ?, ?, 'transfer_out', ?, ?, ?, ?, ?, ?)
            """,
            (
                f"MOV-{uuid.uuid4().hex[:10].upper()}",
                prop_d["donor_facility_id"],
                prop_d["medicine_id"],
                donor_batch["id"],
                -qty,
                donor_total_before,
                donor_total_after,
                f"Stock Transfer to {rec_fac_name}",
                user.username,
                now_iso,
            ),
        )
        conn.execute(
            """
            INSERT INTO stock_movements (
                id, facility_id, medicine_id, batch_id, movement_type,
                quantity_delta, previous_qty, new_qty, reason, performed_by, created_at
            ) VALUES (?, ?, ?, ?, 'transfer_in', ?, ?, ?, ?, ?, ?)
            """,
            (
                f"MOV-{uuid.uuid4().hex[:10].upper()}",
                prop_d["recipient_facility_id"],
                prop_d["medicine_id"],
                rec_batch_id,
                qty,
                rec_prev_total,
                rec_new_total,
                f"Stock Transfer from {donor_fac_name}",
                user.username,
                now_iso,
            ),
        )

        # 4. Calculate wastage avoided if batch was near-expiry (<45 days)
        wastage_avoided = 0
        if donor_batch["expiry_date"]:
            try:
                days_exp = (date.fromisoformat(donor_batch["expiry_date"]) - today).days
                if days_exp <= 45:
                    wastage_avoided = qty
            except ValueError:
                pass
        value_saved = round(qty * unit_cost, 2)

        transfer_id = f"TRF-{uuid.uuid4().hex[:10].upper()}"
        was_auto = prop_d["status"] == "auto_approved"
        conn.execute(
            """
            INSERT INTO transfer_records (
                id, proposal_id, medicine_id, donor_facility_id, recipient_facility_id,
                donor_batch_id, recipient_batch_id, quantity_transferred,
                wastage_avoided_units, estimated_value_saved_inr, transport_cost_inr,
                was_auto_approved, executed_by, executed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                transfer_id,
                proposal_id,
                prop_d["medicine_id"],
                prop_d["donor_facility_id"],
                prop_d["recipient_facility_id"],
                donor_batch["id"],
                rec_batch_id,
                qty,
                wastage_avoided,
                value_saved,
                prop_d["estimated_transport_cost_inr"],
                1 if was_auto else 0,
                user.username,
                now_iso,
            ),
        )

        # 5. Mark proposal completed and clear in_transit_qty
        conn.execute(
            "UPDATE redistribution_proposals SET status = 'completed', in_transit_qty = 0, completed_at = ? WHERE id = ?",
            (now_iso, proposal_id),
        )
        conn.execute(
            """
            UPDATE alerts
            SET status = 'resolved', acknowledged_by = ?, acknowledged_at = ?
            WHERE dedup_key = ? AND status IN ('active', 'acknowledged')
            """,
            (user.username, now_iso, f"approval:{proposal_id}"),
        )

        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action="SIMULATED_TRANSFER_COMPLETED",
            entity_type="transfer_record",
            entity_id=transfer_id,
            facility_id=prop_d["recipient_facility_id"],
            medicine_id=prop_d["medicine_id"],
            quantity=qty,
            previous_state=prop_d["status"],
            new_state="completed",
            reason=f"Confirmed delivery of {qty} {med['unit'] if med else 'units'} from {donor_fac_name} to {rec_fac_name} ({reason}).",
            was_auto_approved=was_auto,
            metadata={
                "proposal_id": proposal_id,
                "donor_facility_id": prop_d["donor_facility_id"],
                "recipient_batch_id": rec_batch_id,
                "wastage_avoided_units": wastage_avoided,
                "estimated_value_saved_inr": value_saved,
            },
        )

    from app.services.alerts import reevaluate_facility_medicine_alerts
    resolved_alerts = reevaluate_facility_medicine_alerts(
        prop_d["recipient_facility_id"],
        prop_d["medicine_id"],
        user=user,
    )

    return {
        "transfer_id": transfer_id,
        "proposal_id": proposal_id,
        "quantity_transferred": qty,
        "wastage_avoided_units": wastage_avoided,
        "estimated_value_saved_inr": value_saved,
        "resolved_alert_ids": resolved_alerts,
        "status": "completed",
    }


def list_transfer_history(limit: int = 100) -> list[dict[str, Any]]:
    """Return completed simulated transfers with facility and medicine context."""
    db = get_db()
    with db.read_only() as conn:
        rows = conn.execute(
            """
            SELECT t.*, m.generic_name AS medicine_name, m.unit,
                   df.name AS donor_facility_name, rf.name AS recipient_facility_name
            FROM transfer_records t
            JOIN medicines m ON t.medicine_id = m.id
            JOIN facilities df ON t.donor_facility_id = df.id
            JOIN facilities rf ON t.recipient_facility_id = rf.id
            ORDER BY t.executed_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
    return [{**dict(r), "was_auto_approved": bool(r["was_auto_approved"])} for r in rows]

