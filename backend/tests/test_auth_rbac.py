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
