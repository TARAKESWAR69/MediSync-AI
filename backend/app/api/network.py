"""Healthcare Network Map & Equity-Aware Digital Twin endpoints."""

from __future__ import annotations

from collections import defaultdict
from typing import Any

from fastapi import APIRouter, Depends, Query

from app.auth.rbac import AuthenticatedUser, require_permission
from app.db.connection import get_db
from app.services.redistribution import list_proposals
from app.services.risk_engine import evaluate_network_risk


router = APIRouter(prefix="/api/network", tags=["Healthcare Network Map"])


@router.get("/topology")
def get_network_topology(
    horizon_days: int = Query(default=7, ge=1, le=14),
    user: AuthenticatedUser = Depends(require_permission("overview:read")),
) -> dict[str, Any]:
    """Return synthetic facility coordinates, stock health status, equity scores, and transfer links."""
    db = get_db()
    with db.read_only() as conn:
        facilities = [dict(r) for r in conn.execute("SELECT * FROM facilities ORDER BY region, name").fetchall()]

    risks = evaluate_network_risk(horizon_days=horizon_days)
    proposals = list_proposals(limit=40)

    fac_metrics: dict[str, dict[str, Any]] = defaultdict(
        lambda: {
            "critical": 0,
            "high": 0,
            "moderate": 0,
            "low": 0,
            "total_usable_stock": 0,
            "surplus_medicines": 0,
            "top_risks": [],
        }
    )
    for r in risks:
        m = fac_metrics[r["facility_id"]]
        m[r["severity"]] += 1
        m["total_usable_stock"] += r["current_stock"]
        if (r["current_stock"] - r["predicted_consumption"] - r["safety_stock"]) >= 25:
            m["surplus_medicines"] += 1
        if r["severity"] in ("critical", "high") and len(m["top_risks"]) < 4:
            m["top_risks"].append({
                "medicine_id": r["medicine_id"],
                "medicine_name": r["medicine_name"],
                "days_remaining": r["days_remaining"],
                "severity": r["severity"],
                "current_stock": r["current_stock"],
                "unit": r["unit"],
            })

    nodes = []
    for f in facilities:
        fm = fac_metrics[f["id"]]
        if fm["critical"] > 0:
            health_status = "critical"
        elif fm["high"] > 0:
            health_status = "high"
        elif fm["surplus_medicines"] >= 4:
            health_status = "surplus"
        else:
            health_status = "healthy"
        nodes.append({
            **f,
            "has_cold_chain": bool(f["has_cold_chain"]),
            "is_synthetic": bool(f["is_synthetic"]),
            "health_status": health_status,
            **fm,
        })

    fac_coords = {f["id"]: (f["latitude"], f["longitude"]) for f in facilities}
    links = []
    for p in proposals:
        if p["status"] in ("pending", "approved", "auto_approved", "in_transit", "completed"):
            d_c = fac_coords.get(p["donor_facility_id"])
            r_c = fac_coords.get(p["recipient_facility_id"])
            if d_c and r_c:
                links.append({
                    "proposal_id": p["id"],
                    "medicine_name": p["medicine_name"],
                    "quantity": p["proposed_quantity"],
                    "unit": p["unit"],
                    "status": p["status"],
                    "donor_id": p["donor_facility_id"],
                    "donor_name": p["donor_facility_name"],
                    "donor_coords": d_c,
                    "recipient_id": p["recipient_facility_id"],
                    "recipient_name": p["recipient_facility_name"],
                    "recipient_coords": r_c,
                    "distance_km": p["distance_km"],
                    "estimated_transport_hours": p["estimated_transport_hours"],
                })

    return {
        "nodes": nodes,
        "links": links,
        "synthetic_coordinate_notice": "Facility coordinates are synthetic Indian network locations for decision-support visualization only.",
    }
