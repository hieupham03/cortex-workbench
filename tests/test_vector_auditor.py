"""Unit and API tests for Phase 3: Interrupt Vector Table Auditor.

NOTE (per AGENTS.md): Uses *synthetic* 32-bit Little-Endian ARM ELF and CMSIS-SVD
fixtures with populated .isr_vector (and .vectors fallback) tables to verify:
- Entry 0 -> Initial SP (MSP)
- Entries 1..15 -> ARM Core Exceptions
- Entries 16+N -> SVD IRQ N mapping
- Valid Thumb bit (bit 0 = 1) vs Anomaly (bit 0 = 0)
- Weak alias Default_Handler resolution vs custom strong IRQ handlers
"""

from __future__ import annotations

import struct

from fastapi.testclient import TestClient

from app.core.svd_parser import parse_svd_bytes
from app.core.vector_auditor import audit_vector_table
from app.main import app
from tests.test_elf_parser import (
    EM_ARM,
    ET_EXEC,
    PT_LOAD,
    SHF_ALLOC,
    SHF_EXECINSTR,
    SHF_WRITE,
    SHT_NOBITS,
    SHT_NULL,
    SHT_PROGBITS,
    SHT_STRTAB,
    SHT_SYMTAB,
    STB_GLOBAL,
    STB_LOCAL,
    STB_WEAK,
    STT_FUNC,
    SyntheticSymbol,
)

SYNTHETIC_VECTOR_SVD = b"""<?xml version="1.0" encoding="utf-8"?>
<device schemaVersion="1.1">
  <name>STM32F411_VEC_SYNTHETIC</name>
  <peripherals>
    <peripheral>
      <name>RCC</name>
      <baseAddress>0x40023800</baseAddress>
      <interrupt><name>RCC</name><value>5</value><description>RCC global interrupt</description></interrupt>
    </peripheral>
    <peripheral>
      <name>TIM2</name>
      <baseAddress>0x40000000</baseAddress>
      <interrupt><name>TIM2</name><value>28</value><description>TIM2 global interrupt</description></interrupt>
    </peripheral>
    <peripheral>
      <name>USART2</name>
      <baseAddress>0x40004400</baseAddress>
      <interrupt><name>USART2</name><value>38</value><description>USART2 global interrupt</description></interrupt>
    </peripheral>
  </peripherals>
</device>
"""


