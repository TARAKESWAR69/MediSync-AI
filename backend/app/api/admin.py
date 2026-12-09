"""Administration, Auto-Approval Policy, Settings, Users, and Audit Trail endpoints."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.auth.rbac import ROLE_LABELS, AuthenticatedUser, require_permission
from app.db.connection import get_db
from app.models.schemas import (
    AutoApprovalToggleRequest,
    SettingsUpdateRequest,
    UserRoleUpdateRequest,
)
from app.services.audit import list_audit_events, record_audit_event
from app.services.redistribution import get_policy_settings


router = APIRouter(prefix="/api/admin", tags=["Administration"])


@router.get("/audit")
def get_audit_trail(
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    action: str | None = None,
    user: AuthenticatedUser = Depends(require_permission("audit:read")),
) -> dict[str, Any]:
    """Return immutable audit trail entries (facility-scoped for Hospital Admins)."""
    fac_scope = user.facility_id if user.role == "hospital_admin" else None
    return list_audit_events(limit=limit, offset=offset, facility_id=fac_scope, action=action)


@router.get("/settings")
def get_settings_endpoint(
    user: AuthenticatedUser = Depends(require_permission("overview:read")),
) -> dict[str, Any]:
    """Return policy and system configuration settings (read-only for non-admins)."""
    return {
        **get_policy_settings(),
        "safety_boundary": (
            "Emergency Auto-Approval modifies simulated approval statuses inside this prototype only. "
            "It never initiates physical medicine transfers or external purchase orders."
        ),
    }


@router.post("/auto-approval")
def toggle_emergency_auto_approval(
    payload: AutoApprovalToggleRequest,
    user: AuthenticatedUser = Depends(require_permission("admin:auto_approval")),
) -> dict[str, Any]:
    """Enable or disable Emergency Auto-Approval policy (Network Administrator only)."""
    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    with db.session(immediate=True) as conn:
        prev_row = conn.execute("SELECT value FROM app_settings WHERE key = 'emergency_auto_approval'").fetchone()
        prev_val = prev_row["value"] if prev_row else "false"
        new_val = "true" if payload.enabled else "false"

        conn.execute(
            """
            INSERT INTO app_settings (key, value, updated_by, updated_at)
            VALUES ('emergency_auto_approval', ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
            """,
            (new_val, user.username, now_iso),
        )
        if payload.max_units_cap is not None:
            conn.execute(
                """
                INSERT INTO app_settings (key, value, updated_by, updated_at)
                VALUES ('auto_approval_max_units', ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
                """,
                (str(payload.max_units_cap), user.username, now_iso),
            )

        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action="EMERGENCY_AUTO_APPROVAL_POLICY_CHANGED",
            entity_type="app_setting",
            entity_id="emergency_auto_approval",
            previous_state="ON" if prev_val == "true" else "OFF",
            new_state="ON" if payload.enabled else "OFF",
            reason=payload.reason,
            metadata={"max_units_cap": payload.max_units_cap},
        )

    return {
        "policy": get_policy_settings(),
        "message": (
            "Emergency Auto-Approval is now ON for eligible simulated emergency proposals."
            if payload.enabled
            else "Emergency Auto-Approval is now OFF. All redistribution proposals require human approval."
        ),
    }


@router.put("/settings")
def update_network_settings(
    payload: SettingsUpdateRequest,
    user: AuthenticatedUser = Depends(require_permission("admin:settings")),
) -> dict[str, Any]:
    """Update redistribution and forecasting thresholds (Network Administrator only)."""
    db = get_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    updates = {
        "auto_approval_max_units": payload.auto_approval_max_units,
        "min_transfer_shelf_life_days": payload.min_transfer_shelf_life_days,
        "forecast_default_horizon": payload.forecast_default_horizon,
        "equity_priority_weight": payload.equity_priority_weight,
    }
    with db.session(immediate=True) as conn:
        for k, v in updates.items():
            if v is None:
                continue
            conn.execute(
                """
                INSERT INTO app_settings (key, value, updated_by, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
                """,
                (k, str(v), user.username, now_iso),
            )
        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action="SYSTEM_SETTINGS_UPDATED",
            entity_type="app_settings",
            entity_id="network-config",
            new_state="updated",
            reason=payload.reason,
            metadata={k: v for k, v in updates.items() if v is not None},
        )
    return {"policy": get_policy_settings()}


@router.get("/users")
def list_users(
    user: AuthenticatedUser = Depends(require_permission("admin:users")),
) -> list[dict[str, Any]]:
    """List user accounts without exposing password hashes."""
    db = get_db()
    with db.read_only() as conn:
        rows = conn.execute(
            """
            SELECT u.id, u.username, u.full_name, u.email, u.role, u.facility_id,
                   f.name AS facility_name, u.is_active, u.is_demo_account, u.created_at
            FROM users u
            LEFT JOIN facilities f ON u.facility_id = f.id
            ORDER BY u.created_at ASC
            """
        ).fetchall()
    return [
        {
            **dict(r),
            "role_label": ROLE_LABELS.get(r["role"], r["role"]),
            "is_active": bool(r["is_active"]),
            "is_demo_account": bool(r["is_demo_account"]),
        }
        for r in rows
    ]


@router.put("/users/{target_user_id}")
def update_user_role(
    target_user_id: str,
    payload: UserRoleUpdateRequest,
    user: AuthenticatedUser = Depends(require_permission("admin:users")),
) -> dict[str, Any]:
    """Update a user's role, facility scope, or active status (Network Administrator only)."""
    if target_user_id == user.id and not payload.is_active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot deactivate your own active admin account.")

    db = get_db()
    with db.session(immediate=True) as conn:
        existing = conn.execute("SELECT * FROM users WHERE id = ?", (target_user_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="User not found.")
        conn.execute(
            "UPDATE users SET role = ?, is_active = ?, facility_id = ? WHERE id = ?",
            (payload.role, 1 if payload.is_active else 0, payload.facility_id, target_user_id),
        )
        record_audit_event(
            conn,
            user_id=user.id,
            username=user.username,
            role=user.role,
            action="USER_ROLE_UPDATED",
            entity_type="user",
            entity_id=target_user_id,
            previous_state=f"role={existing['role']},active={bool(existing['is_active'])}",
            new_state=f"role={payload.role},active={payload.is_active}",
            reason=payload.reason,
        )
    return {"status": "updated", "user_id": target_user_id, "role": payload.role, "is_active": payload.is_active}
