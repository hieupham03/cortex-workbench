"""1-Click Demo Mode endpoint loading bundled synthetic STM32 ELF + SVD artifacts."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query

from app.api.routes_svd import _cache_put_svd
from app.config import DATA_DIR, get_target_by_id, save_cached_file
from app.core.elf_parser import parse_elf_bytes
from app.core.history import record_elf_build
from app.core.svd_parser import parse_svd_bytes
from app.core.vector_auditor import audit_vector_table
from app.schemas.elf import TargetPreset
from app.schemas.svd import SvdUploadResponse

router = APIRouter(prefix="/demo", tags=["demo"])


@router.post("/load")
def load_demo_workspace(
    variant: Literal["v1", "v2", "live_f411"] = Query(default="v2", description="v1 (clean), v2 (TIM2 T=0 anomaly), or live_f411 (real compiled STM32F411RE blink firmware)"),
    target_id: str = Query(default="stm32f411re"),
) -> dict[str, Any]:
    """Load bundled synthetic or real compiled STM32F411RE ELF + SVD into session cache."""
    samples_dir = DATA_DIR / "samples"
    elf_name = "stm32f411re_live_demo.elf" if variant == "live_f411" else f"synthetic_stm32_{variant}.elf"
    svd_name = "synthetic_stm32f411.svd"

    elf_path = samples_dir / elf_name
    svd_path = samples_dir / svd_name
    if not elf_path.is_file() or not svd_path.is_file():
        raise HTTPException(status_code=404, detail="Bundled synthetic demo files not found in data/samples/.")

    target = TargetPreset(**get_target_by_id(target_id))
    elf_bytes = elf_path.read_bytes()
    svd_bytes = svd_path.read_bytes()

    elf_id = save_cached_file(elf_bytes, filename=elf_name, kind="elf")
    svd_id = save_cached_file(svd_bytes, filename=svd_name, kind="svd")

    elf_res = parse_elf_bytes(elf_bytes, filename=elf_name, elf_id=elf_id, target=target).response
    record_elf_build(elf_res, target_id=target.id)

    svd_dev = parse_svd_bytes(svd_bytes)
    _cache_put_svd(svd_id, svd_dev)
    svd_res = SvdUploadResponse(
        svd_id=svd_id,
        filename=svd_name,
        device_name=svd_dev.device_name,
        description=svd_dev.description,
        peripherals=svd_dev.to_summaries(),
        interrupt_count=len(svd_dev.interrupts),
    )

    vec_res = audit_vector_table(elf_bytes, svd_dev, elf_id=elf_id, svd_id=svd_id)

    return {
        "variant": variant,
        "elf": elf_res.model_dump(),
        "svd": svd_res.model_dump(),
        "vector_audit": vec_res.model_dump(),
    }
