"""Forecasting Engine & Predictive Crisis Radar API endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth.rbac import AuthenticatedUser, require_permission
from app.services.action_comparison import compare_actions_for_shortage
from app.services.forecasting import run_network_forecasts
from app.services.risk_engine import evaluate_network_risk


router = APIRouter(prefix="/api/intelligence", tags=["Forecasting & Crisis Radar"])


@router.get("/crisis-radar")
def get_crisis_radar(
    horizon_days: int = Query(default=7, ge=1, le=14),
    severity: str | None = None,
    facility_id: str | None = None,
    medicine_id: str | None = None,
    limit: int = Query(default=80, ge=1, le=500),
    user: AuthenticatedUser = Depends(require_permission("intelligence:read")),
) -> dict[str, Any]:
    """Return Predictive Crisis Radar risk evaluations, explainable cards, and confidence metrics."""
    rows = evaluate_network_risk(
        horizon_days=horizon_days,
        facility_id=facility_id,
        medicine_id=medicine_id,
    )
    if severity:
        rows = [r for r in rows if r["severity"] == severity]

    counts = {"critical": 0, "high": 0, "moderate": 0, "low": 0}
    conf_counts = {"High": 0, "Medium": 0, "Low": 0}
    for r in rows:
        counts[r["severity"]] += 1
        conf_counts[r["confidence_level"]] += 1

    return {
        "horizon_days": horizon_days,
        "total": len(rows),
        "severity_counts": counts,
        "confidence_counts": conf_counts,
        "items": rows[:limit],
        "methodology_note": (
            "Forecasting selects the lowest holdout MAE/RMSE/WAPE CPU model across Moving Average, "
            "Weighted MA, Exponential Smoothing, Seasonal Adjustment, and Ridge Autoregression. "
            "Stockout risk is evaluated separately from prediction confidence."
        ),
    }


@router.get("/forecasts")
def get_forecasts(
    horizon_days: int = Query(default=7, ge=1, le=30),
    facility_id: str | None = None,
    medicine_id: str | None = None,
    limit: int = Query(default=60, ge=1, le=400),
    user: AuthenticatedUser = Depends(require_permission("intelligence:read")),
) -> dict[str, Any]:
    """Return raw demand forecasts and baseline comparison metrics."""
    items = run_network_forecasts(
        horizon_days=horizon_days,
        facility_id=facility_id,
        medicine_id=medicine_id,
    )
    return {
        "horizon_days": horizon_days,
        "total": len(items),
        "items": items[:limit],
    }


@router.get("/action-options")
def get_shortage_action_options(
    facility_id: str,
    medicine_id: str,
    horizon_days: int = Query(default=7, ge=1, le=14),
    user: AuthenticatedUser = Depends(require_permission("intelligence:read")),
) -> dict[str, Any]:
    """Compare transfer, urgent purchase, pharmacist-approved substitute, and wait for a shortage."""
    try:
        return compare_actions_for_shortage(
            facility_id=facility_id,
            medicine_id=medicine_id,
            horizon_days=horizon_days,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
