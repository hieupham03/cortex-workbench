"""Automated tests for Cortex Workbench V2.0 features:
- HardFault / CFSR / HFSR / EXC_RETURN Decoder + ELF PC symbol lookup
- Multi-Register C Init Sequence Generator (.c & .h)
- SQLite Build History tracking & deletion
- Report Export (GitHub PR Markdown, Standalone HTML, JSON)
- 1-Click Demo Mode & Custom Target MCU upsert
- CLI CI/CD Quality Gate (app.cli)
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.cli import main as cli_main
from app.core.codegen import generate_c_init_sequence
from app.core.fault_decoder import decode_cortex_m_fault
from app.core.history import clear_elf_history, delete_elf_build, list_elf_builds, record_elf_build
from app.core.elf_parser import parse_elf_bytes
from app.main import app
from app.schemas.fault import FaultDecodeRequest
from app.schemas.svd import CodegenRequest, ModifiedFieldInput, SequenceCodegenRequest
from tests.test_elf_parser import build_synthetic_cortex_m_elf, SyntheticSymbol, STT_FUNC, STB_GLOBAL


def test_hardfault_cfsr_decoder_with_elf_pc_resolution() -> None:
    """Decode INVSTATE + FORCED + EXC_RETURN and resolve PC to exact function + offset."""
    elf_bytes = build_synthetic_cortex_m_elf(
        symbols=[
            SyntheticSymbol("TIM2_IRQHandler", ".text", 0x08000101, 96, STT_FUNC, STB_GLOBAL),
        ]
    )
    req = FaultDecodeRequest(
        cfsr="0x00020000",  # UFSR.INVSTATE (bit 17)
        hfsr="0x40000000",  # HFSR.FORCED (bit 30)
        pc="0x08000114",    # TIM2_IRQHandler + 0x14
        lr="0xFFFFFFF9",    # EXC_RETURN Thread MSP Basic
    )
    res = decode_cortex_m_fault(req, elf_bytes=elf_bytes)

    assert res.ufsr_hex == "0x0002"
    names = {f.name for f in res.active_faults}
    assert {"INVSTATE", "FORCED"} <= names
    assert res.exc_return_summary is not None and "Thread mode" in res.exc_return_summary
    assert res.pc_location is not None
    assert res.pc_location.symbol == "TIM2_IRQHandler"
    assert res.pc_location.offset_bytes == 0x14

    # Test PRECISERR + BFARVALID
    bus_res = decode_cortex_m_fault(
        FaultDecodeRequest(cfsr="0x00008200", hfsr="0x40000000", bfar="0x4000440C")
    )
    assert bus_res.fault_address == "0x4000440C"
    assert "BFARVALID=1" in (bus_res.fault_address_source or "")
    assert any(f.name == "PRECISERR" for f in bus_res.active_faults)


def test_multi_register_c_init_sequence_codegen() -> None:
    """Verify multi-register pinned sequence generates clean .c and .h files."""
    req = SequenceCodegenRequest(
        function_name="Motor_Board_Init",
        steps=[
            CodegenRequest(
                peripheral="RCC",
                register="AHB1ENR",
                value_hex="0x00000001",
                modified_fields=[ModifiedFieldInput(name="GPIOAEN", bit_offset=0, bit_width=1, value=1)],
            ),
            CodegenRequest(
                peripheral="GPIOA",
                register="MODER",
                value_hex="0xA8000400",
                modified_fields=[ModifiedFieldInput(name="MODER5", bit_offset=10, bit_width=2, value=1, enum_name="Output")],
            ),
        ],
    )
    res = generate_c_init_sequence(req)
    assert res.step_count == 2
    assert "void Motor_Board_Init(void)" in res.c_file_content
    assert "RCC->AHB1ENR" in res.c_file_content
    assert "GPIOA->MODER" in res.c_file_content
    assert "#ifndef MOTOR_BOARD_INIT_H" in res.h_file_content


def test_sqlite_build_history_crud(tmp_path: Path) -> None:
    """Verify SQLite history records, lists chronologically, deletes, and clears cleanly."""
    db_file = tmp_path / "test_history.db"
    elf_bytes = build_synthetic_cortex_m_elf()
    parsed = parse_elf_bytes(elf_bytes, filename="build_a.elf", elf_id="aaaa1111").response

    row_id = record_elf_build(parsed, target_id="stm32f411re", db_path=db_file)
    assert row_id > 0

    rows = list_elf_builds(db_path=db_file)
    assert len(rows) == 1
    assert rows[0]["filename"] == "build_a.elf"
    assert rows[0]["flash_used_bytes"] == parsed.memory_summary.flash_used_bytes

    assert delete_elf_build(row_id, db_path=db_file) is True
    assert list_elf_builds(db_path=db_file) == []

    record_elf_build(parsed, target_id="stm32f411re", db_path=db_file)
    assert clear_elf_history(db_path=db_file) == 1


def test_v2_fastapi_demo_report_fault_and_sequence_endpoints() -> None:
    """Verify V2.0 HTTP routes: /demo/load, /report/export, /fault/decode, /svd/codegen/sequence, /history."""
    client = TestClient(app)

    # 1-Click Demo Load (v2 contains 1 TIM2 Thumb T=0 anomaly)
    demo_res = client.post("/api/v1/demo/load?variant=v2&target_id=stm32f411re")
    assert demo_res.status_code == 200
    demo = demo_res.json()
    elf_id = demo["elf"]["elf_id"]
    svd_id = demo["svd"]["svd_id"]
    assert demo["vector_audit"]["stats"]["anomalies"] == 1

    # Export Markdown Report
    md_res = client.post(
        "/api/v1/report/export",
        json={"elf_id": elf_id, "svd_id": svd_id, "format": "markdown"},
    )
    assert md_res.status_code == 200
    assert "Interrupt Vector Table Audit" in md_res.text
    assert "Anomalies Detected" in md_res.text

    # Export Standalone HTML Report
    html_res = client.post(
        "/api/v1/report/export",
        json={"elf_id": elf_id, "svd_id": svd_id, "format": "html"},
    )
    assert html_res.status_code == 200
    assert "<!DOCTYPE html>" in html_res.text

    # Fault Decode using cached demo ELF
    fault_res = client.post(
        "/api/v1/fault/decode",
        json={"cfsr": "0x00020000", "hfsr": "0x40000000", "pc": "0x08000600", "lr": "0xFFFFFFF9", "elf_id": elf_id},
    )
    assert fault_res.status_code == 200
    fault_body = fault_res.json()
    assert fault_body["pc_location"]["symbol"] == "TIM2_IRQHandler"

    # Sequence Codegen endpoint
    seq_res = client.post(
        "/api/v1/svd/codegen/sequence",
        json={
            "function_name": "Board_Init",
            "steps": [{"peripheral": "GPIOA", "register": "ODR", "value_hex": "0x00000020", "modified_fields": [{"name": "ODR5", "bit_offset": 5, "bit_width": 1, "value": 1}]}],
        },
    )
    assert seq_res.status_code == 200
    assert "void Board_Init(void)" in seq_res.json()["c_file_content"]

    # History endpoint contains the demo load record
    hist_res = client.get("/api/v1/history")
    assert hist_res.status_code == 200
    assert hist_res.json()["count"] >= 1


def test_cli_quality_gate_pass_and_fail(tmp_path: Path) -> None:
    """Verify cortex-wb CLI passes clean v1 ELF and fails v2 ELF on --fail-on-anomaly or Flash limit."""
    samples = Path(__file__).resolve().parent.parent / "data" / "samples"
    v1_elf = str(samples / "synthetic_stm32_v1.elf")
    v2_elf = str(samples / "synthetic_stm32_v2.elf")
    svd = str(samples / "synthetic_stm32f411.svd")
    md_out = tmp_path / "ci_summary.md"
    html_out = tmp_path / "ci_report.html"

    # Clean v1 passes all gates and writes Markdown + HTML reports
    rc_pass = cli_main([
        "check", v1_elf,
        "--target", "stm32f411re",
        "--svd", svd,
        "--max-flash-pct", "85",
        "--max-sram-pct", "80",
        "--fail-on-anomaly",
        "--markdown", str(md_out),
        "--html", str(html_out),
    ])
    assert rc_pass == 0
    assert md_out.is_file() and "Memory Footprint" in md_out.read_text(encoding="utf-8")
    assert html_out.is_file() and "<!DOCTYPE html>" in html_out.read_text(encoding="utf-8")

    # v2 fails on --fail-on-anomaly due to TIM2 T=0!
    rc_fail_anom = cli_main([
        "check", v2_elf,
        "--target", "stm32f411re",
        "--svd", svd,
        "--fail-on-anomaly",
    ])
    assert rc_fail_anom == 1

    # v1 fails if Flash threshold is intentionally strict (1.0% < 3.52%)
    rc_fail_flash = cli_main([
        "check", v1_elf,
        "--target", "stm32f411re",
        "--max-flash-pct", "1.0",
    ])
    assert rc_fail_flash == 1
