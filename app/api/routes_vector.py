"""Interrupt Vector Table Auditor HTTP endpoint."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.api.routes_svd import get_parsed_svd
from app.config import get_cached_file
from app.core.elf_parser import ElfValidationError
from app.core.vector_auditor import VectorAuditError, audit_vector_table
from app.schemas.vector import VectorAuditRequest, VectorAuditResponse

router = APIRouter(prefix="/vector", tags=["vector"])


@router.post("/audit", response_model=VectorAuditResponse)
def run_vector_audit(payload: VectorAuditRequest) -> VectorAuditResponse:
    """Cross-reference cached ELF (.isr_vector + .symtab) with cached SVD IRQs."""
    try:
        elf_path, _ = get_cached_file(payload.elf_id, kind="elf")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    svd_device = get_parsed_svd(payload.svd_id)

    try:
        return audit_vector_table(
            elf_bytes=elf_path.read_bytes(),
            svd_device=svd_device,
            elf_id=payload.elf_id,
            svd_id=payload.svd_id,
        )
    except (VectorAuditError, ElfValidationError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
