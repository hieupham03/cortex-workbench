"""Unit and API tests for Phase 3A: GCC -fstack-usage (.su) & Thumb Disassembler."""

from __future__ import annotations

import struct

import pytest
from fastapi.testclient import TestClient

from app.core.stack_analyzer import (
    StackAnalysisError,
    disassemble_elf_symbol,
    parse_stack_usage_text,
)
from app.main import app
from tests.test_elf_parser import (
    STB_GLOBAL,
    STT_FUNC,
    SyntheticSymbol,
    build_synthetic_cortex_m_elf,
)

SAMPLE_SU_TEXT = """
Core/Src/telemetry.c:142:6:Telemetry_FormatPacket\t1280\tdynamic
Core/Src/control.c:88:6:App_ControlLoop\t640\tstatic
C:\\proj\\uart.c:19:6:UART2_Init\t96\tstatic
Core/Src/main.c:45:5:main\t128\tstatic
"""


def test_parse_gcc_stack_usage_and_risk_flags() -> None:
    """Verify .su parsing (including Windows paths), dynamic VLA detection, and budget %."""
    res = parse_stack_usage_text(SAMPLE_SU_TEXT, filename="test.su", stack_limit_bytes=2048)
    assert res.total_functions == 4
    assert res.dynamic_count == 1
    assert res.max_single_frame_bytes == 1280
    assert res.max_frame_percent == 62.5
    assert len(res.warnings) == 2

    # Dynamic critical function sorted first
    assert res.functions[0].function == "Telemetry_FormatPacket"
    assert res.functions[0].risk == "critical"
    assert res.functions[1].function == "App_ControlLoop"
    assert res.functions[1].risk == "warning"

    # Windows drive path parsed cleanly
    by_name = {f.function: f for f in res.functions}
    assert by_name["UART2_Init"].file == "C:\\proj\\uart.c"
    assert by_name["UART2_Init"].line == 19
    assert by_name["UART2_Init"].risk == "ok"


def test_parse_invalid_su_raises_error() -> None:
    with pytest.raises(StackAnalysisError, match="No valid GCC -fstack-usage"):
        parse_stack_usage_text("not a stack usage file\njust random text\n")


def test_builtin_thumb_disassembler_decodes_real_cortex_m_opcodes() -> None:
    """Verify pure-Python Thumb decoder decodes PUSH, SUB SP, MOVS, STR, ADD SP, POP, BX LR."""
    # Real ARMv7-M Thumb-16 machine code:
    #   0xB530 -> push {r4, r5, lr}
    #   0xB084 -> sub sp, #16
    #   0x2001 -> movs r0, #1
    #   0x6008 -> str r0, [r1, #0]
    #   0xB004 -> add sp, #16
    #   0xBD30 -> pop {r4, r5, pc}
    #   0x4770 -> bx lr
    #   0xE7FE -> b . (infinite loop)
    opcodes = [0xB530, 0xB084, 0x2001, 0x6008, 0xB004, 0xBD30, 0x4770, 0xE7FE]
    raw_code = struct.pack(f"<{len(opcodes)}H", *opcodes)

    base_elf = bytearray(
        build_synthetic_cortex_m_elf(
            isr_size=64,
            text_size=512,
            symbols=[SyntheticSymbol("UART2_Init", ".text", 0x08000041, len(raw_code), STT_FUNC, STB_GLOBAL)],
        )
    )
    # In build_synthetic_cortex_m_elf: .isr_vector starts at offset 128 (size 64) -> .text starts at offset 192
    base_elf[192 : 192 + len(raw_code)] = raw_code

    res = disassemble_elf_symbol(bytes(base_elf), symbol_name="UART2_Init", elf_id="testdis")
    assert res.symbol == "UART2_Init"
    assert res.start_address == "0x08000040"
    assert len(res.lines) == len(opcodes)

    mnems = [(l.mnemonic, l.operands) for l in res.lines]
    assert mnems[0] == ("push", "{r4, r5, lr}")
    assert mnems[1] == ("sub", "sp, #16")
    assert mnems[2] == ("movs", "r0, #1")
    assert mnems[3] == ("str", "r0, [r1, #0]")
    assert mnems[4] == ("add", "sp, #16")
    assert mnems[5] == ("pop", "{r4, r5, pc}")
    assert mnems[6] == ("bx", "lr")
    assert mnems[7][0] == "b"
    assert "vô hạn" in (res.lines[7].comment or "").lower()


def test_fastapi_stack_usage_and_disasm_endpoints() -> None:
    """Verify HTTP routes: POST /api/v1/elf/stack-usage, /demo, and GET /api/v1/elf/{elf_id}/disasm."""
    client = TestClient(app)

    # 1. Demo .su endpoint
    demo_su = client.post("/api/v1/elf/stack-usage/demo?stack_limit_bytes=2048")
    assert demo_su.status_code == 200
    assert demo_su.json()["dynamic_count"] == 1

    # 2. Upload custom .su
    up_su = client.post(
        "/api/v1/elf/stack-usage",
        files={"file": ("app.su", SAMPLE_SU_TEXT.encode("utf-8"), "text/plain")},
        data={"stack_limit_bytes": "1024"},
    )
    assert up_su.status_code == 200
    assert up_su.json()["max_single_frame_bytes"] == 1280

    # 3. Load demo ELF then disassemble USART2_IRQHandler
    demo = client.post("/api/v1/demo/load?variant=v1").json()
    elf_id = demo["elf"]["elf_id"]

    dis = client.get(f"/api/v1/elf/{elf_id}/disasm", params={"symbol": "USART2_IRQHandler"})
    assert dis.status_code == 200
    body = dis.json()
    assert body["symbol"] == "USART2_IRQHandler"
    assert len(body["lines"]) > 0

    # Unknown symbol -> HTTP 404
    missing = client.get(f"/api/v1/elf/{elf_id}/disasm", params={"symbol": "NoSuchFunction"})
    assert missing.status_code == 404
