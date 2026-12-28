"""ARM Cortex-M Interrupt Vector Table Auditor.

Cross-references the ELF binary's .isr_vector (or fallback vector section) and .symtab
against IRQ definitions parsed from a CMSIS-SVD file.

Hard embedded invariants enforced:
- Entry 0 is Initial Stack Pointer (MSP), NOT a function pointer.
- Entries 1..15 are ARM Core Exceptions (Reset .. SysTick).
- Entry 16 + N maps to IRQ N from the SVD.
- Every non-zero handler address (entry >= 1) MUST have bit 0 (Thumb bit) == 1.
  Real symbol address = raw_addr & ~1. If bit 0 == 0, flag thumb_bit_valid=False with warning.
- Weak alias resolution distinguishes Default_Handler from custom strong IRQ handlers.
"""

from __future__ import annotations

import io
import struct
from dataclasses import dataclass

from elftools.common.exceptions import ELFError
from elftools.elf.elffile import ELFFile
from elftools.elf.sections import Section, SymbolTableSection

from app.core.elf_parser import SHF_ALLOC, validate_elf_magic
from app.core.svd_parser import ParsedSvdDevice
from app.schemas.svd import SvdInterrupt
from app.schemas.vector import (
    VectorAuditResponse,
    VectorAuditStats,
    VectorEntry,
    VectorEntryStatus,
)

CORE_EXCEPTIONS: dict[int, str] = {
    1: "Reset",
    2: "NMI",
    3: "HardFault",
    4: "MemManage",
    5: "BusFault",
    6: "UsageFault",
    7: "Reserved (7)",
    8: "Reserved (8)",
    9: "Reserved (9)",
    10: "Reserved (10)",
    11: "SVCall",
    12: "DebugMonitor",
    13: "Reserved (13)",
    14: "PendSV",
    15: "SysTick",
}

_VECTOR_SECTION_NAMES: tuple[str, ...] = (
    ".isr_vector",
    ".vectors",
    ".vector_table",
    ".text.vectors",
)

_DEFAULT_HANDLER_NAMES: frozenset[str] = frozenset(
    {
        "Default_Handler",
        "Dummy_Handler",
        "Default_IRQHandler",
        "Infinite_Loop",
        "Unused_Handler",
        "__default_handler",
    }
)

_BIND_PRIORITY: dict[str, int] = {
    "STB_GLOBAL": 3,
    "STB_LOCAL": 2,
    "STB_WEAK": 1,
}


class VectorAuditError(ValueError):
    """Raised when vector table auditing cannot proceed due to invalid inputs."""


@dataclass(frozen=True)
class _SymRecord:
    name: str
    addr: int
    size: int
    bind: str
    sym_type: str


def _format_hex(value: int) -> str:
    return f"0x{value:08X}"


def _find_vector_section(elf: ELFFile) -> Section:
    """Locate .isr_vector, falling back to .vectors or the lowest-VMA allocated Flash section."""
    by_name: dict[str, Section] = {}
    alloc_candidates: list[Section] = []

    for section in elf.iter_sections():
        sh_flags = int(section["sh_flags"])
        sh_size = int(section["sh_size"])
        sh_type = str(section["sh_type"])
        if (sh_flags & SHF_ALLOC) == 0 or sh_size < 8 or sh_type == "SHT_NOBITS":
            continue
        by_name[section.name] = section
        alloc_candidates.append(section)

    for preferred in _VECTOR_SECTION_NAMES:
        if preferred in by_name:
            return by_name[preferred]

    # Fallback: first allocated non-NOBITS section at the lowest Flash address
    flash_candidates = [
        sec for sec in alloc_candidates if int(sec["sh_addr"]) < 0x20000000
    ]
    pool = flash_candidates if flash_candidates else alloc_candidates
    if not pool:
        raise VectorAuditError(
            "Could not find '.isr_vector' or any allocated Flash section containing a vector table."
        )

    pool.sort(key=lambda s: int(s["sh_addr"]))
    return pool[0]


