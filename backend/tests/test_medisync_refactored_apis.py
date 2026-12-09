"""Tests validating MediSync AI refactored plain-language API payloads."""

from __future__ import annotations

from fastapi.testclient import TestClient
from auth_helper import login_as


def test_overview_and_expiry_and_shortages_plain_language_fields(client: TestClient) -> None:
    headers = login_as(client, "admin_ananya")

    # 1. Health endpoint reflects MediSync AI branding
    health = client.get("/api/health").json()
    assert health["product"] == "MediSync AI"

    # 2. Overview returns 4 KPI values, facility_health_summary, and structured priority actions
    ov = client.get("/api/overview", headers=headers).json()
    nh = ov["network_health"]
    assert nh["facilities_monitored"] == 24
    assert "shortage_alerts" in nh
    assert "medicines_needing_attention" in nh
    assert "pending_transfers" in nh
    fhs = ov["facility_health_summary"]
    assert fhs["healthy"] + fhs["needs_attention"] + fhs["critical"] == 24
    if ov["priority_actions"]:
        act = ov["priority_actions"][0]
        assert "affected_medicine" in act
        assert "affected_facility" in act
        assert act["target_section"] in ("transfers", "inventory", "shortages", "more")

    # 3. Expiry rescue includes within_30_days KPIs and human-readable recommendations
    exp = client.get("/api/procurement/expiry-rescue", params={"within_days": 60}, headers=headers).json()
    assert "within_30_days_count" in exp
    assert "within_30_days_value_at_risk_inr" in exp
    assert "transferable_batches_count" in exp
    b = exp["batches"][0]
    assert b["recommended_action"] in ("Review transfer", "Find a recipient", "Monitor", "No action needed")
    assert "fefo_explanation" in b
    assert "safety_constraints" in b

    # 4. Inventory balances include stock_status & days_remaining
    bal = client.get("/api/inventory/balances", params={"limit": 10}, headers=headers).json()["items"][0]
    assert bal["stock_status"] in ("Critical", "Low", "Watch", "Healthy")
    assert "days_remaining" in bal
    assert "expiry_concern" in bal

    # 5. Overview includes AI Immediate Attention, shortage split, low inventory, and redistribution plan
    assert "immediate_attention" in ov
    ia = ov["immediate_attention"]
    assert isinstance(ia["needs_immediate_attention"], bool)
    assert ia["urgency_level"] in ("immediate_action", "watch_advised", "all_clear")
    assert "active_shortages_now" in ia["counts"]
    assert "upcoming_shortages_soon" in ia["counts"]
    assert "low_inventory_count" in ia["counts"]
    assert "ready_redistribution_count" in ia["counts"]

    assert "shortage_outlook" in ov
    assert "immediate_shortages" in ov["shortage_outlook"]
    assert "upcoming_shortages" in ov["shortage_outlook"]
    assert "low_inventory_summary" in ov
    assert "redistribution_plan" in ov
    assert "ai_brief" in ov
    assert ov["ai_brief"]["mode"] == "deterministic_grounded"

    # 6. Overview continues to work cleanly after redistribution proposals exist
    gen = client.post("/api/redistribution/generate", json={"horizon_days": 7}, headers=headers)
    assert gen.status_code == 200
    ov2 = client.get("/api/overview", headers=headers)
    assert ov2.status_code == 200
    ov2_json = ov2.json()
    assert ov2_json["network_health"]["pending_transfers"] >= 1
    assert len(ov2_json["redistribution_plan"]) >= 1
    move = ov2_json["redistribution_plan"][0]
    assert move["medicine_name"]
    assert move["from_short_name"]
    assert move["to_short_name"]
    assert move["quantity"] > 0

    # 7. Dashboard AI Brief endpoint supports deterministic fallback and Gemini grounded JSON
    brief_det = client.post(
        "/api/overview/ai-brief",
        json={"horizon_days": 7, "language": "en", "force_refresh": True},
        headers=headers,
    )
    assert brief_det.status_code == 200
    assert brief_det.json()["mode"] == "deterministic_grounded"
    assert "shortages_now_and_upcoming" in brief_det.json()
    assert "inventory_status_summary" in brief_det.json()
    assert "redistribution_guidance" in brief_det.json()


def test_overview_ai_brief_gemini_grounded(client: TestClient, monkeypatch) -> None:
    import json as json_mod
    import httpx

    headers = login_as(client, "admin_ananya")
    monkeypatch.setenv("GEMINI_API_KEY", "test-dashboard-gemini-key")

    class FakeResp:
        status_code = 200

        def json(self) -> dict:
            payload = {
                "verdict_headline": "Immediate action needed for critical antibiotics.",
                "shortages_now_and_upcoming": "Barh Block PHC has critical Amoxicillin shortage now.",
                "inventory_status_summary": "Low inventory flagged across rural PHCs.",
                "redistribution_guidance": "Transfer 62 capsules of Amoxicillin from Hooghly Medical Centre to Barh Block PHC.",
                "top_actions": [
                    "Dispatch Amoxicillin to Barh Block PHC.",
                    "Review ORS WHO Formula Sachet stock.",
                    "Approve pending transfers.",
                ],
            }
            return {"candidates": [{"content": {"parts": [{"text": json_mod.dumps(payload)}]}}]}

    monkeypatch.setattr(httpx, "post", lambda *args, **kwargs: FakeResp())

    resp = client.post(
        "/api/overview/ai-brief",
        json={"horizon_days": 7, "language": "en", "force_refresh": True},
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["mode"] == "gemini_grounded"
    assert "Amoxicillin" in body["redistribution_guidance"]
    assert len(body["top_actions"]) == 3

    # Verify missing medicine name guard restores medicine-named text
    class VagueResp:
        status_code = 200

        def json(self) -> dict:
            payload = {
                "verdict_headline": "Immediate attention needed.",
                "shortages_now_and_upcoming": "Chomu Rural PHC has 12 sachets left.",
                "inventory_status_summary": "15 items are below safe reserve.",
                "redistribution_guidance": "Send 52 sachets from Metro Apex Hospital to Chomu Rural PHC.",
                "top_actions": ["Send stock immediately."],
            }
            return {"candidates": [{"content": {"parts": [{"text": json_mod.dumps(payload)}]}}]}

    monkeypatch.setattr(httpx, "post", lambda *args, **kwargs: VagueResp())
    vague_resp = client.post(
        "/api/overview/ai-brief",
        json={"horizon_days": 7, "language": "en", "force_refresh": True},
        headers=headers,
    )
    assert vague_resp.status_code == 200
    vbody = vague_resp.json()
    assert "ORS" in vbody["shortages_now_and_upcoming"] or "Amoxicillin" in vbody["shortages_now_and_upcoming"]
    assert "ORS" in vbody["redistribution_guidance"] or "Amoxicillin" in vbody["redistribution_guidance"]
