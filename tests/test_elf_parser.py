"""Unit and API tests for Phase 1: ELF Memory Map & Binary Diff.

NOTE (per AGENTS.md): No real hardware .elf binary is bundled in the starter kit,
so these tests construct minimal *synthetic* 32-bit Little-Endian ARM ELF fixtures
in-memory to rigorously verify embedded LMA/VMA, SHF_ALLOC, treemap, and diff invariants.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass

import pytest
from fastapi.testclient import TestClient

from app.core.elf_diff import diff_elf_bytes
from app.core.elf_parser import ElfValidationError, parse_elf_bytes
from app.main import app
from app.schemas.elf import TargetPreset

# ELF32 Constants
ET_EXEC = 2
EM_ARM = 40
PT_LOAD = 1
SHT_NULL = 0
SHT_PROGBITS = 1
SHT_SYMTAB = 2
SHT_STRTAB = 3
SHT_NOBITS = 8
SHF_WRITE = 0x1
SHF_ALLOC = 0x2
SHF_EXECINSTR = 0x4
STB_LOCAL = 0
STB_GLOBAL = 1
STB_WEAK = 2
STT_NOTYPE = 0
STT_OBJECT = 1
STT_FUNC = 2


@dataclass(frozen=True)
class SyntheticSymbol:
    name: str
    section_name: str
    addr: int
    size: int
    sym_type: int = STT_FUNC
    bind: int = STB_GLOBAL


def build_synthetic_cortex_m_elf(
    *,
    entry: int = 0x08000041,
    isr_size: int = 64,
    text_size: int = 512,
    rodata_size: int = 128,
    data_size: int = 96,
    bss_size: int = 256,
    debug_size: int = 1024,
    symbols: list[SyntheticSymbol] | None = None,
) -> bytes:
    """Build a valid synthetic 32-bit Little-Endian ARM Cortex-M ELF binary.

    Memory Layout:
      - PT_LOAD #0 (Flash): .isr_vector + .text + .rodata at VMA=LMA=0x08000000
      - PT_LOAD #1 (SRAM + Flash LMA): .data (VMA=0x20000000, LMA=end of rodata in Flash)
                                       + .bss (SHT_NOBITS, VMA=0x20000000+data_size)
      - Non-ALLOC sections: .debug_info, .comment (must be excluded by parser)
    """
    flash_base = 0x08000000
    sram_base = 0x20000000

    isr_vma = flash_base
    text_vma = isr_vma + isr_size
    rodata_vma = text_vma + text_size
    data_lma = rodata_vma + rodata_size
    data_vma = sram_base
    bss_vma = sram_base + data_size

    # File offsets: ELF header (52) + 2 PT_LOAD headers (64) = 116 -> align to 128
    ehdr_size = 52
    phdr_size = 32
    phnum = 2
    cur_off = 128

    isr_off = cur_off
    cur_off += isr_size
    text_off = cur_off
    cur_off += text_size
    rodata_off = cur_off
    cur_off += rodata_size
    flash_filesz = isr_size + text_size + rodata_size

    data_off = cur_off
    cur_off += data_size

    debug_off = cur_off
    cur_off += debug_size

    comment_bytes = b"Synthetic ARM Cortex-M GCC Fixture\x00"
    comment_off = cur_off
    cur_off += len(comment_bytes)

    # Section index map (0 is SHT_NULL)
    sec_indices = {
        ".isr_vector": 1,
        ".text": 2,
        ".rodata": 3,
        ".data": 4,
        ".bss": 5,
        ".debug_info": 6,
        ".comment": 7,
        ".symtab": 8,
        ".strtab": 9,
        ".shstrtab": 10,
    }

    # Build .strtab and .symtab
    strtab = bytearray(b"\x00")
    sym_entries = [struct.pack("<IIIBBH", 0, 0, 0, 0, 0, 0)]  # STN_UNDEF
    local_count = 1

    # ELF spec requires local symbols before global/weak symbols; sort accordingly.
    ordered_syms = sorted(symbols or [], key=lambda s: 0 if s.bind == STB_LOCAL else 1)
    for sym in ordered_syms:
        name_off = len(strtab)
        strtab.extend(sym.name.encode("utf-8") + b"\x00")
        st_info = ((sym.bind & 0xF) << 4) | (sym.sym_type & 0xF)
        shndx = sec_indices[sym.section_name]
        sym_entries.append(struct.pack("<IIIBBH", name_off, sym.addr, sym.size, st_info, 0, shndx))
        if sym.bind == STB_LOCAL:
            local_count += 1

    symtab_bytes = b"".join(sym_entries)
    strtab_bytes = bytes(strtab)

    # Build .shstrtab
    shstrtab = bytearray(b"\x00")
    sh_name_offs: dict[str, int] = {}
    for sname in sec_indices:
        sh_name_offs[sname] = len(shstrtab)
        shstrtab.extend(sname.encode("utf-8") + b"\x00")
    shstrtab_bytes = bytes(shstrtab)

    # Align .symtab to 4 bytes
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

    # Assemble binary buffer
    buf = bytearray(shoff)

    # ELF32 Header
    e_ident = b"\x7fELF" + bytes([1, 1, 1]) + bytes(9)
    ehdr = struct.pack(
        "<16sHHIIIIIHHHHHH",
        e_ident,
        ET_EXEC,
        EM_ARM,
        1,
        entry,
        ehdr_size,  # e_phoff
        shoff,      # e_shoff
        0x05000000, # EABI5
        ehdr_size,
        phdr_size,
        phnum,
        40,         # e_shentsize
        11,         # e_shnum (NULL + 10 sections)
        sec_indices[".shstrtab"],
    )
    buf[0:ehdr_size] = ehdr

    # Program Header 0: Flash (.isr_vector + .text + .rodata)
    phdr0 = struct.pack(
        "<IIIIIIII",
        PT_LOAD,
        isr_off,
        flash_base,  # p_vaddr
        flash_base,  # p_paddr (LMA)
        flash_filesz,
        flash_filesz,
        5,           # PF_R | PF_X
        4,
    )
    # Program Header 1: SRAM (.data loaded from Flash LMA + .bss NOBITS)
    phdr1 = struct.pack(
        "<IIIIIIII",
        PT_LOAD,
        data_off,
        data_vma,            # p_vaddr (SRAM)
        data_lma,            # p_paddr (Flash LMA!)
        data_size,           # p_filesz (.data only)
        data_size + bss_size, # p_memsz (.data + .bss)
        6,                   # PF_R | PF_W
        4,
    )
    buf[ehdr_size : ehdr_size + phdr_size] = phdr0
    buf[ehdr_size + phdr_size : ehdr_size + 2 * phdr_size] = phdr1

    # Write non-zero payloads for .comment, .symtab, .strtab, .shstrtab
    buf[comment_off : comment_off + len(comment_bytes)] = comment_bytes
    buf[symtab_off : symtab_off + len(symtab_bytes)] = symtab_bytes
    buf[strtab_off : strtab_off + len(strtab_bytes)] = strtab_bytes
    buf[shstrtab_off : shstrtab_off + len(shstrtab_bytes)] = shstrtab_bytes

    def shdr(
        name: str | None,
        sh_type: int,
        sh_flags: int,
        sh_addr: int,
        sh_offset: int,
        sh_size: int,
        sh_link: int = 0,
        sh_info: int = 0,
        sh_addralign: int = 4,
        sh_entsize: int = 0,
    ) -> bytes:
        name_idx = 0 if name is None else sh_name_offs[name]
        return struct.pack(
            "<IIIIIIIIII",
            name_idx,
            sh_type,
            sh_flags,
            sh_addr,
            sh_offset,
            sh_size,
            sh_link,
            sh_info,
            sh_addralign,
            sh_entsize,
        )

    shdrs = b"".join(
        [
            shdr(None, SHT_NULL, 0, 0, 0, 0, sh_addralign=0),
            shdr(".isr_vector", SHT_PROGBITS, SHF_ALLOC, isr_vma, isr_off, isr_size),
            shdr(".text", SHT_PROGBITS, SHF_ALLOC | SHF_EXECINSTR, text_vma, text_off, text_size),
            shdr(".rodata", SHT_PROGBITS, SHF_ALLOC, rodata_vma, rodata_off, rodata_size),
            shdr(".data", SHT_PROGBITS, SHF_ALLOC | SHF_WRITE, data_vma, data_off, data_size),
            shdr(".bss", SHT_NOBITS, SHF_ALLOC | SHF_WRITE, bss_vma, data_off + data_size, bss_size),
            shdr(".debug_info", SHT_PROGBITS, 0, 0, debug_off, debug_size, sh_addralign=1),
            shdr(".comment", SHT_PROGBITS, 0, 0, comment_off, len(comment_bytes), sh_addralign=1),
            shdr(
                ".symtab",
                SHT_SYMTAB,
                0,
                0,
                symtab_off,
                len(symtab_bytes),
                sh_link=sec_indices[".strtab"],
                sh_info=local_count,
                sh_entsize=16,
            ),
            shdr(".strtab", SHT_STRTAB, 0, 0, strtab_off, len(strtab_bytes), sh_addralign=1),
            shdr(".shstrtab", SHT_STRTAB, 0, 0, shstrtab_off, len(shstrtab_bytes), sh_addralign=1),
        ]
    )

    return bytes(buf) + shdrs


def _sum_treemap_leaves(node) -> int:
    if node.children:
        return sum(_sum_treemap_leaves(child) for child in node.children)
    return int(node.value or 0)


@pytest.fixture()
def stm32f411_target() -> TargetPreset:
    return TargetPreset(
        id="stm32f411re",
        name="STM32F411RE (Cortex-M4)",
        flash_base="0x08000000",
        flash_size_bytes=524288,
        sram_base="0x20000000",
        sram_size_bytes=131072,
    )


@pytest.fixture()
def synthetic_elf_v1() -> bytes:
    """Synthetic v1 ARM Cortex-M ELF fixture."""
    return build_synthetic_cortex_m_elf(
        isr_size=64,
        text_size=512,
        rodata_size=128,
        data_size=96,
        bss_size=256,
        debug_size=1024,
        symbols=[
            SyntheticSymbol("Reset_Handler", ".text", 0x08000041, 64, STT_FUNC, STB_GLOBAL),
            SyntheticSymbol("UART2_Init", ".text", 0x08000081, 200, STT_FUNC, STB_GLOBAL),
            # Competing weak alias at identical address/size: must not double-count in treemap.
            SyntheticSymbol("Default_Handler", ".text", 0x08000149, 16, STT_FUNC, STB_GLOBAL),
            SyntheticSymbol("EXTI0_IRQHandler", ".text", 0x08000149, 16, STT_FUNC, STB_WEAK),
            # ARM mapping symbol must be ignored.
            SyntheticSymbol("$t", ".text", 0x08000040, 12, STT_NOTYPE, STB_LOCAL),
            SyntheticSymbol("kBannerText", ".rodata", 0x08000240, 64, STT_OBJECT, STB_LOCAL),
            SyntheticSymbol("g_uart_baud", ".data", 0x20000000, 32, STT_OBJECT, STB_GLOBAL),
            SyntheticSymbol("g_rx_ringbuf", ".bss", 0x20000060, 256, STT_OBJECT, STB_GLOBAL),
        ],
    )


@pytest.fixture()
def synthetic_elf_v2() -> bytes:
    """Synthetic v2 ARM Cortex-M ELF fixture with added/removed/modified symbols."""
    return build_synthetic_cortex_m_elf(
        isr_size=64,
        text_size=768,    # +256 B in Flash
        rodata_size=128,
        data_size=96,
        bss_size=192,     # -64 B in SRAM
        debug_size=1024,
        symbols=[
            SyntheticSymbol("Reset_Handler", ".text", 0x08000041, 64, STT_FUNC, STB_GLOBAL),
            # Modified: 200 -> 320 (+120 B)
            SyntheticSymbol("UART2_Init", ".text", 0x08000081, 320, STT_FUNC, STB_GLOBAL),
            # Added: +128 B
            SyntheticSymbol("DMA_Transfer_Handler", ".text", 0x080001C1, 128, STT_FUNC, STB_GLOBAL),
            SyntheticSymbol("Default_Handler", ".text", 0x08000241, 16, STT_FUNC, STB_GLOBAL),
            # kBannerText removed (-64 B)
            SyntheticSymbol("g_uart_baud", ".data", 0x20000000, 32, STT_OBJECT, STB_GLOBAL),
            # Modified: 256 -> 192 (-64 B)
            SyntheticSymbol("g_rx_ringbuf", ".bss", 0x20000060, 192, STT_OBJECT, STB_GLOBAL),
        ],
    )


def test_shf_alloc_and_lma_vma_dual_accounting(
    synthetic_elf_v1: bytes,
    stm32f411_target: TargetPreset,
) -> None:
    """Verify SHF_ALLOC filtering, .data in BOTH Flash & SRAM, and .bss in SRAM only."""
    parsed = parse_elf_bytes(
        synthetic_elf_v1,
        filename="synthetic_v1.elf",
        elf_id="test0001",
        target=stm32f411_target,
    )
    res = parsed.response

    assert res.arch == "ARM-32-LE"
    assert res.entry_point == "0x08000041"

    sec_map = {s.name: s for s in res.sections}
    # Non-alloc sections must never appear
    assert ".debug_info" not in sec_map
    assert ".comment" not in sec_map
    assert ".symtab" not in sec_map

    # Verify regions and LMA != VMA for .data
    assert sec_map[".isr_vector"].region == "FLASH"
    assert sec_map[".text"].region == "FLASH"
    assert sec_map[".rodata"].region == "FLASH"
    assert sec_map[".data"].region == "FLASH_AND_SRAM"
    assert sec_map[".data"].vma == "0x20000000"
    assert sec_map[".data"].lma == "0x080002C0"
    assert sec_map[".bss"].region == "SRAM"

    # Hard Invariant:
    # Flash = .isr_vector(64) + .text(512) + .rodata(128) + .data(96) = 800 B
    # SRAM  = .data(96) + .bss(256) = 352 B
    summary = res.memory_summary
    assert summary.flash_used_bytes == 800
    assert summary.sram_used_bytes == 352
    assert summary.breakdown.text == 576      # .isr_vector(64) + .text(512)
    assert summary.breakdown.rodata == 128
    assert summary.breakdown.data == 96
    assert summary.breakdown.bss == 256
    assert (
        summary.breakdown.text + summary.breakdown.rodata + summary.breakdown.data
        == summary.flash_used_bytes
    )
    assert summary.breakdown.data + summary.breakdown.bss == summary.sram_used_bytes


def test_treemap_exact_100_percent_attribution_and_unattributed(
    synthetic_elf_v1: bytes,
    stm32f411_target: TargetPreset,
) -> None:
    """Verify treemap leaf sums match Flash/SRAM totals 100% and include [unattributed]."""
    res = parse_elf_bytes(
        synthetic_elf_v1,
        filename="synthetic_v1.elf",
        elf_id="test0002",
        target=stm32f411_target,
    ).response

    regions = {node.name: node for node in res.treemap}
    assert set(regions.keys()) == {"FLASH", "SRAM"}

    # Total leaf values must match 100% of flash_used_bytes and sram_used_bytes
    assert _sum_treemap_leaves(regions["FLASH"]) == res.memory_summary.flash_used_bytes
    assert _sum_treemap_leaves(regions["SRAM"]) == res.memory_summary.sram_used_bytes

    # Check .text children: Reset_Handler(64) + UART2_Init(200) + Default_Handler(16) + [unattributed](232) = 512
    flash_secs = {sec.name: sec for sec in (regions["FLASH"].children or [])}
    text_children = {c.name: c for c in (flash_secs[".text"].children or [])}
    assert "$t" not in text_children
    assert text_children["Reset_Handler"].value == 64
    assert text_children["Reset_Handler"].addr == "0x08000040"  # Thumb bit cleared for display addr
    assert text_children["UART2_Init"].value == 200
    assert text_children["Default_Handler"].value == 16
    assert "EXTI0_IRQHandler" not in text_children  # Weak alias deduplicated
    assert text_children["[unattributed]"].value == 232

    # Check .bss has 100% attributed symbol, so no [unattributed] node is added
    sram_secs = {sec.name: sec for sec in (regions["SRAM"].children or [])}
    bss_children = {c.name: c for c in (sram_secs[".bss"].children or [])}
    assert bss_children["g_rx_ringbuf"].value == 256
    assert "[unattributed]" not in bss_children


def test_elf_diff_engine(
    synthetic_elf_v1: bytes,
    synthetic_elf_v2: bytes,
    stm32f411_target: TargetPreset,
) -> None:
    """Verify binary diff computes Flash/SRAM deltas and added/removed/modified symbols."""
    diff = diff_elf_bytes(
        base_bytes=synthetic_elf_v1,
        base_filename="firmware_v1.elf",
        new_bytes=synthetic_elf_v2,
        new_filename="firmware_v2.elf",
        target=stm32f411_target,
    )

    assert diff.summary_delta.flash_delta_bytes == 256
    assert diff.summary_delta.sram_delta_bytes == -64

    by_name = {item.name: item for item in diff.symbols}
    assert by_name["DMA_Transfer_Handler"].status == "added"
    assert by_name["DMA_Transfer_Handler"].delta == 128

    assert by_name["kBannerText"].status == "removed"
    assert by_name["kBannerText"].delta == -64

    assert by_name["UART2_Init"].status == "modified"
    assert by_name["UART2_Init"].base_size == 200
    assert by_name["UART2_Init"].new_size == 320
    assert by_name["UART2_Init"].delta == 120

    assert by_name["g_rx_ringbuf"].status == "modified"
    assert by_name["g_rx_ringbuf"].delta == -64

    # Unchanged symbols must not appear in diff output
    assert "Reset_Handler" not in by_name
    assert "g_uart_baud" not in by_name


def test_invalid_elf_raises_validation_error() -> None:
    """Non-ELF bytes must fail with ElfValidationError."""
    with pytest.raises(ElfValidationError, match="magic header"):
        parse_elf_bytes(b"NOT_AN_ELF_FILE", filename="bad.elf")


def test_fastapi_endpoints_phase1(
    synthetic_elf_v1: bytes,
    synthetic_elf_v2: bytes,
) -> None:
    """Verify HTTP routes: /, /api/v1/targets, /api/v1/elf/analyze, /api/v1/elf/diff."""
    client = TestClient(app)

    # Index page serves HTML
    index_res = client.get("/")
    assert index_res.status_code == 200
    assert "Cortex Workbench" in index_res.text

    # Targets endpoint
    targets_res = client.get("/api/v1/targets")
    assert targets_res.status_code == 200
    targets_body = targets_res.json()
    target_ids = [t["id"] for t in targets_body["targets"]]
    assert "stm32f411re" in target_ids
    assert "custom" in target_ids

    # Analyze valid synthetic ELF
    analyze_res = client.post(
        "/api/v1/elf/analyze",
        files={"file": ("synthetic_v1.elf", synthetic_elf_v1, "application/octet-stream")},
        data={"target_id": "stm32f411re"},
    )
    assert analyze_res.status_code == 200
    body = analyze_res.json()
    assert len(body["elf_id"]) == 8
    assert body["memory_summary"]["flash_used_bytes"] == 800
    assert body["memory_summary"]["sram_used_bytes"] == 352

    # Analyze invalid magic bytes -> HTTP 400
    bad_magic_res = client.post(
        "/api/v1/elf/analyze",
        files={"file": ("fake.elf", b"hello world", "application/octet-stream")},
    )
    assert bad_magic_res.status_code == 400
    assert "magic header" in bad_magic_res.json()["detail"].lower()

    # Analyze invalid extension -> HTTP 400
    bad_ext_res = client.post(
        "/api/v1/elf/analyze",
        files={"file": ("readme.txt", synthetic_elf_v1, "text/plain")},
    )
    assert bad_ext_res.status_code == 400
    assert "extension" in bad_ext_res.json()["detail"].lower()

    # Diff valid synthetic ELFs
    diff_res = client.post(
        "/api/v1/elf/diff",
        files={
            "base_file": ("synthetic_v1.elf", synthetic_elf_v1, "application/octet-stream"),
            "new_file": ("synthetic_v2.elf", synthetic_elf_v2, "application/octet-stream"),
        },
        data={"target_id": "stm32f411re"},
    )
    assert diff_res.status_code == 200
    diff_body = diff_res.json()
    assert diff_body["summary_delta"]["flash_delta_bytes"] == 256
    assert diff_body["summary_delta"]["sram_delta_bytes"] == -64


def test_stm32_ccmram_classified_as_sram_not_flash(stm32f411_target: TargetPreset) -> None:
    """Verify STM32 CCM RAM at 0x10000000 is classified as FLASH_AND_SRAM (or SRAM), never FLASH."""
    from app.core.elf_parser import _classify_section_region

    # Initialized .ccmram copied from Flash LMA -> CCM RAM VMA (0x10000000)
    region_init = _classify_section_region(
        name=".ccmram",
        sh_type="SHT_PROGBITS",
        vma=0x10000000,
        lma=0x08004800,
        flash_base=0x08000000,
        flash_size=stm32f411_target.flash_size_bytes,
        sram_base=0x20000000,
        sram_size=stm32f411_target.sram_size_bytes,
    )
    assert region_init == "FLASH_AND_SRAM"

    # Uninitialized .ccmram (SHT_NOBITS) -> SRAM only
    region_nobits = _classify_section_region(
        name=".ccmram",
        sh_type="SHT_NOBITS",
        vma=0x10000000,
        lma=0x10000000,
        flash_base=0x08000000,
        flash_size=stm32f411_target.flash_size_bytes,
        sram_base=0x20000000,
        sram_size=stm32f411_target.sram_size_bytes,
    )
    assert region_nobits == "SRAM"

    # RP2040 XIP Flash explicitly rooted at 0x10000000 still classifies as FLASH
    region_rp2040 = _classify_section_region(
        name=".text",
        sh_type="SHT_PROGBITS",
        vma=0x10000100,
        lma=0x10000100,
        flash_base=0x10000000,
        flash_size=2 * 1024 * 1024,
        sram_base=0x20000000,
        sram_size=264 * 1024,
    )
    assert region_rp2040 == "FLASH"


def test_stripped_elf_without_symtab_parses_100_percent_unattributed(
    stm32f411_target: TargetPreset,
) -> None:
    """Stripped ELF (no symbols in .symtab) must still compute exact totals and [unattributed] treemap."""
    stripped_elf = build_synthetic_cortex_m_elf(
        isr_size=64,
        text_size=512,
        rodata_size=128,
        data_size=96,
        bss_size=256,
        symbols=[],  # No defined symbols
    )
    res = parse_elf_bytes(stripped_elf, filename="stripped.elf", target=stm32f411_target).response
    assert res.memory_summary.flash_used_bytes == 800
    assert res.memory_summary.sram_used_bytes == 352
    regions = {node.name: node for node in res.treemap}
    assert _sum_treemap_leaves(regions["FLASH"]) == 800
    assert _sum_treemap_leaves(regions["SRAM"]) == 352