def _index_symtab_by_addr(elf: ELFFile) -> dict[int, list[_SymRecord]]:
    """Index defined symbols in .symtab by Thumb-normalized address (st_value & ~1)."""
    addr_map: dict[int, list[_SymRecord]] = {}

    for section in elf.iter_sections():
        if not isinstance(section, SymbolTableSection) or section.name != ".symtab":
            continue

        for sym in section.iter_symbols():
            shndx = sym["st_shndx"]
            if not isinstance(shndx, int) or shndx == 0:
                continue

            name = sym.name.strip()
            if not name or name.startswith("$"):
                continue

            sym_type = str(sym["st_info"]["type"])
            if sym_type in ("STT_SECTION", "STT_FILE"):
                continue

            raw_val = int(sym["st_value"])
            norm_addr = raw_val & ~1
            rec = _SymRecord(
                name=name,
                addr=norm_addr,
                size=int(sym["st_size"]),
                bind=str(sym["st_info"]["bind"]),
                sym_type=sym_type,
            )
            addr_map.setdefault(norm_addr, []).append(rec)

    return addr_map


def _is_default_handler_name(name: str) -> bool:
    if name in _DEFAULT_HANDLER_NAMES:
        return True
    lower = name.lower()
    return "default_handler" in lower or "dummy_handler" in lower


def _resolve_handler_symbol(
    handler_addr: int,
    exception_name: str,
    addr_map: dict[int, list[_SymRecord]],
) -> tuple[_SymRecord | None, bool]:
    """Resolve symbol at handler_addr and return (symbol_record, is_default_handler).

    Handles weak aliases cleanly:
    - If Default_Handler shares handler_addr with weak IRQ aliases (typical STM32 startup),
      reports Default_Handler with is_default=True.
    - If a strong (STB_GLOBAL) non-default handler is defined at handler_addr,
      prefers it over weak aliases and returns is_default=False.
    """
    candidates = addr_map.get(handler_addr, [])
    if not candidates:
        return None, False

    default_recs = [c for c in candidates if _is_default_handler_name(c.name)]
    strong_custom = [
        c
        for c in candidates
        if not _is_default_handler_name(c.name) and c.bind == "STB_GLOBAL"
    ]

    # If a Default_Handler exists at this address and no strong custom symbol shares it,
    # any weak aliases at this address are simply pointing to Default_Handler.
    if default_recs and not strong_custom:
        default_recs.sort(key=lambda c: (-_BIND_PRIORITY.get(c.bind, 0), -c.size, c.name))
        return default_recs[0], True

    # Otherwise select the best custom symbol (strong > local > weak, matching name preferred).
    non_default = [c for c in candidates if not _is_default_handler_name(c.name)]
    pool = non_default if non_default else candidates
    exc_lower = exception_name.lower()

    def _rank(rec: _SymRecord) -> tuple[int, int, int, int, str]:
        bind_score = _BIND_PRIORITY.get(rec.bind, 0)
        func_score = 1 if rec.sym_type == "STT_FUNC" else 0
        name_match = 1 if exc_lower in rec.name.lower() else 0
        return (-bind_score, -name_match, -func_score, -rec.size, rec.name)

    pool.sort(key=_rank)
    best = pool[0]
    return best, _is_default_handler_name(best.name)


