"""Lightweight CPU-compatible medicine demand forecasting engine.

Supports Moving Average, Weighted Moving Average, Exponential Smoothing,
Day-of-Week Seasonal Adjustment, and Ridge Autoregression (scikit-learn) with
walk-forward MAE/RMSE/WAPE validation and explicit sparse/zero/spike fallbacks.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from typing import Any

import numpy as np

from app.db.connection import get_db
from app.services.data_quality import get_affected_dq_map


_DATE_CACHE: dict[str, date] = {}
_SERIES_CACHE: dict[tuple[str, tuple[int, int, float]], dict[tuple[str, str], list[tuple[date, float]]]] = {}
_BASE_FIT_CACHE: dict[tuple[str, tuple[int, int, float], str], list[dict[str, Any]]] = {}


def _parse_iso_date(raw: str) -> date:
    cached = _DATE_CACHE.get(raw)
    if cached is not None:
        return cached
    d = date.fromisoformat(raw)
    if len(_DATE_CACHE) > 2048:
        _DATE_CACHE.clear()
    _DATE_CACHE[raw] = d
    return d


def _calc_metrics(actual: np.ndarray, pred: np.ndarray) -> dict[str, float]:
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
    level = float(values[0])
    for v in values[1:]:
        level = alpha * float(v) + (1.0 - alpha) * level
    return max(0.0, level)


def _wma_next(values: np.ndarray, window: int = 7) -> float:
    sub = values[-window:]
    weights = np.arange(1, len(sub) + 1, dtype=float)
    return max(0.0, float(np.sum(sub * weights) / np.sum(weights)))


def _seasonal_daily_forecast(
    train_vals: np.ndarray,
    train_dates: list[date],
    target_dates: list[date],
) -> np.ndarray:
    recent_slice = train_vals[-14:]
    recent_mean = float(recent_slice.mean()) if len(recent_slice) else 0.0
    overall_mean = max(0.1, float(train_vals.mean()) if len(train_vals) else 0.0)
    wd_sums: dict[int, list[float]] = defaultdict(list)
    for d, v in zip(train_dates, train_vals):
        wd_sums[d.weekday()].append(float(v))
    factors = {}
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
    if len(train_vals) < 24:
        return None
    n = len(train_vals)
    rows_x = []
    rows_y = []
    for idx in range(7, n):
        lag1 = float(train_vals[idx - 1])
        lag7 = float(train_vals[idx - 7])
        roll7 = float(np.mean(train_vals[idx - 7 : idx]))
        is_sun = 1.0 if train_dates[idx].weekday() == 6 else 0.0
        rows_x.append([1.0, lag1, lag7, roll7, is_sun])
        rows_y.append(float(train_vals[idx]))
    if len(rows_x) < 14:
        return None
    X_arr = np.asarray(rows_x, dtype=float)
    y_arr = np.asarray(rows_y, dtype=float)
    # Exact closed-form Ridge regression (alpha=2.0 on feature weights, unpenalized intercept)
    reg = np.diag([0.0, 2.0, 2.0, 2.0, 2.0])
    try:
        weights = np.linalg.solve(X_arr.T @ X_arr + reg, X_arr.T @ y_arr)
    except np.linalg.LinAlgError:
        return None

    hist = [float(x) for x in train_vals]
    preds: list[float] = []
    intercept, w0, w1, w2, w3 = (float(weights[0]), float(weights[1]), float(weights[2]), float(weights[3]), float(weights[4]))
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
    # 1. Trailing consecutive zero days (e.g. shelf emptied recently or zero stock on hand)
    trailing_zeros = 0
    for idx in range(n - 1, -1, -1):
        if arr[idx] <= 0.0:
            trailing_zeros += 1
        else:
            break
    if trailing_zeros >= 2 or (trailing_zeros == 1 and current_stock == 0):
        for idx in range(n - trailing_zeros, n):
            censored_indices.add(idx)

    # 2. Internal consecutive zero runs (>= 2 days) on otherwise high-activity (>70%) medicines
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
    uncensored_recent = [float(arr[i]) for i in range(max(0, n - 21), n) if i not in censored_indices and arr[i] > 0.0]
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


def forecast_series(
    dates_and_vals: list[tuple[date, float]],
    horizon_days: int = 7,
    dq_issues: list[str] | None = None,
    demand_multiplier: float = 1.0,
    current_stock: int | None = None,
) -> dict[str, Any]:
    """Produce deterministic forecast, model benchmark metrics, and separated confidence."""
    dq_issues = dq_issues or []
    today = date.today()
    horizon_dates = [today + timedelta(days=i) for i in range(horizon_days)]

    if not dates_and_vals:
        return _build_fallback_result(
            model_used="No-History Conservative Fallback",
            avg_daily=0.0,
            daily_std=0.0,
            horizon_dates=horizon_dates,
            confidence_score=20,
            confidence_level="Low",
            confidence_reasons=["No historical consumption records available for this facility and medicine."],
        )

    # Build contiguous grid up to most recent observed date
    dates_and_vals_sorted = sorted(dates_and_vals, key=lambda x: x[0])
    start_d = dates_and_vals_sorted[0][0]
    end_d = max(dates_and_vals_sorted[-1][0], today - timedelta(days=1))
    val_map = {d: float(v) for d, v in dates_and_vals_sorted}

    grid_dates: list[date] = []
    grid_vals: list[float] = []
    missing_days = 0
    observed_vals = [v for _, v in dates_and_vals_sorted]
    fallback_fill = float(np.median(observed_vals)) if observed_vals else 0.0

    cur = start_d
    while cur <= end_d:
        grid_dates.append(cur)
        if cur in val_map:
            grid_vals.append(val_map[cur])
        else:
            missing_days += 1
            grid_vals.append(fallback_fill)
        cur += timedelta(days=1)

    raw_arr = np.array(grid_vals, dtype=float)
    arr, censored_days, naive_recent_avg = _detect_and_correct_censored_zeros(
        raw_arr, current_stock=current_stock
    )
    censored_corrected = censored_days > 0
    n_obs = len(dates_and_vals_sorted)
    n_grid = len(arr)
    zero_ratio = float(np.mean(np.array(observed_vals) == 0.0)) if observed_vals else 1.0
    std_recent = float(np.std(arr[-30:], ddof=1)) if len(arr[-30:]) > 1 else 0.0
    mean_recent = float(np.mean(arr[-30:]))

    confidence_reasons: list[str] = []
    spike_detected = False

    # Case 1: Insufficient history (< 7 observed days)
    if n_obs < 7:
        avg_d = max(0.0, sum(observed_vals) / len(observed_vals)) * demand_multiplier
        conf_score = 32 if not dq_issues else 20
        confidence_reasons.append(f"Sparse history: only {n_obs} consumption records (< 7 days minimum).")
        if dq_issues:
            confidence_reasons.append(f"Open data quality flags: {', '.join(dq_issues)}.")
        return _build_fallback_result(
            model_used="Sparse-History Baseline Mean",
            avg_daily=avg_d,
            daily_std=max(std_recent, avg_d * 0.2),
            horizon_dates=horizon_dates,
            confidence_score=conf_score,
            confidence_level="Low",
            confidence_reasons=confidence_reasons,
        )

    # Case 2: Zero or ultra-intermittent demand (only when NOT stockout-censored)
    if not censored_corrected and (zero_ratio >= 0.75 or float(np.sum(arr[-14:])) == 0.0):
        avg_d = float(np.mean(arr[-30:])) * demand_multiplier
        conf_score = 54 if n_obs >= 21 else 40
        if dq_issues:
            conf_score = max(15, conf_score - 15)
        confidence_reasons.append(f"Intermittent / zero-heavy demand ({int(zero_ratio * 100)}% zero days).")
        return _build_fallback_result(
            model_used="Intermittent Demand Baseline",
            avg_daily=avg_d,
            daily_std=std_recent,
            horizon_dates=horizon_dates,
            mae=std_recent * 0.5,
            rmse=std_recent,
            confidence_score=conf_score,
            confidence_level="Medium" if conf_score >= 50 else "Low",
            confidence_reasons=confidence_reasons,
        )

    # Case 3: Check acute recent surge (last 2 days vs prior 21 days)
    if n_grid >= 10:
        prior_base = float(np.mean(arr[-23:-2])) if n_grid >= 23 else float(np.mean(arr[:-2]))
        recent_2d = float(np.mean(arr[-2:]))
        if prior_base > 0 and recent_2d >= prior_base * 1.85 and (recent_2d - prior_base) >= 5.0:
            spike_detected = True

    # Walk-forward validation across baseline + ML candidates
    val_len = min(7, max(3, n_grid // 4))
    train_vals = arr[:-val_len]
    train_dates = grid_dates[:-val_len]
    val_vals = arr[-val_len:]
    val_dates = grid_dates[-val_len:]

    candidates: list[tuple[str, np.ndarray, np.ndarray]] = []

    # 1. Moving Average (7-day)
    ma_val = np.full(val_len, max(0.0, float(np.mean(train_vals[-7:]))))
    ma_fut = np.full(horizon_days, max(0.0, float(np.mean(arr[-7:]))))
    candidates.append(("Moving Average (7d)", ma_val, ma_fut))

    # 2. Weighted Moving Average (7-day)
    wma_val = np.full(val_len, _wma_next(train_vals, 7))
    wma_fut = np.full(horizon_days, _wma_next(arr, 7))
    candidates.append(("Weighted Moving Average (7d)", wma_val, wma_fut))

    # 3. Exponential Smoothing (SES alpha=0.35)
    ses_val = np.full(val_len, _ses_series(train_vals, 0.35))
    ses_fut = np.full(horizon_days, _ses_series(arr, 0.35))
    candidates.append(("Exponential Smoothing (SES)", ses_val, ses_fut))

    # 4. Seasonal Day-of-Week Adjustment (when >= 21 days)
    if len(train_vals) >= 21:
        seas_val = _seasonal_daily_forecast(train_vals, train_dates, val_dates)
        seas_fut = _seasonal_daily_forecast(arr, grid_dates, horizon_dates)
        candidates.append(("Day-of-Week Seasonal Adjustment", seas_val, seas_fut))

    # 5. Scikit-Learn Ridge Autoregression (when >= 30 valid observations)
    if len(train_vals) >= 28 and missing_days <= 4:
        ridge_val = _ridge_forecast(train_vals, train_dates, val_len, val_dates[0])
        ridge_fut = _ridge_forecast(arr, grid_dates, horizon_days, horizon_dates[0])
        if ridge_val is not None and ridge_fut is not None:
            candidates.append(("Ridge Autoregression (sklearn)", ridge_val, ridge_fut))

    benchmarks = []
    best_name = candidates[0][0]
    best_fut = candidates[0][2]
    best_metrics = _calc_metrics(val_vals, candidates[0][1])

    for name, v_pred, f_pred in candidates:
        m = _calc_metrics(val_vals, v_pred)
        benchmarks.append({"model": name, **m})
        if (m["mae"], m["rmse"]) < (best_metrics["mae"], best_metrics["rmse"]):
            best_name = name
            best_fut = f_pred
            best_metrics = m

    if spike_detected:
        # Acute shift makes older stationary validation stale; switch to responsive EWMA (alpha=0.6)
        surge_rate = _ses_series(arr, alpha=0.65)
        best_fut = np.full(horizon_days, surge_rate)
        best_name = "Surge-Responsive EWMA (alpha=0.65)"
        confidence_reasons.append(
            f"Recent acute demand surge detected (last 2 days avg {float(np.mean(arr[-2:])):.1f} vs prior {prior_base:.1f}/day)."
        )

    final_fc = np.maximum(0.0, best_fut * demand_multiplier)
    avg_daily = float(np.mean(final_fc))

    # Compute separated Prediction Confidence
    conf_score = 92 if n_obs >= 45 else (78 if n_obs >= 21 else 62)
    if missing_days > 0:
        conf_score -= min(24, missing_days * 4)
        confidence_reasons.append(f"{missing_days} missing historical reporting day(s) imputed.")
    cv = std_recent / max(1.0, mean_recent)
    if cv > 0.55:
        conf_score -= 16
        confidence_reasons.append(f"Elevated consumption volatility (CV = {cv:.2f}).")
    if best_metrics["wape"] > 0.35:
        conf_score -= 14
        confidence_reasons.append(f"Holdout forecast error WAPE is elevated ({best_metrics['wape']:.2f}).")
    if spike_detected:
        conf_score -= 18
    if censored_corrected:
        conf_score -= min(15, censored_days * 3)
        confidence_reasons.append(
            f"Hidden demand corrected: {censored_days} empty-shelf zero day(s) imputed (naive ~{naive_recent_avg:.1f}/day vs corrected ~{avg_daily:.1f}/day)."
        )
    if dq_issues:
        conf_score -= min(25, 14 * len(dq_issues))
        confidence_reasons.append(f"Affected by data quality issue(s): {', '.join(dq_issues)}.")

    conf_score = max(15, min(98, conf_score))
    conf_level = "High" if conf_score >= 75 else ("Medium" if conf_score >= 50 else "Low")
    if not confidence_reasons:
        confidence_reasons.append(
            f"Supported by {n_obs} contiguous days of history with low holdout error (WAPE {best_metrics['wape']:.2f})."
        )

    naive_scaled = round(naive_recent_avg * demand_multiplier, 2) if censored_corrected else round(avg_daily, 2)
    uplift = max(0.0, round(avg_daily - naive_scaled, 2)) if censored_corrected else 0.0

    return {
        "model_used": best_name,
        "avg_daily_demand": round(avg_daily, 2),
        "naive_avg_daily_demand": naive_scaled,
        "hidden_demand_uplift": uplift,
        "censored_days_detected": censored_days,
        "censored_demand_corrected": censored_corrected,
        "daily_std": round(max(std_recent, avg_daily * 0.15), 2),
        "horizon_demand": round(float(np.sum(final_fc)), 2),
        "daily_forecast": [round(float(x), 2) for x in final_fc],
        "forecast_dates": [d.isoformat() for d in horizon_dates],
        "metrics": best_metrics,
        "baselines": sorted(benchmarks, key=lambda x: x["mae"]),
        "confidence_score": conf_score,
        "confidence_level": conf_level,
        "confidence_reasons": confidence_reasons,
        "spike_detected": spike_detected,
    }


def _load_network_series_cached(db) -> tuple[tuple[int, int, float], dict[tuple[str, str], list[tuple[date, float]]], dict[tuple[str, str], int]]:
    """Fetch consumption series + zero-stock indicators with signature-based cache."""
    with db.read_only() as conn:
        sig_row = conn.execute(
            "SELECT COALESCE(MAX(id), 0) AS mx, COUNT(*) AS cnt, COALESCE(ROUND(SUM(quantity_consumed), 2), 0.0) AS sm FROM consumption_history"
        ).fetchone()
        stock_rows = conn.execute(
            """
            SELECT facility_id, medicine_id,
                   SUM(CASE WHEN is_quarantined = 0 AND (expiry_date IS NULL OR expiry_date >= ?) THEN quantity_available ELSE 0 END) AS stock
            FROM medicine_batches
            GROUP BY facility_id, medicine_id
            """,
            (date.today().isoformat(),),
        ).fetchall()
        stock_map = {(r["facility_id"], r["medicine_id"]): int(r["stock"] or 0) for r in stock_rows}
        sig = (int(sig_row["mx"]), int(sig_row["cnt"]), float(sig_row["sm"]))
        cache_key = (str(db.db_path), sig)
        cached_series = _SERIES_CACHE.get(cache_key)
        if cached_series is not None:
            return sig, cached_series, stock_map

        rows = conn.execute(
            """
            SELECT c.facility_id, c.medicine_id, c.record_date, c.quantity_consumed
            FROM consumption_history c
            ORDER BY c.facility_id, c.medicine_id, c.record_date
            """
        ).fetchall()

    series_map: dict[tuple[str, str], list[tuple[date, float]]] = defaultdict(list)
    for r in rows:
        try:
            d = _parse_iso_date(r["record_date"])
        except ValueError:
            continue
        series_map[(r["facility_id"], r["medicine_id"])].append((d, float(r["quantity_consumed"])))

    series_dict = dict(series_map)
    if len(_SERIES_CACHE) > 8:
        _SERIES_CACHE.clear()
    _SERIES_CACHE[cache_key] = series_dict
    return sig, series_dict, stock_map


def run_network_forecasts(
    horizon_days: int = 7,
    facility_id: str | None = None,
    medicine_id: str | None = None,
    demand_overrides: dict[tuple[str, str], float] | None = None,
) -> list[dict[str, Any]]:
    """Compute forecasts across all active (facility, medicine) pairs with fast base-fit caching."""
    db = get_db()
    dq_map = get_affected_dq_map()
    demand_overrides = demand_overrides or {}

    sig, series_map, stock_map = _load_network_series_cached(db)
    dq_sig = "|".join(f"{k[0]}:{k[1]}:{','.join(v)}" for k, v in sorted(dq_map.items()))
    zero_stock_sig = "|".join(f"{k[0]}:{k[1]}" for k, v in sorted(stock_map.items()) if v == 0)
    base_key = (str(db.db_path), sig, f"{dq_sig}#{zero_stock_sig}#{date.today().isoformat()}")

    base_fits = _BASE_FIT_CACHE.get(base_key)
    if base_fits is None or horizon_days > 14:
        fit_horizon = max(14, horizon_days)
        computed: list[dict[str, Any]] = []
        for (fac_id, med_id), series in series_map.items():
            fc = forecast_series(
                series,
                horizon_days=fit_horizon,
                dq_issues=dq_map.get((fac_id, med_id), []),
                demand_multiplier=1.0,
                current_stock=stock_map.get((fac_id, med_id)),
            )
            computed.append({
                "facility_id": fac_id,
                "medicine_id": med_id,
                **fc,
            })
        if horizon_days <= 14:
            if len(_BASE_FIT_CACHE) > 8:
                _BASE_FIT_CACHE.clear()
            _BASE_FIT_CACHE[base_key] = computed
        base_fits = computed

    results: list[dict[str, Any]] = []
    for base in base_fits:
        fac_id = base["facility_id"]
        med_id = base["medicine_id"]
        if facility_id and fac_id != facility_id:
            continue
        if medicine_id and med_id != medicine_id:
            continue

        mult = demand_overrides.get((fac_id, med_id), 1.0)
        sliced_fc = [round(x * mult, 2) for x in base["daily_forecast"][:horizon_days]]
        total_fc = sum(sliced_fc)
        avg_d = round(total_fc / len(sliced_fc), 2) if sliced_fc else 0.0
        naive_scaled = round(base["naive_avg_daily_demand"] * mult, 2)
        uplift = max(0.0, round(avg_d - naive_scaled, 2)) if base["censored_demand_corrected"] else 0.0

        results.append({
            **base,
            "horizon_days": horizon_days,
            "avg_daily_demand": avg_d,
            "naive_avg_daily_demand": naive_scaled,
            "hidden_demand_uplift": uplift,
            "horizon_demand": round(total_fc, 2),
            "daily_forecast": sliced_fc,
            "forecast_dates": base["forecast_dates"][:horizon_days],
        })
    return results
