"""GCC -fstack-usage (.su) analyzer and ARMv7-M Thumb-16/32 function disassembler."""

from __future__ import annotations

import io
import re
import shutil
import struct
import subprocess
from pathlib import Path

from elftools.common.exceptions import ELFError
from elftools.elf.elffile import ELFFile
from elftools.elf.sections import SymbolTableSection

from app.schemas.stack import (
    DisasmLine,
    DisasmResponse,
    StackFunctionEntry,
    StackRisk,
    StackUsageResponse,
)

# Regex for GCC .su prefix: "<path>:<line>:<col>:<func>"
_SU_LOC_RE = re.compile(r"^(.*):(\d+):(\d+):(.+)$")
_OBJDUMP_LINE_RE = re.compile(r"^\s*([0-9a-fA-F]+):\s+([0-9a-fA-F ]+?)\s+([a-zA-Z.0-9]+)(?:\s+(.*))?$")

_COND_CODES: tuple[str, ...] = (
    "eq", "ne", "cs", "cc", "mi", "pl", "vs", "vc",
    "hi", "ls", "ge", "lt", "gt", "le", "al", "",
)

_REG_NAMES: tuple[str, ...] = (
    "r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7",
    "r8", "r9", "r10", "r11", "r12", "sp", "lr", "pc",
)


class StackAnalysisError(ValueError):
    """Raised when a .su file or disassembly target cannot be parsed."""


def parse_stack_usage_text(
    text: str,
    filename: str = "firmware.su",
    stack_limit_bytes: int = 2048,
) -> StackUsageResponse:
    """Parse GCC -fstack-usage (.su) text into ranked stack frames and risk warnings."""
    if stack_limit_bytes <= 0:
        raise StackAnalysisError("stack_limit_bytes must be greater than 0.")

    functions: list[StackFunctionEntry] = []
    warnings: list[str] = []
    dynamic_count = 0

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue

        parts = line.rsplit("\t", 2)
        if len(parts) != 3:
            # Allow whitespace-separated fallback for hand-crafted or reformatted .su files
            ws_parts = line.rsplit(None, 2)
            if len(ws_parts) != 3:
                continue
            parts = ws_parts

        loc_part, bytes_str, qualifier = parts[0].strip(), parts[1].strip(), parts[2].strip()
        if not bytes_str.isdigit():
            continue

        stack_bytes = int(bytes_str)
        m = _SU_LOC_RE.match(loc_part)
        if m:
            src_file, line_no, col_no, func_name = (
                m.group(1),
                int(m.group(2)),
                int(m.group(3)),
                m.group(4).strip(),
            )
        else:
            src_file, line_no, col_no, func_name = "<unknown>", 0, 0, loc_part

        is_dynamic = "dynamic" in qualifier.lower()
        if is_dynamic:
            dynamic_count += 1

        pct = (stack_bytes / stack_limit_bytes) * 100.0
        note: str | None = None
        if is_dynamic:
            risk: StackRisk = "critical"
            note = "Dynamic stack frame (VLA / alloca) — worst-case stack cannot be statically bounded."
        elif pct >= 50.0:
            risk = "critical"
            note = f"Single frame uses {pct:.1f}% of total {stack_limit_bytes:,} B stack budget!"
        elif pct >= 25.0:
            risk = "warning"
            note = f"Large frame ({pct:.1f}% of stack budget) — check large local buffers/structs."
        else:
            risk = "ok"

        functions.append(
            StackFunctionEntry(
                file=src_file,
                line=line_no,
                column=col_no,
                function=func_name,
                stack_bytes=stack_bytes,
                qualifier=qualifier,
                risk=risk,
                note=note,
            )
        )

    if not functions:
        raise StackAnalysisError(
            "No valid GCC -fstack-usage entries found. Expected lines like: "
            "'src/main.c:42:6:App_ControlLoop\\t256\\tstatic'."
        )

    functions.sort(key=lambda f: (-1 if "dynamic" in f.qualifier.lower() else 0, -f.stack_bytes, f.function))

    max_frame = max(f.stack_bytes for f in functions)
    max_pct = round((max_frame / stack_limit_bytes) * 100.0, 2)

    if dynamic_count > 0:
        warnings.append(
            f"{dynamic_count} function(s) use dynamic stack allocation (VLA/alloca) — replace with fixed-size static buffers."
        )
    if max_pct >= 50.0:
        top_fn = max(functions, key=lambda f: f.stack_bytes)
        warnings.append(
            f"'{top_fn.function}' alone consumes {top_fn.stack_bytes:,} B ({max_pct:.1f}% of {stack_limit_bytes:,} B stack limit)."
        )

    return StackUsageResponse(
        filename=filename,
        stack_limit_bytes=stack_limit_bytes,
        total_functions=len(functions),
        max_single_frame_bytes=max_frame,
        max_frame_percent=max_pct,
        dynamic_count=dynamic_count,
        warnings=warnings,
        functions=functions,
    )


