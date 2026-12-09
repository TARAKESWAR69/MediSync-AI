"""What-If Simulation Engine API endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from app.auth.rbac import AuthenticatedUser, require_permission
from app.models.schemas import SimulationRunRequest
from app.services.simulation import list_saved_simulations, run_what_if_simulation


router = APIRouter(prefix="/api/simulations", tags=["What-If Simulations"])


@router.get("/scenarios")
def get_saved_scenarios(
    user: AuthenticatedUser = Depends(require_permission("overview:read")),
) -> list[dict[str, Any]]:
    """Return saved non-destructive what-if scenario reports."""
    return list_saved_simulations()


@router.post("/run")
def run_simulation(
    payload: SimulationRunRequest,
    user: AuthenticatedUser = Depends(require_permission("simulations:run")),
) -> dict[str, Any]:
    """Execute a non-destructive what-if scenario without changing production inventory."""
    return run_what_if_simulation(payload, user)
