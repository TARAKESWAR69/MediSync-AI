"""Smart Alerts & Escalation Notification Centre endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status

from app.auth.rbac import AuthenticatedUser, require_permission
from app.models.schemas import AlertActionRequest
from app.services.alerts import sync_and_list_alerts, update_alert_status


router = APIRouter(prefix="/api/alerts", tags=["Alerts"])


@router.get("")
def get_alerts(
    include_resolved: bool = False,
    user: AuthenticatedUser = Depends(require_permission("alerts:read")),
) -> list[dict[str, Any]]:
    """Return deduplicated, role-aware operational alerts."""
    return sync_and_list_alerts(user, include_resolved=include_resolved)


@router.post("/{alert_id}/status")
def act_on_alert(
    alert_id: str,
    payload: AlertActionRequest,
    user: AuthenticatedUser = Depends(require_permission("alerts:resolve")),
) -> dict[str, Any]:
    """Acknowledge or resolve an operational alert."""
    try:
        return update_alert_status(alert_id, payload.status, payload.note, user)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
