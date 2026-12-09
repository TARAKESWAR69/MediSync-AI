"""Tests for Inventory Balances, Negative-Stock Prevention, Batches, and Data Quality."""

from __future__ import annotations

from fastapi.testclient import TestClient
from auth_helper import login_as


def test_inventory_balances_and_adjustments_and_negative_stock_prevention(client: TestClient) -> None:
    pharm_headers = login_as(client, "pharm_meera")  # Assigned to FAC-BLR-01

    bal = client.get(
        "/api/inventory/balances",
        params={"facility_id": "FAC-BLR-01", "medicine_id": "MED-AMOX-500"},
        headers=pharm_headers,
    )
    assert bal.status_code == 200
    item = bal.json()["items"][0]
    initial_stock = item["usable_stock"]
    assert initial_stock > 0

    # Valid adjustment (+25)
    adj_ok = client.post(
        "/api/inventory/adjust",
        json={
            "facility_id": "FAC-BLR-01",
            "medicine_id": "MED-AMOX-500",
            "delta": 25,
            "movement_type": "receipt",
            "reason": "Verified emergency stock receipt",
        },
        headers=pharm_headers,
    )
    assert adj_ok.status_code == 200

    bal_after = client.get(
        "/api/inventory/balances",
        params={"facility_id": "FAC-BLR-01", "medicine_id": "MED-AMOX-500"},
        headers=pharm_headers,
    ).json()["items"][0]["usable_stock"]
    assert bal_after == initial_stock + 25

    # Attempt huge deduction that would cause negative stock
    batches = client.get(
        "/api/inventory/batches",
        params={"facility_id": "FAC-BLR-01", "medicine_id": "MED-AMOX-500"},
        headers=pharm_headers,
    ).json()["items"]
    first_batch = batches[0]
    neg = client.post(
        "/api/inventory/adjust",
        json={
            "facility_id": "FAC-BLR-01",
            "medicine_id": "MED-AMOX-500",
            "batch_id": first_batch["id"],
            "delta": -(first_batch["quantity_available"] + 50),
            "movement_type": "adjustment",
            "reason": "Test negative stock guard",
        },
        headers=pharm_headers,
    )
    assert neg.status_code == 400
    assert "Negative stock prevented" in neg.json()["detail"]


def test_data_quality_detection_and_audited_resolution(client: TestClient) -> None:
    pharm_headers = login_as(client, "pharm_meera")
    dq = client.get("/api/inventory/data-quality", params={"rescan": True}, headers=pharm_headers)
    assert dq.status_code == 200
    data = dq.json()
    assert 0 <= data["score"] <= 100
    assert data["open_count"] >= 3
    issue_types = {i["issue_type"] for i in data["issues"]}
    assert "missing_expiry_date" in issue_types
    assert "missing_batch_identifier" in issue_types
    assert "missing_consumption_history" in issue_types

    # Resolve missing batch identifier cleanly
    missing_tag_issue = next(i for i in data["issues"] if i["issue_type"] == "missing_batch_identifier" and i["status"] == "open")
    res = client.post(
        f"/api/inventory/data-quality/{missing_tag_issue['id']}/resolve",
        json={
            "resolution_action": "assign_batch_tag",
            "new_value": "IN-VERIFIED-9001",
            "note": "Verified physical carton label on shelf inspection",
        },
        headers=pharm_headers,
    )
    assert res.status_code == 200
    updated = res.json()
    assert updated["resolved_count"] >= 1
    assert updated["score"] >= data["score"]
