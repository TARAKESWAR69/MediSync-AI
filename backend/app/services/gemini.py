"""Shared transport for optional Gemini explanations and structured briefs."""

from collections.abc import Iterator
from time import monotonic
from typing import Any

import httpx

from app.config import get_settings


_PLACEHOLDER_KEYS = {"", "your_api_key", "your-api-key", "changeme", "none", "null"}


def _is_usable_key(raw: str | None) -> bool:
    if not raw:
        return False
    val = raw.strip()
    return bool(val) and val.lower() not in _PLACEHOLDER_KEYS


def resolve_key_chain() -> tuple[list[str], str]:
    """Return ordered deduplicated server-side API keys [primary, fallback1, fallback2] and model."""
    settings = get_settings()
    chain: list[str] = []
    seen: set[str] = set()

    for raw in (
        settings.gemini_api_key,
        settings.gemini_api_key_fallback_1,
        settings.gemini_api_key_fallback_2,
    ):
        candidate = str(raw or "").strip()
        if _is_usable_key(candidate) and candidate not in seen:
            seen.add(candidate)
            chain.append(candidate)

    model = settings.gemini_model.strip() or "gemini-3.5-flash-lite"
    return chain, model


def candidate_texts(
    payload: dict[str, Any], keys: list[str], configured_model: str
) -> Iterator[str]:
    """Yield usable replies in priority order, within the frontend request budget."""
    deadline = monotonic() + 12
    models = dict.fromkeys((configured_model, "gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-flash-latest"))
    for model in models:
        for key in keys:
            remaining = deadline - monotonic()
            if remaining <= 0:
                return
            try:
                response = httpx.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                    headers={"x-goog-api-key": key, "Content-Type": "application/json"},
                    json=payload,
                    timeout=min(4.0, remaining),
                )
                if response.status_code != 200:
                    continue
                data = response.json()
            except (httpx.RequestError, ValueError):
                continue
            match data:
                case {"candidates": [{"content": {"parts": list(parts)}}, *_]}:
                    text = "".join(part["text"] for part in parts
                                   if isinstance(part, dict) and isinstance(part.get("text"), str)).strip()
                    if text:
                        yield text
