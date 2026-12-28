"""Target MCU presets endpoints (list + save custom target)."""

from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException

from app.config import load_targets, save_targets
from app.schemas.elf import TargetListResponse, TargetPreset

router = APIRouter(tags=["targets"])

_HEX_ADDR_RE = re.compile(r"^0x[0-9a-fA-F]{1,8}$")
_SAFE_TARGET_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,31}$")


@router.get("/targets", response_model=TargetListResponse)
def list_targets() -> TargetListResponse:
    """Return available ARM Cortex-M MCU memory limit presets."""
    raw_targets = load_targets()
    presets = [TargetPreset(**item) for item in raw_targets]
    return TargetListResponse(targets=presets)


@router.post("/targets", response_model=TargetListResponse)
def upsert_target(preset: TargetPreset) -> TargetListResponse:
    """Create or update a custom MCU target preset in data/targets.json."""
    tid = preset.id.strip().lower()
    if not _SAFE_TARGET_ID_RE.match(tid):
        raise HTTPException(
            status_code=400,
            detail="Target ID must be 2–32 lowercase alphanumeric chars, dashes, or underscores.",
        )
    if not _HEX_ADDR_RE.match(preset.flash_base) or not _HEX_ADDR_RE.match(preset.sram_base):
        raise HTTPException(
            status_code=400,
            detail="flash_base and sram_base must be valid 32-bit hex addresses (e.g. 0x08000000).",
        )

    normalized = preset.model_copy(
        update={
            "id": tid,
            "flash_base": f"0x{int(preset.flash_base, 16):08X}",
            "sram_base": f"0x{int(preset.sram_base, 16):08X}",
        }
    )

    raw_targets = load_targets()
    updated = False
    for idx, item in enumerate(raw_targets):
        if item.get("id") == tid:
            raw_targets[idx] = normalized.model_dump()
            updated = True
            break
    if not updated:
        raw_targets.append(normalized.model_dump())

    save_targets(raw_targets)
    return TargetListResponse(targets=[TargetPreset(**item) for item in raw_targets])
