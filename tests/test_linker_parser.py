"""Phase 3B unit and API tests for GNU ld Linker Script (.ld) parser & validator."""

from __future__ import annotations

from fastapi.testclient import TestClient
import pytest

from app.config import DATA_DIR
from app.core.linker_parser import LinkerParseError, parse_linker_script
from app.main import app

client = TestClient(app)


def test_parse_valid_stm32_linker_script() -> None:
    """Clean STM32F411 script parses regions, _estack expression, heap/stack, and AT> LMA."""
    path = DATA_DIR / "samples" / "synthetic_stm32f411.ld"
    res = parse_linker_script(path.read_text(encoding="utf-8"), filename=path.name)

    assert res.entry_symbol == "Reset_Handler"
    assert res.estack == "0x20020000"
    assert res.min_heap_bytes == 0x400
    assert res.min_stack_bytes == 0x800
    assert res.error_count == 0
    assert res.warning_count == 0

    names = [r.name for r in res.regions]
    assert names == ["BOOTLOADER", "APP_FLASH", "NVM_CONFIG", "RAM"]
    app_flash = next(r for r in res.regions if r.name == "APP_FLASH")
    assert app_flash.origin_int == 0x08008000
    assert app_flash.length_bytes == 448 * 1024
    assert app_flash.kind == "FLASH"

    data_sec = next(s for s in res.section_placements if s.section == ".data")
    assert data_sec.vma_region == "RAM"
    assert data_sec.lma_region == "APP_FLASH"


def test_detect_bootloader_app_overlap() -> None:
    """Overlapping BOOTLOADER and APP_FLASH triggers REGION_OVERLAP with exact byte count."""
    path = DATA_DIR / "samples" / "synthetic_bootloader_overlap.ld"
    res = parse_linker_script(path.read_text(encoding="utf-8"), filename=path.name)

    assert res.error_count >= 1
    ov = [i for i in res.issues if i.code == "REGION_OVERLAP"]
    assert len(ov) == 1
    assert set(ov[0].regions) == {"BOOTLOADER", "APP_FLASH"}
    assert "16,384 B" in ov[0].message


def test_detect_misaligned_estack_and_budget_overflow() -> None:
    """Misaligned _estack (not 8-byte aligned) and heap+stack > RAM are caught."""
    bad_ld = """
    ENTRY(Reset_Handler)
    _estack = 0x2001FFFC;
    _Min_Heap_Size = 0x10000;
    _Min_Stack_Size = 0x18000;
    MEMORY {
      FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 256K
      RAM (xrw)  : ORIGIN = 0x20000000, LENGTH = 128K
    }
    SECTIONS {
      .text : { *(.text*) } >FLASH
      .data : { *(.data*) } >RAM AT> FLASH
    }
    """
    res = parse_linker_script(bad_ld, filename="bad.ld")
    codes = {i.code for i in res.issues}
    assert "ESTACK_MISALIGNED" in codes
    assert "HEAP_STACK_EXCEEDS_RAM" in codes
    assert res.error_count >= 2


def test_missing_memory_block_raises_parse_error() -> None:
    """Script without a MEMORY { ... } block raises LinkerParseError."""
    with pytest.raises(LinkerParseError):
        parse_linker_script("SECTIONS { .text : { *(.text) } >FLASH }", filename="empty.ld")


def test_linker_api_endpoints_and_live_fix() -> None:
    """Demo overlap -> live-edit fix via /analyze-text clears REGION_OVERLAP cleanly."""
    r_ov = client.post("/api/v1/linker/demo?variant=overlap")
    assert r_ov.status_code == 200
    body = r_ov.json()
    assert body["error_count"] >= 1

    # Fix overlap by shifting APP_FLASH ORIGIN from 0x08004000 -> 0x08008000 and LENGTH 464K -> 448K
    fixed_src = body["raw_content"].replace("0x08004000", "0x08008000").replace("464K", "448K")
    r_fix = client.post(
        "/api/v1/linker/analyze-text",
        json={"filename": "fixed.ld", "content": fixed_src},
    )
    assert r_fix.status_code == 200
    fixed_body = r_fix.json()
    assert fixed_body["error_count"] == 0

    # File upload endpoint
    r_up = client.post(
        "/api/v1/linker/analyze",
        files={"file": ("fixed.ld", fixed_src.encode("utf-8"), "text/plain")},
    )
    assert r_up.status_code == 200
    assert r_up.json()["error_count"] == 0

    # Invalid script returns HTTP 400
    r_bad = client.post(
        "/api/v1/linker/analyze-text",
        json={"filename": "broken.ld", "content": "/* no memory block */"},
    )
    assert r_bad.status_code == 400
