"""Tests for Forecasting Engine, Horizons, Edge Cases, and Risk vs Confidence Separation."""

from __future__ import annotations

from datetime import date, timedelta
from fastapi.testclient import TestClient
from auth_helper import login_as

from app.services.forecasting import forecast_series


def test_forecast_horizons_and_crisis_radar(client: TestClient) -> None:
    headers = login_as(client, "scm_arjun")
    for h in (1, 3, 7, 10):
        resp = client.get("/api/intelligence/crisis-radar", params={"horizon_days": h}, headers=headers)
        assert resp.status_code == 200
        payload = resp.json()
        assert payload["horizon_days"] == h
        assert payload["severity_counts"]["critical"] >= 1
        sample = payload["items"][0]
        assert len(sample["daily_forecast"]) == h
        assert "decision_card" in sample
        assert "confidence_level" in sample
        assert "contributing_factors" in sample


def test_forecast_edge_cases_sparse_zero_missing_and_spike() -> None:
    today = date.today()

    # 1. Sparse (< 7 days) -> Low confidence fallback
    sparse = [(today - timedelta(days=i), 12.0) for i in range(4, 0, -1)]
    fc_sparse = forecast_series(sparse, horizon_days=7)
    assert fc_sparse["confidence_level"] == "Low"
    assert "Sparse-History" in fc_sparse["model_used"]

    # 2. Zero demand
    zeros = [(today - timedelta(days=i), 0.0) for i in range(30, 0, -1)]
    fc_zero = forecast_series(zeros, horizon_days=3)
    assert fc_zero["avg_daily_demand"] == 0.0
    assert "Intermittent" in fc_zero["model_used"]

    # 3. Missing days lower confidence
    gapped = [(today - timedelta(days=i), 20.0) for i in range(30, 0, -1) if i not in (5, 6, 12, 18, 22)]
    fc_gap = forecast_series(gapped, horizon_days=7)
    assert any("missing" in r.lower() for r in fc_gap["confidence_reasons"])

    # 4. Acute recent demand spike triggers Surge-Responsive EWMA
    spiked = [(today - timedelta(days=i), 15.0) for i in range(30, 2, -1)] + [
        (today - timedelta(days=2), 75.0),
        (today - timedelta(days=1), 90.0),
    ]
    fc_spike = forecast_series(spiked, horizon_days=3)
    assert fc_spike["spike_detected"] is True
    assert fc_spike["avg_daily_demand"] > 35.0


def test_sparse_and_zero_demand_in_live_network(client: TestClient) -> None:
    headers = login_as(client, "admin_ananya")
    # FAC-PAT-01 + MED-MERO-1G was seeded with 4 days history
    resp = client.get(
        "/api/intelligence/crisis-radar",
        params={"facility_id": "FAC-PAT-01", "medicine_id": "MED-MERO-1G"},
        headers=headers,
    )
    assert resp.status_code == 200
    item = resp.json()["items"][0]
    assert item["confidence_level"] == "Low"
    assert "Sparse" in item["forecast_model"]
