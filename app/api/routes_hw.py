"""Live Hardware Bridge API endpoints (GDB RSP / OpenOCD / ST-Link / J-Link / QEMU / Mock)."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.config import get_cached_file
from app.core.hw_bridge import HardwareBridgeError, hw_manager
from app.schemas.hw import (
    HwConnectRequest,
    HwCrashPullRequest,
    HwCrashPullResponse,
    HwReadMemRequest,
    HwReadMemResponse,
    HwStatusResponse,
    HwWriteWordRequest,
    HwWriteWordResponse,
)

router = APIRouter(prefix="/hw", tags=["hardware-bridge"])


@router.get("/status", response_model=HwStatusResponse)
def hw_status() -> HwStatusResponse:
    """Return current Hardware Bridge connection state."""
    return hw_manager.status()


@router.post("/connect", response_model=HwStatusResponse)
def hw_connect(req: HwConnectRequest) -> HwStatusResponse:
    """Connect to a live GDB RSP debug server or built-in Mock STM32 target."""
    try:
        return hw_manager.connect(req)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/disconnect", response_model=HwStatusResponse)
def hw_disconnect() -> HwStatusResponse:
    """Close active Hardware Bridge connection."""
    return hw_manager.disconnect()


@router.post("/read-mem", response_model=HwReadMemResponse)
def hw_read_mem(req: HwReadMemRequest) -> HwReadMemResponse:
    """Read raw memory bytes (or a 32-bit peripheral register) from the connected MCU."""
    try:
        return hw_manager.read_mem(req.address, req.size_bytes)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/write-word", response_model=HwWriteWordResponse)
def hw_write_word(req: HwWriteWordRequest) -> HwWriteWordResponse:
    """Write a 32-bit word to a target register and read back to verify."""
    try:
        return hw_manager.write_word(req.address, req.value)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/pull-crash", response_model=HwCrashPullResponse)
def hw_pull_crash(req: HwCrashPullRequest) -> HwCrashPullResponse:
    """Pull live SCB fault registers + exception stack frame from MCU and decode."""
    elf_bytes: bytes | None = None
    if req.elf_id:
        try:
            elf_path, _ = get_cached_file(req.elf_id, kind="elf")
            elf_bytes = elf_path.read_bytes()
        except (ValueError, FileNotFoundError):
            elf_bytes = None
    try:
        return hw_manager.pull_crash_dump(elf_bytes=elf_bytes)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
