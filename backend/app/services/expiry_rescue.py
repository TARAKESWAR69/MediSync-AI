"""Medicine Expiry Rescue service.

Detects batches at risk of expiring before consumption at their current
facility and identifies feasible redistribution rescue opportunities.
"""

from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Any

from app.db.connection import get_db
from app.services.redistribution import haversine_km
from app.services.risk_engine import evaluate_network_risk


_EXPIRY_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}


def analyze_expiry_rescue(within_days: int = 60) -> dict[str, Any]:
    """Identify near-expiry stock and rescueable quantities via redistribution."""
    db = get_db()
    cache_key = (str(db.db_path), db.mutation_version, within_days)
    cached = _EXPIRY_CACHE.get(cache_key)
    if cached is not None:
        return cached
    today = date.today()
    cutoff = (today + timedelta(days=within_days)).isoformat()
    risks = evaluate_network_risk(horizon_days=10)
    demand_map = {(r["facility_id"], r["medicine_id"]): r["avg_daily_demand"] for r in risks}
    safety_map = {(r["facility_id"], r["medicine_id"]): r["safety_stock"] for r in risks}

    # Index facilities with demand for each medicine to suggest rescue recipients
    med_recipients: dict[str, list[dict[str, Any]]] = {}
    for r in risks:
        if r["avg_daily_demand"] >= 2.0:
            med_recipients.setdefault(r["medicine_id"], []).append(r)

    with db.read_only() as conn:
        fac_coords = {
            r["id"]: (float(r["latitude"]), float(r["longitude"]), bool(r["has_cold_chain"]))
            for r in conn.execute("SELECT id, latitude, longitude, has_cold_chain FROM facilities").fetchall()
        }
        batches = conn.execute(
            """
            SELECT b.*, f.name AS facility_name, f.city, f.facility_type,
                   m.generic_name AS medicine_name, m.unit_cost_inr, m.requires_cold_chain
            FROM medicine_batches b
            JOIN facilities f ON b.facility_id = f.id
            JOIN medicines m ON b.medicine_id = m.id
            WHERE b.is_quarantined = 0 AND b.quantity_available > 0
              AND b.expiry_date IS NOT NULL AND b.expiry_date <= ?
            ORDER BY b.expiry_date ASC
            """,
            (cutoff,),
        ).fetchall()

        rescued_row = conn.execute(
            """
            SELECT COALESCE(SUM(wastage_avoided_units), 0) AS rescued_units,
                   COALESCE(SUM(CASE WHEN wastage_avoided_units > 0 THEN wastage_avoided_units * m.unit_cost_inr ELSE 0 END), 0) AS rescued_value_inr
            FROM transfer_records t
            JOIN medicines m ON t.medicine_id = m.id
            """
        ).fetchone()

    candidates: list[dict[str, Any]] = []
    total_at_risk_units = 0
    total_potential_rescue_units = 0
    total_potential_rescue_value = 0.0
    within_30_count = 0
    within_30_value_at_risk = 0.0
    transferable_count = 0

    for b in batches:
        try:
            exp_d = date.fromisoformat(b["expiry_date"])
        except ValueError:
            continue
        days_left = (exp_d - today).days
        if days_left < 0:
            urgency = "expired"
        elif days_left <= 15:
            urgency = "critical"
        elif days_left <= 30:
            urgency = "high"
        else:
            urgency = "moderate"

        qty = int(b["quantity_available"])
        avg_d = float(demand_map.get((b["facility_id"], b["medicine_id"]), 1.0))
        unit_cost = float(b["unit_cost_inr"])
        expected_local_use = math.ceil(avg_d * max(0, days_left))
        excess_at_risk = max(0, qty - expected_local_use)
        if excess_at_risk <= 0 and days_left > 15:
            continue

        at_risk_units = excess_at_risk if excess_at_risk > 0 else qty
        at_risk_value = round(at_risk_units * unit_cost, 2)
        total_at_risk_units += at_risk_units
        if days_left <= 30:
            within_30_count += 1
            within_30_value_at_risk += at_risk_value

        # Find feasible nearby recipients that can use stock before expiry
        d_lat, d_lon, _ = fac_coords[b["facility_id"]]
        potential_recipients: list[dict[str, Any]] = []
        if days_left >= 5:
            for cand in med_recipients.get(b["medicine_id"], []):
                if cand["facility_id"] == b["facility_id"]:
                    continue
                if b["requires_cold_chain"] and not cand["has_cold_chain"]:
                    continue
                r_lat, r_lon, _ = fac_coords[cand["facility_id"]]
                dist = haversine_km(d_lat, d_lon, r_lat, r_lon)
                if dist > 1400:
                    continue
                transit_days = math.ceil((dist / 48.0 + 1.5) / 24.0)
                usable_days = days_left - transit_days
                if usable_days < 4:
                    continue
                absorbable = math.floor(cand["avg_daily_demand"] * usable_days)
                feasible_qty = min(at_risk_units, absorbable)
                if feasible_qty >= 10:
                    potential_recipients.append({
                        "facility_id": cand["facility_id"],
                        "facility_name": cand["facility_name"],
                        "distance_km": dist,
                        "recipient_days_remaining": cand["days_remaining"],
                        "feasible_rescue_qty": feasible_qty,
                    })
                    if len(potential_recipients) >= 3:
                        break

        best_recipient = potential_recipients[0] if potential_recipients else None
        rescue_qty = best_recipient["feasible_rescue_qty"] if best_recipient else 0
        if best_recipient:
            transferable_count += 1

        if best_recipient:
            recommended_action = "Review transfer"
        elif at_risk_units >= 15 and days_left >= 6:
            recommended_action = "Find a recipient"
        elif days_left <= 30:
            recommended_action = "Monitor"
        else:
            recommended_action = "No action needed"

        potential_val = round(rescue_qty * unit_cost, 2)
        total_potential_rescue_units += rescue_qty
        total_potential_rescue_value += potential_val

        local_safety = int(safety_map.get((b["facility_id"], b["medicine_id"]), 0))
        constraints = [
            f"Source facility safety buffer ({local_safety} {b['unit']}) must remain protected.",
            "Cold-chain storage verified." if b["requires_cold_chain"] else "Standard temperature transport acceptable.",
            f"Recipient must consume transferred {b['unit']} within {max(0, days_left - 2)} days before expiry.",
        ]
        fefo_explanation = (
            f"This batch holds {qty} {b['unit']} and expires in {max(0, days_left)} days. "
            f"At ~{round(avg_d)} {b['unit']}/day, this facility will consume about {expected_local_use} {b['unit']} before expiry, "
            f"leaving ~{at_risk_units} {b['unit']} at risk of waste unless transferred early (FEFO priority)."
        )

        candidates.append({
            "batch_id": b["id"],
            "batch_number": b["batch_number"],
            "facility_id": b["facility_id"],
            "facility_name": b["facility_name"],
            "city": b["city"],
            "medicine_id": b["medicine_id"],
            "medicine_name": b["medicine_name"],
            "unit": b["unit"],
            "unit_cost_inr": unit_cost,
            "quantity_available": qty,
            "avg_daily_demand": round(avg_d, 1),
            "expiry_date": b["expiry_date"],
            "days_to_expiry": days_left,
            "urgency": urgency,
            "expected_local_usage_before_expiry": expected_local_use,
            "at_risk_wastage_units": at_risk_units,
            "at_risk_value_inr": at_risk_value,
            "potential_rescue_units": rescue_qty,
            "potential_value_saved_inr": potential_val,
            "recommended_action": recommended_action,
            "recommended_recipient": best_recipient,
            "potential_recipients": potential_recipients,
            "fefo_explanation": fefo_explanation,
            "safety_constraints": constraints,
        })

    result = {
        "within_days": within_days,
        "within_30_days_count": within_30_count,
        "within_30_days_value_at_risk_inr": round(within_30_value_at_risk, 2),
        "transferable_batches_count": transferable_count,
        "total_batches_flagged": len(candidates),
        "total_at_risk_units": total_at_risk_units,
        "potential_rescuable_units": total_potential_rescue_units,
        "potential_value_saved_inr": round(total_potential_rescue_value, 2),
        "completed_rescued_units": int(rescued_row["rescued_units"]),
        "completed_value_saved_inr": round(float(rescued_row["rescued_value_inr"]), 2),
        "note": "Potential savings become completed savings only after an approved transfer workflow completes.",
        "batches": candidates[:60],
    }
    if len(_EXPIRY_CACHE) > 16:
        _EXPIRY_CACHE.clear()
    _EXPIRY_CACHE[cache_key] = result
    return result
