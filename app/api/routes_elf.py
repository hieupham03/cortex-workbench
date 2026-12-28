"""ELF Memory Map and Binary Diff HTTP endpoints."""

from __future__ import annotations

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.api import read_and_validate_upload
from app.config import (
    ALLOWED_ELF_EXTENSIONS,
    get_target_by_id,
    save_cached_file,
)
from app.core.elf_diff import diff_elf_bytes
from app.core.elf_parser import ElfValidationError, parse_elf_bytes, validate_elf_magic
from app.core.history import record_elf_build
from app.schemas.elf import ElfAnalyzeResponse, ElfDiffResponse, TargetPreset

router = APIRouter(prefix="/elf", tags=["elf"])


async def _read_and_validate_elf_upload(upload: UploadFile, field_label: str) -> tuple[bytes, str]:
    """Validate uploaded ELF extension, bounded size, and magic bytes."""
    content, filename = await read_and_validate_upload(
        upload,
        allowed_extensions=ALLOWED_ELF_EXTENSIONS,
        field_label=field_label,
    )
    try:
        validate_elf_magic(content)
    except ElfValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return content, filename


def _resolve_target(target_id: str | None) -> TargetPreset:
    try:
        raw = get_target_by_id(target_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return TargetPreset(**raw)


@router.post("/analyze", response_model=ElfAnalyzeResponse)
async def analyze_elf(
    file: UploadFile = File(...),
    target_id: str | None = Form(default=None),
) -> ElfAnalyzeResponse:
    """Analyze a single ARM Cortex-M ELF file and cache it by UUID."""
    content, filename = await _read_and_validate_elf_upload(file, "file")
    target = _resolve_target(target_id)

    try:
        # Validate and parse before caching so broken artifacts are never stored.
        parsed = parse_elf_bytes(content, filename=filename, elf_id="pending", target=target)
    except ElfValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    elf_id = save_cached_file(content, filename=filename, kind="elf")
    final_res = parsed.response.model_copy(update={"elf_id": elf_id})
    record_elf_build(final_res, target_id=target.id)
    return final_res


@router.post("/diff", response_model=ElfDiffResponse)
async def diff_elf(
    base_file: UploadFile = File(...),
    new_file: UploadFile = File(...),
    target_id: str | None = Form(default=None),
) -> ElfDiffResponse:
    """Compare Flash/SRAM usage and symbols between base_file and new_file."""
    base_bytes, base_name = await _read_and_validate_elf_upload(base_file, "base_file")
    new_bytes, new_name = await _read_and_validate_elf_upload(new_file, "new_file")
    target = _resolve_target(target_id)

    try:
        return diff_elf_bytes(
            base_bytes=base_bytes,
            base_filename=base_name,
            new_bytes=new_bytes,
            new_filename=new_name,
            target=target,
        )
    except ElfValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
