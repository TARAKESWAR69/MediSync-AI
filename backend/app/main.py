"""MediSync AI — Complete Healthcare Supply Intelligence Platform API."""

from __future__ import annotations

import os
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from app.api import (
    admin,
    alerts,
    auth,
    copilot,
    demo,
    intelligence,
    inventory,
    network,
    overview,
    procurement,
    redistribution,
    simulations,
)
from app.auth.rbac import ROLE_PERMISSIONS, AuthenticatedUser
from app.config import get_settings
from app.db.connection import get_db
from app.db.seed import seed_database
from app.services.redistribution import generate_redistribution_proposals


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Ensure the schema, synthetic dataset, and initial proposals are ready on startup."""
    # Vercel starts a separate Python worker for concurrent API requests. Running
    # schema migrations and seed checks in every worker creates avoidable Turso
    # round trips and can race with live writes. The production database is
    # provisioned separately; keep request startup free of shared-DB mutations.
    if os.environ.get("VERCEL") == "1":
        yield
        return

    seed_database(force_reset=False)
    settings = get_settings()
    if settings.medisync_env != "test":
        db = get_db()
        with db.read_only() as conn:
            prop_count = conn.execute("SELECT COUNT(*) FROM redistribution_proposals").fetchone()[0]
        if prop_count == 0:
            system_user = AuthenticatedUser(
                id="usr-admin-01",
                username="admin_ananya",
                full_name="Dr. Ananya Sharma",
                email="ananya.sharma@medisync.demo",
                role="network_admin",
                facility_id=None,
                is_demo_account=True,
                permissions=frozenset(ROLE_PERMISSIONS["network_admin"]),
            )
            generate_redistribution_proposals(horizon_days=7, user=system_user, persist=True)
    yield


def create_app() -> FastAPI:
    """FastAPI application factory."""
    settings = get_settings()
    app = FastAPI(
        title="MediSync AI — Complete Healthcare Supply Intelligence Platform",
        description=(
            "Explainable, CPU-friendly healthcare supply-chain intelligence prototype for predicting "
            "and preventing essential medicine stockouts across synthetic Indian healthcare networks."
        ),
        version="2.0.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def add_security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        return response

    @app.get("/api/health", tags=["System"])
    def health_check() -> dict[str, str]:
        return {
            "status": "ok",
            "product": "MediSync AI",
            "subtitle": "Complete Healthcare Supply Intelligence Platform",
            "mode": "decision_support_prototype_synthetic_data",
        }

    app.include_router(auth.router)
    app.include_router(overview.router)
    app.include_router(inventory.router)
    app.include_router(intelligence.router)
    app.include_router(network.router)
    app.include_router(redistribution.router)
    app.include_router(procurement.router)
    app.include_router(simulations.router)
    app.include_router(copilot.router)
    app.include_router(alerts.router)
    app.include_router(admin.router)
    app.include_router(demo.router)

    return app


app = create_app()

