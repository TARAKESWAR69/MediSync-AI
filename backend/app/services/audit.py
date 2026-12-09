"""Immutable audit trail service using backend-generated UTC timestamps."""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any

from app.db.connection import get_db


def record_audit_event(
    conn: sqlite3.Connection,
    *,
    user_id: str,
    username: str,
    role: str,
    action: str,
    entity_type: str,
    entity_id: str,
    reason: str,
    facility_id: str | None = None,
    medicine_id: str | None = None,
    quantity: int | None = None,
    previous_state: str | None = None,
    new_state: str | None = None,
    was_auto_approved: bool = False,
    metadata: dict[str, Any] | None = None,
) -> str:
    """Insert an append-only audit record inside the caller's transaction."""
    event_id = f"AUD-{uuid.uuid4().hex[:12].upper()}"
    created_at = datetime.now(timezone.utc).isoformat()
    conn.execute(
        """
        INSERT INTO audit_events (
            id, user_id, username, role, action, entity_type, entity_id,
            facility_id, medicine_id, quantity, previous_state, new_state,
            reason, was_auto_approved, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            event_id,
            user_id,
            username,
            role,
            action,
            entity_type,
            entity_id,
            facility_id,
            medicine_id,
            quantity,
            previous_state,
            new_state,
            reason,
            1 if was_auto_approved else 0,
            json.dumps(metadata or {}),
            created_at,
        ),
    )
    return event_id


def list_audit_events(
    limit: int = 100,
    offset: int = 0,
    facility_id: str | None = None,
    action: str | None = None,
) -> dict[str, Any]:
    """Retrieve paginated audit trail entries with optional filters."""
    db = get_db()
    clauses: list[str] = []
    params: list[Any] = []
    if facility_id:
        clauses.append("a.facility_id = ?")
        params.append(facility_id)
    if action:
        clauses.append("a.action = ?")
        params.append(action)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with db.read_only() as conn:
        total = conn.execute(f"SELECT COUNT(*) FROM audit_events a {where_sql}", params).fetchone()[0]
        rows = conn.execute(
            f"""
            SELECT a.*, f.name AS facility_name, m.generic_name AS medicine_name
            FROM audit_events a
            LEFT JOIN facilities f ON a.facility_id = f.id
            LEFT JOIN medicines m ON a.medicine_id = m.id
            {where_sql}
            ORDER BY a.created_at DESC
            LIMIT ? OFFSET ?
            """,
            [*params, limit, offset],
        ).fetchall()

    items = []
    for r in rows:
        item = dict(r)
        item["was_auto_approved"] = bool(item["was_auto_approved"])
        try:
            item["metadata"] = json.loads(item.pop("metadata_json") or "{}")
        except json.JSONDecodeError:
            item["metadata"] = {}
        items.append(item)
    return {"total": total, "items": items}
