"""Inventory, Medicine Catalog, Batches, Movements, and Data Quality API endpoints."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.auth.rbac import AuthenticatedUser, require_permission
from app.db.connection import get_db
from app.models.schemas import DataQualityResolveRequest, StockAdjustmentRequest
from app.services.audit import record_audit_event
from app.services.data_quality import (
    get_data_quality_summary,
    resolve_data_quality_issue,
    run_data_quality_scan,
)
from app.services.risk_engine import evaluate_network_risk


router = APIRouter(prefix="/api/inventory", tags=["Inventory"])


@router.get("/medicines")
def list_medicines(
    category: str | None = None,
    search: str | None = None,
    user: AuthenticatedUser = Depends(require_permission("inventory:read")),
) -> list[dict[str, Any]]:
    """Return essential medicine catalog with total network stock."""
    db = get_db()
    clauses: list[str] = []
    params: list[Any] = []
    if category:
        clauses.append("m.category = ?")
        params.append(category)
    if search:
        clauses.append("(LOWER(m.generic_name) LIKE ? OR LOWER(m.code) LIKE ?)")
        q = f"%{search.strip().lower()}%"
        params.extend([q, q])
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    with db.read_only() as conn:
        rows = conn.execute(
            f"""
            SELECT m.*, s.name AS supplier_name, s.avg_lead_time_days,
                   COALESCE(SUM(CASE WHEN b.is_quarantined = 0 THEN b.quantity_available ELSE 0 END), 0) AS total_network_stock,
                   COUNT(DISTINCT b.facility_id) AS facilities_stocking
            FROM medicines m
            JOIN suppliers s ON m.primary_supplier_id = s.id
            LEFT JOIN medicine_batches b ON b.medicine_id = m.id
            {where_sql}
            GROUP BY m.id
            ORDER BY m.essentiality, m.generic_name
            """,
            params,
        ).fetchall()
    return [dict(r) for r in rows]


@router.get("/facilities")
def list_facilities(
    region: str | None = None,
    user: AuthenticatedUser = Depends(require_permission("inventory:read")),
) -> list[dict[str, Any]]:
    """Return healthcare facilities in network with aggregate stock totals."""
    db = get_db()
    clauses: list[str] = []
    params: list[Any] = []
    if region:
        clauses.append("f.region = ?")
        params.append(region)
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    with db.read_only() as conn:
        rows = conn.execute(
            f"""
            SELECT f.*,
                   COALESCE(SUM(CASE WHEN b.is_quarantined = 0 THEN b.quantity_available ELSE 0 END), 0) AS total_units,
                   COUNT(DISTINCT b.medicine_id) AS medicines_stocked
            FROM facilities f
            LEFT JOIN medicine_batches b ON b.facility_id = f.id
            {where_sql}
            GROUP BY f.id
            ORDER BY f.region, f.facility_type, f.name
            """,
            params,
        ).fetchall()
    return [dict(r) for r in rows]


def _batch_filters(
    facility_id: str | None, medicine_id: str | None
) -> tuple[list[str], list[Any]]:
    """Build common predicates for batch-backed inventory queries."""
    clauses: list[str] = []
    params: list[Any] = []

    if facility_id:
        clauses.append("b.facility_id = ?")
        params.append(facility_id)
    if medicine_id:
        clauses.append("b.medicine_id = ?")
        params.append(medicine_id)
    return clauses, params


def _describe_expiry(expiry_date: str | None, today: date) -> tuple[int | None, str]:
    if not expiry_date:
        return None, "Missing expiry date"
    try:
        days = (date.fromisoformat(expiry_date) - today).days
    except ValueError:
        return None, "Invalid expiry date"
    if days < 0:
        return days, "Expired"
    if days <= 30:
        return days, f"Expires in {days} days"
    return days, "No near expiry"


def _enrich_balance(
    row: Any,
    risk: dict[str, Any] | None,
    in_transit_out: dict[tuple[str, str], int],
    in_transit_in: dict[tuple[str, str], int],
    today: date,
) -> dict[str, Any]:
    """Attach risk, transfer, and expiry fields to one inventory balance."""
    item = dict(row)
    pair_key = (item["facility_id"], item["medicine_id"])
    item["in_transit_outbound"] = in_transit_out.get(pair_key, 0)
    item["in_transit_inbound"] = in_transit_in.get(pair_key, 0)
    item["avg_daily_demand"] = risk["avg_daily_demand"] if risk else 0.0
    item["days_remaining"] = risk["days_remaining"] if risk else 999.0
    item["stock_status"] = risk["supply_status"] if risk else "Healthy"
    item["safety_stock"] = risk["safety_stock"] if risk else 0
    item["shelf_stock"] = risk["shelf_stock"] if risk else int(item["usable_stock"] or 0)
    item["usable_before_expiry_stock"] = risk["usable_before_expiry_stock"] if risk else int(item["usable_stock"] or 0)
    item["expiring_excess_stock"] = risk["expiring_excess_stock"] if risk else 0
    item["expired_quarantined_stock"] = risk["expired_quarantined_stock"] if risk else max(
        0, int(item["gross_stock"] or 0) - int(item["usable_stock"] or 0)
    )
    days_to_expiry, expiry_concern = _describe_expiry(item["earliest_expiry"], today)
    item["days_to_earliest_expiry"] = days_to_expiry
    item["expiry_concern"] = expiry_concern
    return item


@router.get("/balances")
def list_inventory_balances(
    facility_id: str | None = None,
    medicine_id: str | None = None,
    search: str | None = None,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: AuthenticatedUser = Depends(require_permission("inventory:read")),
) -> dict[str, Any]:
    """Return aggregated facility-medicine inventory balances with batch and expiry metadata."""
    db = get_db()
    today_iso = date.today().isoformat()
    clauses, params = _batch_filters(facility_id, medicine_id)
    if search:
        clauses.append("(LOWER(m.generic_name) LIKE ? OR LOWER(f.name) LIKE ? OR LOWER(f.city) LIKE ?)")
        q = f"%{search.strip().lower()}%"
        params.extend([q, q, q])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with db.read_only() as conn:
        total = conn.execute(
            f"""
            SELECT COUNT(*) FROM (
                SELECT b.facility_id, b.medicine_id
                FROM medicine_batches b
                JOIN facilities f ON b.facility_id = f.id
                JOIN medicines m ON b.medicine_id = m.id
                {where_sql}
                GROUP BY b.facility_id, b.medicine_id
            )
            """,
            params,
        ).fetchone()[0]

        rows = conn.execute(
            f"""
            SELECT
                b.facility_id,
                f.name AS facility_name,
                f.facility_type,
                f.city,
                f.state,
                f.region,
                b.medicine_id,
                m.code AS medicine_code,
                m.generic_name,
                m.category,
                m.unit,
                m.essentiality,
                m.unit_cost_inr,
                s.name AS supplier_name,
                SUM(CASE WHEN b.is_quarantined = 0 AND (b.expiry_date IS NULL OR b.expiry_date >= ?) THEN b.quantity_available ELSE 0 END) AS usable_stock,
                SUM(b.quantity_available) AS gross_stock,
                COUNT(b.id) AS batch_count,
                MIN(CASE WHEN b.quantity_available > 0 AND b.expiry_date IS NOT NULL THEN b.expiry_date END) AS earliest_expiry
            FROM medicine_batches b
            JOIN facilities f ON b.facility_id = f.id
            JOIN medicines m ON b.medicine_id = m.id
            JOIN suppliers s ON m.primary_supplier_id = s.id
            {where_sql}
            GROUP BY b.facility_id, b.medicine_id
            ORDER BY usable_stock ASC, m.generic_name ASC
            LIMIT ? OFFSET ?
            """,
            [today_iso, *params, limit, offset],
        ).fetchall()

        transit_rows = conn.execute(
            """
            SELECT donor_facility_id, recipient_facility_id, medicine_id, proposed_quantity
            FROM redistribution_proposals
            WHERE status = 'in_transit'
            """
        ).fetchall()

    in_transit_out: dict[tuple[str, str], int] = {}
    in_transit_in: dict[tuple[str, str], int] = {}
    for tr in transit_rows:
        out_k = (tr["donor_facility_id"], tr["medicine_id"])
        in_k = (tr["recipient_facility_id"], tr["medicine_id"])
        qty = int(tr["proposed_quantity"] or 0)
        in_transit_out[out_k] = in_transit_out.get(out_k, 0) + qty
        in_transit_in[in_k] = in_transit_in.get(in_k, 0) + qty

    risks = evaluate_network_risk(horizon_days=7, facility_id=facility_id, medicine_id=medicine_id)
    risk_map = {(r["facility_id"], r["medicine_id"]): r for r in risks}
    today = date.today()

    items = [
        _enrich_balance(row, risk_map.get((row["facility_id"], row["medicine_id"])),
                        in_transit_out, in_transit_in, today)
        for row in rows
    ]
    return {"total": total, "items": items}


@router.get("/batches")
def list_batches(
    facility_id: str | None = None,
    medicine_id: str | None = None,
    expiring_within_days: int | None = Query(default=None, ge=1, le=365),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: AuthenticatedUser = Depends(require_permission("inventory:read")),
) -> dict[str, Any]:
    """List individual batches sorted FEFO (earliest expiry first)."""
    db = get_db()
    today = date.today()
    clauses, params = _batch_filters(facility_id, medicine_id)
    if expiring_within_days is not None:
        cutoff = date.fromordinal(today.toordinal() + expiring_within_days).isoformat()
        clauses.append("b.expiry_date IS NOT NULL AND b.expiry_date <= ? AND b.quantity_available > 0")
        params.append(cutoff)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with db.read_only() as conn:
        total = conn.execute(f"SELECT COUNT(*) FROM medicine_batches b {where_sql}", params).fetchone()[0]
        rows = conn.execute(
            f"""
            SELECT b.*, f.name AS facility_name, f.city, m.generic_name, m.code AS medicine_code, m.unit_cost_inr
            FROM medicine_batches b
            JOIN facilities f ON b.facility_id = f.id
            JOIN medicines m ON b.medicine_id = m.id
            {where_sql}
            ORDER BY CASE WHEN b.expiry_date IS NULL THEN 1 ELSE 0 END, b.expiry_date ASC
            LIMIT ? OFFSET ?
            """,
            [*params, limit, offset],
        ).fetchall()

    items = []
    for r in rows:
        item = dict(r)
        item["days_to_expiry"], _ = _describe_expiry(item["expiry_date"], today)
        items.append(item)
    return {"total": total, "items": items}


@router.post("/adjust")
def adjust_inventory(
    payload: StockAdjustmentRequest,
    user: AuthenticatedUser = Depends(require_permission("inventory:write")),
) -> dict[str, Any]:
    """Adjust inventory safely inside a transaction with negative-stock prevention and audit log."""
    # Pharmacists with a facility_id may only adjust their assigned facility unless network-wide
    if user.role == "pharmacist" and user.facility_id and payload.facility_id != user.facility_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Pharmacists may only modify stock at their assigned facility.",
        )

    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    today_iso = date.today().isoformat()

    with db.session(immediate=True) as conn:
        med = conn.execute(
            """
            SELECT m.id, m.unit, m.generic_name, s.name AS supplier_name
            FROM medicines m
            JOIN suppliers s ON m.primary_supplier_id = s.id
            WHERE m.id = ?
            """,
            (payload.medicine_id,),
        ).fetchone()
        fac = conn.execute("SELECT id, name FROM facilities WHERE id = ?", (payload.facility_id,)).fetchone()
        if not med or not fac:
            raise HTTPException(status_code=404, detail="Facility or medicine not found.")
        supplier_name = str(med["supplier_name"]).replace(" (Synthetic)", "")
        clean_reason = payload.reason.strip()
        if payload.movement_type == "receipt" and clean_reason in ("", "Verified physical stock count"):
            clean_reason = f"Vendor Receipt – {supplier_name}"

        if payload.batch_id:
            batch = conn.execute(
                "SELECT * FROM medicine_batches WHERE id = ? AND facility_id = ? AND medicine_id = ?",
                (payload.batch_id, payload.facility_id, payload.medicine_id),
            ).fetchone()
        else:
            # Pick FEFO batch for outbound or latest batch for inbound
            order = "ASC" if payload.delta < 0 else "DESC"
            batch = conn.execute(
                f"""
                SELECT * FROM medicine_batches
                WHERE facility_id = ? AND medicine_id = ? AND is_quarantined = 0
                ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date {order}
                LIMIT 1
                """,
                (payload.facility_id, payload.medicine_id),
            ).fetchone()

        if batch is None:
            if payload.delta < 0:
                raise HTTPException(status_code=400, detail="No active batch available to deduct stock from.")
            new_batch_id = f"BAT-{uuid.uuid4().hex[:8].upper()}"
            expiry_default = date.fromordinal(date.today().toordinal() + 180).isoformat()
            conn.execute(
                """
                INSERT INTO medicine_batches (
                    id, batch_number, facility_id, medicine_id, quantity_available, unit,
                    manufacture_date, expiry_date, received_date, source_type, is_quarantined
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'adjustment', 0)
                """,
                (new_batch_id, f"ADJ-{new_batch_id[-4:]}", payload.facility_id, payload.medicine_id, payload.delta, med["unit"], today_iso, expiry_default, today_iso),
            )
            prev_qty = 0
            new_qty = payload.delta
            batch_id_used = new_batch_id
        else:
            prev_qty = int(batch["quantity_available"])
            new_qty = prev_qty + payload.delta
            if new_qty < 0:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Negative stock prevented: batch {batch['batch_number']} has {prev_qty} units, cannot apply delta {payload.delta}.",
                )
            conn.execute(
                "UPDATE medicine_batches SET quantity_available = ? WHERE id = ?",
                (new_qty, batch["id"]),
            )
            batch_id_used = batch["id"]

        mov_id = f"MOV-{uuid.uuid4().hex[:10].upper()}"
        conn.execute(
            """
            INSERT INTO stock_movements (
                id, facility_id, medicine_id, batch_id, movement_type,
                quantity_delta, previous_qty, new_qty, reason, performed_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                mov_id,
                payload.facility_id,
                payload.medicine_id,
                batch_id_used,
                payload.movement_type,
                payload.delta,
                prev_qty,
                new_qty,
                clean_reason,
                user.username,
                now_iso,
            ),
        )

        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action=f"INVENTORY_{payload.movement_type.upper()}",
            entity_type="medicine_batch",
            entity_id=batch_id_used,
            facility_id=payload.facility_id,
            medicine_id=payload.medicine_id,
            quantity=payload.delta,
            previous_state=str(prev_qty),
            new_state=str(new_qty),
            reason=clean_reason,
        )

    from app.services.alerts import reevaluate_facility_medicine_alerts
    reevaluate_facility_medicine_alerts(payload.facility_id, payload.medicine_id, user=user)

    return {
        "status": "ok",
        "movement_id": mov_id,
        "batch_id": batch_id_used,
        "previous_qty": prev_qty,
        "new_qty": new_qty,
    }


