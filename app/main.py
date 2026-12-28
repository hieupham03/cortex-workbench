"""FastAPI application entrypoint for ARM Cortex-M Firmware Workbench v2.0."""

from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from app.api import (
    routes_demo,
    routes_elf,
    routes_fault,
    routes_history,
    routes_hw,
    routes_linker,
    routes_report,
    routes_stack,
    routes_svd,
    routes_targets,
    routes_vector,
)
from app.config import STATIC_DIR, ensure_cache_dir

app = FastAPI(
    title="ARM Cortex-M Firmware Workbench",
    version="3.0.0",
    description="Local-first ARM Cortex-M ELF Map, Stack/Disasm, Linker, SVD Builder, Vector Auditor, Fault Decoder & Live Hardware Bridge.",
)

ensure_cache_dir()


@app.middleware("http")
async def _no_stale_static_cache(request: Request, call_next) -> Response:
    """Prevent Chromium heuristic caching from serving mismatched ES module versions."""
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.startswith("/static/js/") or path.startswith("/static/css/"):
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
    return response


app.include_router(routes_targets.router, prefix="/api/v1")
app.include_router(routes_elf.router, prefix="/api/v1")
app.include_router(routes_stack.router, prefix="/api/v1")
app.include_router(routes_linker.router, prefix="/api/v1")
app.include_router(routes_svd.router, prefix="/api/v1")
app.include_router(routes_vector.router, prefix="/api/v1")
app.include_router(routes_fault.router, prefix="/api/v1")
app.include_router(routes_hw.router, prefix="/api/v1")
app.include_router(routes_history.router, prefix="/api/v1")
app.include_router(routes_report.router, prefix="/api/v1")
app.include_router(routes_demo.router, prefix="/api/v1")

if STATIC_DIR.is_dir():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/", include_in_schema=False)
def serve_index() -> FileResponse:
    """Serve the build-free Workbench SPA."""
    return FileResponse(STATIC_DIR / "index.html")
