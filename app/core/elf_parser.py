"""ARM Cortex-M (32-bit Little-Endian) ELF Memory Map parser.

Hard embedded invariants enforced:
- Only SHF_ALLOC sections are included (.debug_*, .comment, .symtab, .strtab ignored).
- .data occupies BOTH SRAM (VMA = sh_addr) and Flash (LMA from PT_LOAD p_paddr).
- .bss (SHT_NOBITS) occupies ONLY SRAM.
- Treemap leaf areas match 100% of section sizes via [unattributed] remainder nodes.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from typing import Any

from elftools.common.exceptions import ELFError
from elftools.elf.elffile import ELFFile
from elftools.elf.sections import Section, SymbolTableSection

from app.schemas.elf import (
    ElfAnalyzeResponse,
    MemoryBreakdown,
    MemoryRegion,
    MemorySummary,
    SectionInfo,
    TargetPreset,
    TreemapNode,
)

ELF_MAGIC: bytes = b"\x7fELF"
SHF_ALLOC: int = 0x2
SHF_EXECINSTR: int = 0x4

DEFAULT_TARGET = TargetPreset(
    id="stm32f411re",
    name="STM32F411RE (Cortex-M4)",
    flash_base="0x08000000",
    flash_size_bytes=524288,
    sram_base="0x20000000",
    sram_size_bytes=131072,
)

# Typical Cortex-M address windows used as fallback if a binary exceeds a smaller selected preset.
_CORTEX_M_FLASH_WINDOWS: tuple[tuple[int, int], ...] = (
    (0x08000000, 0x10000000),  # STM32 / standard Cortex-M internal Flash
    (0x00000000, 0x08000000),  # nRF / NXP / TI Flash at 0x00000000
)
_CORTEX_M_SRAM_WINDOWS: tuple[tuple[int, int], ...] = (
    (0x20000000, 0x40000000),  # Standard Cortex-M SRAM region
)
_STM32_CCMRAM_WINDOW: tuple[int, int] = (0x10000000, 0x10020000)  # STM32F4/G4 Core-Coupled SRAM

_BIND_PRIORITY: dict[str, int] = {
    "STB_GLOBAL": 3,
    "STB_LOCAL": 2,
    "STB_WEAK": 1,
}


class ElfValidationError(ValueError):
    """Raised when an uploaded file is not a valid ARM 32-bit LE ELF."""


@dataclass(frozen=True)
class ParsedSymbol:
    """Canonical symbol entry extracted from .symtab for an allocated section."""

    name: str
    section: str
    region: MemoryRegion
    addr: int
    size: int
    sym_type: str
    bind: str


@dataclass(frozen=True)
class ParsedElfResult:
    """Full parsed ELF result including canonical symbols for diffing."""

    response: ElfAnalyzeResponse
    symbols: list[ParsedSymbol]


def _format_hex(value: int) -> str:
    return f"0x{value:08X}"


def _parse_hex_addr(addr_str: str) -> int:
    return int(addr_str, 16)


def _is_arm_mapping_symbol(name: str) -> bool:
    """Return True for ARM ELF mapping symbols ($a, $t, $d, $t.1, etc.)."""
    if not name or name[0] != "$":
        return False
    return len(name) == 2 and name[1] in ("a", "t", "d", "x") or (
        len(name) > 2 and name[1] in ("a", "t", "d", "x") and name[2] == "."
    )


def _compute_section_lma(
    section: Section,
    load_segments: list[dict[str, Any]],
) -> int:
    """Resolve section LMA using enclosing PT_LOAD Program Header p_paddr."""
    vma: int = int(section["sh_addr"])
    size: int = int(section["sh_size"])
    sh_offset: int = int(section["sh_offset"])
    sh_type: str = str(section["sh_type"])

    if sh_type == "SHT_NOBITS":
        # NOBITS sections (e.g. .bss) do not occupy file/Flash load image bytes.
        for seg in load_segments:
            p_vaddr = int(seg["p_vaddr"])
            p_memsz = int(seg["p_memsz"])
            if p_vaddr <= vma and (vma + size) <= (p_vaddr + p_memsz):
                return int(seg["p_paddr"]) + (vma - p_vaddr)
        return vma

    # Primary match: both file offset and VMA fall within the PT_LOAD segment.
    for seg in load_segments:
        p_offset = int(seg["p_offset"])
        p_filesz = int(seg["p_filesz"])
        p_vaddr = int(seg["p_vaddr"])
        p_memsz = int(seg["p_memsz"])
        if (
            p_filesz > 0
            and p_offset <= sh_offset
            and (sh_offset + size) <= (p_offset + p_filesz)
            and p_vaddr <= vma
            and (vma + size) <= (p_vaddr + p_memsz)
        ):
            return int(seg["p_paddr"]) + (sh_offset - p_offset)

    # Secondary match: file offset containment alone.
    for seg in load_segments:
        p_offset = int(seg["p_offset"])
        p_filesz = int(seg["p_filesz"])
        if (
            p_filesz > 0
            and p_offset <= sh_offset
            and (sh_offset + size) <= (p_offset + p_filesz)
        ):
            return int(seg["p_paddr"]) + (sh_offset - p_offset)

    # Tertiary match: VMA containment alone.
    for seg in load_segments:
        p_vaddr = int(seg["p_vaddr"])
        p_memsz = int(seg["p_memsz"])
        if p_vaddr <= vma and (vma + size) <= (p_vaddr + p_memsz):
            return int(seg["p_paddr"]) + (vma - p_vaddr)

    return vma


def _is_in_sram(addr: int, sram_base: int, sram_size: int, flash_base: int) -> bool:
    if sram_base <= addr < (sram_base + sram_size):
        return True
    # STM32F4/G4 CCM RAM lives at 0x10000000 unless the target's Flash itself starts there (e.g. RP2040 XIP).
    if flash_base != _STM32_CCMRAM_WINDOW[0] and _STM32_CCMRAM_WINDOW[0] <= addr < _STM32_CCMRAM_WINDOW[1]:
        return True
    return any(lo <= addr < hi for lo, hi in _CORTEX_M_SRAM_WINDOWS)


def _is_in_flash(addr: int, flash_base: int, flash_size: int) -> bool:
    if flash_base <= addr < (flash_base + flash_size):
        return True
    return any(lo <= addr < hi for lo, hi in _CORTEX_M_FLASH_WINDOWS)


def _classify_section_region(
    name: str,
    sh_type: str,
    vma: int,
    lma: int,
    flash_base: int,
    flash_size: int,
    sram_base: int,
    sram_size: int,
) -> MemoryRegion:
    """Classify an SHF_ALLOC section into FLASH, SRAM, FLASH_AND_SRAM, or OTHER."""
    # Hard invariant: SHT_NOBITS (.bss, .noinit, heap/stack) occupies ONLY SRAM.
    if sh_type == "SHT_NOBITS":
        return "SRAM"

    vma_in_sram = _is_in_sram(vma, sram_base, sram_size, flash_base)
    lma_in_flash = _is_in_flash(lma, flash_base, flash_size)
    vma_in_flash = _is_in_flash(vma, flash_base, flash_size)

    # Hard invariant: Initialized SRAM data (.data, .ramfunc) with Flash LMA occupies BOTH.
    if vma_in_sram and (lma != vma) and lma_in_flash:
        return "FLASH_AND_SRAM"

    # Also handle explicit .data section when LMA != VMA even if custom memory map is used.
    if vma_in_sram and lma != vma:
        return "FLASH_AND_SRAM"

    if vma_in_flash:
        return "FLASH"

    if vma_in_sram:
        return "SRAM"

    if lma_in_flash:
        return "FLASH"

    # Fallback heuristic for custom linker scripts outside standard Cortex-M ranges.
    if name.startswith(".data"):
        return "FLASH_AND_SRAM" if lma != vma else "SRAM"
    if name.startswith(".bss"):
        return "SRAM"
    return "OTHER"


def _normalize_sym_type(raw_type: str) -> str:
    if raw_type.startswith("STT_"):
        return raw_type[4:]
    return raw_type


def _symbol_sort_rank(name: str, bind: str) -> tuple[int, int, str]:
    """Rank competing symbols sharing the same address/size (prefer non-weak, non-Default_Handler)."""
    bind_score = _BIND_PRIORITY.get(bind, 0)
    non_default_score = 0 if name == "Default_Handler" else 1
    return (bind_score, non_default_score, name)


def validate_elf_magic(data: bytes) -> None:
    """Fast pre-check of ELF magic bytes."""
    if len(data) < 4 or data[:4] != ELF_MAGIC:
        raise ElfValidationError(
            "Invalid ELF file: missing '\\x7fELF' magic header. "
            "Please upload a compiled ARM Cortex-M .elf binary."
        )


def parse_elf_bytes(
    data: bytes,
    filename: str = "firmware.elf",
    elf_id: str = "preview",
    target: TargetPreset | None = None,
) -> ParsedElfResult:
    """Parse an ARM 32-bit Little-Endian ELF binary into memory map, sections, treemap, and symbols."""
    validate_elf_magic(data)
    active_target = target or DEFAULT_TARGET

    flash_base = _parse_hex_addr(active_target.flash_base)
    flash_size = active_target.flash_size_bytes
    sram_base = _parse_hex_addr(active_target.sram_base)
    sram_size = active_target.sram_size_bytes

    try:
        elf = ELFFile(io.BytesIO(data))
    except ELFError as exc:
        raise ElfValidationError(f"Failed to parse ELF structure: {exc}") from exc

    if elf.elfclass != 32:
        raise ElfValidationError(
            f"Unsupported ELF class: {elf.elfclass}-bit. "
            "Cortex Workbench V1.0 supports 32-bit ARM Cortex-M binaries only."
        )
    if not elf.little_endian:
        raise ElfValidationError(
            "Unsupported ELF endianness: Big-Endian. "
            "Cortex Workbench V1.0 supports Little-Endian ARM Cortex-M binaries only."
        )
    e_machine = str(elf.header["e_machine"])
    if e_machine != "EM_ARM":
        raise ElfValidationError(
            f"Unsupported ELF machine architecture: {e_machine}. Expected EM_ARM (ARM Cortex-M)."
        )

    entry_point = _format_hex(int(elf.header["e_entry"]))

    load_segments: list[dict[str, Any]] = [
        dict(seg.header)
        for seg in elf.iter_segments()
        if str(seg["p_type"]) == "PT_LOAD"
    ]

    # Collect SHF_ALLOC sections with non-zero size.
    sections_info: list[SectionInfo] = []
    alloc_sections_by_idx: dict[int, tuple[SectionInfo, int, int, str]] = {}

    flash_used = 0
    sram_used = 0
    breakdown_text = 0
    breakdown_rodata = 0
    breakdown_data = 0
    breakdown_bss = 0

    for sec_idx, section in enumerate(elf.iter_sections()):
        sh_flags = int(section["sh_flags"])
        sh_size = int(section["sh_size"])
        if (sh_flags & SHF_ALLOC) == 0 or sh_size <= 0:
            continue

        sec_name = section.name or f"<section_{sec_idx}>"
        sh_type = str(section["sh_type"])
        vma = int(section["sh_addr"])
        lma = _compute_section_lma(section, load_segments)
        region = _classify_section_region(
            name=sec_name,
            sh_type=sh_type,
            vma=vma,
            lma=lma,
            flash_base=flash_base,
            flash_size=flash_size,
            sram_base=sram_base,
            sram_size=sram_size,
        )

        sec_info = SectionInfo(
            name=sec_name,
            vma=_format_hex(vma),
            lma=_format_hex(lma),
            size=sh_size,
            region=region,
        )
        sections_info.append(sec_info)
        alloc_sections_by_idx[sec_idx] = (sec_info, vma, sh_size, sh_type)

        if region == "FLASH":
            flash_used += sh_size
            if sec_name.startswith(".rodata"):
                breakdown_rodata += sh_size
            else:
                breakdown_text += sh_size
        elif region == "FLASH_AND_SRAM":
            flash_used += sh_size
            sram_used += sh_size
            breakdown_data += sh_size
        elif region == "SRAM":
            sram_used += sh_size
            if sh_type == "SHT_NOBITS" or sec_name.startswith(".bss"):
                breakdown_bss += sh_size
            elif sec_name.startswith(".data"):
                breakdown_data += sh_size
            else:
                breakdown_bss += sh_size

    # Extract symbols from .symtab mapped to SHF_ALLOC sections.
    # Deduplicate symbols occupying the exact same (sec_idx, addr, size) (e.g. weak aliases).
    dedup_by_slot: dict[tuple[int, int, int], ParsedSymbol] = {}

    for section in elf.iter_sections():
        if not isinstance(section, SymbolTableSection):
            continue
        if section.name != ".symtab":
            continue

        for sym in section.iter_symbols():
            shndx = sym["st_shndx"]
            if not isinstance(shndx, int) or shndx not in alloc_sections_by_idx:
                continue

            sym_size = int(sym["st_size"])
            if sym_size <= 0:
                continue

            sym_name = sym.name.strip()
            if not sym_name or _is_arm_mapping_symbol(sym_name):
                continue

            raw_type = str(sym["st_info"]["type"])
            if raw_type in ("STT_SECTION", "STT_FILE"):
                continue

            sym_type = _normalize_sym_type(raw_type)
            raw_bind = str(sym["st_info"]["bind"])
            raw_addr = int(sym["st_value"])
            clean_addr = (raw_addr & ~1) if sym_type == "FUNC" else raw_addr

            sec_info, _, _, _ = alloc_sections_by_idx[shndx]
            candidate = ParsedSymbol(
                name=sym_name,
                section=sec_info.name,
                region=sec_info.region,
                addr=clean_addr,
                size=sym_size,
                sym_type=sym_type,
                bind=raw_bind,
            )

            slot_key = (shndx, clean_addr, sym_size)
            existing = dedup_by_slot.get(slot_key)
            if existing is None or _symbol_sort_rank(candidate.name, candidate.bind) > _symbol_sort_rank(
                existing.name, existing.bind
            ):
                dedup_by_slot[slot_key] = candidate

    # Group canonical symbols by section index and prevent overlapping byte inflation.
    symbols_by_sec_idx: dict[int, list[ParsedSymbol]] = {}
    all_symbols: list[ParsedSymbol] = []

    for (sec_idx, _, _), sym in dedup_by_slot.items():
        symbols_by_sec_idx.setdefault(sec_idx, []).append(sym)
        all_symbols.append(sym)

    def _build_section_treemap_node(sec_idx: int) -> TreemapNode:
        sec_info, _, sec_size, _ = alloc_sections_by_idx[sec_idx]
        sec_syms = symbols_by_sec_idx.get(sec_idx, [])

        # Sort by address ascending, then largest size first to drop nested duplicate sub-symbols.
        ordered_syms = sorted(sec_syms, key=lambda s: (s.addr, -s.size, s.name))
        non_overlapping: list[ParsedSymbol] = []
        cursor_end = -1
        for sym in ordered_syms:
            if sym.addr >= cursor_end:
                non_overlapping.append(sym)
                cursor_end = sym.addr + sym.size

        children: list[TreemapNode] = []
        attributed = 0
        for sym in sorted(non_overlapping, key=lambda s: (-s.size, s.name)):
            effective_size = min(sym.size, max(0, sec_size - attributed))
            if effective_size <= 0:
                continue
            children.append(
                TreemapNode(
                    name=sym.name,
                    value=effective_size,
                    addr=_format_hex(sym.addr),
                    type=sym.sym_type,
                )
            )
            attributed += effective_size

        remainder = sec_size - attributed
        if remainder > 0:
            children.append(
                TreemapNode(
                    name="[unattributed]",
                    value=remainder,
                    addr=sec_info.vma,
                    type="UNATTRIBUTED",
                )
            )

        return TreemapNode(name=sec_info.name, children=children)

    flash_section_nodes: list[TreemapNode] = []
    sram_section_nodes: list[TreemapNode] = []

    for sec_idx, (sec_info, _, _, _) in alloc_sections_by_idx.items():
        if sec_info.region in ("FLASH", "FLASH_AND_SRAM"):
            flash_section_nodes.append(_build_section_treemap_node(sec_idx))
        if sec_info.region in ("SRAM", "FLASH_AND_SRAM"):
            sram_section_nodes.append(_build_section_treemap_node(sec_idx))

    treemap: list[TreemapNode] = []
    if flash_section_nodes:
        treemap.append(TreemapNode(name="FLASH", children=flash_section_nodes))
    if sram_section_nodes:
        treemap.append(TreemapNode(name="SRAM", children=sram_section_nodes))

    flash_percent = round((flash_used / flash_size) * 100.0, 2)
    sram_percent = round((sram_used / sram_size) * 100.0, 2)

    response = ElfAnalyzeResponse(
        elf_id=elf_id,
        filename=filename,
        arch="ARM-32-LE",
        entry_point=entry_point,
        memory_summary=MemorySummary(
            flash_used_bytes=flash_used,
            flash_limit_bytes=flash_size,
            flash_percent=flash_percent,
            sram_used_bytes=sram_used,
            sram_limit_bytes=sram_size,
            sram_percent=sram_percent,
            breakdown=MemoryBreakdown(
                text=breakdown_text,
                rodata=breakdown_rodata,
                data=breakdown_data,
                bss=breakdown_bss,
            ),
        ),
        sections=sections_info,
        treemap=treemap,
    )

    return ParsedElfResult(response=response, symbols=all_symbols)
