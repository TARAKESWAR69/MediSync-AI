"""Procurement Intelligence service with PO-aware reorder calculations."""

from __future__ import annotations

import math
import random
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

from app.auth.rbac import AuthenticatedUser
from app.db.connection import get_db
from app.services.alerts import reevaluate_facility_medicine_alerts
from app.services.audit import record_audit_event
from app.services.risk_engine import evaluate_network_risk


_PROC_CACHE: dict[tuple[str, int, str | None, str | None], dict[str, Any]] = {}


def _recommend_order(
    risk: dict[str, Any],
    medicine_suppliers: dict[str, str],
    suppliers: dict[str, dict[str, Any]],
    facility_locations: dict[str, dict[str, str]],
    today: date,
) -> dict[str, Any] | None:
    """Calculate a recommendation for one facility and medicine."""
    if risk["avg_daily_demand"] <= 0:
        return None
    net_position = risk["current_stock"] + risk["open_po_total"]
    reorder_point = risk["reorder_point"]
    if net_position >= reorder_point and risk["severity"] == "low":
        return None

    supplier_id = medicine_suppliers.get(risk["medicine_id"], "SUP-01")
    supplier = suppliers.get(supplier_id, {
        "id": supplier_id,
        "name": "Primary Medical Supplier",
        "avg_lead_time_days": risk["supplier_lead_time_days"],
        "reliability_score": 0.9,
        "min_order_qty": 100,
    })
    lead_days = int(supplier["avg_lead_time_days"])
    target_days = lead_days + 14  # Cover lead time + 14-day cycle
    target_stock = math.ceil(risk["avg_daily_demand"] * target_days + risk["safety_stock"])
    raw_needed = max(0, target_stock - net_position)
    if raw_needed <= 0:
        return None

    moq = int(supplier["min_order_qty"])
    suggested_qty = int(max(moq, math.ceil(raw_needed / 10.0) * 10))
    post_order_coverage = round((net_position + suggested_qty) / risk["avg_daily_demand"], 1)

    if risk["days_remaining"] <= lead_days:
        priority = "emergency"
        reorder_date = today.isoformat()
    elif net_position <= risk["safety_stock"]:
        priority = "urgent"
        reorder_date = today.isoformat()
    else:
        priority = "planned"
        days_until_rop = max(0, int(risk["days_remaining"] - lead_days - 2))
        reorder_date = (today + timedelta(days=days_until_rop)).isoformat()

    est_cost = round(suggested_qty * risk["unit_cost_inr"], 2)
    reason = (
        f"Stock ({net_position} {risk['unit']} incl. POs) is below reorder level ({reorder_point} {risk['unit']}); {lead_days}-day delivery."
    )

    facility_location = facility_locations.get(risk["facility_id"], {"city": "", "state": ""})
    return {
        "facility_id": risk["facility_id"],
        "facility_name": risk["facility_name"],
        "facility_type": risk["facility_type"],
        "facility_city": facility_location["city"],
        "facility_state": facility_location["state"],
        "medicine_id": risk["medicine_id"],
        "medicine_name": risk["medicine_name"],
        "medicine_code": risk["medicine_code"],
        "unit": risk["unit"],
        "unit_cost_inr": round(float(risk["unit_cost_inr"]), 2),
        "supplier_id": supplier["id"],
        "supplier_name": supplier["name"],
        "supplier_lead_time_days": lead_days,
        "supplier_reliability": supplier["reliability_score"],
        "min_order_qty": moq,
        "current_stock": risk["current_stock"],
        "open_po_total": risk["open_po_total"],
        "net_position": net_position,
        "avg_daily_demand": risk["avg_daily_demand"],
        "forecast_10d_consumption": risk["predicted_consumption"],
        "safety_stock": risk["safety_stock"],
        "reorder_point": reorder_point,
        "recommended_reorder_date": reorder_date,
        "suggested_quantity": suggested_qty,
        "expected_coverage_days": post_order_coverage,
        "estimated_cost_inr": est_cost,
        "priority": priority,
        "reason": reason,
    }


def _describe_order(order: Any, pair_risk: dict[str, Any] | None) -> dict[str, Any]:
    """Add receipt totals and current stock context to an existing order."""
    po_dict = dict(order)
    unit_cost = round(float(order["unit_cost_inr"]), 2)
    qty_ord = int(order["quantity_ordered"])
    po_dict["po_number"] = order["id"]
    po_dict["unit_cost_inr"] = unit_cost
    po_dict["total_cost_inr"] = round(qty_ord * unit_cost, 2)
    po_dict["current_stock"] = int(pair_risk["current_stock"]) if pair_risk else 0
    po_dict["reorder_point"] = int(pair_risk["reorder_point"]) if pair_risk else 0
    po_dict["safety_stock"] = int(pair_risk["safety_stock"]) if pair_risk else 0
    po_dict["reason"] = order["notes"] or (
        f"Replenishment order ({qty_ord} {order['unit']}) placed with {order['supplier_name']}; "
        f"{int(order['lead_time_days'])}-day delivery."
    )
    return po_dict