def build_synthetic_vector_elf(
    *,
    vector_words: list[int],
    symbols: list[SyntheticSymbol],
    vector_section_name: str = ".isr_vector",
) -> bytes:
    """Build a synthetic ARM 32-bit LE ELF with explicit vector table words and .symtab."""
    flash_base = 0x08000000
    sram_base = 0x20000000

    vec_bytes = struct.pack(f"<{len(vector_words)}I", *vector_words)
    vec_size = len(vec_bytes)
    text_size = 2048
    data_size = 64
    bss_size = 128

    vec_vma = flash_base
    text_vma = flash_base + vec_size
    data_lma = text_vma + text_size
    data_vma = sram_base
    bss_vma = sram_base + data_size

    ehdr_size = 52
    phdr_size = 32
    cur_off = 128

    vec_off = cur_off
    cur_off += vec_size
    text_off = cur_off
    cur_off += text_size
    data_off = cur_off
    cur_off += data_size

    sec_indices = {
        vector_section_name: 1,
        ".text": 2,
        ".data": 3,
        ".bss": 4,
        ".symtab": 5,
        ".strtab": 6,
        ".shstrtab": 7,
    }

    # .strtab & .symtab (locals first per ELF spec)
    strtab = bytearray(b"\x00")
    sym_entries = [struct.pack("<IIIBBH", 0, 0, 0, 0, 0, 0)]
    local_count = 1
    for sym in sorted(symbols, key=lambda s: 0 if s.bind == STB_LOCAL else 1):
        name_off = len(strtab)
        strtab.extend(sym.name.encode("utf-8") + b"\x00")
        st_info = ((sym.bind & 0xF) << 4) | (sym.sym_type & 0xF)
        shndx = sec_indices[sym.section_name]
        sym_entries.append(struct.pack("<IIIBBH", name_off, sym.addr, sym.size, st_info, 0, shndx))
        if sym.bind == STB_LOCAL:
            local_count += 1

    symtab_bytes = b"".join(sym_entries)
    strtab_bytes = bytes(strtab)

    shstrtab = bytearray(b"\x00")
    sh_name_offs: dict[str, int] = {}
    for sname in sec_indices:
        sh_name_offs[sname] = len(shstrtab)
        shstrtab.extend(sname.encode("utf-8") + b"\x00")
    shstrtab_bytes = bytes(shstrtab)

    while cur_off % 4 != 0:
        cur_off += 1
    symtab_off = cur_off
    cur_off += len(symtab_bytes)
    strtab_off = cur_off
    cur_off += len(strtab_bytes)
    shstrtab_off = cur_off
    cur_off += len(shstrtab_bytes)
    while cur_off % 4 != 0:
        cur_off += 1
    shoff = cur_off

    buf = bytearray(shoff)
    e_ident = b"\x7fELF" + bytes([1, 1, 1]) + bytes(9)
    entry = vector_words[1] if len(vector_words) > 1 else 0x08000101
    buf[0:ehdr_size] = struct.pack(
        "<16sHHIIIIIHHHHHH",
        e_ident, ET_EXEC, EM_ARM, 1, entry,
        ehdr_size, shoff, 0x05000000, ehdr_size, phdr_size, 2, 40, 8, sec_indices[".shstrtab"],
    )
    buf[ehdr_size : ehdr_size + phdr_size] = struct.pack(
        "<IIIIIIII", PT_LOAD, vec_off, flash_base, flash_base, vec_size + text_size, vec_size + text_size, 5, 4
    )
    buf[ehdr_size + phdr_size : ehdr_size + 2 * phdr_size] = struct.pack(
        "<IIIIIIII", PT_LOAD, data_off, data_vma, data_lma, data_size, data_size + bss_size, 6, 4
    )
    buf[vec_off : vec_off + vec_size] = vec_bytes
    buf[symtab_off : symtab_off + len(symtab_bytes)] = symtab_bytes
    buf[strtab_off : strtab_off + len(strtab_bytes)] = strtab_bytes
    buf[shstrtab_off : shstrtab_off + len(shstrtab_bytes)] = shstrtab_bytes

    def shdr(name, stype, flags, addr, off, size, link=0, info=0, align=4, entsize=0) -> bytes:
        nidx = 0 if name is None else sh_name_offs[name]
        return struct.pack("<IIIIIIIIII", nidx, stype, flags, addr, off, size, link, info, align, entsize)

    shdrs = b"".join([
        shdr(None, SHT_NULL, 0, 0, 0, 0, align=0),
        shdr(vector_section_name, SHT_PROGBITS, SHF_ALLOC, vec_vma, vec_off, vec_size),
        shdr(".text", SHT_PROGBITS, SHF_ALLOC | SHF_EXECINSTR, text_vma, text_off, text_size),
        shdr(".data", SHT_PROGBITS, SHF_ALLOC | SHF_WRITE, data_vma, data_off, data_size),
        shdr(".bss", SHT_NOBITS, SHF_ALLOC | SHF_WRITE, bss_vma, data_off + data_size, bss_size),
        shdr(".symtab", SHT_SYMTAB, 0, 0, symtab_off, len(symtab_bytes), link=sec_indices[".strtab"], info=local_count, entsize=16),
        shdr(".strtab", SHT_STRTAB, 0, 0, strtab_off, len(strtab_bytes), align=1),
        shdr(".shstrtab", SHT_STRTAB, 0, 0, shstrtab_off, len(shstrtab_bytes), align=1),
    ])
    return bytes(buf) + shdrs


