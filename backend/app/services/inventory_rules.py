"""Single source of truth for reserve thresholds, stock tiers, and transfer safety evaluation."""

from __future__ import annotations

import math
from typing import Literal, TypedDict

StockStatusTier = Literal["CRITICAL", "LOW", "MODERATE", "HIGH"]


class TransferSafetyEvaluation(TypedDict):
    is_safe: bool
    post_transfer_stock: int
    min_reserve: int
    before_status: StockStatusTier
    after_status: StockStatusTier


def calculate_min_reserve(daily_usage_rate: float, safety_buffer_days: float) -> int:
    """Calculate minimum reserve as ceil(daily_usage_rate * safety_buffer_days)."""
    usage = max(0.0, float(daily_usage_rate or 0.0))
    buffer_days = max(0.0, float(safety_buffer_days or 0.0))
    return math.ceil(usage * buffer_days)


def get_stock_status(current_stock: float, min_reserve: float) -> StockStatusTier:
    """Strictly classify stock tier relative to minimum reserve."""
    stock = float(current_stock or 0.0)
    reserve = max(0.0, float(min_reserve or 0.0))

    if reserve <= 0:
        return "CRITICAL" if stock <= 0 else "HIGH"
    if stock <= reserve * 0.75:
        return "CRITICAL"
    if stock <= reserve:
        return "LOW"
    if stock <= reserve * 2.0:
        return "MODERATE"
    return "HIGH"


def evaluate_transfer_safety(
    sender_stock: int,
    transfer_qty: int,
    sender_min_reserve: int,
) -> TransferSafetyEvaluation:
    """Evaluate sender reserve compliance and monotonic before/after stock statuses."""
    safe_sender = max(0, int(sender_stock))
    safe_qty = max(0, int(transfer_qty))
    min_reserve = max(0, int(sender_min_reserve))
    post_transfer = max(0, safe_sender - safe_qty)

    return {
        "is_safe": post_transfer >= min_reserve,
        "post_transfer_stock": post_transfer,
        "min_reserve": min_reserve,
        "before_status": get_stock_status(safe_sender, min_reserve),
        "after_status": get_stock_status(post_transfer, min_reserve),
    }
