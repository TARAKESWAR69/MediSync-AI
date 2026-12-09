"""Tests for Censored Demand, Shelf vs Usable Stock, Donor Safety Check, Action Comparison, Network Optimization, and Crisis Simulator."""

from __future__ import annotations

from datetime import date, timedelta
from fastapi.testclient import TestClient
from auth_helper import login_as

from app.services.forecasting import forecast_series
from app.services.redistribution import (
    MAX_COLD_CHAIN_VEHICLE_UNITS,
    MAX_STANDARD_VEHICLE_UNITS,
    assess_transfer_safety,
)


def test_hidden_censored_demand_correction_vs_true_zero() -> None:
    today = date.today()
    # Steady 20/day for 25 days, then shelf hits 0 and records 0 for 4 days
    censored_series = [(today - timedelta(days=i), 20.0) for i in range(30, 4, -1)] + [
        (today - timedelta(days=i), 0.0) for i in range(4, 0, -1)
    ]
    fc = forecast_series(censored_series, horizon_days=7, current_stock=0)
    assert fc["censored_demand_corrected"] is True
    assert fc["censored_days_detected"] == 4
    assert fc["avg_daily_demand"] >= 16.0
    assert fc["naive_avg_daily_demand"] < fc["avg_daily_demand"]
    assert fc["hidden_demand_uplift"] > 0.0


def test_donor_safety_check_rejects_shortage_shifting() -> None:
    # Donor starts with 90 units (6d left @ 15/day, safety_stock=30). Sending 50 leaves 40 (< 30 + 7d demand = critical/high risk!)
    unsafe = assess_transfer_safety(
        donor_stock_before=90,
        donor_avg_daily=15.0,
        donor_safety_stock=30,
        donor_predicted_consumption=105.0,
        donor_lead_time=4,
        donor_severity_before="moderate",
        recipient_stock_before=10,
        recipient_avg_daily=12.0,
        recipient_safety_stock=24,
        recipient_predicted_consumption=84.0,
        recipient_lead_time=4,
        recipient_severity_before="critical",
        proposed_qty=50,
        days_to_expiry=45,
        transport_hours=6.0,
        requires_cold_chain=False,
        cold_chain_ok=True,
        horizon_days=7,
    )
    assert unsafe["shortage_shifted"] is True
    assert unsafe["passed"] is False
    assert "REJECTED" in unsafe["summary"]

    # Safe donor with ample surplus passes and improves receiver risk
    safe = assess_transfer_safety(
        donor_stock_before=500,
        donor_avg_daily=5.0,
        donor_safety_stock=15,
        donor_predicted_consumption=35.0,
        donor_lead_time=4,
        donor_severity_before="low",
        recipient_stock_before=10,
        recipient_avg_daily=12.0,
        recipient_safety_stock=24,
        recipient_predicted_consumption=84.0,
        recipient_lead_time=4,
        recipient_severity_before="critical",
        proposed_qty=90,
        days_to_expiry=45,
        transport_hours=6.0,
        requires_cold_chain=False,
        cold_chain_ok=True,
        horizon_days=7,
    )
    assert safe["shortage_shifted"] is False
    assert safe["passed"] is True
    assert safe["sender"]["after_risk"] == "low"
    assert safe["receiver"]["after_stock"] == 100


def test_usable_vs_shelf_stock_and_action_comparison_and_crisis_simulator(client: TestClient) -> None:
    headers = login_as(client, "scm_arjun")

    # 1. Overview health & seeded censored-demand telemetry
    ov = client.get("/api/overview", headers=headers).json()
    assert "problem_visibility" not in ov
    assert ov["network_health"]["facilities_monitored"] == 24
    radar = client.get("/api/intelligence/crisis-radar?facility_id=FAC-PAT-02&medicine_id=MED-ZINC-20", headers=headers).json()
    assert radar["items"], "Expected crisis-radar entry for FAC-PAT-02 + MED-ZINC-20"
    assert radar["items"][0]["censored_demand_corrected"] is True

    # 2. Inventory balances separate shelf stock from usable-before-expiry & expiring excess
    bal_resp = client.get(
        "/api/inventory/balances",
        params={"facility_id": "FAC-HYD-DEP", "medicine_id": "MED-AMOX-500"},
        headers=headers,
    )
    assert bal_resp.status_code == 200
    bal = bal_resp.json()["items"][0]
    assert "shelf_stock" in bal
    assert "usable_before_expiry_stock" in bal
    assert "expiring_excess_stock" in bal
    assert bal["shelf_stock"] == bal["usable_before_expiry_stock"] + bal["expiring_excess_stock"]

    # 3. Proposal safety check & vehicle capacity constraints
    gen = client.post("/api/redistribution/generate", json={"horizon_days": 7}, headers=headers).json()["items"]
    assert len(gen) >= 3
    first = gen[0]
    assert first["safety_assessment"]["shortage_shifted"] is False
    assert first["safety_assessment"]["passed"] is True
    cap = MAX_COLD_CHAIN_VEHICLE_UNITS if first["requires_cold_chain"] else MAX_STANDARD_VEHICLE_UNITS
    assert first["proposed_quantity"] <= cap

    sc = client.get(f"/api/redistribution/proposals/{first['id']}/safety-check", headers=headers)
    assert sc.status_code == 200
    assert sc.json()["sender"]["before_risk"] in ("low", "moderate", "high", "critical")
    assert sc.json()["receiver"]["after_stock"] > sc.json()["receiver"]["before_stock"]

    # 4. 4-Option Action Comparison for a shortage
    act = client.get(
        "/api/intelligence/action-options",
        params={"facility_id": "FAC-PAT-02", "medicine_id": "MED-AMOX-500", "horizon_days": 7},
        headers=headers,
    )
    assert act.status_code == 200
    options = act.json()["options"]
    assert [o["action_type"] for o in options] == ["transfer", "urgent_purchase", "substitute", "wait"]
    sub = next(o for o in options if o["action_type"] == "substitute")
    assert sub["requires_pharmacist_approval"] is True
    for o in options:
        assert "arrival_time_label" in o
        assert "estimated_cost_inr" in o
        assert "remaining_risk" in o

    # 5. Live Crisis Simulator: Dengue Spike & Road Closure produce live recommendation diffs non-destructively
    dengue = client.post(
        "/api/simulations/run",
        json={
            "name": "South Dengue Spike",
            "scenario_type": "dengue_spike",
            "region": "South",
            "demand_multiplier": 2.6,
            "extra_lead_time_days": 2,
            "horizon_days": 7,
            "save_report": False,
        },
        headers=headers,
    )
    assert dengue.status_code == 200
    d_body = dengue.json()
    assert d_body["summary"]["production_inventory_modified"] is False
    assert len(d_body["changed_items"]) >= 1
    assert "live_recommendations" in d_body

    road = client.post(
        "/api/simulations/run",
        json={
            "name": "South Road Closure",
            "scenario_type": "road_closure",
            "region": "South",
            "demand_multiplier": 1.0,
            "extra_lead_time_days": 4,
            "horizon_days": 7,
            "save_report": False,
        },
        headers=headers,
    )
    assert road.status_code == 200
    r_body = road.json()
    assert r_body["live_recommendations"]["simulated_transfers_count"] <= r_body["live_recommendations"]["baseline_transfers_count"]
    assert len(r_body["live_recommendations"]["recommendation_changes"]) >= 1