def _make_standard_vector_fixture(*, inject_thumb_bug: bool = False, section_name: str = ".isr_vector") -> bytes:
    """Create 64-entry vector table (entries 0..63 covering IRQ 0..47)."""
    reset_addr = 0x08000101
    hardfault_addr = 0x08000181
    systick_addr = 0x080001C1
    default_addr = 0x08000201
    tim2_addr = 0x08000500 if inject_thumb_bug else 0x08000501  # Bit 0 = 0 when bug injected!
    usart2_addr = 0x08000615

    words = [0] * 64
    words[0] = 0x20020000          # Initial MSP
    words[1] = reset_addr          # Reset
    words[2] = default_addr        # NMI -> Default_Handler
    words[3] = hardfault_addr      # HardFault -> custom
    words[15] = systick_addr       # SysTick -> custom

    # Fill IRQs with Default_Handler except a few unassigned + custom TIM2 & USART2
    for idx in range(16, 64):
        words[idx] = default_addr
    words[16 + 0] = 0x00000000     # IRQ 0 unassigned
    words[16 + 5] = default_addr   # IRQ 5 (RCC) -> Default_Handler (with weak alias!)
    words[16 + 28] = tim2_addr     # IRQ 28 (TIM2) -> custom OR Thumb anomaly
    words[16 + 38] = usart2_addr   # IRQ 38 (USART2) -> custom USART2_IRQHandler

    symbols = [
        SyntheticSymbol("Reset_Handler", ".text", reset_addr, 96, STT_FUNC, STB_GLOBAL),
        SyntheticSymbol("HardFault_Handler", ".text", hardfault_addr, 32, STT_FUNC, STB_GLOBAL),
        SyntheticSymbol("SysTick_Handler", ".text", systick_addr, 48, STT_FUNC, STB_GLOBAL),
        # Default_Handler + weak aliases sharing identical address
        SyntheticSymbol("Default_Handler", ".text", default_addr, 8, STT_FUNC, STB_GLOBAL),
        SyntheticSymbol("NMI_Handler", ".text", default_addr, 8, STT_FUNC, STB_WEAK),
        SyntheticSymbol("RCC_IRQHandler", ".text", default_addr, 8, STT_FUNC, STB_WEAK),
        # Strong custom IRQ handlers
        SyntheticSymbol("TIM2_IRQHandler", ".text", 0x08000501, 88, STT_FUNC, STB_GLOBAL),
        SyntheticSymbol("USART2_IRQHandler", ".text", usart2_addr, 142, STT_FUNC, STB_GLOBAL),
    ]
    return build_synthetic_vector_elf(vector_words=words, symbols=symbols, vector_section_name=section_name)


def test_vector_audit_valid_thumb_bits_and_weak_aliases() -> None:
    """Verify MSP, Core Exceptions, SVD IRQ mapping, Thumb bit=1, and Default_Handler weak aliases."""
    elf_bytes = _make_standard_vector_fixture(inject_thumb_bug=False)
    svd_device = parse_svd_bytes(SYNTHETIC_VECTOR_SVD)

    res = audit_vector_table(elf_bytes, svd_device, elf_id="e7a1c4b2", svd_id="s9d0f1a4")

    assert res.vector_section == ".isr_vector"
    assert res.vector_table_base == "0x08000000"
    assert res.initial_sp == "0x20020000"
    assert res.stats.total_entries == 63  # Entries 1..63 (Entry 0 is MSP)
    assert res.stats.anomalies == 0
    assert res.stats.custom_handlers == 5  # Reset, HardFault, SysTick, TIM2, USART2

    by_idx = {e.index: e for e in res.entries}
    # Entry 0 must NOT appear in handler entries
    assert 0 not in by_idx

    # Core Exception: Reset
    assert by_idx[1].irq_number is None
    assert by_idx[1].exception_name == "Reset"
    assert by_idx[1].resolved_symbol == "Reset_Handler"
    assert by_idx[1].handler_address == "0x08000100"
    assert by_idx[1].thumb_bit_valid is True
    assert by_idx[1].status == "custom"

    # Weak alias RCC_IRQHandler sharing Default_Handler address -> MUST be reported as default
    rcc = by_idx[16 + 5]
    assert rcc.irq_number == 5
    assert rcc.exception_name == "RCC"
    assert rcc.peripheral == "RCC"
    assert rcc.resolved_symbol == "Default_Handler"
    assert rcc.status == "default"

    # Custom strong USART2 handler (matches SPEC.md §4.4)
    usart2 = by_idx[16 + 38]
    assert usart2.index == 54
    assert usart2.irq_number == 38
    assert usart2.exception_name == "USART2"
    assert usart2.peripheral == "USART2"
    assert usart2.raw_address == "0x08000615"
    assert usart2.handler_address == "0x08000614"
    assert usart2.thumb_bit_valid is True
    assert usart2.resolved_symbol == "USART2_IRQHandler"
    assert usart2.handler_size_bytes == 142
    assert usart2.status == "custom"
    assert usart2.warning is None


def test_vector_audit_detects_thumb_bit_zero_anomaly() -> None:
    """Non-zero handler with bit 0 = 0 MUST be flagged thumb_bit_valid=False with warning."""
    elf_bytes = _make_standard_vector_fixture(inject_thumb_bug=True)
    svd_device = parse_svd_bytes(SYNTHETIC_VECTOR_SVD)

    res = audit_vector_table(elf_bytes, svd_device)

    assert res.stats.anomalies == 1
    by_idx = {e.index: e for e in res.entries}
    tim2 = by_idx[16 + 28]
    assert tim2.irq_number == 28
    assert tim2.exception_name == "TIM2"
    assert tim2.raw_address == "0x08000500"
    assert tim2.handler_address == "0x08000500"
    assert tim2.thumb_bit_valid is False
    assert tim2.status == "anomaly"
    assert tim2.warning is not None
    assert "thumb bit" in tim2.warning.lower()


