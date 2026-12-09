"""Shared test authentication helper."""

from __future__ import annotations

from fastapi.testclient import TestClient


def login_as(client: TestClient, username: str) -> dict[str, str]:
    """Authenticate as a synthetic demo account and return Authorization headers."""
    resp = client.post("/api/auth/demo-login", json={"username": username})
    assert resp.status_code == 200, resp.text
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}
