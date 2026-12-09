"""Procurement Intelligence & Expiry Rescue API endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.auth.rbac import AuthenticatedUser, require_permission
from app.models.schemas import PurchaseOrderCreateRequest
from app.services.expiry_rescue import analyze_expiry_rescue
from app.services.procurement import (
    create_simulated_po,
    get_procurement_recommendations,
    receive_purchase_order,
)


router = APIRouter(prefix="/api/procurement", tags=["Procurement & Expiry Rescue"])


@router.get("/recommendations")
def list_procurement_recommendations(
    facility_id: str | None = None,
    medicine_id: str | None = None,
    user: AuthenticatedUser = Depends(require_permission("procurement:read")),
) -> dict[str, Any]:
    """Return PO-aware reorder calculations and supplier details."""
    return get_procurement_recommendations(facility_id=facility_id, medicine_id=medicine_id)


@router.post("/orders")
def create_purchase_order(
    payload: PurchaseOrderCreateRequest,
    user: AuthenticatedUser = Depends(require_permission("procurement:create")),
) -> dict[str, Any]:
    """Create a simulated purchase order inside the application database."""
    try:
        return create_simulated_po(
            facility_id=payload.facility_id,
            medicine_id=payload.medicine_id,
            quantity_ordered=payload.quantity_ordered,
            notes=payload.notes,
            user=user,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.post("/orders/{po_id}/receive")
def receive_vendor_purchase_order(
    po_id: str,
    user: AuthenticatedUser = Depends(require_permission("procurement:create")),
) -> dict[str, Any]:
    """Receive an open purchase order into facility inventory and re-evaluate alerts."""
    try:
        return receive_purchase_order(po_id=po_id, user=user)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.get("/expiry-rescue")
def get_expiry_rescue(
    within_days: int = Query(default=60, ge=7, le=180),
    user: AuthenticatedUser = Depends(require_permission("procurement:read")),
) -> dict[str, Any]:
    """Return near-expiry batches and rescue feasibility analysis."""
    return analyze_expiry_rescue(within_days=within_days)
