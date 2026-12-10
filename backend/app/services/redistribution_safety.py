"""Safety-stock, logistics, and shortage-shift verification helpers for redistribution."""

from __future__ import annotations

import math
from typing import Any

from app.services.inventory_rules import evaluate_transfer_safety, get_stock_status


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
        reasons: list[str] = []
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
