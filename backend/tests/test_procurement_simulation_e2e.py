"""Tests for Procurement Intelligence, Expiry Rescue, What-If Simulation, Copilot, and E2E Demo."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from auth_helper import login_as


def test_fast_guided_demo_start_skips_full_baseline_reseed(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    headers = login_as(client, "admin_ananya")

    from app.services import demo_service

    def fail_if_reseeded(**_: object) -> None:
        raise AssertionError("fast demo start must not rebuild the synthetic database")

    monkeypatch.setattr(demo_service, "seed_database", fail_if_reseeded)
    response = client.post("/api/demo/start?fast=true", headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["is_active"] is True
    assert response.json()["current_step"] == 1


def test_alert_list_does_not_run_predictive_synchronization(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    headers = login_as(client, "admin_ananya")

    from app.services import alerts

    def fail_if_recomputed(*_: object, **__: object) -> list[dict[str, object]]:
        raise AssertionError("listing alerts must not recalculate network predictions")

    monkeypatch.setattr(alerts, "evaluate_network_risk", fail_if_recomputed)
    response = client.get("/api/alerts", headers=headers)

    assert response.status_code == 200, response.text
    assert isinstance(response.json(), list)


def test_procurement_accounts_for_open_pos_and_creates_simulated_order(client: TestClient) -> None:
    headers = login_as(client, "scm_arjun")
    resp = client.get("/api/procurement/recommendations", headers=headers)
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["recommendations"]) >= 1
    assert len(data["open_orders"]) >= 1

    rec = data["recommendations"][0]
    assert rec["net_position"] == rec["current_stock"] + rec["open_po_total"]

    po = client.post(
        "/api/procurement/orders",
        json={
            "facility_id": rec["facility_id"],
            "medicine_id": rec["medicine_id"],
            "quantity_ordered": rec["suggested_quantity"],
            "notes": rec["reason"],
        },
        headers=headers,
    )
    assert po.status_code == 200
    created = po.json()
    assert created["is_simulated"] is True
    assert created["po_id"].startswith("PO-2026-")
    assert len(created["po_id"]) == len("PO-2026-0000")
    assert created["total_cost_inr"] == round(created["quantity_ordered"] * created["unit_cost_inr"], 2)

    after_create = client.get("/api/procurement/recommendations", headers=headers).json()
    matching_rec = [
        r
        for r in after_create["recommendations"]
        if r["facility_id"] == rec["facility_id"] and r["medicine_id"] == rec["medicine_id"]
    ]
    assert matching_rec == []
    matching_po = [o for o in after_create["open_orders"] if o["id"] == created["po_id"]]
    assert len(matching_po) == 1
    assert matching_po[0]["status"] == "open"
    assert matching_po[0]["total_cost_inr"] == created["total_cost_inr"]

    recv = client.post(f"/api/procurement/orders/{created['po_id']}/receive", headers=headers)
    assert recv.status_code == 200
    recv_body = recv.json()
    assert recv_body["status"] == "received"
    assert recv_body["new_stock"] == recv_body["previous_stock"] + rec["suggested_quantity"]

    movements = client.get(
        "/api/inventory/movements",
        params={"facility_id": rec["facility_id"], "medicine_id": rec["medicine_id"], "limit": 10},
        headers=headers,
    ).json()
    assert any(m["reason"] == f"Vendor Receipt – {created['po_id']}" for m in movements)


def test_expiry_rescue_separates_potential_and_completed_savings(client: TestClient) -> None:
    headers = login_as(client, "scm_arjun")
    exp = client.get("/api/procurement/expiry-rescue", params={"within_days": 45}, headers=headers)
    assert exp.status_code == 200
    body = exp.json()
    assert body["total_batches_flagged"] >= 3
    assert body["potential_rescuable_units"] > 0
    assert body["completed_rescued_units"] == 0


def test_what_if_simulation_is_non_destructive(client: TestClient) -> None:
    headers = login_as(client, "scm_arjun")
    before_stock = client.get(
        "/api/inventory/balances",
        params={"facility_id": "FAC-VJA-01", "medicine_id": "MED-CEFT-1G"},
        headers=headers,
    ).json()["items"][0]["usable_stock"]

    sim = client.post(
        "/api/simulations/run",
        json={
            "name": "Vijayawada 3x Antibiotic Surge",
            "scenario_type": "demand_surge",
            "facility_id": "FAC-VJA-01",
            "medicine_id": "MED-CEFT-1G",
            "demand_multiplier": 3.0,
            "horizon_days": 7,
            "save_report": True,
        },
        headers=headers,
    )
    assert sim.status_code == 200
    sim_body = sim.json()
    assert sim_body["summary"]["is_simulated"] is True
    assert sim_body["summary"]["production_inventory_modified"] is False
    assert len(sim_body["changed_items"]) >= 1

    after_stock = client.get(
        "/api/inventory/balances",
        params={"facility_id": "FAC-VJA-01", "medicine_id": "MED-CEFT-1G"},
        headers=headers,
    ).json()["items"][0]["usable_stock"]
    assert before_stock == after_stock


def test_mediflow_copilot_grounded_responses(client: TestClient) -> None:
    headers = login_as(client, "hosp_vikram")
    for q in [
        "Which hospitals may run out of essential antibiotics in 3 days?",
        "Which facilities have transferable surplus?",
        "Which batches are likely to expire before use?",
        "What should we procure this week?",
        "How much inventory could be saved through redistribution?",
    ]:
        resp = client.post("/api/copilot/query", json={"question": q, "horizon_days": 7}, headers=headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["mode"] == "deterministic_grounded"
        assert len(body["answer"]) > 20
        assert len(body["citations"]) >= 1


def test_full_end_to_end_live_demo_workflow_and_reset_repeatability(client: TestClient) -> None:
    admin_headers = login_as(client, "admin_ananya")

    # 1. Start demo -> healthy baseline for FAC-VJA-01 + MED-CEFT-1G
    s1 = client.post("/api/demo/start", headers=admin_headers).json()
    assert s1["current_step"] == 1
    assert s1["target_status"]["severity"] in ("low", "moderate")
    baseline_target_stock = s1["target_status"]["current_stock"]

    # 2. Trigger sudden demand spike
    s2 = client.post("/api/demo/step", params={"target_step": 2}, headers=admin_headers).json()
    assert s2["current_step"] == 2
    assert s2["target_status"]["current_stock"] <= 50

    # 3. Forecast detects acute crisis
    s3 = client.post("/api/demo/step", params={"target_step": 3}, headers=admin_headers).json()
    assert s3["current_step"] == 3
    assert s3["target_status"]["severity"] in ("critical", "high")

    # 4. Redistribution proposal generated from safe donor
    s4 = client.post("/api/demo/step", params={"target_step": 4}, headers=admin_headers).json()
    assert s4["current_step"] == 4
    assert s4["proposal"] is not None
    assert s4["proposal"]["recipient_facility_id"] == "FAC-VJA-01"
    assert s4["proposal"]["donor_facility_id"] != "FAC-VJA-01"
    donor_before_transfer = s4["donor_status"]["current_stock"]

    # 5. Approve proposal -> transitions to in_transit (Stage 1)
    s5 = client.post("/api/demo/step", params={"target_step": 5}, headers=admin_headers).json()
    assert s5["current_step"] == 5
    assert s5["proposal"]["status"] in ("in_transit", "approved", "auto_approved")

    # Back-stepping to Step 4 cleanly restores pending proposal state
    s4_back = client.post("/api/demo/step", params={"target_step": 4}, headers=admin_headers).json()
    assert s4_back["current_step"] == 4
    assert s4_back["proposal"]["status"] == "pending"

    # Re-advance to Step 5 and Step 6
    s5_again = client.post("/api/demo/step", params={"target_step": 5}, headers=admin_headers).json()
    assert s5_again["proposal"]["status"] in ("in_transit", "approved", "auto_approved")

    # 6. Execute simulated transfer -> inventory updated & shortage mitigated
    s6 = client.post("/api/demo/step", params={"target_step": 6}, headers=admin_headers).json()
    assert s6["current_step"] == 6
    assert s6["proposal"]["status"] == "completed"
    assert s6["target_status"]["current_stock"] > s2["target_status"]["current_stock"]
    assert s6["donor_status"]["current_stock"] < donor_before_transfer
    assert s6["impact"]["completed_impact"]["simulated_transfers_completed"] >= 1

    # Audit log contains complete story
    aud = client.get("/api/admin/audit", headers=admin_headers).json()["items"]
    actions = {a["action"] for a in aud}
    assert "DEMO_DEMAND_SPIKE_TRIGGERED" in actions
    assert "SIMULATED_TRANSFER_COMPLETED" in actions

    # 7. Reset restores exact baseline repeatability
    rst = client.post("/api/demo/reset", headers=admin_headers).json()
    assert rst["current_step"] == 0
    assert rst["is_active"] is False
    assert rst["target_status"]["severity"] in ("low", "moderate")
    assert rst["target_status"]["current_stock"] == baseline_target_stock


def test_copilot_relevant_intents_and_api_key_fallback_chain(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    hosp_headers = login_as(client, "hosp_vikram")

    # Diverse intents should NOT fall back into generic stockout dump
    cases = [
        ("hello", "greeting_or_help"),
        ("What pending transfers are ready?", "transfers_queue"),
        ("How is Krishna Valley CHC doing?", "facility_status"),
        ("How much Amoxicillin is available?", "medicine_stock"),
        ("Give me the network overview", "network_overview"),
        ("How does safety stock work?", "methodology"),
        ("Tell me a joke about bananas", "general_clarification"),
    ]
    for question, expected_intent in cases:
        resp = client.post(
            "/api/copilot/query",
            json={"question": question, "horizon_days": 7},
            headers=hosp_headers,
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["intent"] == expected_intent
        assert body["mode"] == "deterministic_grounded"

    # Configure private server-side primary + 2 fallback keys via environment variables
    monkeypatch.setenv("GEMINI_API_KEY", "test-primary-key-1")
    monkeypatch.setenv("GEMINI_API_KEY_FALLBACK_1", "test-fallback-key-2")
    monkeypatch.setenv("GEMINI_API_KEY_FALLBACK_2", "test-fallback-key-3")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.5-flash-lite")

    # Simulate Primary=429, Fallback 1=503, Fallback 2=200 OK
    import httpx

    seen_keys: list[str] = []

    class FakeResp:
        def __init__(self, status_code: int, text: str = ""):
            self.status_code = status_code
            self._text = text

        def json(self) -> dict:
            return {"candidates": [{"content": {"parts": [{"text": self._text}]}}]}

    def fake_post(url: str, headers: dict, json: dict, timeout: float):  # noqa: A002
        key = headers["x-goog-api-key"]
        seen_keys.append(key)
        if key == "test-primary-key-1":
            return FakeResp(429)
        if key == "test-fallback-key-2":
            return FakeResp(503)
        if key == "test-fallback-key-3":
            assert any("Krishna Valley" in p["text"] for c in json["contents"] for p in c["parts"])
            return FakeResp(200, "Krishna Valley CHC currently needs urgent attention for Ceftriaxone 1g Injection.")
        return FakeResp(401)

    monkeypatch.setattr(httpx, "post", fake_post)

    q_resp = client.post(
        "/api/copilot/query",
        json={
            "question": "How is Krishna Valley CHC doing?",
            "horizon_days": 7,
            "history": [{"role": "user", "text": "hi"}],
        },
        headers=hosp_headers,
    )
    assert q_resp.status_code == 200
    q_body = q_resp.json()
    assert seen_keys == ["test-primary-key-1", "test-fallback-key-2", "test-fallback-key-3"]
    assert q_body["mode"] == "gemini_grounded"
    assert "Krishna Valley CHC" in q_body["answer"]
    # Ensure no API key strings or internal key slot leaks in API response
    assert "test-primary" not in str(q_body)
    assert "test-fallback" not in str(q_body)

    # If all 3 keys fail, gracefully fall back to deterministic grounded answer
    monkeypatch.setattr(httpx, "post", lambda *args, **kwargs: FakeResp(429))
    fallback_resp = client.post(
        "/api/copilot/query",
        json={"question": "How is Krishna Valley CHC doing?", "horizon_days": 7},
        headers=hosp_headers,
    )
    assert fallback_resp.status_code == 200
    fb_body = fallback_resp.json()
    assert fb_body["mode"] == "deterministic_grounded"
    assert "Krishna Valley CHC" in fb_body["answer"]


def test_two_stage_transfer_in_transit_history_and_alert_resolution(client: TestClient) -> None:
    admin_headers = login_as(client, "admin_ananya")

    # 1. Verify seeded facilities, movements, and alerts contain zero "(Synthetic)" suffix
    facs = client.get("/api/inventory/facilities", headers=admin_headers).json()
    assert all("(Synthetic)" not in f["name"] for f in facs)

    movements = client.get("/api/inventory/movements", params={"limit": 15}, headers=admin_headers).json()
    assert movements
    assert all("Synthetic" not in (m.get("reason") or "") for m in movements)
    assert all("synthetic" not in (m.get("reason") or "").lower() for m in movements)
    assert any(m["reason"] == "Opening Stock – Central Medical Store" for m in movements)
    assert all(m.get("unit") for m in movements)

    # 2. Find a critical stockout alert and generate matching redistribution proposal
    # Overview synchronizes derived alerts; listing them is a cheap read-only operation.
    overview = client.get("/api/overview", headers=admin_headers)
    assert overview.status_code == 200
    alerts_before = client.get("/api/alerts", headers=admin_headers).json()
    assert all("(Synthetic)" not in a["message"] for a in alerts_before)
    crit_alert = next(a for a in alerts_before if a["category"] == "stockout_risk" and a["severity"] == "critical")

    gen = client.post("/api/redistribution/generate", json={"horizon_days": 7}, headers=admin_headers).json()["items"]
    prop = next(
        (p for p in gen if p["recipient_facility_id"] == crit_alert["facility_id"] and p["medicine_id"] == crit_alert["medicine_id"]),
        gen[0],
    )
    donor_id = prop["donor_facility_id"]
    rec_id = prop["recipient_facility_id"]
    med_id = prop["medicine_id"]
    qty = prop["proposed_quantity"]

    donor_before = client.get(
        "/api/inventory/balances",
        params={"facility_id": donor_id, "medicine_id": med_id},
        headers=admin_headers,
    ).json()["items"][0]["usable_stock"]
    rec_before = client.get(
        "/api/inventory/balances",
        params={"facility_id": rec_id, "medicine_id": med_id},
        headers=admin_headers,
    ).json()["items"][0]["usable_stock"]

    # 3. Stage 1: Approve -> transitions to IN_TRANSIT, deducts Sender stock, does NOT increment Receiver yet
    app_resp = client.post(
        f"/api/redistribution/proposals/{prop['id']}/approve",
        json={"reason": "Stage 1 dispatch verification"},
        headers=admin_headers,
    )
    assert app_resp.status_code == 200
    assert app_resp.json()["status"] == "in_transit"
    assert app_resp.json()["proposal"]["in_transit_qty"] == qty

    donor_bal_stage1 = client.get(
        "/api/inventory/balances",
        params={"facility_id": donor_id, "medicine_id": med_id},
        headers=admin_headers,
    ).json()["items"][0]
    rec_bal_stage1 = client.get(
        "/api/inventory/balances",
        params={"facility_id": rec_id, "medicine_id": med_id},
        headers=admin_headers,
    ).json()["items"][0]
    assert donor_bal_stage1["usable_stock"] == donor_before - qty
    assert donor_bal_stage1["in_transit_outbound"] == qty
    assert rec_bal_stage1["usable_stock"] == rec_before
    assert rec_bal_stage1["in_transit_inbound"] == qty

    # 4. Stage 2: Confirm Delivery -> transitions to COMPLETED, clears transit, updates Receiver & logs both movements
    deliv_resp = client.post(
        f"/api/redistribution/proposals/{prop['id']}/confirm-delivery",
        json={"reason": "Delivery signed by receiving pharmacist"},
        headers=admin_headers,
    )
    assert deliv_resp.status_code == 200
    assert deliv_resp.json()["status"] == "completed"

    donor_bal_stage2 = client.get(
        "/api/inventory/balances",
        params={"facility_id": donor_id, "medicine_id": med_id},
        headers=admin_headers,
    ).json()["items"][0]
    rec_bal_stage2 = client.get(
        "/api/inventory/balances",
        params={"facility_id": rec_id, "medicine_id": med_id},
        headers=admin_headers,
    ).json()["items"][0]
    assert donor_bal_stage2["usable_stock"] == donor_before - qty
    assert donor_bal_stage2["in_transit_outbound"] == 0
    assert rec_bal_stage2["usable_stock"] == rec_before + qty
    assert rec_bal_stage2["in_transit_inbound"] == 0

    latest_movs = client.get("/api/inventory/movements", params={"medicine_id": med_id, "limit": 6}, headers=admin_headers).json()
    assert any(m["facility_id"] == rec_id and m["movement_type"] == "transfer_in" and m["previous_qty"] == rec_before and m["new_qty"] == rec_before + qty and m.get("batch_number") for m in latest_movs)
    assert any(m["facility_id"] == donor_id and m["movement_type"] == "transfer_out" and m["previous_qty"] == donor_before and m["new_qty"] == donor_before - qty and m.get("batch_number") for m in latest_movs)

    # If Receiver new stock exceeds minReserve, any matching Critical Stockout Risk alert is auto-resolved
    if rec_bal_stage2["usable_stock"] > rec_bal_stage2["safety_stock"]:
        alerts_after = client.get("/api/alerts", headers=admin_headers).json()
        assert not any(
            a["category"] == "stockout_risk" and a["facility_id"] == rec_id and a["medicine_id"] == med_id
            for a in alerts_after
        )
