"""Vercel entrypoint: serve the FastAPI API and built Vite SPA on one origin."""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent
BACKEND_DIR = ROOT / "backend"
FRONTEND_DIST = ROOT / "frontend" / "dist"

# The existing backend imports its package as "app" from backend/.
sys.path.insert(0, str(BACKEND_DIR))

from app.main import create_app  # noqa: E402

app = create_app()


@app.api_route(
    "/api",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    include_in_schema=False,
)
@app.api_route(
    "/api/{api_path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    include_in_schema=False,
)
async def unknown_api_route(api_path: str = "") -> JSONResponse:
    """Keep unknown API paths as JSON 404s instead of serving the SPA."""
    return JSONResponse(status_code=404, content={"detail": "Not Found"})


# API routes and explicit API 404s are registered before the SPA mount.
# html=True serves index.html for React Router navigation and page refreshes.
app.mount(
    "/",
    StaticFiles(directory=str(FRONTEND_DIST), html=True, check_dir=False),
    name="frontend",
)
