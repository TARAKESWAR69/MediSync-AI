"""MediFlow Copilot grounded natural-language assistant endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from app.auth.rbac import AuthenticatedUser, require_permission
from app.models.schemas import CopilotQueryRequest
from app.services.copilot import SUGGESTED_PROMPTS, answer_copilot_query


router = APIRouter(prefix="/api/copilot", tags=["MediFlow Copilot"])


@router.get("/prompts")
def get_suggested_prompts(
    user: AuthenticatedUser = Depends(require_permission("copilot:query")),
) -> list[str]:
    """Return helpful starter prompts grounded in supported supply-chain queries."""
    return SUGGESTED_PROMPTS


@router.post("/query")
def query_copilot(
    payload: CopilotQueryRequest,
    user: AuthenticatedUser = Depends(require_permission("copilot:query")),
) -> dict[str, Any]:
    """Answer natural-language operational questions strictly grounded in live intelligence."""
    history = [{"role": m.role, "text": m.text} for m in payload.history]
    return answer_copilot_query(
        payload.question,
        default_horizon=payload.horizon_days,
        history=history,
        language=payload.language,
    )
