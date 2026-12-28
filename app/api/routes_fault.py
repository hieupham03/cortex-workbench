"""ARM Cortex-M HardFault / CFSR crash decoder endpoint."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.config import get_cached_file
from app.core.fault_decoder import decode_cortex_m_fault
from app.schemas.fault import FaultDecodeRequest, FaultDecodeResponse

router = APIRouter(prefix="/fault", tags=["fault"])


@router.post("/decode", response_model=FaultDecodeResponse)
def decode_fault(payload: FaultDecodeRequest) -> FaultDecodeResponse:
    """Decode CFSR, HFSR, MMFAR, BFAR, PC, and LR with optional ELF symbol resolution."""
    elf_bytes: bytes | None = None
    if payload.elf_id:
        try:
            elf_path, _ = get_cached_file(payload.elf_id, kind="elf")
            elf_bytes = elf_path.read_bytes()
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError:
            # Graceful degradation if ELF cache expired; still decode fault bits cleanly.
            elf_bytes = None

    try:
        return decode_cortex_m_fault(payload, elf_bytes=elf_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
