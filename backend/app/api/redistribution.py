"""Redistribution Optimizer, Approvals, and Transfer Execution API endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status

from app.auth.rbac import AuthenticatedUser, require_permission
from app.models.schemas import (
    GenerateRedistributionRequest,
    RedistributionProposalAction,
)
from app.services.redistribution import (
    complete_transfer,
    generate_redistribution_proposals,
    get_policy_settings,
    get_proposal_safety_check,
    list_proposals,
    list_transfer_history,
    review_proposal,
)


router = APIRouter(prefix="/api/redistribution", tags=["Redistribution & Approvals"])


@router.get("/proposals")
def get_proposals(
    status_filter: str | None = None,
    user: AuthenticatedUser = Depends(require_permission("redistribution:read")),
) -> dict[str, Any]:
    """List FEFO equity-aware redistribution proposals and policy state."""
    return {
        "policy": get_policy_settings(),
        "items": list_proposals(status_filter=status_filter),
    }


@router.post("/generate")
def generate_proposals(
    payload: GenerateRedistributionRequest,
    user: AuthenticatedUser = Depends(require_permission("redistribution:create")),
) -> dict[str, Any]:
    """Run FEFO & equity-aware redistribution optimizer and persist non-conflicting proposals."""
    created = generate_redistribution_proposals(
        horizon_days=payload.horizon_days,
        user=user,
        medicine_id=payload.medicine_id,
        facility_id=payload.facility_id,
        persist=True,
    )
    return {
        "generated_count": len(created),
        "auto_approved_count": sum(1 for c in created if c["status"] == "auto_approved"),
        "pending_count": sum(1 for c in created if c["status"] == "pending"),
        "policy": get_policy_settings(),
        "items": created,
    }


@router.post("/proposals/{proposal_id}/approve")
def approve_proposal(
    proposal_id: str,
    payload: RedistributionProposalAction,
    user: AuthenticatedUser = Depends(
        require_permission("redistribution:approve", "redistribution:approve_facility")
    ),
) -> dict[str, Any]:
    """Stage 1: Authorize a pending redistribution proposal and move sender stock into transit."""
    try:
        updated = review_proposal(proposal_id, "approved", payload.reason, user)
        return {"status": updated["status"], "proposal": updated}
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.post("/proposals/{proposal_id}/reject")
def reject_proposal(
    proposal_id: str,
    payload: RedistributionProposalAction,
    user: AuthenticatedUser = Depends(
        require_permission("redistribution:approve", "redistribution:approve_facility")
    ),
) -> dict[str, Any]:
    """Reject a pending redistribution proposal with audit reason."""
    try:
        updated = review_proposal(proposal_id, "rejected", payload.reason, user)
        return {"status": "rejected", "proposal": updated}
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.post("/proposals/{proposal_id}/complete")
@router.post("/proposals/{proposal_id}/confirm-delivery")
def execute_transfer(
    proposal_id: str,
    payload: RedistributionProposalAction,
    user: AuthenticatedUser = Depends(
        require_permission("redistribution:execute", "redistribution:execute_facility")
    ),
) -> dict[str, Any]:
    """Stage 2: Confirm delivery of an in-transit/approved transfer transactionally."""
    try:
        result = complete_transfer(proposal_id, payload.reason, user)
        return {
            **result,
            "notice": "Delivery confirmed and facility stock updated.",
        }
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.get("/proposals/{proposal_id}/safety-check")
def proposal_safety_check(
    proposal_id: str,
    user: AuthenticatedUser = Depends(require_permission("redistribution:read")),
) -> dict[str, Any]:
    """Inspect live before/after stockout risk for sender and receiver on a proposal."""
    try:
        return get_proposal_safety_check(proposal_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/transfers")
def get_transfer_history(
    user: AuthenticatedUser = Depends(require_permission("redistribution:read")),
) -> list[dict[str, Any]]:
    """Return completed simulated redistribution transfer logs."""
    return list_transfer_history()
