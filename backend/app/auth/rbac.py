"""Explicit Role-Based Access Control (RBAC) matrix and FastAPI dependencies."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.auth.security import decode_access_token
from app.db.connection import get_db


ROLE_PERMISSIONS: dict[str, set[str]] = {
    "network_admin": {
        "overview:read",
        "inventory:read",
        "inventory:write",
        "intelligence:read",
        "intelligence:run",
        "redistribution:read",
        "redistribution:create",
        "redistribution:approve",
        "redistribution:execute",
        "procurement:read",
        "procurement:create",
        "simulations:run",
        "copilot:query",
        "alerts:read",
        "alerts:resolve",
        "audit:read",
        "data_quality:resolve",
        "admin:settings",
        "admin:auto_approval",
        "admin:users",
        "demo:control",
    },
    "hospital_admin": {
        "overview:read",
        "inventory:read",
        "intelligence:read",
        "redistribution:read",
        "redistribution:approve_facility",
        "redistribution:execute_facility",
        "procurement:read",
        "simulations:run",
        "copilot:query",
        "alerts:read",
        "alerts:resolve",
        "audit:read",
        "demo:control",
    },
    "pharmacist": {
        "overview:read",
        "inventory:read",
        "inventory:write",
        "intelligence:read",
        "redistribution:read",
        "procurement:read",
        "copilot:query",
        "alerts:read",
        "alerts:resolve",
        "data_quality:resolve",
    },
    "supply_chain_manager": {
        "overview:read",
        "inventory:read",
        "intelligence:read",
        "intelligence:run",
        "redistribution:read",
        "redistribution:create",
        "redistribution:approve",
        "redistribution:execute",
        "procurement:read",
        "procurement:create",
        "simulations:run",
        "copilot:query",
        "alerts:read",
        "alerts:resolve",
        "audit:read",
        "demo:control",
    },
}

ROLE_LABELS: dict[str, str] = {
    "network_admin": "Network Administrator",
    "hospital_admin": "Hospital Administrator",
    "pharmacist": "Pharmacist",
    "supply_chain_manager": "Supply Chain Manager",
}


@dataclass(frozen=True)
class AuthenticatedUser:
    id: str
    username: str
    full_name: str
    email: str
    role: str
    facility_id: str | None
    is_demo_account: bool
    permissions: frozenset[str]


_bearer_scheme = HTTPBearer(auto_error=False)


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
) -> AuthenticatedUser:
    """Validate Bearer JWT and return active user from database."""
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication credentials were not provided.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        payload = decode_access_token(credentials.credentials)
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired. Please sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except jwt.InvalidTokenError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    db = get_db()
    with db.read_only() as conn:
        row = conn.execute(
            """
            SELECT id, username, full_name, email, role, facility_id, is_active, is_demo_account
            FROM users WHERE id = ?
            """,
            (payload["sub"],),
        ).fetchone()

    if row is None or not row["is_active"]:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account not found or disabled.",
        )

    role = row["role"]
    perms = frozenset(ROLE_PERMISSIONS.get(role, set()))
    return AuthenticatedUser(
        id=row["id"],
        username=row["username"],
        full_name=row["full_name"],
        email=row["email"],
        role=role,
        facility_id=row["facility_id"],
        is_demo_account=bool(row["is_demo_account"]),
        permissions=perms,
    )


def require_permission(*required: str) -> Callable[[AuthenticatedUser], AuthenticatedUser]:
    """Dependency factory enforcing that the authenticated user has at least one required permission."""

    def dependency(user: AuthenticatedUser = Depends(get_current_user)) -> AuthenticatedUser:
        if not any(perm in user.permissions for perm in required):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{ROLE_LABELS.get(user.role, user.role)}' lacks permission: {', '.join(required)}.",
            )
        return user

    return dependency


def require_roles(*roles: str) -> Callable[[AuthenticatedUser], AuthenticatedUser]:
    """Dependency factory enforcing an explicit allowlist of roles."""

    def dependency(user: AuthenticatedUser = Depends(get_current_user)) -> AuthenticatedUser:
        if user.role not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This operation requires a different role.",
            )
        return user

    return dependency
