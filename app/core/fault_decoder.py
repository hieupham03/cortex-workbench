"""ARMv7-M / Cortex-M HardFault, CFSR (MMFSR/BFSR/UFSR), HFSR & EXC_RETURN decoder."""

from __future__ import annotations

import io

from elftools.common.exceptions import ELFError
from elftools.elf.elffile import ELFFile
from elftools.elf.sections import SymbolTableSection

from app.schemas.fault import (
    DecodedFaultBit,
    FaultDecodeRequest,
    FaultDecodeResponse,
    ResolvedCrashLocation,
)

# (bit_index, register_group, name, severity, summary, likely_cause, remediation)
_CFSR_BIT_SPECS: tuple[tuple[int, str, str, str, str, str, str], ...] = (
    # MMFSR (bits 0..7)
    (0, "MMFSR", "IACCVIOL", "critical", "Instruction access violation",
     "CPU tried to fetch an instruction from an MPU-protected or Execute-Never (XN) region (e.g. SRAM/Peripheral/NULL).",
     "Check function pointers, corrupted LR on stack, or MPU XN region configuration."),
    (1, "MMFSR", "DACCVIOL", "critical", "Data access violation",
     "Data read/write violated MPU permissions or accessed an unmapped memory region.",
     "Inspect MMFAR (if MMARVALID=1) and check pointer bounds / MPU regions."),
    (3, "MMFSR", "MUNSTKERR", "critical", "MemManage fault on exception unstacking",
     "Stack pointer became corrupted before returning from an exception.",
     "Inspect stack overflow or manual MSP/PSP manipulation inside an ISR."),
    (4, "MMFSR", "MSTKERR", "critical", "MemManage fault on exception stacking",
     "Stack overflow hit an MPU guard region or ran off the bottom of SRAM during interrupt entry.",
     "Increase stack size in linker script and check deep recursion / large local arrays."),
    (5, "MMFSR", "MLSPERR", "warning", "MemManage fault during FP lazy state preservation",
     "FPU context save overflowed stack or violated MPU permissions.",
     "Reserve extra stack headroom (~104 bytes) when FPU lazy stacking is active."),
    # BFSR (bits 8..15)
    (8, "BFSR", "IBUSERR", "critical", "Instruction bus error",
     "Prefetch from an invalid memory bus address (e.g. unmapped Flash/external memory).",
     "Check branch target / corrupted function pointer or QSPI/FMC memory mapping."),
    (9, "BFSR", "PRECISERR", "critical", "Precise data bus error",
     "Exact load/store instruction accessed a faulting bus address (disabled peripheral clock or invalid pointer).",
     "Check BFAR (if BFARVALID=1) and verify RCC peripheral clock is enabled before register access."),
    (10, "BFSR", "IMPRECISERR", "warning", "Imprecise data bus error",
     "Buffered write failed asynchronously (PC may point a few instructions past the offending store).",
     "Temporarily set ACTLR.DISDEFWBUF=1 to turn this into a precise fault and pinpoint the exact PC."),
    (11, "BFSR", "UNSTKERR", "critical", "BusFault on exception unstacking",
     "Bus error while popping stacked registers on exception exit.",
     "Check corrupted SP or stack memory overrun."),
    (12, "BFSR", "STKERR", "critical", "BusFault on exception stacking",
     "Stack overflow crossed the bottom of SRAM (e.g. below 0x20000000) when entering an interrupt.",
     "Increase main/task stack size; verify entry 0 (Initial MSP) in .isr_vector."),
    (13, "BFSR", "LSPERR", "warning", "BusFault during FP lazy state preservation",
     "Bus error while stacking FPU registers.",
     "Increase stack allocation for tasks using floating-point instructions."),
    # UFSR (bits 16..31)
    (16, "UFSR", "UNDEFINSTR", "critical", "Undefined instruction executed",
     "CPU executed garbage opcode (corrupted Flash, jumping into data, or unenabled FPU instruction).",
     "Verify PC points to valid Thumb code and check FPU CPACR enable bits if using float."),
    (17, "UFSR", "INVSTATE", "critical", "Invalid EPSR/Thumb execution state",
     "Branch or interrupt vector loaded an address with bit 0 (Thumb bit) = 0!",
     "Run Vector Table Auditor to check T=0! vectors; ensure assembly handlers use .thumb_func."),
    (18, "UFSR", "INVPC", "critical", "Invalid PC load / illegal EXC_RETURN",
     "Corrupted EXC_RETURN value in LR or invalid stacked PC on exception exit.",
     "Inspect stack corruption inside ISR or RTOS context switch code."),
    (19, "UFSR", "NOCP", "critical", "No coprocessor (FPU disabled)",
     "Executed floating-point instruction while FPU (CP10/CP11 in SCB->CPACR) is disabled.",
     "Enable FPU in SystemInit(): SCB->CPACR |= (0xFU << 20); before any float math."),
    (24, "UFSR", "UNALIGNED", "warning", "Unaligned memory access",
     "Multi-word access (LDM/STM/LDRD/STRD) or unaligned access with CCR.UNALIGN_TRP=1.",
     "Align structs/DMA buffers to 4-byte boundaries (__attribute__((aligned(4))))."),
    (25, "UFSR", "DIVBYZERO", "critical", "Integer division by zero",
     "Executed SDIV/UDIV with divisor = 0 while SCB->CCR.DIV_0_TRP=1.",
     "Guard divisor against zero at the crashing PC function."),
)