def audit_vector_table(
    elf_bytes: bytes,
    svd_device: ParsedSvdDevice,
    elf_id: str = "preview-elf",
    svd_id: str = "preview-svd",
) -> VectorAuditResponse:
    """Audit Cortex-M interrupt vector table by cross-referencing ELF and SVD."""
    validate_elf_magic(elf_bytes)

    try:
        elf = ELFFile(io.BytesIO(elf_bytes))
    except ELFError as exc:
        raise VectorAuditError(f"Failed to parse ELF binary: {exc}") from exc

    if elf.elfclass != 32 or not elf.little_endian or str(elf.header["e_machine"]) != "EM_ARM":
        raise VectorAuditError(
            "Vector Table Auditor requires a 32-bit Little-Endian ARM Cortex-M ELF binary."
        )

    vec_sec = _find_vector_section(elf)
    vec_base = int(vec_sec["sh_addr"])
    raw_bytes = vec_sec.data()

    word_count = len(raw_bytes) // 4
    if word_count < 2:
        raise VectorAuditError(
            f"Vector section '{vec_sec.name}' is too small ({len(raw_bytes)} bytes) to hold MSP and Reset_Handler."
        )

    words: tuple[int, ...] = struct.unpack(f"<{word_count}I", raw_bytes[: word_count * 4])

    # Hard invariant: Entry 0 is Initial Stack Pointer (MSP), NOT a function pointer.
    initial_sp = _format_hex(words[0])

    # Map SVD interrupts by IRQ number
    irq_by_num: dict[int, SvdInterrupt] = {}
    for irq in svd_device.interrupts:
        if irq.value not in irq_by_num:
            irq_by_num[irq.value] = irq

    sym_by_addr = _index_symtab_by_addr(elf)

    entries: list[VectorEntry] = []
    custom_count = 0
    default_count = 0
    unassigned_count = 0
    anomaly_count = 0

    for idx in range(1, word_count):
        raw_addr = words[idx]
        raw_addr_hex = _format_hex(raw_addr)

        if idx <= 15:
            irq_number: int | None = None
            exception_name = CORE_EXCEPTIONS[idx]
            peripheral: str | None = "ARM_CORE"
        else:
            irq_num = idx - 16
            irq_number = irq_num
            svd_irq = irq_by_num.get(irq_num)
            exception_name = svd_irq.name if svd_irq else f"IRQ{irq_num}"
            peripheral = svd_irq.peripheral if svd_irq else None

        # Slot is zero (unassigned)
        if raw_addr == 0:
            if idx == 1:
                # Reset vector MUST NOT be zero
                status: VectorEntryStatus = "anomaly"
                warning: str | None = "Reset_Handler vector (entry 1) is 0x00000000; MCU cannot boot."
                thumb_valid = False
                anomaly_count += 1
            else:
                status = "unassigned"
                warning = None
                thumb_valid = True
                unassigned_count += 1

            entries.append(
                VectorEntry(
                    index=idx,
                    irq_number=irq_number,
                    exception_name=exception_name,
                    peripheral=peripheral,
                    raw_address=raw_addr_hex,
                    handler_address=None,
                    thumb_bit_valid=thumb_valid,
                    resolved_symbol=None,
                    handler_size_bytes=0,
                    status=status,
                    warning=warning,
                )
            )
            continue

        # Non-zero vector entry: Hard invariant — Thumb bit (bit 0) MUST be 1.
        thumb_valid = (raw_addr & 1) == 1
        real_addr = raw_addr & ~1
        real_addr_hex = _format_hex(real_addr)

        sym_rec, is_default = _resolve_handler_symbol(real_addr, exception_name, sym_by_addr)
        sym_name = sym_rec.name if sym_rec else None
        sym_size = sym_rec.size if sym_rec else 0

        if not thumb_valid:
            status = "anomaly"
            warning = (
                f"Thumb bit (bit 0) is 0 in {raw_addr_hex}. "
                "ARM Cortex-M requires bit 0 = 1 for all exception handlers (else INVSTATE UsageFault/HardFault)."
            )
            anomaly_count += 1
        elif sym_rec is None:
            status = "anomaly"
            warning = (
                f"Handler address {real_addr_hex} has no matching symbol in .symtab "
                "(stripped binary or misaligned vector target)."
            )
            anomaly_count += 1
        elif is_default:
            status = "default"
            warning = None
            default_count += 1
        else:
            status = "custom"
            warning = None
            custom_count += 1

        entries.append(
            VectorEntry(
                index=idx,
                irq_number=irq_number,
                exception_name=exception_name,
                peripheral=peripheral,
                raw_address=raw_addr_hex,
                handler_address=real_addr_hex,
                thumb_bit_valid=thumb_valid,
                resolved_symbol=sym_name,
                handler_size_bytes=sym_size,
                status=status,
                warning=warning,
            )
        )

    stats = VectorAuditStats(
        total_entries=len(entries),
        custom_handlers=custom_count,
        default_handlers=default_count,
        unassigned_zero=unassigned_count,
        anomalies=anomaly_count,
    )

    return VectorAuditResponse(
        elf_id=elf_id,
        svd_id=svd_id,
        vector_section=vec_sec.name,
        vector_table_base=_format_hex(vec_base),
        initial_sp=initial_sp,
        stats=stats,
        entries=entries,
    )
