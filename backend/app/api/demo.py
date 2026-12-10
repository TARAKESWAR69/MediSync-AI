"""Guided Live Hackathon Demonstration Mode endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query

from app.auth.rbac import AuthenticatedUser, require_permission
from app.services.demo_service import get_demo_status, reset_demo, step_demo, start_demo


router = APIRouter(prefix="/api/demo", tags=["Live Demonstration Mode"])


@router.get("/status")
def demo_status(
    user: AuthenticatedUser = Depends(require_permission("overview:read")),
) -> dict[str, Any]:
    """Return current guided demonstration progress and affected entity snapshots."""
    return get_demo_status()


@router.post("/start")
def demo_start(
    fast: bool = Query(default=False),
    user: AuthenticatedUser = Depends(require_permission("demo:control")),
) -> dict[str, Any]:
    """Start the guided demo, optionally skipping the baseline reseed for fast launch."""
    return start_demo(user, include_derived_metrics=not fast, reset_baseline=not fast)


@router.post("/step")
def demo_advance_step(
    target_step: int | None = Query(default=None, ge=1, le=6),
    user: AuthenticatedUser = Depends(require_permission("demo:control")),
) -> dict[str, Any]:
    """Advance the guided demonstration to the next stage (or a specified stage)."""
    return step_demo(user, auto_execute_step=target_step)


@router.post("/reset")
def demo_reset(
    user: AuthenticatedUser = Depends(require_permission("demo:control")),
) -> dict[str, Any]:
    """Reset the synthetic database back to exact reproducible baseline (seed=42)."""
    return reset_demo(user)