def get_procurement_recommendations(
    facility_id: str | None = None,
    medicine_id: str | None = None,
) -> dict[str, Any]:
    """Generate traceable procurement recommendations accounting for open POs."""
    db = get_db()
    cache_key = (str(db.db_path), db.mutation_version, facility_id, medicine_id)
    cached = _PROC_CACHE.get(cache_key)
    if cached is not None:
        return cached
    today = date.today()
    risks = evaluate_network_risk(horizon_days=10, facility_id=facility_id, medicine_id=medicine_id)

    with db.read_only() as conn:
        sup_rows = conn.execute("SELECT * FROM suppliers").fetchall()
        medicine_suppliers = {
            r["id"]: r["primary_supplier_id"]
            for r in conn.execute("SELECT id, primary_supplier_id FROM medicines").fetchall()
        }
        facility_locations = {
            r["id"]: {"city": r["city"], "state": r["state"]}
            for r in conn.execute("SELECT id, city, state FROM facilities").fetchall()
        }
        po_rows = conn.execute(
            """
            SELECT po.*, f.name AS facility_name, f.city AS facility_city, f.state AS facility_state,
                   m.generic_name AS medicine_name, m.unit, m.unit_cost_inr,
                   s.name AS supplier_name, s.avg_lead_time_days AS lead_time_days
            FROM purchase_orders po
            JOIN facilities f ON po.facility_id = f.id
            JOIN medicines m ON po.medicine_id = m.id
            JOIN suppliers s ON po.supplier_id = s.id
            ORDER BY CASE WHEN po.status IN ('open', 'in_transit') THEN 0 ELSE 1 END,
                     po.order_date DESC, po.rowid DESC
            """
        ).fetchall()

    stock_by_pair: dict[tuple[str, str], dict[str, Any]] = {
        (r["facility_id"], r["medicine_id"]): r for r in risks
    }
    suppliers = {r["id"]: dict(r) for r in sup_rows}
    recommendations: list[dict[str, Any]] = []

    for risk in risks:
        recommendation = _recommend_order(risk, medicine_suppliers, suppliers, facility_locations, today)
        if recommendation is not None:
            recommendations.append(recommendation)

    priority_rank = {"emergency": 0, "urgent": 1, "planned": 2}
    recommendations.sort(key=lambda x: (priority_rank[x["priority"]], -x["estimated_cost_inr"]))

    open_orders = [
        _describe_order(order, stock_by_pair.get((order["facility_id"], order["medicine_id"])))
        for order in po_rows
    ]

    result = {
        "recommendations": recommendations[:60],
        "open_orders": open_orders,
        "formula_note": (
            "ROP = (Average Daily Demand × Supplier Lead Time) + Safety Stock; "
            "Suggested Qty = max(MOQ, Target Stock − (Usable Stock + Open POs))."
        ),
    }
    if len(_PROC_CACHE) > 16:
        _PROC_CACHE.clear()
    _PROC_CACHE[cache_key] = result
    return result


def create_simulated_po(
    facility_id: str,
    medicine_id: str,
    quantity_ordered: int,
    notes: str,
    user: AuthenticatedUser,
) -> dict[str, Any]:
    """Create a simulated replenishment purchase order with audit record."""
    db = get_db()
    today = date.today()
    now_iso = datetime.now(timezone.utc).isoformat()

    with db.session(immediate=True) as conn:
        med = conn.execute(
            """
            SELECT m.id, m.generic_name, m.unit, m.unit_cost_inr, m.primary_supplier_id,
                   s.name AS supplier_name, s.avg_lead_time_days
            FROM medicines m
            JOIN suppliers s ON m.primary_supplier_id = s.id
            WHERE m.id = ?
            """,
            (medicine_id,),
        ).fetchone()
        fac = conn.execute("SELECT id, name, city, state FROM facilities WHERE id = ?", (facility_id,)).fetchone()
        if not med or not fac:
            raise ValueError("Facility or medicine not found.")

        po_id = f"PO-{today.year}-{random.randint(1000, 9999)}"
        while conn.execute("SELECT 1 FROM purchase_orders WHERE id = ?", (po_id,)).fetchone():
            po_id = f"PO-{today.year}-{random.randint(1000, 9999)}"

        lead_time_days = int(med["avg_lead_time_days"])
        order_date = today.isoformat()
        expected_date = (today + timedelta(days=lead_time_days)).isoformat()
        unit_cost_inr = round(float(med["unit_cost_inr"]), 2)
        total_cost_inr = round(int(quantity_ordered) * unit_cost_inr, 2)

        conn.execute(
            """
            INSERT INTO purchase_orders (
                id, facility_id, medicine_id, supplier_id, quantity_ordered,
                order_date, expected_delivery_date, status, is_simulated, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', 1, ?)
            """,
            (
                po_id,
                facility_id,
                medicine_id,
                med["primary_supplier_id"],
                quantity_ordered,
                order_date,
                expected_date,
                notes,
            ),
        )
        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action="PO_CREATED",
            entity_type="purchase_order",
            entity_id=po_id,
            facility_id=facility_id,
            medicine_id=medicine_id,
            quantity=quantity_ordered,
            new_state="open",
            reason=notes,
        )

    _PROC_CACHE.clear()
    return {
        "id": po_id,
        "po_id": po_id,
        "po_number": po_id,
        "facility_id": facility_id,
        "facility_name": fac["name"],
        "facility_city": fac["city"],
        "facility_state": fac["state"],
        "medicine_id": medicine_id,
        "medicine_name": med["generic_name"],
        "unit": med["unit"],
        "supplier_id": med["primary_supplier_id"],
        "supplier_name": med["supplier_name"],
        "quantity_ordered": quantity_ordered,
        "unit_cost_inr": unit_cost_inr,
        "total_cost_inr": total_cost_inr,
        "order_date": order_date,
        "lead_time_days": lead_time_days,
        "expected_delivery_date": expected_date,
        "status": "open",
        "reason": notes,
        "notes": notes,
        "is_simulated": True,
    }


