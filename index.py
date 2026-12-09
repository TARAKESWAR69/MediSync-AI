"""Vercel entrypoint: serve the FastAPI API and built Vite SPA on one origin."""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi import HTTPException
from fastapi.responses import FileResponse, JSONResponse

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


def _frontend_file(path: str) -> FileResponse:
    """Serve a built asset, or the SPA entrypoint for client-side routes."""
    dist = FRONTEND_DIST.resolve()
    candidate = (dist / path).resolve()
    if not candidate.is_relative_to(dist):
        raise HTTPException(status_code=404, detail="Not Found")
    if candidate.is_file():
        return FileResponse(candidate)
    # Extensionless GETs are browser navigations handled by the React app.
    if not Path(path).suffix:
        return FileResponse(dist / "index.html")
    raise HTTPException(status_code=404, detail="Not Found")


@app.get("/", include_in_schema=False)
async def frontend_root() -> FileResponse:
    return FileResponse(FRONTEND_DIST / "index.html")


@app.get("/{frontend_path:path}", include_in_schema=False)
async def frontend_route(frontend_path: str) -> FileResponse:
    """Serve static files and support React Router refreshes."""
    return _frontend_file(frontend_path)
