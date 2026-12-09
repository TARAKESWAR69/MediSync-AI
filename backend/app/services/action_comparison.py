"""Shortage Action Comparison Service.

Evaluates 4 actionable options for every facility-medicine shortage:
1. Inter-facility Surplus Transfer
2. Urgent Supplier Purchase (Emergency Procurement)
3. Pharmacist-Approved Clinical Substitute
4. Wait / Rely on Existing Pipeline

Each option reports feasibility, arrival time, estimated cost (INR), and remaining risk.
"""

from __future__ import annotations

import math
from typing import Any

from app.db.connection import get_db
from app.services.redistribution import (
    MAX_COLD_CHAIN_TRANSIT_HOURS,
    MAX_COLD_CHAIN_VEHICLE_UNITS,
    MAX_STANDARD_TRANSIT_HOURS,
    MAX_STANDARD_VEHICLE_UNITS,
    assess_pair_transfer_safety,
    haversine_km,
)
from app.services.risk_engine import evaluate_network_risk


THERAPEUTIC_SUBSTITUTES: dict[str, list[tuple[str, str]]] = {
    "MED-CEFT-1G": [
        ("MED-PIPT-45", "Broad-spectrum beta-lactam alternative under antimicrobial stewardship"),
        ("MED-MERO-1G", "Reserved carbapenem escalation for severe inpatient infections"),
    ],
    "MED-AMOX-500": [
        ("MED-AZIT-500", "Macrolide oral substitute for penicillin-intolerant or non-beta-lactam cases"),
        ("MED-DOXY-100", "Oral tetracycline alternative for respiratory/community infections"),
    ],
    "MED-AZIT-500": [
        ("MED-DOXY-100", "Oral tetracycline alternative for atypical respiratory coverage"),
        ("MED-AMOX-500", "Oral beta-lactam alternative for susceptible respiratory infections"),
    ],
    "MED-CIPR-500": [
        ("MED-DOXY-100", "Oral alternative for non-urinary bacterial indications"),
        ("MED-AMOX-500", "Oral alternative pending culture sensitivity"),
    ],
    "MED-DOXY-100": [
        ("MED-AZIT-500", "Macrolide oral therapeutic substitute"),
        ("MED-CIPR-500", "Fluoroquinolone oral substitute for adult patients"),
    ],
    "MED-MERO-1G": [
        ("MED-PIPT-45", "Extended-spectrum beta-lactam/inhibitor alternative"),
        ("MED-VANC-500", "ICU gram-positive escalation if clinically indicated"),
    ],
    "MED-PIPT-45": [
        ("MED-CEFT-1G", "Third-generation cephalosporin inpatient alternative"),
        ("MED-MERO-1G", "Carbapenem ICU alternative"),
    ],
    "MED-VANC-500": [
        ("MED-PIPT-45", "Broad-spectrum ICU alternative pending culture review"),
    ],
    "MED-PARA-500": [
        ("MED-PARA-PED", "Weight-adjusted oral paracetamol formulation under pharmacist dosing"),
    ],
    "MED-PARA-PED": [
        ("MED-PARA-500", "Split/compounded adult paracetamol dose under pharmacist supervision"),
    ],
    "MED-RL-500": [
        ("MED-NS-500", "Isotonic 0.9% Normal Saline crystalloid replacement"),
    ],
    "MED-NS-500": [
        ("MED-RL-500", "Balanced Ringer Lactate isotonic crystalloid replacement"),
    ],
    "MED-HYDR-100": [
        ("MED-DEXA-4", "Potency-adjusted IV corticosteroid alternative"),
    ],
    "MED-DEXA-4": [
        ("MED-HYDR-100", "Potency-adjusted IV hydrocortisone alternative"),
    ],
    "MED-ORS-WHO": [
        ("MED-RL-500", "IV rehydration reserve for moderate-to-severe dehydration cases"),
    ],
}


def _risk_label(severity: str) -> str:
    return {
        "critical": "Critical",
        "high": "High",
        "moderate": "Watch",
        "low": "Low",
    }.get(severity, "Watch")