def receive_purchase_order(po_id: str, user: AuthenticatedUser) -> dict[str, Any]:
    """Receive an open purchase order into facility stock, log movement, and re-evaluate alerts."""
    db = get_db()
    today = date.today()
    now_iso = datetime.now(timezone.utc).isoformat()

    with db.session(immediate=True) as conn:
        po = conn.execute(
            """
            SELECT po.*, f.name AS facility_name, m.generic_name AS medicine_name, m.unit
            FROM purchase_orders po
            JOIN facilities f ON po.facility_id = f.id
            JOIN medicines m ON po.medicine_id = m.id
            WHERE po.id = ?
            """,
            (po_id,),
        ).fetchone()
        if po is None:
            raise ValueError("Purchase order not found.")
        if po["status"] not in ("open", "in_transit"):
            raise ValueError(f"Purchase order {po_id} cannot be received in status '{po['status']}'.")

        qty = int(po["quantity_ordered"])
        prev_row = conn.execute(
            """
            SELECT COALESCE(SUM(quantity_available), 0) AS total
            FROM medicine_batches
            WHERE facility_id = ? AND medicine_id = ? AND is_quarantined = 0
            """,
            (po["facility_id"], po["medicine_id"]),
        ).fetchone()
        prev_stock = int(prev_row["total"]) if prev_row else 0
        new_stock = prev_stock + qty

        batch_id = f"BAT-{uuid.uuid4().hex[:8].upper()}"
        batch_number = f"{po_id}-{uuid.uuid4().hex[:4].upper()}"
        conn.execute(
            """
            INSERT INTO medicine_batches (
                id, batch_number, facility_id, medicine_id, quantity_available,
                unit, manufacture_date, expiry_date, received_date, source_type, is_quarantined
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'procurement', 0)
            """,
            (
                batch_id,
                batch_number,
                po["facility_id"],
                po["medicine_id"],
                qty,
                po["unit"],
                (today - timedelta(days=30)).isoformat(),
                (today + timedelta(days=365)).isoformat(),
                today.isoformat(),
            ),
        )
        movement_reason = f"Vendor Receipt – {po_id}"
        conn.execute(
            """
            INSERT INTO stock_movements (
                id, facility_id, medicine_id, batch_id, movement_type,
                quantity_delta, previous_qty, new_qty, reason, performed_by, created_at
            ) VALUES (?, ?, ?, ?, 'receipt', ?, ?, ?, ?, ?, ?)
            """,
            (
                f"MOV-{uuid.uuid4().hex[:8].upper()}",
                po["facility_id"],
                po["medicine_id"],
                batch_id,
                qty,
                prev_stock,
                new_stock,
                movement_reason,
                user.username,
                now_iso,
            ),
        )
        conn.execute("UPDATE purchase_orders SET status = 'received' WHERE id = ?", (po_id,))
        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action="PO_RECEIVED",
            entity_type="purchase_order",
            entity_id=po_id,
            facility_id=po["facility_id"],
            medicine_id=po["medicine_id"],
            quantity=qty,
            previous_state=po["status"],
            new_state="received",
            reason=movement_reason,
        )

    _PROC_CACHE.clear()
    resolved_alerts = reevaluate_facility_medicine_alerts(
        po["facility_id"],
        po["medicine_id"],
        user=user,
    )
    return {
        "po_id": po_id,
        "status": "received",
        "facility_id": po["facility_id"],
        "facility_name": po["facility_name"],
        "medicine_id": po["medicine_id"],
        "medicine_name": po["medicine_name"],
        "unit": po["unit"],
        "quantity_received": qty,
        "previous_stock": prev_stock,
        "new_stock": new_stock,
        "batch_id": batch_id,
        "batch_number": batch_number,
        "resolved_alerts": resolved_alerts,
    }
