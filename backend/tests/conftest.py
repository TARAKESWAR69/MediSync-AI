"""Pytest fixtures providing isolated temporary SQLite databases and TestClients."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@pytest.fixture(scope="function")
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Create a fresh isolated SQLite DB and FastAPI TestClient per test."""
    db_file = tmp_path / "test_medisync_ai.db"
    monkeypatch.setenv("MEDISYNC_ENV", "test")
    monkeypatch.setenv("MEDISYNC_DB_PATH", str(db_file))
    monkeypatch.setenv("MEDISYNC_JWT_SECRET", "test-only-ephemeral-secret-key-at-least-32-bytes")

    # Reset singleton db manager
    import app.db.connection as conn_mod
    conn_mod._default_db = None

    from app.main import create_app
    app = create_app()
    with TestClient(app) as tc:
        yield tc

    conn_mod._default_db = None


def login_as(client: TestClient, username: str) -> dict[str, str]:
    """Helper to authenticate as a synthetic demo account and return Auth headers."""
    resp = client.post("/api/auth/demo-login", json={"username": username})
    assert resp.status_code == 200, resp.text
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}
