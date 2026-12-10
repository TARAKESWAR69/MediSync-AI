"""Regressions for deterministic, context-specific supply planning."""

import pytest
from auth_helper import login_as

from app.services import copilot
from app.services.copilot_query import extract_horizon


@pytest.mark.parametrize(("question", "expected"), [
    ("in 11 days", 11),
    ("14-day risk", 14),
    ("in 21 days", 14),
    ("tomorrow", 1),
    ("in 24 hours", 1),
    ("general inventory", 7),
])
def test_planning_window(question, expected):
    assert extract_horizon(question, 7) == expected


def test_offline_query_uses_facility_and_medicine(client, monkeypatch):
    def unexpected_snapshot(**kwargs):
        pytest.fail("The optional provider snapshot should be skipped without keys")

    monkeypatch.setattr(copilot, "_build_grounding_snapshot", unexpected_snapshot)
    headers = login_as(client, "admin_ananya")
    facilities = client.get("/api/inventory/facilities", headers=headers).json()
    facility = next(f for f in facilities if "Krishna Valley" in f["name"])
    question = f"How much Amoxicillin is available at {facility['name']} in 11 days?"
    response = client.post("/api/copilot/query", headers=headers, json={"question": question})
    assert response.status_code == 200
    result = response.json()
    assert result["mode"] == "deterministic_grounded"
    assert result["intent"] == "medicine_stock"
    assert result["horizon_days"] == 11
    assert result["citations"]
    assert {row["facility_id"] for row in result["citations"]} == {facility["id"]}
    followup = client.post("/api/copilot/query", headers=headers, json={
        "question": "What about in 3 days?",
        "history": [{"role": "user", "text": question}, {"role": "assistant", "text": result["answer"]}],
    })
    assert followup.status_code == 200
    assert followup.json()["horizon_days"] == 3
    assert followup.json()["intent"] == "medicine_stock"
    assert followup.json()["citations"] == result["citations"]
    assert client.post("/api/copilot/query", headers=headers, json={"question": "  "}).status_code == 422