def _format_reg_list(mask8: int, extra_reg: str | None = None) -> str:
    regs = [f"r{i}" for i in range(8) if (mask8 >> i) & 1]
    if extra_reg:
        regs.append(extra_reg)
    return "{" + ", ".join(regs) + "}"


def _decode_thumb_buffer(code_bytes: bytes, base_addr: int, max_instructions: int = 128) -> list[DisasmLine]:
    """Pure-Python ARMv7-M Thumb-16 / Thumb-2 core instruction decoder with teaching comments."""
    lines: list[DisasmLine] = []
    offset = 0
    total = len(code_bytes)

    while offset + 2 <= total and len(lines) < max_instructions:
        addr = base_addr + offset
        hw1 = struct.unpack_from("<H", code_bytes, offset)[0]
        top5 = hw1 >> 11

        # 32-bit Thumb-2 instruction detection (prefixes 0b11101, 0b11110, 0b11111)
        if top5 in (0x1D, 0x1E, 0x1F) and offset + 4 <= total:
            hw2 = struct.unpack_from("<H", code_bytes, offset + 2)[0]
            raw_hex = f"{hw1:04X} {hw2:04X}"
            mnemonic = ".word32"
            operands = f"0x{hw1:04X}{hw2:04X}"
            comment: str | None = "Thumb-2 32-bit instruction"

            # BL <target> (hw1: 11110 S imm10, hw2: 11 J1 1 J2 imm11)
            if (hw1 & 0xF800) == 0xF000 and (hw2 & 0xD000) == 0xD000:
                s_bit = (hw1 >> 10) & 1
                j1 = (hw2 >> 13) & 1
                j2 = (hw2 >> 11) & 1
                i1 = (~(j1 ^ s_bit)) & 1
                i2 = (~(j2 ^ s_bit)) & 1
                imm25 = (
                    (s_bit << 24)
                    | (i1 << 23)
                    | (i2 << 22)
                    | ((hw1 & 0x3FF) << 12)
                    | ((hw2 & 0x7FF) << 1)
                )
                if s_bit:
                    imm25 -= 1 << 25
                target = (addr + 4 + imm25) & 0xFFFFFFFF
                mnemonic = "bl"
                operands = f"0x{target:08X}"
                comment = "Gọi hàm con (lưu địa chỉ quay về vào LR)"

            lines.append(
                DisasmLine(
                    address=f"0x{addr:08X}",
                    raw_bytes=raw_hex,
                    mnemonic=mnemonic,
                    operands=operands,
                    comment=comment,
                )
            )
            offset += 4
            continue

        # 16-bit Thumb instruction
        raw_hex = f"{hw1:04X}"
        mnemonic = ".short"
        operands = f"0x{hw1:04X}"
        comment = None

        if hw1 == 0xBF00:
            mnemonic, operands, comment = "nop", "", "No operation (đồng bộ / padding)"
        elif hw1 == 0xBF30:
            mnemonic, operands, comment = "wfi", "", "Wait For Interrupt (ngủ CPU chờ ngắt)"
        elif hw1 == 0xB672:
            mnemonic, operands, comment = "cpsid", "i", "Tắt toàn bộ ngắt (PRIMASK = 1)"
        elif hw1 == 0xB662:
            mnemonic, operands, comment = "cpsie", "i", "Bật lại ngắt (PRIMASK = 0)"
        elif (hw1 & 0xFF87) == 0x4700:
            rm = (hw1 >> 3) & 0xF
            mnemonic = "bx"
            operands = _REG_NAMES[rm]
            comment = "Quay về hàm gọi (hoặc EXC_RETURN nếu từ ISR)" if rm == 14 else "Nhảy gián tiếp theo thanh ghi"
        elif (hw1 & 0xFE00) == 0xB400:
            r_bit = (hw1 >> 8) & 1
            mnemonic = "push"
            operands = _format_reg_list(hw1 & 0xFF, "lr" if r_bit else None)
            comment = "Đẩy thanh ghi xuống Stack trước khi chạy thân hàm (Prologue)"
        elif (hw1 & 0xFE00) == 0xBC00:
            p_bit = (hw1 >> 8) & 1
            mnemonic = "pop"
            operands = _format_reg_list(hw1 & 0xFF, "pc" if p_bit else None)
            comment = "Khôi phục thanh ghi từ Stack & thoát hàm (Epilogue)"
        elif (hw1 & 0xFF80) == 0xB080:
            imm = (hw1 & 0x7F) * 4
            mnemonic = "sub"
            operands = f"sp, #{imm}"
            comment = f"Cấp phát {imm} byte Stack cho biến cục bộ"
        elif (hw1 & 0xFF80) == 0xB000:
            imm = (hw1 & 0x7F) * 4
            mnemonic = "add"
            operands = f"sp, #{imm}"
            comment = f"Giải phóng {imm} byte Stack cục bộ"
        elif (hw1 & 0xF800) == 0x2000:
            rd = (hw1 >> 8) & 0x7
            imm = hw1 & 0xFF
            mnemonic, operands, comment = "movs", f"r{rd}, #{imm}", f"Nạp hằng số {imm} vào r{rd}"
        elif (hw1 & 0xF800) == 0x2800:
            rn = (hw1 >> 8) & 0x7
            imm = hw1 & 0xFF
            mnemonic, operands, comment = "cmp", f"r{rn}, #{imm}", f"So sánh r{rn} với {imm}"
        elif (hw1 & 0xF800) == 0x3000:
            rd = (hw1 >> 8) & 0x7
            imm = hw1 & 0xFF
            mnemonic, operands = "adds", f"r{rd}, #{imm}"
        elif (hw1 & 0xF800) == 0x3800:
            rd = (hw1 >> 8) & 0x7
            imm = hw1 & 0xFF
            mnemonic, operands = "subs", f"r{rd}, #{imm}"
        elif (hw1 & 0xF800) == 0x4800:
            rt = (hw1 >> 8) & 0x7
            imm = (hw1 & 0xFF) * 4
            pool_addr = ((addr + 4) & ~3) + imm
            mnemonic, operands, comment = "ldr", f"r{rt}, [pc, #{imm}]", f"Nạp hằng/địa chỉ từ literal pool @ 0x{pool_addr:08X}"
        elif (hw1 & 0xF800) == 0x6000:
            rt = hw1 & 0x7
            rn = (hw1 >> 3) & 0x7
            imm = ((hw1 >> 6) & 0x1F) * 4
            mnemonic, operands, comment = "str", f"r{rt}, [r{rn}, #{imm}]", "Ghi word 32-bit ra bộ nhớ / thanh ghi ngoại vi"
        elif (hw1 & 0xF800) == 0x6800:
            rt = hw1 & 0x7
            rn = (hw1 >> 3) & 0x7
            imm = ((hw1 >> 6) & 0x1F) * 4
            mnemonic, operands, comment = "ldr", f"r{rt}, [r{rn}, #{imm}]", "Đọc word 32-bit từ bộ nhớ / thanh ghi ngoại vi"
        elif (hw1 & 0xF800) == 0xE000:
            imm11 = hw1 & 0x7FF
            if imm11 & 0x400:
                imm11 -= 0x800
            target = (addr + 4 + (imm11 << 1)) & 0xFFFFFFFF
            mnemonic, operands = "b", f"0x{target:08X}"
            comment = "Vòng lặp vô hạn (b .)" if target == addr else "Nhảy không điều kiện"
        elif (hw1 & 0xF000) == 0xD000 and ((hw1 >> 8) & 0xF) < 14:
            cond = _COND_CODES[(hw1 >> 8) & 0xF]
            imm8 = hw1 & 0xFF
            if imm8 & 0x80:
                imm8 -= 0x100
            target = (addr + 4 + (imm8 << 1)) & 0xFFFFFFFF
            mnemonic, operands = f"b{cond}", f"0x{target:08X}"
        elif (hw1 & 0xFF00) == 0xBE00:
            mnemonic, operands, comment = "bkpt", f"#{hw1 & 0xFF}", "Breakpoint phần cứng (dừng debugger)"

        lines.append(
            DisasmLine(
                address=f"0x{addr:08X}",
                raw_bytes=raw_hex,
                mnemonic=mnemonic,
                operands=operands,
                comment=comment,
            )
        )
        offset += 2

    return lines


