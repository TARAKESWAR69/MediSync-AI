"""Password hashing (Argon2id) and JWT session token helpers."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

from app.config import get_settings


_ph = PasswordHasher(time_cost=2, memory_cost=65536, parallelism=2)


def hash_password(plain_password: str) -> str:
    """Hash a password using Argon2id."""
    return _ph.hash(plain_password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    """Verify a plaintext password against an Argon2id hash."""
    try:
        return _ph.verify(password_hash, plain_password)
    except (VerifyMismatchError, Exception):
        return False


def create_access_token(
    user_id: str,
    username: str,
    role: str,
    facility_id: str | None = None,
    expires_minutes: int | None = None,
) -> tuple[str, datetime]:
    """Create a signed HS256 JWT with explicit expiration."""
    settings = get_settings()
    ttl = expires_minutes or settings.medisync_token_expiry_minutes
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=ttl)
    payload: dict[str, Any] = {
        "sub": user_id,
        "username": username,
        "role": role,
        "facility_id": facility_id,
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    token = jwt.encode(payload, settings.medisync_jwt_secret, algorithm="HS256")
    return token, exp


def decode_access_token(token: str) -> dict[str, Any]:
    """Decode and validate JWT token signature and expiry."""
    settings = get_settings()
    return jwt.decode(
        token,
        settings.medisync_jwt_secret,
        algorithms=["HS256"],
        options={"require": ["sub", "username", "role", "exp"]},
    )