_HFSR_BIT_SPECS: tuple[tuple[int, str, str, str, str, str], ...] = (
    (1, "VECTTBL", "critical", "Vector table read fault on exception processing",
     "Bus error while reading the vector table (corrupted SCB->VTOR address).",
     "Verify SCB->VTOR alignment (power-of-two) and that it points to valid Flash/SRAM."),
    (30, "FORCED", "warning", "Forced HardFault (escalated configurable fault)",
     "A MemManage, BusFault, or UsageFault escalated to HardFault because its handler was disabled or lower priority.",
     "Inspect active MMFSR/BFSR/UFSR flags above for the root cause."),
    (31, "DEBUGEVT", "info", "Debug event triggered HardFault",
     "BKPT instruction or debug event occurred while debugger was not attached.",
     "Remove semihosting/hardcoded BKPT instructions from standalone firmware."),
)


def _parse_hex_u32(raw: str | None, field_name: str) -> int | None:
    if raw is None or raw.strip() == "":
        return None
    cleaned = raw.strip().replace("_", "")
    try:
        val = int(cleaned, 16)
    except ValueError as exc:
        raise ValueError(f"Invalid 32-bit hex value for {field_name}: {raw!r}") from exc
    if val < 0 or val > 0xFFFFFFFF:
        raise ValueError(f"{field_name} value {raw!r} exceeds 32-bit unsigned range.")
    return val


def _fmt_hex(val: int) -> str:
    return f"0x{val:08X}"


def _decode_exc_return(lr: int) -> str | None:
    """Decode ARMv7-M EXC_RETURN magic values in LR (0xFFFFFFxx)."""
    if (lr & 0xFFFFFF00) != 0xFFFFFF00:
        return None
    mode = "Handler mode (nested ISR)" if (lr & 0x8) == 0 else "Thread mode (main/task)"
    stack = "PSP (Process Stack)" if (lr & 0x4) else "MSP (Main Stack)"
    fpu = "Extended FP frame (26 words)" if (lr & 0x10) == 0 else "Basic frame (8 words)"
    return f"EXC_RETURN {_fmt_hex(lr)}: Returning to {mode} using {stack}, {fpu}."


def _resolve_addr_in_elf(elf_bytes: bytes, addr: int) -> ResolvedCrashLocation:
    """Resolve an instruction address (PC/LR) to enclosing function + byte offset from ELF .symtab."""
    clean_addr = addr & ~1
    addr_hex = _fmt_hex(clean_addr)

    try:
        elf = ELFFile(io.BytesIO(elf_bytes))
    except ELFError:
        return ResolvedCrashLocation(address=addr_hex, display=addr_hex)

    best_match: tuple[int, str, str] | None = None  # (offset, name, section_name)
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
            start = int(sym["st_value"]) & ~1
            size = int(sym["st_size"])
            if size > 0:
                if start <= clean_addr < (start + size):
                    offset = clean_addr - start
                    sec_name = elf.get_section(shndx).name
                    if best_match is None or offset < best_match[0]:
                        best_match = (offset, name, sec_name)
            elif start == clean_addr:
                sec_name = elf.get_section(shndx).name
                if best_match is None:
                    best_match = (0, name, sec_name)

    if best_match is None:
        return ResolvedCrashLocation(
            address=addr_hex,
            symbol=None,
            offset_bytes=0,
            section=None,
            display=f"{addr_hex} (no matching symbol in .symtab)",
        )

    offset, sym_name, sec_name = best_match
    disp = f"{sym_name} + 0x{offset:X} ({addr_hex})" if offset > 0 else f"{sym_name} ({addr_hex})"
    return ResolvedCrashLocation(
        address=addr_hex,
        symbol=sym_name,
        offset_bytes=offset,
        section=sec_name,
        display=disp,
    )