@router.get("/movements")
def list_movements(
    facility_id: str | None = None,
    medicine_id: str | None = None,
    limit: int = Query(default=60, ge=1, le=300),
    user: AuthenticatedUser = Depends(require_permission("inventory:read")),
) -> list[dict[str, Any]]:
    """Return recent stock movements."""
    db = get_db()
    clauses: list[str] = []
    params: list[Any] = []
    if facility_id:
        clauses.append("sm.facility_id = ?")
        params.append(facility_id)
    if medicine_id:
        clauses.append("sm.medicine_id = ?")
        params.append(medicine_id)
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    with db.read_only() as conn:
        rows = conn.execute(
            f"""
            SELECT
                sm.*,
                f.name AS facility_name,
                m.generic_name AS medicine_name,
                m.unit AS unit,
                mb.batch_number AS batch_number
            FROM stock_movements sm
            JOIN facilities f ON sm.facility_id = f.id
            JOIN medicines m ON sm.medicine_id = m.id
            LEFT JOIN medicine_batches mb ON sm.batch_id = mb.id
            {where_sql}
            ORDER BY sm.created_at DESC, sm.id DESC
            LIMIT ?
            """,
            [*params, limit],
        ).fetchall()
    return [dict(r) for r in rows]


@router.get("/consumption")
def get_consumption_series(
    facility_id: str,
    medicine_id: str,
    days: int = Query(default=30, ge=1, le=90),
    user: AuthenticatedUser = Depends(require_permission("inventory:read")),
) -> list[dict[str, Any]]:
    """Return historical daily consumption for a facility-medicine pair."""
    db = get_db()
    with db.read_only() as conn:
        rows = conn.execute(
            """
            SELECT record_date, quantity_consumed, is_missing_imputed, notes
            FROM consumption_history
            WHERE facility_id = ? AND medicine_id = ?
            ORDER BY record_date DESC
            LIMIT ?
            """,
            (facility_id, medicine_id, days),
        ).fetchall()
    return [dict(r) for r in reversed(rows)]


@router.get("/data-quality")
def get_data_quality(
    rescan: bool = False,
    user: AuthenticatedUser = Depends(require_permission("inventory:read")),
) -> dict[str, Any]:
    """Return Data Quality Score and open/resolved anomalies."""
    if rescan:
        return run_data_quality_scan()
    summary = get_data_quality_summary()
    if not summary["issues"]:
        return run_data_quality_scan()
    return summary


@router.post("/data-quality/{issue_id}/resolve")
def resolve_dq_issue_endpoint(
    issue_id: str,
    payload: DataQualityResolveRequest,
    user: AuthenticatedUser = Depends(require_permission("data_quality:resolve")),
) -> dict[str, Any]:
    """Resolve a flagged data quality issue with an explicit audited fix."""
    try:
        return resolve_data_quality_issue(
            issue_id=issue_id,
            resolution_action=payload.resolution_action,
            new_value=payload.new_value,
            note=payload.note,
            user=user,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
