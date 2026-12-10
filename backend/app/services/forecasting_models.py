"""Pure statistical and Ridge-autoregression forecasting helpers."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from typing import Any

import numpy as np


_DATE_CACHE: dict[str, date] = {}


def _parse_iso_date(raw: str) -> date:
    """Parse and cache an ISO-8601 date string."""
    cached = _DATE_CACHE.get(raw)
    if cached is not None:
        return cached
    parsed = date.fromisoformat(raw)
    if len(_DATE_CACHE) > 2048:
        _DATE_CACHE.clear()
    _DATE_CACHE[raw] = parsed
    return parsed


def _calc_metrics(actual: np.ndarray, pred: np.ndarray) -> dict[str, float]:
    """Compute MAE, RMSE, and WAPE error metrics for walk-forward evaluation."""
    err = actual - pred
    mae = float(np.mean(np.abs(err)))
    rmse = float(np.sqrt(np.mean(err ** 2)))
    denom = float(max(1.0, np.sum(np.abs(actual))))
    wape = float(np.sum(np.abs(err)) / denom)
    return {
        "mae": round(mae, 3),
        "rmse": round(rmse, 3),
        "wape": round(wape, 3),
    }


def _ses_series(values: np.ndarray, alpha: float = 0.35) -> float:
    """Compute single exponential smoothing level over a 1D demand series."""
    level = float(values[0])
    for val in values[1:]:
        level = alpha * float(val) + (1.0 - alpha) * level
    return max(0.0, level)


def _wma_next(values: np.ndarray, window: int = 7) -> float:
    """Compute linearly weighted moving average over the trailing window."""
    sub = values[-window:]
    weights = np.arange(1, len(sub) + 1, dtype=float)
    return max(0.0, float(np.sum(sub * weights) / np.sum(weights)))


def _seasonal_daily_forecast(
    train_vals: np.ndarray,
    train_dates: list[date],
    target_dates: list[date],
) -> np.ndarray:
    """Project daily demand using bounded day-of-week seasonal multipliers."""
    recent_slice = train_vals[-14:]
    recent_mean = float(recent_slice.mean()) if len(recent_slice) else 0.0
    overall_mean = max(0.1, float(train_vals.mean()) if len(train_vals) else 0.0)
    wd_sums: dict[int, list[float]] = defaultdict(list)
    for dt, val in zip(train_dates, train_vals):
        wd_sums[dt.weekday()].append(float(val))
    factors: dict[int, float] = {}
    for wd in range(7):
        vals_wd = wd_sums[wd]
        if vals_wd:
            raw_f = (sum(vals_wd) / len(vals_wd)) / overall_mean
            factors[wd] = min(1.45, max(0.65, raw_f))
        else:
            factors[wd] = 1.0
    return np.array([max(0.0, recent_mean * factors[d.weekday()]) for d in target_dates], dtype=float)


def _ridge_forecast(
    train_vals: np.ndarray,
    train_dates: list[date],
    horizon: int,
    start_date: date,
) -> np.ndarray | None:
    """Fit closed-form Ridge autoregression over lag-1, lag-7, rolling-7, and Sunday features."""
    if len(train_vals) < 24:
        return None
    n = len(train_vals)
    rows_x: list[list[float]] = []
    rows_y: list[float] = []
    for idx in range(7, n):
        lag1 = float(train_vals[idx - 1])
        lag7 = float(train_vals[idx - 7])
        roll7 = float(np.mean(train_vals[idx - 7 : idx]))
        is_sun = 1.0 if train_dates[idx].weekday() == 6 else 0.0
        rows_x.append([1.0, lag1, lag7, roll7, is_sun])
        rows_y.append(float(train_vals[idx]))
    if len(rows_x) < 14:
        return None
    x_arr = np.asarray(rows_x, dtype=float)
    y_arr = np.asarray(rows_y, dtype=float)
    reg = np.diag([0.0, 2.0, 2.0, 2.0, 2.0])
    try:
        weights = np.linalg.solve(x_arr.T @ x_arr + reg, x_arr.T @ y_arr)
    except np.linalg.LinAlgError:
        return None

    hist = [float(x) for x in train_vals]
    preds: list[float] = []
    intercept, w0, w1, w2, w3 = (
        float(weights[0]),
        float(weights[1]),
        float(weights[2]),
        float(weights[3]),
        float(weights[4]),
    )
    for step in range(horizon):
        target_d = start_date + timedelta(days=step)
        lag1 = hist[-1]
        lag7 = hist[-7] if len(hist) >= 7 else lag1
        recent7 = hist[-7:]
        roll7 = sum(recent7) / len(recent7)
        is_sun = 1.0 if target_d.weekday() == 6 else 0.0
        pred = max(0.0, intercept + w0 * lag1 + w1 * lag7 + w2 * roll7 + w3 * is_sun)
        preds.append(pred)
        hist.append(pred)
    return np.array(preds, dtype=float)


def _detect_and_correct_censored_zeros(
    arr: np.ndarray,
    current_stock: int | None = None,
) -> tuple[np.ndarray, int, float]:
    """Identify stockout-censored zero-dispensing runs and impute true underlying demand.

    When a facility shelf runs empty, recorded consumption drops to zero even though patient
    need continues. Genuine intermittent medicines (mostly zeros throughout history) are left
    untouched; steady-demand medicines with recent or multi-day stockout zeros are restored.
    """
    n = len(arr)
    if n < 12:
        return arr, 0, float(np.mean(arr[-7:])) if n > 0 else 0.0

    naive_recent = float(np.mean(arr[-7:]))
    non_zero_vals = arr[arr > 0.0]
    if len(non_zero_vals) < 10:
        return arr, 0, naive_recent

    active_share = len(non_zero_vals) / n
    active_median = float(np.median(non_zero_vals[-21:]))
    if active_share < 0.45 or active_median < 2.0:
        return arr, 0, naive_recent

    censored_indices: set[int] = set()
    trailing_zeros = 0
    for idx in range(n - 1, -1, -1):
        if arr[idx] <= 0.0:
            trailing_zeros += 1
        else:
            break
    if trailing_zeros >= 2 or (trailing_zeros == 1 and current_stock == 0):
        for idx in range(n - trailing_zeros, n):
            censored_indices.add(idx)

    if active_share >= 0.70:
        run_start: int | None = None
        for idx in range(n):
            if arr[idx] <= 0.0:
                if run_start is None:
                    run_start = idx
            else:
                if run_start is not None and (idx - run_start) >= 2:
                    for j in range(run_start, idx):
                        censored_indices.add(j)
                run_start = None

    if not censored_indices:
        return arr, 0, naive_recent

    corrected = arr.copy()
    uncensored_recent = [
        float(arr[i])
        for i in range(max(0, n - 21), n)
        if i not in censored_indices and arr[i] > 0.0
    ]
    impute_level = float(np.mean(uncensored_recent)) if uncensored_recent else active_median
    for idx in censored_indices:
        corrected[idx] = round(impute_level, 2)

    return corrected, len(censored_indices), naive_recent


def _build_fallback_result(
    *,
    model_used: str,
    avg_daily: float,
    daily_std: float,
    horizon_dates: list[date],
    mae: float = 0.0,
    rmse: float = 0.0,
    confidence_score: int,
    confidence_level: str,
    confidence_reasons: list[str],
) -> dict[str, Any]:
    """Assemble standardized fallback forecast dictionary for sparse/no-history series."""
    daily_fc = [round(avg_daily, 2) for _ in range(len(horizon_dates))]
    return {
        "model_used": model_used,
        "avg_daily_demand": round(avg_daily, 2),
        "naive_avg_daily_demand": round(avg_daily, 2),
        "hidden_demand_uplift": 0.0,
        "censored_days_detected": 0,
        "censored_demand_corrected": False,
        "daily_std": round(daily_std, 2),
        "horizon_demand": round(sum(daily_fc), 2),
        "daily_forecast": daily_fc,
        "forecast_dates": [d.isoformat() for d in horizon_dates],
        "metrics": {"mae": round(mae, 3), "rmse": round(rmse, 3), "wape": 0.0},
        "baselines": [],
        "confidence_score": confidence_score,
        "confidence_level": confidence_level,
        "confidence_reasons": confidence_reasons,
        "spike_detected": False,
    }