def decode_cortex_m_fault(
    req: FaultDecodeRequest,
    elf_bytes: bytes | None = None,
) -> FaultDecodeResponse:
    """Decode CFSR, HFSR, MMFAR, BFAR, PC, and LR into actionable diagnostics."""
    cfsr = _parse_hex_u32(req.cfsr, "cfsr") or 0
    hfsr = _parse_hex_u32(req.hfsr, "hfsr") or 0
    mmfar = _parse_hex_u32(req.mmfar, "mmfar")
    bfar = _parse_hex_u32(req.bfar, "bfar")
    pc = _parse_hex_u32(req.pc, "pc")
    lr = _parse_hex_u32(req.lr, "lr")

    mmfsr = cfsr & 0xFF
    bfsr = (cfsr >> 8) & 0xFF
    ufsr = (cfsr >> 16) & 0xFFFF

    active_faults: list[DecodedFaultBit] = []

    for bit, group, name, severity, summary, cause, fix in _CFSR_BIT_SPECS:
        if (cfsr >> bit) & 1:
            active_faults.append(
                DecodedFaultBit(
                    register_group=group,  # type: ignore[arg-type]
                    bit=bit,
                    name=name,
                    severity=severity,  # type: ignore[arg-type]
                    summary=summary,
                    likely_cause=cause,
                    remediation=fix,
                )
            )

    for bit, name, severity, summary, cause, fix in _HFSR_BIT_SPECS:
        if (hfsr >> bit) & 1:
            active_faults.append(
                DecodedFaultBit(
                    register_group="HFSR",
                    bit=bit,
                    name=name,
                    severity=severity,  # type: ignore[arg-type]
                    summary=summary,
                    likely_cause=cause,
                    remediation=fix,
                )
            )

    # Check MMARVALID (CFSR bit 7) and BFARVALID (CFSR bit 15)
    fault_address: str | None = None
    fault_address_source: str | None = None
    if ((cfsr >> 7) & 1) and mmfar is not None:
        fault_address = _fmt_hex(mmfar)
        fault_address_source = "MMFAR (valid: CFSR.MMARVALID=1)"
    elif ((cfsr >> 15) & 1) and bfar is not None:
        fault_address = _fmt_hex(bfar)
        fault_address_source = "BFAR (valid: CFSR.BFARVALID=1)"
    elif bfar is not None and bfar != 0:
        fault_address = _fmt_hex(bfar)
        fault_address_source = "BFAR (unverified: BFARVALID=0)"
    elif mmfar is not None and mmfar != 0:
        fault_address = _fmt_hex(mmfar)
        fault_address_source = "MMFAR (unverified: MMARVALID=0)"

    exc_return_summary = _decode_exc_return(lr) if lr is not None else None

    pc_loc: ResolvedCrashLocation | None = None
    if pc is not None:
        pc_loc = _resolve_addr_in_elf(elf_bytes, pc) if elf_bytes else ResolvedCrashLocation(address=_fmt_hex(pc & ~1), display=_fmt_hex(pc))

    lr_loc: ResolvedCrashLocation | None = None
    if lr is not None and exc_return_summary is None:
        lr_loc = _resolve_addr_in_elf(elf_bytes, lr) if elf_bytes else ResolvedCrashLocation(address=_fmt_hex(lr & ~1), display=_fmt_hex(lr))

    if not active_faults:
        diagnosis = "No active fault bits detected in CFSR or HFSR (CPU status registers are clean)."
    else:
        primary = next((f for f in active_faults if f.register_group != "HFSR"), active_faults[0])
        where = f" at {pc_loc.display}" if pc_loc else ""
        addr_note = f" while accessing {fault_address}" if fault_address else ""
        diagnosis = f"{primary.register_group}.{primary.name}: {primary.summary}{where}{addr_note}."

    return FaultDecodeResponse(
        cfsr_hex=_fmt_hex(cfsr),
        hfsr_hex=_fmt_hex(hfsr),
        mmfsr_hex=f"0x{mmfsr:02X}",
        bfsr_hex=f"0x{bfsr:02X}",
        ufsr_hex=f"0x{ufsr:04X}",
        fault_address=fault_address,
        fault_address_source=fault_address_source,
        exc_return_summary=exc_return_summary,
        pc_location=pc_loc,
        lr_location=lr_loc,
        active_faults=active_faults,
        diagnosis=diagnosis,
    )