def compare_actions_for_shortage(
    *,
    facility_id: str,
    medicine_id: str,
    horizon_days: int = 7,
    risk_rows_override: list[dict[str, Any]] | None = None,
    blocked_regions: set[str] | None = None,
) -> dict[str, Any]:
    """Build a structured 4-option comparison (transfer, urgent purchase, substitute, wait)."""
    db = get_db()
    all_risks = (
        risk_rows_override
        if risk_rows_override is not None
        else evaluate_network_risk(horizon_days=horizon_days)
    )
    risk_by_pair = {(r["facility_id"], r["medicine_id"]): r for r in all_risks}
    target = risk_by_pair.get((facility_id, medicine_id))
    if not target:
        raise ValueError("Facility-medicine forecast record not found.")

    blocked_regions_lc = {r.strip().lower() for r in (blocked_regions or set()) if r}

    with db.read_only() as conn:
        fac_coords = {
            r["id"]: (float(r["latitude"]), float(r["longitude"]), bool(r["has_cold_chain"]), r["region"])
            for r in conn.execute("SELECT id, latitude, longitude, has_cold_chain, region FROM facilities").fetchall()
        }
        med_row = conn.execute(
            """
            SELECT m.*, s.name AS supplier_name, s.avg_lead_time_days, s.min_order_qty
            FROM medicines m
            JOIN suppliers s ON m.primary_supplier_id = s.id
            WHERE m.id = ?
            """,
            (medicine_id,),
        ).fetchone()
        sub_med_names = {
            r["id"]: r["generic_name"]
            for r in conn.execute("SELECT id, generic_name FROM medicines").fetchall()
        }

    med_info = dict(med_row) if med_row else {}
    needed_qty = max(
        10,
        math.ceil(
            max(0.0, -target["projected_remaining_stock"])
            + max(0.0, target["safety_stock"] - max(0.0, target["projected_remaining_stock"]))
        ),
    )

    # 1. Option: Inter-Facility Surplus Transfer
    t_lat, t_lon, t_cold, t_reg = fac_coords[facility_id]
    transfer_opt: dict[str, Any]
    if t_reg.lower() in blocked_regions_lc:
        transfer_opt = {
            "action_type": "transfer",
            "label": "Inter-Facility Transfer",
            "feasible": False,
            "recommended": False,
            "source_detail": f"Road corridor in {t_reg} region is disrupted/closed.",
            "arrival_time_hours": None,
            "arrival_time_label": "Blocked (road closure)",
            "estimated_cost_inr": 0.0,
            "units_covered": 0,
            "remaining_risk": _risk_label(target["severity"]),
            "remaining_risk_detail": f"Unmitigated without road access ({target['days_remaining']}d cover).",
            "requires_pharmacist_approval": False,
        }
    else:
        best_match: tuple[float, dict[str, Any], float, int, dict[str, Any]] | None = None
        for cand in all_risks:
            if cand["medicine_id"] != medicine_id or cand["facility_id"] == facility_id:
                continue
            surplus = math.floor(cand["current_stock"] - cand["predicted_consumption"] - cand["safety_stock"])
            if surplus < 10:
                continue
            d_meta = fac_coords.get(cand["facility_id"])
            if not d_meta:
                continue
            d_lat, d_lon, d_cold, d_reg = d_meta
            if d_reg.lower() in blocked_regions_lc:
                continue
            cold_ok = (not target["requires_cold_chain"]) or (d_cold and t_cold)
            if not cold_ok:
                continue
            dist_km = haversine_km(d_lat, d_lon, t_lat, t_lon)
            if dist_km > 1800:
                continue
            transit_hrs = round(dist_km / 48.0 + 1.5, 1)
            max_hrs = MAX_COLD_CHAIN_TRANSIT_HOURS if target["requires_cold_chain"] else MAX_STANDARD_TRANSIT_HOURS
            if transit_hrs > max_hrs:
                continue
            veh_cap = MAX_COLD_CHAIN_VEHICLE_UNITS if target["requires_cold_chain"] else MAX_STANDARD_VEHICLE_UNITS
            qty = min(needed_qty, surplus, veh_cap)
            safety = assess_pair_transfer_safety(
                cand,
                target,
                proposed_qty=qty,
                days_to_expiry=30,
                transport_hours=transit_hrs,
                cold_chain_ok=True,
                horizon_days=horizon_days,
            )
            if safety["shortage_shifted"] or not safety["passed"]:
                continue
            if best_match is None or dist_km < best_match[0]:
                best_match = (dist_km, cand, transit_hrs, qty, safety)

        if best_match is None:
            transfer_opt = {
                "action_type": "transfer",
                "label": "Inter-Facility Transfer",
                "feasible": False,
                "recommended": False,
                "source_detail": "No safe regional donor with excess stock above safety reserve.",
                "arrival_time_hours": None,
                "arrival_time_label": "Unavailable",
                "estimated_cost_inr": 0.0,
                "units_covered": 0,
                "remaining_risk": _risk_label(target["severity"]),
                "remaining_risk_detail": "No safe transfer option; consider urgent purchase or substitute.",
                "requires_pharmacist_approval": False,
            }
        else:
            dist_km, don, transit_hrs, qty, safety = best_match
            t_cost = round(max(350.0, dist_km * 11.5 + qty * 0.35), 2)
            rec_after_risk = safety["receiver"]["after_risk"]
            transfer_opt = {
                "action_type": "transfer",
                "label": "Inter-Facility Transfer",
                "feasible": True,
                "recommended": rec_after_risk in ("low", "moderate"),
                "source_detail": f"From {don['facility_name'].split(' (')[0]} ({dist_km} km · sender stays {safety['sender']['after_risk']})",
                "donor_facility_id": don["facility_id"],
                "arrival_time_hours": transit_hrs,
                "arrival_time_label": f"~{transit_hrs} hrs",
                "estimated_cost_inr": t_cost,
                "units_covered": qty,
                "remaining_risk": _risk_label(rec_after_risk),
                "remaining_risk_detail": f"Receiver moves to {safety['receiver']['after_days']}d cover; sender keeps {safety['sender']['after_days']}d cover.",
                "requires_pharmacist_approval": False,
            }

    # 2. Option: Urgent Supplier Purchase
    sup_lead = int(target["supplier_lead_time_days"])
    expedited_days = max(2, sup_lead - 1)
    moq = int(med_info.get("min_order_qty", 100))
    order_qty = max(moq, math.ceil(needed_qty / 10.0) * 10)
    em_mult = float(med_info.get("emergency_procurement_multiplier", 1.45))
    em_cost = round(order_qty * float(target["unit_cost_inr"]) * em_mult, 2)
    stockout_gap_days = max(0.0, round(expedited_days - target["days_remaining"], 1))
    po_rem_risk = "High" if stockout_gap_days > 0 else "Low"
    urgent_po_opt = {
        "action_type": "urgent_purchase",
        "label": "Urgent Purchase",
        "feasible": True,
        "recommended": not transfer_opt["feasible"],
        "source_detail": f"{med_info.get('supplier_name', 'Primary supplier').split(' (')[0]} (MOQ {moq} {target['unit']})",
        "arrival_time_hours": expedited_days * 24.0,
        "arrival_time_label": f"{expedited_days} days (expedited)",
        "estimated_cost_inr": em_cost,
        "units_covered": order_qty,
        "remaining_risk": po_rem_risk,
        "remaining_risk_detail": (
            f"Potential ~{stockout_gap_days}d exposure before emergency shipment arrives."
            if stockout_gap_days > 0
            else f"Arrives before stock runs out ({target['days_remaining']}d buffer)."
        ),
        "requires_pharmacist_approval": False,
    }

    # 3. Option: Pharmacist-Approved Substitute
    sub_candidates = THERAPEUTIC_SUBSTITUTES.get(medicine_id, [])
    best_sub: tuple[dict[str, Any], str] | None = None
    for sub_id, rationale in sub_candidates:
        local_sub = risk_by_pair.get((facility_id, sub_id))
        if local_sub and local_sub["current_stock"] > local_sub["safety_stock"] + 10:
            best_sub = (local_sub, rationale)
            break
    if best_sub is None and sub_candidates:
        for sub_id, rationale in sub_candidates:
            local_sub = risk_by_pair.get((facility_id, sub_id))
            if local_sub and local_sub["current_stock"] >= 15:
                best_sub = (local_sub, rationale)
                break

    if best_sub is not None:
        sub_risk, rationale = best_sub
        spare_sub = max(0, int(sub_risk["current_stock"] - sub_risk["safety_stock"]))
        covered_sub = min(needed_qty, max(15, spare_sub if spare_sub >= 15 else int(sub_risk["current_stock"] * 0.5)))
        sub_cost = round(covered_sub * float(sub_risk["unit_cost_inr"]), 2)
        sub_rem_risk = "Watch" if spare_sub >= needed_qty else "High"
        substitute_opt = {
            "action_type": "substitute",
            "label": "Pharmacist-Approved Substitute",
            "feasible": True,
            "recommended": (not transfer_opt["feasible"] and stockout_gap_days > 0),
            "substitute_medicine_id": sub_risk["medicine_id"],
            "substitute_medicine_name": sub_med_names.get(sub_risk["medicine_id"], sub_risk["medicine_name"]),
            "source_detail": f"On-shelf {sub_risk['medicine_name']} ({sub_risk['current_stock']} {sub_risk['unit']}) — {rationale}. Pharmacist sign-off required.",
            "arrival_time_hours": 0.5,
            "arrival_time_label": "Immediate (on-site shelf)",
            "estimated_cost_inr": sub_cost,
            "units_covered": covered_sub,
            "remaining_risk": sub_rem_risk,
            "remaining_risk_detail": "Bridges urgent clinical need pending licensed pharmacist & clinician approval.",
            "requires_pharmacist_approval": True,
        }
    else:
        substitute_opt = {
            "action_type": "substitute",
            "label": "Pharmacist-Approved Substitute",
            "feasible": False,
            "recommended": False,
            "source_detail": (
                "No locally stocked equivalent substitute with spare reserve; specialist pharmacist protocol required."
            ),
            "arrival_time_hours": None,
            "arrival_time_label": "Not stocked locally",
            "estimated_cost_inr": 0.0,
            "units_covered": 0,
            "remaining_risk": _risk_label(target["severity"]),
            "remaining_risk_detail": "Cannot substitute automatically for this clinical protocol.",
            "requires_pharmacist_approval": True,
        }

    # 4. Option: Wait / Monitor Existing Pipeline
    open_po = int(target["open_po_total"])
    wait_rem_risk = (
        "Low"
        if target["projected_remaining_stock"] >= target["safety_stock"]
        else ("Critical" if target["days_remaining"] <= 2.5 or target["projected_remaining_stock"] < 0 else "High")
    )
    wait_opt = {
        "action_type": "wait",
        "label": "Wait / Monitor Pipeline",
        "feasible": True,
        "recommended": target["severity"] == "low",
        "source_detail": (
            f"Rely on existing {open_po} {target['unit']} open PO pipeline."
            if open_po > 0
            else "Take no action and consume remaining on-shelf buffer."
        ),
        "arrival_time_hours": sup_lead * 24.0 if open_po > 0 else None,
        "arrival_time_label": f"~{sup_lead} days (open PO)" if open_po > 0 else "No inbound shipment",
        "estimated_cost_inr": 0.0,
        "units_covered": open_po,
        "remaining_risk": wait_rem_risk,
        "remaining_risk_detail": (
            f"Stockout risk in ~{target['days_remaining']} days if demand persists."
            if wait_rem_risk in ("Critical", "High")
            else "Existing stock/PO buffer covers near-term demand."
        ),
        "requires_pharmacist_approval": False,
    }

    return {
        "facility_id": facility_id,
        "facility_name": target["facility_name"],
        "medicine_id": medicine_id,
        "medicine_name": target["medicine_name"],
        "unit": target["unit"],
        "current_stock": target["current_stock"],
        "needed_quantity": needed_qty,
        "horizon_days": horizon_days,
        "options": [transfer_opt, urgent_po_opt, substitute_opt, wait_opt],
    }
