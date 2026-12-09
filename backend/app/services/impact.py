"""Transparent Impact and Savings Calculator.

Explicitly separates Completed Workflow Impact from Potential Impact and
documents every underlying synthetic cost formula.
"""

from __future__ import annotations

from typing import Any

from app.db.connection import get_db
from app.services.expiry_rescue import analyze_expiry_rescue


def calculate_impact_metrics() -> dict[str, Any]:
    """Compute completed and potential supply-chain savings from real DB state."""
    db = get_db()
    with db.read_only() as conn:
        completed = conn.execute(
            """
            SELECT
                COUNT(*) AS transfers_completed,
                COALESCE(SUM(t.quantity_transferred), 0) AS total_units_redistributed,
                COALESCE(SUM(t.wastage_avoided_units), 0) AS expiry_wastage_avoided_units,
                COALESCE(SUM(t.estimated_value_saved_inr), 0.0) AS medicine_value_redistributed_inr,
                COALESCE(SUM(t.quantity_transferred * m.unit_cost_inr * (m.emergency_procurement_multiplier - 1.0)), 0.0) AS emergency_premium_avoided_inr,
                COALESCE(SUM(t.transport_cost_inr), 0.0) AS total_transport_cost_inr
            FROM transfer_records t
            JOIN medicines m ON t.medicine_id = m.id
            """
        ).fetchone()

        pending_props = conn.execute(
            """
            SELECT
                COUNT(*) AS pending_proposals_count,
                COALESCE(SUM(p.proposed_quantity), 0) AS pending_units,
                COALESCE(SUM(p.proposed_quantity * m.unit_cost_inr), 0.0) AS pending_value_inr,
                COALESCE(SUM(p.estimated_transport_cost_inr), 0.0) AS pending_transport_inr
            FROM redistribution_proposals p
            JOIN medicines m ON p.medicine_id = m.id
            WHERE p.status IN ('pending', 'approved', 'auto_approved', 'in_transit')
            """
        ).fetchone()

        transfer_rows = conn.execute(
            """
            SELECT
                t.id AS transfer_id,
                t.quantity_transferred,
                t.wastage_avoided_units,
                t.transport_cost_inr,
                t.executed_at,
                m.generic_name AS medicine_name,
                m.unit,
                m.unit_cost_inr,
                m.emergency_procurement_multiplier,
                d.name AS donor_facility_name,
                r.name AS recipient_facility_name
            FROM transfer_records t
            JOIN medicines m ON t.medicine_id = m.id
            JOIN facilities d ON t.donor_facility_id = d.id
            JOIN facilities r ON t.recipient_facility_id = r.id
            ORDER BY t.executed_at DESC, t.rowid DESC
            """
        ).fetchall()

    completed_transfers_breakdown: list[dict[str, Any]] = []
    for row in transfer_rows:
        qty = int(row["quantity_transferred"])
        wastage_units = int(row["wastage_avoided_units"])
        unit_cost = float(row["unit_cost_inr"])
        emerg_mult = float(row["emergency_procurement_multiplier"])
        expiry_saved = round(wastage_units * unit_cost, 2) if wastage_units > 0 else 0.0
        emerg_saved = round(qty * unit_cost * (emerg_mult - 1.0), 2)
        value_saved = round(expiry_saved + emerg_saved, 2)
        t_cost = round(float(row["transport_cost_inr"]), 2)
        net_saved = round(value_saved - t_cost, 2)
        completed_transfers_breakdown.append({
            "transfer_id": row["transfer_id"],
            "medicine_name": row["medicine_name"],
            "quantity_transferred": qty,
            "unit": row["unit"],
            "donor_facility_name": row["donor_facility_name"],
            "recipient_facility_name": row["recipient_facility_name"],
            "expiry_value_saved_inr": expiry_saved,
            "emergency_premium_avoided_inr": emerg_saved,
            "value_saved_inr": value_saved,
            "transport_cost_inr": t_cost,
            "net_savings_inr": net_saved,
            "executed_at": row["executed_at"],
        })

    expiry = analyze_expiry_rescue(within_days=45)

    completed_transfers = int(completed["transfers_completed"])
    units_redist = int(completed["total_units_redistributed"])
    wastage_avoided_units = int(completed["expiry_wastage_avoided_units"])
    emerg_avoided_inr = round(float(completed["emergency_premium_avoided_inr"]), 2)
    med_value_inr = round(float(completed["medicine_value_redistributed_inr"]), 2)
    transport_cost_inr = round(float(completed["total_transport_cost_inr"]), 2)
    # Net completed benefit = value of expiry rescued + emergency procurement premium avoided - transport cost
    expiry_saved_inr = round(float(expiry["completed_value_saved_inr"]), 2)
    # Preserve the documented formula, including a negative result when transport
    # costs exceed the completed savings.
    net_completed_benefit = round(expiry_saved_inr + emerg_avoided_inr - transport_cost_inr, 2)

    efficiency_ratio = (
        round((med_value_inr + emerg_avoided_inr) / max(1.0, transport_cost_inr), 2)
        if transport_cost_inr > 0
        else 0.0
    )

    return {
        "completed_impact": {
            "simulated_transfers_completed": completed_transfers,
            "simulated_stockout_incidents_mitigated": completed_transfers,
            "units_redistributed": units_redist,
            "expiry_wastage_avoided_units": wastage_avoided_units,
            "expiry_value_saved_inr": expiry_saved_inr,
            "emergency_procurement_premium_avoided_inr": emerg_avoided_inr,
            "medicine_value_redistributed_inr": med_value_inr,
            "estimated_transport_cost_inr": transport_cost_inr,
            "net_simulated_savings_inr": net_completed_benefit,
            "redistribution_value_to_cost_ratio": efficiency_ratio,
        },
        "potential_impact": {
            "active_proposals_count": int(pending_props["pending_proposals_count"]),
            "potential_units_to_redistribute": int(pending_props["pending_units"]),
            "potential_medicine_value_inr": round(float(pending_props["pending_value_inr"]), 2),
            "potential_expiry_rescue_units": expiry["potential_rescuable_units"],
            "potential_expiry_value_saved_inr": expiry["potential_value_saved_inr"],
        },
        "completed_transfers_breakdown": completed_transfers_breakdown,
        "formulas": {
            "emergency_premium_avoided": "Σ (Transferred Units × Unit Cost INR × (Emergency Multiplier − 1.0)) across completed transfers.",
            "expiry_value_saved": "Σ (Rescued Near-Expiry Units × Unit Cost INR) only after transfer workflow completion.",
            "net_simulated_savings": "Expiry Value Saved + Emergency Procurement Premium Avoided − Estimated Transport Cost.",
            "disclaimer": "All monetary and savings figures use synthetic INR unit prices in a simulated workflow and do not represent real hospital financial outcomes.",
        },
    }
