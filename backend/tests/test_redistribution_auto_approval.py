"""Tests for FEFO Equity-Aware Redistribution Optimizer and Emergency Auto-Approval Policy."""

from __future__ import annotations

from fastapi.testclient import TestClient
from auth_helper import login_as


def test_auto_approval_defaults_off_and_admin_toggle(client: TestClient) -> None:
    admin_headers = login_as(client, "admin_ananya")
    settings_resp = client.get("/api/admin/settings", headers=admin_headers)
    assert settings_resp.status_code == 200
    assert settings_resp.json()["emergency_auto_approval"] is False

    # Enable as Network Admin
    on_resp = client.post(
        "/api/admin/auto-approval",
        json={"enabled": True, "reason": "Enable emergency auto-approval for surge validation"},
        headers=admin_headers,
    )
    assert on_resp.status_code == 200
    assert on_resp.json()["policy"]["emergency_auto_approval"] is True

    # Audit log must capture policy toggle
    audit = client.get("/api/admin/audit", params={"action": "EMERGENCY_AUTO_APPROVAL_POLICY_CHANGED"}, headers=admin_headers)
    assert audit.status_code == 200
    assert audit.json()["total"] >= 1
    assert audit.json()["items"][0]["new_state"] == "ON"


def test_redistribution_protects_donor_safety_stock_fefo_and_prevents_duplicates(client: TestClient) -> None:
    scm_headers = login_as(client, "scm_arjun")
    gen = client.post("/api/redistribution/generate", json={"horizon_days": 7}, headers=scm_headers)
    assert gen.status_code == 200
    items = gen.json()["items"]
    assert len(items) >= 3

    for p in items:
        # Policy is OFF by default -> all proposals must stay pending
        assert p["status"] == "pending"
        # Donor post-transfer stock strictly >= donor safety stock
        assert (p["donor_available_before"] - p["proposed_quantity"]) >= p["donor_safety_stock"]
        assert p["proposed_quantity"] <= p["donor_surplus"]
        assert p["fefo_rank"] == 1
        assert p["days_to_expiry"] >= 5

    # Re-running immediately must not create duplicate active transfers for identical pairs
    gen2 = client.post("/api/redistribution/generate", json={"horizon_days": 7}, headers=scm_headers)
    assert gen2.status_code == 200
    pairs1 = {(x["donor_facility_id"], x["recipient_facility_id"], x["medicine_id"]) for x in items}
    pairs2 = {(x["donor_facility_id"], x["recipient_facility_id"], x["medicine_id"]) for x in gen2.json()["items"]}
    assert pairs1.isdisjoint(pairs2)


def test_auto_approval_only_approves_safe_emergency_proposals(client: TestClient) -> None:
    admin_headers = login_as(client, "admin_ananya")
    client.post(
        "/api/admin/auto-approval",
        json={"enabled": True, "reason": "Test selective auto-approval", "max_units_cap": 300},
        headers=admin_headers,
    )
    gen = client.post("/api/redistribution/generate", json={"horizon_days": 7}, headers=admin_headers)
    assert gen.status_code == 200
    items = gen.json()["items"]
    assert len(items) >= 1
    for p in items:
        if p["auto_approval_eligible"]:
            assert p["status"] == "auto_approved"
        else:
            assert p["status"] == "pending"

    # Any proposals over 300 units or moderate severity must remain pending
    over_cap = [p for p in items if p["proposed_quantity"] > 300 or p["recipient_severity"] == "moderate"]
    for p in over_cap:
        assert p["status"] == "pending"


def test_hospital_admin_scoped_approval_restriction(client: TestClient) -> None:
    admin_headers = login_as(client, "admin_ananya")
    hosp_headers = login_as(client, "hosp_vikram")  # Assigned to FAC-VJA-01

    gen = client.post("/api/redistribution/generate", json={"horizon_days": 7}, headers=admin_headers).json()["items"]
    unrelated = next(
        p for p in gen
        if p["donor_facility_id"] != "FAC-VJA-01" and p["recipient_facility_id"] != "FAC-VJA-01"
    )
    resp = client.post(
        f"/api/redistribution/proposals/{unrelated['id']}/approve",
        json={"reason": "Cross-facility unauthorized attempt"},
        headers=hosp_headers,
    )
    assert resp.status_code == 403