def _try_objdump(elf_path: Path, start_addr: int, end_addr: int) -> list[DisasmLine] | None:
    """Use arm-none-eabi-objdump if installed on host; return None otherwise."""
    objdump = shutil.which("arm-none-eabi-objdump")
    if not objdump:
        return None
    try:
        proc = subprocess.run(
            [
                objdump,
                "-d",
                f"--start-address=0x{start_addr:08X}",
                f"--stop-address=0x{end_addr:08X}",
                str(elf_path),
            ],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None

    if proc.returncode != 0:
        return None

    lines: list[DisasmLine] = []
    for raw in proc.stdout.splitlines():
        m = _OBJDUMP_LINE_RE.match(raw)
        if not m:
            continue
        addr_hex, raw_b, mnem, ops = m.group(1), m.group(2).strip(), m.group(3), (m.group(4) or "").strip()
        comment = None
        if ";" in ops:
            ops, comment = [p.strip() for p in ops.split(";", 1)]
        lines.append(
            DisasmLine(
                address=f"0x{int(addr_hex, 16):08X}",
                raw_bytes=raw_b.upper(),
                mnemonic=mnem,
                operands=ops,
                comment=comment,
            )
        )
    return lines if lines else None


def disassemble_elf_symbol(
    elf_bytes: bytes,
    symbol_name: str,
    elf_id: str = "preview",
    elf_path: Path | None = None,
) -> DisasmResponse:
    """Extract and disassemble a function symbol from an ARM Cortex-M ELF."""
    try:
        elf = ELFFile(io.BytesIO(elf_bytes))
    except ELFError as exc:
        raise StackAnalysisError(f"Invalid ELF binary: {exc}") from exc

    target_sym = None
    for section in elf.iter_sections():
        if not isinstance(section, SymbolTableSection) or section.name != ".symtab":
            continue
        for sym in section.iter_symbols():
            if sym.name == symbol_name and isinstance(sym["st_shndx"], int) and sym["st_shndx"] != 0:
                target_sym = sym
                break
        if target_sym is not None:
            break

    if target_sym is None:
        raise LookupError(f"Symbol '{symbol_name}' not found in ELF .symtab.")

    sec = elf.get_section(target_sym["st_shndx"])
    sec_vma = int(sec["sh_addr"])
    sym_addr = int(target_sym["st_value"]) & ~1
    sym_size = int(target_sym["st_size"])
    if sym_size <= 0:
        # Fallback preview window (32 bytes) for assembly symbols with st_size == 0
        sym_size = min(32, max(0, int(sec["sh_size"]) - (sym_addr - sec_vma)))

    rel_off = sym_addr - sec_vma
    if rel_off < 0 or rel_off >= int(sec["sh_size"]):
        raise StackAnalysisError(
            f"Symbol '{symbol_name}' address 0x{sym_addr:08X} lies outside section '{sec.name}'."
        )

    code_slice = sec.data()[rel_off : rel_off + min(sym_size, 512)]

    # Prefer arm-none-eabi-objdump if installed; otherwise use built-in Thumb decoder
    objdump_lines = _try_objdump(elf_path, sym_addr, sym_addr + len(code_slice)) if elf_path else None
    if objdump_lines:
        return DisasmResponse(
            elf_id=elf_id,
            symbol=symbol_name,
            section=sec.name,
            start_address=f"0x{sym_addr:08X}",
            size_bytes=sym_size,
            backend="arm-none-eabi-objdump",
            lines=objdump_lines,
        )

    decoded = _decode_thumb_buffer(code_slice, sym_addr)
    return DisasmResponse(
        elf_id=elf_id,
        symbol=symbol_name,
        section=sec.name,
        start_address=f"0x{sym_addr:08X}",
        size_bytes=sym_size,
        backend="builtin-thumb-decoder",
        lines=decoded,
    )
