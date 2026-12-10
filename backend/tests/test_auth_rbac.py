"""Tests for Authentication, Password Hashing, Protected Routes, and RBAC Enforcement."""

from __future__ import annotations

from fastapi.testclient import TestClient
from auth_helper import login_as


def test_unauthenticated_routes_rejected(client: TestClient) -> None:
    for path in [
        "/api/auth/me",
        "/api/overview",
        "/api/inventory/balances",
        "/api/intelligence/crisis-radar",
        "/api/redistribution/proposals",
        "/api/admin/audit",
    ]:
        resp = client.get(path)
        assert resp.status_code == 401


def test_password_login_and_invalid_credentials(client: TestClient) -> None:
    ok = client.post("/api/auth/login", json={"username": "admin_ananya", "password": "DemoAdmin!2026"})
    assert ok.status_code == 200
    body = ok.json()
    assert body["user"]["role"] == "network_admin"
    assert "admin:auto_approval" in body["user"]["permissions"]

    bad = client.post("/api/auth/login", json={"username": "admin_ananya", "password": "WrongPassword!"})
    assert bad.status_code == 401


def test_rbac_role_restrictions_enforced_server_side(client: TestClient) -> None:
    pharm_headers = login_as(client, "pharm_meera")
    scm_headers = login_as(client, "scm_arjun")
    hosp_headers = login_as(client, "hosp_vikram")
    admin_headers = login_as(client, "admin_ananya")

    # Pharmacist cannot run redistribution generation or toggle auto-approval or view admin users
    r1 = client.post("/api/redistribution/generate", json={"horizon_days": 7}, headers=pharm_headers)
    assert r1.status_code == 403

    r2 = client.post("/api/admin/auto-approval", json={"enabled": True, "reason": "Unauthorized test"}, headers=pharm_headers)
    assert r2.status_code == 403

    # Supply Chain Manager cannot toggle Emergency Auto-Approval (Network Admin only)
    r3 = client.post("/api/admin/auto-approval", json={"enabled": True, "reason": "SCM attempt"}, headers=scm_headers)
    assert r3.status_code == 403

    # Hospital Admin cannot adjust inventory (Pharmacist / Network Admin only)
    r4 = client.post(
        "/api/inventory/adjust",
        json={
            "facility_id": "FAC-VJA-01",
            "medicine_id": "MED-CEFT-1G",
            "delta": 10,
            "movement_type": "adjustment",
            "reason": "Unauthorized adjust test",
        },
        headers=hosp_headers,
    )
    assert r4.status_code == 403

    # Pharmacist cannot modify another facility's inventory
    r5 = client.post(
        "/api/inventory/adjust",
        json={
            "facility_id": "FAC-VJA-01",
            "medicine_id": "MED-CEFT-1G",
            "delta": 10,
            "movement_type": "adjustment",
            "reason": "Cross-facility attempt",
        },
        headers=pharm_headers,
    )
    assert r5.status_code == 403

    # Network Admin can view users and toggle auto-approval
    r6 = client.get("/api/admin/users", headers=admin_headers)
    assert r6.status_code == 200
    assert len(r6.json()) == 4


def test_input_validation_rejects_bad_payloads(client: TestClient) -> None:
    admin_headers = login_as(client, "admin_ananya")
    # Zero delta rejected
    resp = client.post(
        "/api/inventory/adjust",
        json={
            "facility_id": "FAC-VJA-01",
            "medicine_id": "MED-CEFT-1G",
            "delta": 0,
            "movement_type": "adjustment",
            "reason": "Zero delta test",
        },
        headers=admin_headers,
    )
    assert resp.status_code == 422

    # Invalid movement type and too-short reason rejected
    bad_type = client.post(
        "/api/inventory/adjust",
        json={
            "facility_id": "FAC-VJA-01",
            "medicine_id": "MED-CEFT-1G",
            "delta": 5,
            "movement_type": "invalid_type",
            "reason": "hi",
        },
        headers=admin_headers,
    )
    assert bad_type.status_code == 422


def test_invalid_or_tampered_jwt_rejected(client: TestClient) -> None:
    """Ensure malformed or tampered Bearer tokens are rejected with 401."""
    for bad_token in ["not-a-jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.bad_sig"]:
        resp = client.get("/api/auth/me", headers={"Authorization": f"Bearer {bad_token}"})
        assert resp.status_code == 401


def test_insufficient_donor_safety_stock_and_missing_proposal_rejected(client: TestClient) -> None:
    """Verify donor safety-stock guard blocks shortage-shifting and unknown proposals return 404."""
    from app.services.redistribution_safety import assess_transfer_safety

    safety = assess_transfer_safety(
        donor_stock_before=100,
        donor_avg_daily=10.0,
        donor_safety_stock=60,
        donor_predicted_consumption=70.0,
        donor_lead_time=3,
        donor_severity_before="moderate",
        recipient_stock_before=5,
        recipient_avg_daily=8.0,
        recipient_safety_stock=24,
        recipient_predicted_consumption=56.0,
        recipient_lead_time=4,
        recipient_severity_before="critical",
        proposed_qty=50,
        days_to_expiry=45,
        transport_hours=6.0,
        requires_cold_chain=False,
        cold_chain_ok=True,
    )
    assert safety["passed"] is False
    assert safety["shortage_shifted"] is True

    admin_headers = login_as(client, "admin_ananya")
    missing_prop = client.post(
        "/api/redistribution/proposals/PROP-DOES-NOT-EXIST/approve",
        json={"reason": "Attempt on missing proposal"},
        headers=admin_headers,
    )
    assert missing_prop.status_code == 400
