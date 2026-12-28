"""GNU ld Linker Script (.ld) upload, live-edit analysis, and demo endpoints."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, File, HTTPException, Query, UploadFile

from app.api import read_and_validate_upload
from app.config import DATA_DIR
from app.core.linker_parser import LinkerParseError, parse_linker_script
from app.schemas.linker import LinkerAnalyzeResponse, LinkerTextRequest

router = APIRouter(prefix="/linker", tags=["linker"])

ALLOWED_LD_EXTENSIONS: frozenset[str] = frozenset({".ld", ".lds", ".txt"})


@router.post("/analyze", response_model=LinkerAnalyzeResponse)
async def analyze_linker_file(file: UploadFile = File(...)) -> LinkerAnalyzeResponse:
    """Upload and validate a GNU ld (.ld) Linker Script."""
    content, filename = await read_and_validate_upload(
        file,
        allowed_extensions=ALLOWED_LD_EXTENSIONS,
        field_label="file",
    )
    try:
        return parse_linker_script(content.decode("utf-8", errors="replace"), filename=filename)
    except LinkerParseError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/analyze-text", response_model=LinkerAnalyzeResponse)
def analyze_linker_text(payload: LinkerTextRequest) -> LinkerAnalyzeResponse:
    """Analyze edited Linker Script text live in the browser."""
    try:
        return parse_linker_script(payload.content, filename=payload.filename)
    except LinkerParseError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/demo", response_model=LinkerAnalyzeResponse)
def load_demo_linker(
    variant: Literal["valid", "overlap"] = Query(default="overlap"),
) -> LinkerAnalyzeResponse:
    """Load bundled synthetic STM32 Linker Script (clean or Bootloader overlap bug)."""
    fname = "synthetic_stm32f411.ld" if variant == "valid" else "synthetic_bootloader_overlap.ld"
    path = DATA_DIR / "samples" / fname
    if not path.is_file():
        raise HTTPException(status_code=404, detail=f"Sample linker script '{fname}' not found.")
    return parse_linker_script(path.read_text(encoding="utf-8"), filename=fname)
