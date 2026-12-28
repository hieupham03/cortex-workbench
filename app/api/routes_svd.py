"""CMSIS-SVD upload, peripheral inspection, global search, and C codegen HTTP routes."""

from __future__ import annotations

from collections import OrderedDict

from fastapi import APIRouter, File, HTTPException, Query, UploadFile

from app.api import read_and_validate_upload
from app.config import (
    ALLOWED_SVD_EXTENSIONS,
    get_cached_file,
    save_cached_file,
)
from app.core.codegen import generate_c_bitmask_code, generate_c_init_sequence
from app.core.svd_parser import (
    ParsedSvdDevice,
    SvdValidationError,
    parse_svd_bytes,
    search_svd_device,
)
from app.schemas.svd import (
    CodegenRequest,
    CodegenResponse,
    SequenceCodegenRequest,
    SequenceCodegenResponse,
    SvdPeripheralDetailResponse,
    SvdSearchResponse,
    SvdUploadResponse,
)

router = APIRouter(prefix="/svd", tags=["svd"])

MAX_SVD_MEMORY_CACHE: int = 16
# Bounded LRU in-memory cache of parsed SVD devices keyed by svd_id (backed by .tmp_cache on disk)
_SVD_MEMORY_CACHE: OrderedDict[str, ParsedSvdDevice] = OrderedDict()


def _cache_put_svd(svd_id: str, device: ParsedSvdDevice) -> None:
    _SVD_MEMORY_CACHE[svd_id] = device
    _SVD_MEMORY_CACHE.move_to_end(svd_id)
    while len(_SVD_MEMORY_CACHE) > MAX_SVD_MEMORY_CACHE:
        _SVD_MEMORY_CACHE.popitem(last=False)


def get_parsed_svd(svd_id: str) -> ParsedSvdDevice:
    """Retrieve a parsed SVD device from LRU memory cache or reload from disk cache."""
    if svd_id in _SVD_MEMORY_CACHE:
        _SVD_MEMORY_CACHE.move_to_end(svd_id)
        return _SVD_MEMORY_CACHE[svd_id]

    try:
        path, _ = get_cached_file(svd_id, kind="svd")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    try:
        device = parse_svd_bytes(path.read_bytes())
    except SvdValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    _cache_put_svd(svd_id, device)
    return device


@router.post("/upload", response_model=SvdUploadResponse)
async def upload_svd(file: UploadFile = File(...)) -> SvdUploadResponse:
    """Validate, parse, and cache a CMSIS-SVD (.svd / .xml) device file."""
    content, filename = await read_and_validate_upload(
        file,
        allowed_extensions=ALLOWED_SVD_EXTENSIONS,
        field_label="file",
    )

    try:
        device = parse_svd_bytes(content)
    except SvdValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    svd_id = save_cached_file(content, filename=filename, kind="svd")
    _cache_put_svd(svd_id, device)

    return SvdUploadResponse(
        svd_id=svd_id,
        filename=filename,
        device_name=device.device_name,
        description=device.description,
        peripherals=device.to_summaries(),
        interrupt_count=len(device.interrupts),
    )


@router.get("/{svd_id}/peripherals/{name}", response_model=SvdPeripheralDetailResponse)
def get_svd_peripheral(svd_id: str, name: str) -> SvdPeripheralDetailResponse:
    """Return full register, bitfield, and enum definitions for a peripheral."""
    device = get_parsed_svd(svd_id)
    detail = device.peripherals.get(name)
    if detail is None:
        raise HTTPException(
            status_code=404,
            detail=f"Peripheral '{name}' not found in SVD device '{device.device_name}'.",
        )
    return detail


@router.get("/{svd_id}/search", response_model=SvdSearchResponse)
def search_svd(
    svd_id: str,
    q: str = Query(..., min_length=1, description="Search term for register or bitfield"),
) -> SvdSearchResponse:
    """Search registers and bitfields across all peripherals in the cached SVD."""
    device = get_parsed_svd(svd_id)
    matches = search_svd_device(device, query=q)
    return SvdSearchResponse(
        svd_id=svd_id,
        query=q,
        total_matches=len(matches),
        matches=matches,
    )


@router.post("/codegen", response_model=CodegenResponse)
def generate_svd_codegen(payload: CodegenRequest) -> CodegenResponse:
    """Generate bare-metal C bitmask snippet for modified register bitfields."""
    try:
        return generate_c_bitmask_code(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/codegen/sequence", response_model=SequenceCodegenResponse)
def generate_svd_sequence_codegen(payload: SequenceCodegenRequest) -> SequenceCodegenResponse:
    """Generate a full bare-metal C initialization function from multiple pinned registers."""
    try:
        return generate_c_init_sequence(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