def test_vector_audit_fallback_section_name() -> None:
    """Fallback to .vectors when .isr_vector is not present."""
    elf_bytes = _make_standard_vector_fixture(inject_thumb_bug=False, section_name=".vectors")
    svd_device = parse_svd_bytes(SYNTHETIC_VECTOR_SVD)

    res = audit_vector_table(elf_bytes, svd_device)
    assert res.vector_section == ".vectors"
    assert res.initial_sp == "0x20020000"
    assert res.stats.anomalies == 0


def test_fastapi_vector_audit_end_to_end() -> None:
    """Full Phase 1 -> Phase 2 -> Phase 3 HTTP workflow using cached elf_id and svd_id."""
    client = TestClient(app)
    elf_bytes = _make_standard_vector_fixture(inject_thumb_bug=True)

    elf_res = client.post(
        "/api/v1/elf/analyze",
        files={"file": ("vec_test.elf", elf_bytes, "application/octet-stream")},
        data={"target_id": "stm32f411re"},
    )
    assert elf_res.status_code == 200
    elf_id = elf_res.json()["elf_id"]

    svd_res = client.post(
        "/api/v1/svd/upload",
        files={"file": ("vec_test.svd", SYNTHETIC_VECTOR_SVD, "application/xml")},
    )
    assert svd_res.status_code == 200
    svd_id = svd_res.json()["svd_id"]

    audit_res = client.post(
        "/api/v1/vector/audit",
        json={"elf_id": elf_id, "svd_id": svd_id},
    )
    assert audit_res.status_code == 200
    body = audit_res.json()
    assert body["elf_id"] == elf_id
    assert body["svd_id"] == svd_id
    assert body["initial_sp"] == "0x20020000"
    assert body["stats"]["anomalies"] == 1
    assert body["stats"]["custom_handlers"] == 4

    # Missing cached artifact -> HTTP 404
    missing = client.post(
        "/api/v1/vector/audit",
        json={"elf_id": "deadbeef", "svd_id": svd_id},
    )
    assert missing.status_code == 404


def test_vector_audit_zero_size_asm_symbols_and_stripped_elf() -> None:
    """Verify assembly symbols with st_size=0 resolve cleanly and stripped ELFs flag missing symbols safely."""
    words = [0] * 24
    words[0] = 0x20020000
    words[1] = 0x08000101  # Reset_Handler (ASM st_size=0)
    words[2] = 0x08000121  # Default_Handler (ASM st_size=0)
    words[16 + 5] = 0x08000121  # IRQ 5 RCC -> Default_Handler

    # 1. ASM symbols with st_size == 0 must NOT be treated as anomalies
    asm_elf = build_synthetic_vector_elf(
        vector_words=words,
        symbols=[
            SyntheticSymbol("Reset_Handler", ".text", 0x08000101, 0, STT_FUNC, STB_GLOBAL),
            SyntheticSymbol("Default_Handler", ".text", 0x08000121, 0, STT_FUNC, STB_GLOBAL),
            SyntheticSymbol("RCC_IRQHandler", ".text", 0x08000121, 0, STT_FUNC, STB_WEAK),
        ],
    )
    svd_device = parse_svd_bytes(SYNTHETIC_VECTOR_SVD)
    res_asm = audit_vector_table(asm_elf, svd_device)
    by_idx = {e.index: e for e in res_asm.entries}
    assert res_asm.stats.anomalies == 0
    assert by_idx[1].resolved_symbol == "Reset_Handler"
    assert by_idx[1].handler_size_bytes == 0
    assert by_idx[1].status == "custom"
    assert by_idx[16 + 5].resolved_symbol == "Default_Handler"
    assert by_idx[16 + 5].status == "default"

    # 2. Stripped ELF (no symbols) must not crash and must flag non-zero vectors cleanly
    stripped_elf = build_synthetic_vector_elf(vector_words=words, symbols=[])
    res_stripped = audit_vector_table(stripped_elf, svd_device)
    assert res_stripped.initial_sp == "0x20020000"
    assert res_stripped.stats.anomalies == 3  # Reset, NMI, RCC have no symbols in .symtab
    assert "no matching symbol" in (res_stripped.entries[0].warning or "").lower()

