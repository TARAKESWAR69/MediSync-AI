"""Predictive Crisis Radar, Safety Stock calculations, and Explainable Decision Cards."""

from __future__ import annotations

import math
from collections import defaultdict
from datetime import date, timedelta
from typing import Any

from app.db.connection import get_db
from app.services.forecasting import run_network_forecasts


_RISK_CACHE: dict[tuple[str, int, str | None, str | None], tuple[int, list[dict[str, Any]]]] = {}


ESSENTIALITY_Z = {
    "critical_essential": 1.65,  # ~95% service level
    "essential": 1.28,           # ~90% service level
    "supportive": 1.04,          # ~85% service level
}

SEVERITY_ORDER = {"critical": 0, "high": 1, "moderate": 2, "low": 3}


def evaluate_network_risk(
    horizon_days: int = 7,
    facility_id: str | None = None,
    medicine_id: str | None = None,
    demand_overrides: dict[tuple[str, str], float] | None = None,
    extra_lead_time_days: int = 0,
    stock_reduction_map: dict[tuple[str, str], float] | None = None,
) -> list[dict[str, Any]]:
    """Compute Predictive Crisis Radar and safety-stock assessments across the network."""
    db = get_db()
    use_cache = (
        demand_overrides is None
        and extra_lead_time_days == 0
        and stock_reduction_map is None
    )
    cache_key = (str(db.db_path), horizon_days, facility_id, medicine_id)
    if use_cache:
        cached = _RISK_CACHE.get(cache_key)
        if cached and cached[0] == db.mutation_version:
            return cached[1]
        if facility_id is not None or medicine_id is not None:
            full_cached = _RISK_CACHE.get((str(db.db_path), horizon_days, None, None))
            if full_cached and full_cached[0] == db.mutation_version:
                filtered = [
                    r for r in full_cached[1]
                    if (facility_id is None or r["facility_id"] == facility_id)
                    and (medicine_id is None or r["medicine_id"] == medicine_id)
                ]
                return filtered
    today = date.today()
    today_iso = today.isoformat()
    horizon_cutoff_iso = (today + timedelta(days=horizon_days)).isoformat()
    stock_reduction_map = stock_reduction_map or {}

    with db.read_only() as conn:
        fac_rows = conn.execute("SELECT * FROM facilities").fetchall()
        med_rows = conn.execute(
            """
            SELECT m.*, s.name AS supplier_name, s.avg_lead_time_days, s.min_order_qty
            FROM medicines m
            JOIN suppliers s ON m.primary_supplier_id = s.id
            """
        ).fetchall()
        batch_rows = conn.execute(
            """
            SELECT facility_id, medicine_id, quantity_available, expiry_date, is_quarantined
            FROM medicine_batches
            ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC
            """
        ).fetchall()
        po_rows = conn.execute(
            """
            SELECT facility_id, medicine_id, expected_delivery_date, quantity_ordered
            FROM purchase_orders
            WHERE status IN ('open', 'in_transit')
            """
        ).fetchall()
        prop_rows = conn.execute(
            """
            SELECT medicine_id, donor_facility_id, recipient_facility_id, proposed_quantity, status
            FROM redistribution_proposals
            WHERE status IN ('approved', 'auto_approved', 'in_transit')
            """
        ).fetchall()

    fac_map = {r["id"]: dict(r) for r in fac_rows}
    med_map = {r["id"]: dict(r) for r in med_rows}
    batches_by_pair: dict[tuple[str, str], list[tuple[int, int | None]]] = defaultdict(list)
    stock_map: dict[tuple[str, str], dict[str, Any]] = {}
    for br in batch_rows:
        key = (br["facility_id"], br["medicine_id"])
        qty = max(0, int(br["quantity_available"] or 0))
        entry = stock_map.setdefault(
            key,
            {"usable_stock": 0, "expired_quarantined_stock": 0, "earliest_expiry": None},
        )
        exp_str = br["expiry_date"]
        is_q = int(br["is_quarantined"] or 0)
        days_left: int | None = None
        if exp_str:
            try:
                days_left = (date.fromisoformat(exp_str) - today).days
            except ValueError:
                days_left = None

        if is_q == 0 and (exp_str is None or exp_str >= today_iso):
            entry["usable_stock"] += qty
            if qty > 0:
                batches_by_pair[key].append((qty, days_left))
                if exp_str and (entry["earliest_expiry"] is None or exp_str < entry["earliest_expiry"]):
                    entry["earliest_expiry"] = exp_str
        else:
            entry["expired_quarantined_stock"] += qty

    incoming_po_total: dict[tuple[str, str], int] = defaultdict(int)
    incoming_po_horizon: dict[tuple[str, str], int] = defaultdict(int)
    for po in po_rows:
        key = (po["facility_id"], po["medicine_id"])
        qty = int(po["quantity_ordered"])
        incoming_po_total[key] += qty
        adj_arrival = (date.fromisoformat(po["expected_delivery_date"]) + timedelta(days=extra_lead_time_days)).isoformat()
        if adj_arrival <= horizon_cutoff_iso:
            incoming_po_horizon[key] += qty

    inbound_transfer: dict[tuple[str, str], int] = defaultdict(int)
    outbound_transfer: dict[tuple[str, str], int] = defaultdict(int)
    for pr in prop_rows:
        inbound_transfer[(pr["recipient_facility_id"], pr["medicine_id"])] += int(pr["proposed_quantity"])
        # 'in_transit' proposals are already deducted from donor medicine_batches on Stage 1 dispatch
        if pr["status"] != "in_transit":
            outbound_transfer[(pr["donor_facility_id"], pr["medicine_id"])] += int(pr["proposed_quantity"])

    forecasts = run_network_forecasts(
        horizon_days=horizon_days,
        facility_id=facility_id,
        medicine_id=medicine_id,
        demand_overrides=demand_overrides,
    )

    risk_items: list[dict[str, Any]] = []
    for fc in forecasts:
        fac_id = fc["facility_id"]
        med_id = fc["medicine_id"]
        fac = fac_map.get(fac_id)
        med = med_map.get(med_id)
        if not fac or not med:
            continue

        stk = stock_map.get(
            (fac_id, med_id),
            {"usable_stock": 0, "expired_quarantined_stock": 0, "earliest_expiry": None},
        )
        raw_stock = int(stk["usable_stock"] or 0)
        reduction_pct = stock_reduction_map.get((fac_id, med_id), 0.0)
        usable_stock = max(0, int(round(raw_stock * (1.0 - reduction_pct))))
        expired_quarantined_stock = int(stk.get("expired_quarantined_stock") or 0)

        avg_daily = float(fc["avg_daily_demand"])
        daily_std = float(fc["daily_std"])
        predicted_consumption = float(fc["horizon_demand"])

        # Separate Shelf Stock vs Usable-Before-Expiry Stock (FEFO local absorption across batches)
        shelf_stock = usable_stock
        if avg_daily > 0 and shelf_stock > 0:
            consumed_days_so_far = 0.0
            local_usable_before_expiry = 0
            scale = 1.0 - reduction_pct
            for b_qty, b_days_left in batches_by_pair.get((fac_id, med_id), []):
                adj_qty = max(0, int(round(b_qty * scale)))
                if adj_qty <= 0:
                    continue
                if b_days_left is None:
                    local_usable_before_expiry += adj_qty
                    consumed_days_so_far += adj_qty / avg_daily
                else:
                    rem_window = max(0.0, float(b_days_left) - consumed_days_so_far)
                    can_consume = min(adj_qty, math.ceil(rem_window * avg_daily))
                    local_usable_before_expiry += can_consume
                    consumed_days_so_far += can_consume / avg_daily
            usable_before_expiry_stock = min(shelf_stock, local_usable_before_expiry)
        elif shelf_stock == 0:
            usable_before_expiry_stock = 0
        else:
            usable_before_expiry_stock = shelf_stock
        expiring_excess_stock = max(0, shelf_stock - usable_before_expiry_stock)

        lead_time = int(med["avg_lead_time_days"]) + extra_lead_time_days
        z = ESSENTIALITY_Z.get(med["essentiality"], 1.28)
        safety_stock = (
            max(math.ceil(2.0 * avg_daily), math.ceil(z * daily_std * math.sqrt(max(1, lead_time))))
            if avg_daily > 0
            else 0
        )
        lead_time_demand = round(avg_daily * lead_time, 1)
        reorder_point = math.ceil(lead_time_demand + safety_stock)

        exp_replenish = incoming_po_horizon[(fac_id, med_id)] + inbound_transfer[(fac_id, med_id)]
        effective_available = max(0, usable_stock - outbound_transfer[(fac_id, med_id)])
        projected_remaining = round(effective_available + exp_replenish - predicted_consumption, 1)
        days_remaining = round(effective_available / avg_daily, 1) if avg_daily > 0 else 999.0

        # Deterministic, explainable severity rules
        factors: list[str] = []
        if avg_daily == 0 and effective_available == 0:
            severity = "moderate"
            factors.append("Zero usable stock on hand with intermittent historical demand.")
        elif effective_available <= 0 or (avg_daily > 0 and days_remaining <= 2.0):
            severity = "critical"
            factors.append(
                f"Current usable stock ({effective_available} {med['unit']}) covers only ~{days_remaining} days of demand ({avg_daily:.1f}/day), while supplier lead time is {lead_time} days."
            )
        elif projected_remaining < 0 and days_remaining <= horizon_days:
            severity = "critical" if days_remaining <= 3.0 else "high"
            factors.append(
                f"Projected deficit of {abs(projected_remaining):.0f} {med['unit']} within the {horizon_days}-day forecast window (coverage {days_remaining} days vs {lead_time}-day lead time)."
            )
        elif effective_available < safety_stock or (avg_daily > 0 and days_remaining <= max(3.5, lead_time * 0.75)):
            severity = "high"
            factors.append(
                f"Inventory ({effective_available} {med['unit']}, {days_remaining} days) has fallen below safety stock ({safety_stock} {med['unit']})."
            )
        elif projected_remaining < safety_stock or (effective_available + incoming_po_total[(fac_id, med_id)]) < reorder_point:
            severity = "moderate"
            factors.append(
                f"Projected ending stock ({projected_remaining:.0f} {med['unit']}) drops below safety stock buffer ({safety_stock} {med['unit']})."
            )
        else:
            severity = "low"
            factors.append(
                f"Healthy buffer: {effective_available} {med['unit']} covers {days_remaining} days, exceeding safety stock ({safety_stock} {med['unit']})."
            )

        if fc["spike_detected"]:
            factors.append("Recent sudden consumption surge observed in latest facility dispensing records.")
        if fc.get("censored_demand_corrected"):
            factors.append(
                f"Hidden demand adjusted: {fc['censored_days_detected']} empty-shelf zero day(s) corrected "
                f"(naive ~{fc['naive_avg_daily_demand']:.1f}/day vs adjusted ~{avg_daily:.1f}/day)."
            )
        if expiring_excess_stock >= 10:
            factors.append(
                f"Shelf vs usable separation: {shelf_stock} {med['unit']} on shelf, "
                f"{usable_before_expiry_stock} usable before expiry, {expiring_excess_stock} excess units at expiry risk."
            )
        if exp_replenish > 0:
            factors.append(f"Includes {exp_replenish} {med['unit']} expected from open POs/approved transfers within {horizon_days} days.")
        if med["essentiality"] == "critical_essential" and severity in ("critical", "high"):
            factors.append("Classified as Critical Essential medicine; prioritized for immediate action.")

        shortage_date_iso = (
            (today + timedelta(days=max(0, int(math.floor(days_remaining))))).isoformat()
            if avg_daily > 0 and days_remaining < 90
            else None
        )
        supply_status_label = {
            "critical": "Critical",
            "high": "Low",
            "moderate": "Watch",
            "low": "Healthy",
        }.get(severity, "Watch")
        recommended_action_label = (
            "Arrange transfer"
            if severity in ("critical", "high")
            else ("Order replenishment" if severity == "moderate" else "Monitor")
        )
        plain_explanation = (
            f"Current stock of {effective_available} {med['unit']} covers about {round(days_remaining)} days "
            f"at ~{max(1, round(avg_daily)) if avg_daily > 0 else 0} {med['unit']}/day, while normal supplier delivery takes {lead_time} days."
            if avg_daily > 0
            else "Very low or intermittent usage recorded; monitor stock balance."
        )

        # Build concise 9-point plain-language Explainable Decision Card
        decision_card = {
            "what_is_happening": (
                f"{med['generic_name']} at {fac['name'].split(' (')[0]} has {effective_available} {med['unit']} on hand against an expected {round(predicted_consumption)} {med['unit']} needed over the next {horizon_days} days."
            ),
            "affected_entity": f"{fac['name']} ({fac['city']}, {fac['state']}) — {med['generic_name']} ({med['code']})",
            "why_it_matters": (
                f"{med['essentiality'].replace('_', ' ').title()} medicine serving ~{fac['daily_patient_load']} daily patients at a {fac['facility_type']} facility."
            ),
            "supporting_evidence": (
                f"Usable stock: {effective_available} {med['unit']}; Recent daily usage: ~{avg_daily:.1f} {med['unit']}/day; Supplier delivery time: {lead_time} days; Minimum buffer: {safety_stock} {med['unit']}."
            ),
            "recommended_action": (
                "Arrange an inter-facility transfer from a surplus hospital or depot, and schedule a replenishment order."
                if severity in ("critical", "high")
                else ("Schedule a routine replenishment order before stock reaches the reorder level." if severity == "moderate" else "Continue routine stock checks.")
            ),
            "expected_benefit": (
                f"Covers an estimated {max(0, round(abs(min(0.0, projected_remaining))))} {med['unit']} shortfall before the next supplier shipment arrives."
            ),
            "risks_and_constraints": (
                f"Cold-chain required: {'Yes' if med['requires_cold_chain'] else 'No'}. Reliability: {fc['confidence_level']}. Advisory recommendation requiring human approval."
            ),
            "confidence_summary": f"{fc['confidence_level']} reliability ({fc['confidence_score']}/100) — {' '.join(fc['confidence_reasons'])}",
            "if_no_action": (
                f"Stock may run out in ~{days_remaining} days if current patient demand continues."
                if severity in ("critical", "high")
                else "Reserve safety buffer will gradually decrease."
            ),
        }

        risk_items.append({
            "facility_id": fac_id,
            "facility_name": fac["name"],
            "facility_type": fac["facility_type"],
            "city": fac["city"],
            "state": fac["state"],
            "region": fac["region"],
            "equity_weight": fac["equity_weight"],
            "has_cold_chain": bool(fac["has_cold_chain"]),
            "medicine_id": med_id,
            "medicine_code": med["code"],
            "medicine_name": med["generic_name"],
            "category": med["category"],
            "unit": med["unit"],
            "essentiality": med["essentiality"],
            "requires_cold_chain": bool(med["requires_cold_chain"]),
            "unit_cost_inr": med["unit_cost_inr"],
            "current_stock": effective_available,
            "gross_usable_stock": usable_stock,
            "shelf_stock": shelf_stock,
            "usable_before_expiry_stock": usable_before_expiry_stock,
            "expiring_excess_stock": expiring_excess_stock,
            "expired_quarantined_stock": expired_quarantined_stock,
            "earliest_expiry": stk["earliest_expiry"],
            "avg_daily_demand": avg_daily,
            "naive_avg_daily_demand": fc.get("naive_avg_daily_demand", avg_daily),
            "hidden_demand_uplift": fc.get("hidden_demand_uplift", 0.0),
            "censored_days_detected": fc.get("censored_days_detected", 0),
            "censored_demand_corrected": bool(fc.get("censored_demand_corrected", False)),
            "predicted_consumption": predicted_consumption,
            "expected_replenishment": exp_replenish,
            "open_po_total": incoming_po_total[(fac_id, med_id)],
            "supplier_lead_time_days": lead_time,
            "safety_stock": safety_stock,
            "lead_time_demand": lead_time_demand,
            "reorder_point": reorder_point,
            "projected_remaining_stock": projected_remaining,
            "days_remaining": days_remaining,
            "predicted_shortage_date": shortage_date_iso,
            "supply_status": supply_status_label,
            "recommended_action": recommended_action_label,
            "plain_explanation": plain_explanation,
            "severity": severity,
            "contributing_factors": factors,
            "forecast_model": fc["model_used"],
            "forecast_metrics": fc["metrics"],
            "baselines": fc["baselines"],
            "daily_forecast": fc["daily_forecast"],
            "forecast_dates": fc["forecast_dates"],
            "confidence_score": fc["confidence_score"],
            "confidence_level": fc["confidence_level"],
            "confidence_reasons": fc["confidence_reasons"],
            "spike_detected": fc["spike_detected"],
            "decision_card": decision_card,
        })

    risk_items.sort(
        key=lambda x: (
            SEVERITY_ORDER.get(x["severity"], 4),
            x["days_remaining"],
            -x["equity_weight"],
        )
    )
    if use_cache:
        _RISK_CACHE[cache_key] = (db.mutation_version, risk_items)
    return risk_items
