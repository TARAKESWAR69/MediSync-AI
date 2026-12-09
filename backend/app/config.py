"""Application configuration loaded from environment variables."""

from __future__ import annotations

import os
import secrets
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    """Typed configuration settings for MediSync AI."""

    model_config = SettingsConfigDict(
        env_file=str(BASE_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    medisync_env: str = "development"
    medisync_db_path: str = str(BASE_DIR / "data" / "medisync_ai.db")
    medisync_jwt_secret: str = ""
    medisync_token_expiry_minutes: int = 480
    medisync_cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    gemini_api_key: str = ""
    gemini_api_key_fallback_1: str = ""
    gemini_api_key_fallback_2: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"

    @property
    def db_path(self) -> Path:
        raw_env = os.environ.get("MEDISYNC_DB_PATH") or self.medisync_db_path
        raw = Path(raw_env)
        if not raw.is_absolute():
            return (BASE_DIR / raw).resolve()
        return raw

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.medisync_cors_origins.split(",") if o.strip()]


_EPHEMERAL_DEV_SECRET = secrets.token_urlsafe(48)


def get_settings() -> Settings:
    """Return application settings with safe ephemeral dev secret fallback."""
    if os.environ.get("MEDISYNC_ENV") == "test":
        settings = Settings(_env_file=None)
    else:
        settings = Settings()
    if not settings.medisync_jwt_secret:
        settings.medisync_jwt_secret = os.environ.get(
            "MEDISYNC_JWT_SECRET", _EPHEMERAL_DEV_SECRET
        )
    return settings
