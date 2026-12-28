"""Stack Usage (.su) analysis and Thumb function Disassembly HTTP endpoints."""

from __future__ import annotations

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile

from app.api import read_and_validate_upload
from app.config import DATA_DIR, get_cached_file
from app.core.stack_analyzer import (
    StackAnalysisError,
    disassemble_elf_symbol,
    parse_stack_usage_text,
)
from app.schemas.stack import DisasmResponse, StackUsageResponse

router = APIRouter(prefix="/elf", tags=["stack-disasm"])

ALLOWED_SU_EXTENSIONS: frozenset[str] = frozenset({".su", ".txt", ".log"})


@router.post("/stack-usage", response_model=StackUsageResponse)
async def analyze_stack_usage(
    file: UploadFile = File(...),
    stack_limit_bytes: int = Form(default=2048, gt=0),
) -> StackUsageResponse:
    """Analyze a GCC -fstack-usage (.su) file against a configured Stack budget."""
    content, filename = await read_and_validate_upload(
        file,
        allowed_extensions=ALLOWED_SU_EXTENSIONS,
        field_label="file",
    )
    try:
        text = content.decode("utf-8", errors="replace")
        return parse_stack_usage_text(
            text,
            filename=filename,
            stack_limit_bytes=stack_limit_bytes,
        )
    except StackAnalysisError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/stack-usage/demo", response_model=StackUsageResponse)
def load_demo_stack_usage(
    stack_limit_bytes: int = Query(default=2048, gt=0),
) -> StackUsageResponse:
    """Load bundled synthetic GCC -fstack-usage (.su) sample for instant exploration."""
    sample = DATA_DIR / "samples" / "synthetic_stm32.su"
    if not sample.is_file():
        raise HTTPException(status_code=404, detail="Synthetic stack-usage sample not found.")
    return parse_stack_usage_text(
        sample.read_text(encoding="utf-8"),
        filename=sample.name,
        stack_limit_bytes=stack_limit_bytes,
    )


@router.get("/{elf_id}/disasm", response_model=DisasmResponse)
def get_symbol_disassembly(
    elf_id: str,
    symbol: str = Query(..., min_length=1, description="Function symbol name in .symtab"),
) -> DisasmResponse:
    """Disassemble a function symbol from a cached ARM Cortex-M ELF."""
    try:
        elf_path, _ = get_cached_file(elf_id, kind="elf")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    try:
        return disassemble_elf_symbol(
            elf_bytes=elf_path.read_bytes(),
            symbol_name=symbol,
            elf_id=elf_id,
            elf_path=elf_path,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except StackAnalysisError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
