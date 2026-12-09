"""Authentication, Demo Access, and RBAC inspection endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status

from app.auth.rbac import (
    ROLE_LABELS,
    ROLE_PERMISSIONS,
    AuthenticatedUser,
    get_current_user,
)
from app.auth.security import create_access_token, verify_password
from app.db.connection import get_db
from app.db.seed import DEMO_USERS
from app.models.schemas import (
    DemoAccountInfo,
    DemoLoginRequest,
    LoginRequest,
    TokenResponse,
    UserProfile,
)
from app.services.audit import record_audit_event


router = APIRouter(prefix="/api/auth", tags=["Authentication"])

_DEMO_DESCRIPTIONS = {
    "network_admin": "Full national visibility, user & role governance, and Emergency Auto-Approval policy control.",
    "hospital_admin": "Facility-level operational visibility and transfer approvals scoped to Krishna Valley CHC (Vijayawada).",
    "pharmacist": "Batch inventory, expiry inspection, stock adjustments, and data quality resolution at Kaveri Clinical Institute.",
    "supply_chain_manager": "Network-wide forecasting, redistribution optimization, procurement planning, and what-if simulations.",
}


def _build_user_profile(row: dict, facility_name: str | None = None) -> UserProfile:
    role = row["role"]
    perms = sorted(ROLE_PERMISSIONS.get(role, set()))
    return UserProfile(
        id=row["id"],
        username=row["username"],
        full_name=row["full_name"],
        email=row["email"],
        role=role,
        role_label=ROLE_LABELS.get(role, role),
        facility_id=row["facility_id"],
        facility_name=facility_name,
        is_demo_account=bool(row["is_demo_account"]),
        permissions=perms,
    )


@router.get("/demo-accounts", response_model=list[DemoAccountInfo])
def list_demo_accounts() -> list[DemoAccountInfo]:
    """Return synthetic demo persona metadata for judge evaluation (no secrets/real PII)."""
    db = get_db()
    with db.read_only() as conn:
        fac_rows = conn.execute("SELECT id, name FROM facilities").fetchall()
        fac_map = {r["id"]: r["name"] for r in fac_rows}

    return [
        DemoAccountInfo(
            username=u["username"],
            full_name=u["full_name"],
            role=u["role"],  # type: ignore[arg-type]
            role_label=ROLE_LABELS[u["role"]],
            facility_id=u["facility_id"],
            facility_name=fac_map.get(u["facility_id"]) if u["facility_id"] else "All Network Facilities",
            demo_password=u["plain_password"],
            description=_DEMO_DESCRIPTIONS[u["role"]],
        )
        for u in DEMO_USERS
    ]


@router.post("/login", response_model=TokenResponse)
def login(payload: LoginRequest) -> TokenResponse:
    """Authenticate user credentials with Argon2id password verification."""
    db = get_db()
    with db.session(immediate=False, bump_cache=False) as conn:
        row = conn.execute(
            """
            SELECT u.*, f.name AS facility_name
            FROM users u
            LEFT JOIN facilities f ON u.facility_id = f.id
            WHERE u.username = ?
            """,
            (payload.username.strip(),),
        ).fetchone()

        if row is None or not row["is_active"] or not verify_password(payload.password, row["password_hash"]):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid username or password.",
            )

        token, exp = create_access_token(
            user_id=row["id"],
            username=row["username"],
            role=row["role"],
            facility_id=row["facility_id"],
        )
        record_audit_event(
            conn,
            user_id=row["id"],
            username=row["username"],
            role=row["role"],
            action="USER_LOGIN",
            entity_type="session",
            entity_id=row["id"],
            reason="Authenticated via password login.",
        )

    return TokenResponse(
        access_token=token,
        expires_at=exp.isoformat(),
        user=_build_user_profile(dict(row), row["facility_name"]),
    )


@router.post("/demo-login", response_model=TokenResponse)
def instant_demo_login(payload: DemoLoginRequest) -> TokenResponse:
    """Instant Demo Access for synthetic judge demo accounts only."""
    db = get_db()
    with db.session(immediate=False, bump_cache=False) as conn:
        row = conn.execute(
            """
            SELECT u.*, f.name AS facility_name
            FROM users u
            LEFT JOIN facilities f ON u.facility_id = f.id
            WHERE u.username = ? AND u.is_demo_account = 1 AND u.is_active = 1
            """,
            (payload.username.strip(),),
        ).fetchone()

        if row is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Demo account not found or disabled.",
            )

        token, exp = create_access_token(
            user_id=row["id"],
            username=row["username"],
            role=row["role"],
            facility_id=row["facility_id"],
        )
        record_audit_event(
            conn,
            user_id=row["id"],
            username=row["username"],
            role=row["role"],
            action="INSTANT_DEMO_LOGIN",
            entity_type="session",
            entity_id=row["id"],
            reason="Entered via Instant Demo Access (synthetic prototype session).",
        )

    return TokenResponse(
        access_token=token,
        expires_at=exp.isoformat(),
        user=_build_user_profile(dict(row), row["facility_name"]),
    )


@router.get("/me", response_model=UserProfile)
def get_me(user: AuthenticatedUser = Depends(get_current_user)) -> UserProfile:
    """Return currently authenticated user profile and resolved backend permissions."""
    db = get_db()
    fac_name = None
    if user.facility_id:
        with db.read_only() as conn:
            row = conn.execute("SELECT name FROM facilities WHERE id = ?", (user.facility_id,)).fetchone()
            fac_name = row["name"] if row else None

    return UserProfile(
        id=user.id,
        username=user.username,
        full_name=user.full_name,
        email=user.email,
        role=user.role,  # type: ignore[arg-type]
        role_label=ROLE_LABELS.get(user.role, user.role),
        facility_id=user.facility_id,
        facility_name=fac_name,
        is_demo_account=user.is_demo_account,
        permissions=sorted(user.permissions),
    )


@router.get("/permissions")
def get_permission_matrix(user: AuthenticatedUser = Depends(get_current_user)) -> dict:
    """Expose the backend RBAC matrix transparently for administration and auditing."""
    return {
        "current_role": user.role,
        "roles": {
            role: {
                "label": ROLE_LABELS[role],
                "permissions": sorted(perms),
            }
            for role, perms in ROLE_PERMISSIONS.items()
        },
    }
