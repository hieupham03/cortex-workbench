"""GNU ld ARM Cortex-M Linker Script (.ld) parser and overlap/alignment validator."""

from __future__ import annotations

import re

from app.schemas.linker import (
    LinkerAnalyzeResponse,
    LinkerIssue,
    LinkerRegionKind,
    MemoryRegionDef,
    SectionPlacement,
)

_BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
_ENTRY_RE = re.compile(r"\bENTRY\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)")
_MEMORY_BLOCK_RE = re.compile(r"\bMEMORY\s*\{(.*?)\}", re.DOTALL)
_MEMORY_LINE_RE = re.compile(
    r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([^)]*)\))?\s*:\s*"
    r"(?:ORIGIN|org|o)\s*=\s*([^,\s]+)\s*,\s*"
    r"(?:LENGTH|len|l)\s*=\s*([^\s;,]+)",
    re.IGNORECASE,
)
_ASSIGN_RE = re.compile(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^;]+);", re.MULTILINE)
_ORIGIN_CALL_RE = re.compile(r"ORIGIN\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)", re.IGNORECASE)
_LENGTH_CALL_RE = re.compile(r"LENGTH\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)", re.IGNORECASE)
_SECTION_PLACE_RE = re.compile(
    r"(\.[A-Za-z0-9_.\-]+)\s*(?:\([^)]*\))?\s*:\s*\{[^{}]*\}\s*>\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s*AT\s*>\s*([A-Za-z_][A-Za-z0-9_]*))?",
    re.DOTALL,
)


class LinkerParseError(ValueError):
    """Raised when a Linker Script does not contain a valid MEMORY block."""


def _parse_ld_number(raw: str) -> int:
    """Parse GNU ld integer literals: 0x..., decimal, K/KB, M/MB."""
    cleaned = raw.strip().replace("_", "")
    upper = cleaned.upper()
    mult = 1
    if upper.endswith("KB"):
        mult = 1024
        cleaned = cleaned[:-2]
    elif upper.endswith("K"):
        mult = 1024
        cleaned = cleaned[:-1]
    elif upper.endswith("MB"):
        mult = 1024 * 1024
        cleaned = cleaned[:-2]
    elif upper.endswith("M"):
        mult = 1024 * 1024
        cleaned = cleaned[:-1]

    base = 16 if cleaned.lower().startswith("0x") else 10
    return int(cleaned, base) * mult


def _eval_simple_expr(expr: str, region_map: dict[str, MemoryRegionDef]) -> int | None:
    """Safely evaluate simple GNU ld expressions like 'ORIGIN(RAM) + LENGTH(RAM)' or '0x20020000'."""
    s = expr.strip()

    def _sub_origin(m: re.Match[str]) -> str:
        r = region_map.get(m.group(1))
        return str(r.origin_int) if r else m.group(0)

    def _sub_length(m: re.Match[str]) -> str:
        r = region_map.get(m.group(1))
        return str(r.length_bytes) if r else m.group(0)

    s = _ORIGIN_CALL_RE.sub(_sub_origin, s)
    s = _LENGTH_CALL_RE.sub(_sub_length, s)

    # Support simple '+' and '-' terms only (no eval() security risk!)
    tokens = re.split(r"\s*([+-])\s*", s)
    if not tokens:
        return None
    try:
        acc = _parse_ld_number(tokens[0])
        idx = 1
        while idx + 1 < len(tokens):
            op = tokens[idx]
            val = _parse_ld_number(tokens[idx + 1])
            acc = acc + val if op == "+" else acc - val
            idx += 2
        return acc
    except ValueError:
        return None


def _classify_region_kind(name: str, origin_int: int, attrs: str) -> LinkerRegionKind:
    upper = name.upper()
    if "RAM" in upper or "CCM" in upper or "DTCM" in upper or "ITCM" in upper:
        return "SRAM"
    if "FLASH" in upper or "ROM" in upper or "BOOT" in upper or "APP" in upper or "NVM" in upper:
        return "FLASH"
    if 0x20000000 <= origin_int < 0x40000000 or 0x10000000 <= origin_int < 0x10020000:
        return "SRAM"
    if origin_int < 0x20000000:
        return "FLASH"
    if "w" in attrs.lower() and "x" not in attrs.lower():
        return "SRAM"
    return "OTHER"


def _fmt_hex(val: int) -> str:
    return f"0x{val:08X}"


def _fmt_size(num_bytes: int) -> str:
    if num_bytes < 1024:
        return f"{num_bytes} B"
    return f"{num_bytes / 1024:.1f} KB ({num_bytes:,} B)"


def parse_linker_script(content: str, filename: str = "STM32.ld") -> LinkerAnalyzeResponse:
    """Parse and validate a GNU ld Cortex-M Linker Script."""
    stripped = _BLOCK_COMMENT_RE.sub("", content)

    mem_match = _MEMORY_BLOCK_RE.search(stripped)
    if not mem_match:
        raise LinkerParseError(
            "No 'MEMORY { ... }' block found in Linker Script. "
            "Please upload a valid GNU ld (.ld) file."
        )

    entry_m = _ENTRY_RE.search(stripped)
    entry_symbol = entry_m.group(1) if entry_m else None

    regions: list[MemoryRegionDef] = []
    for raw_line in mem_match.group(1).splitlines():
        line = raw_line.strip()
        if not line:
            continue
        m = _MEMORY_LINE_RE.match(line)
        if not m:
            continue
        rname = m.group(1)
        rattrs = (m.group(2) or "").strip()
        try:
            origin_int = _parse_ld_number(m.group(3))
            length_bytes = _parse_ld_number(m.group(4))
        except ValueError as exc:
            raise LinkerParseError(f"Invalid ORIGIN/LENGTH in region '{rname}': {exc}") from exc
        if length_bytes <= 0:
            raise LinkerParseError(f"Region '{rname}' must have LENGTH > 0.")

        end_int = origin_int + length_bytes
        regions.append(
            MemoryRegionDef(
                name=rname,
                attributes=rattrs,
                origin=_fmt_hex(origin_int),
                origin_int=origin_int,
                length_bytes=length_bytes,
                end_address=_fmt_hex(end_int),
                end_int=end_int,
                kind=_classify_region_kind(rname, origin_int, rattrs),
            )
        )

    if not regions:
        raise LinkerParseError("MEMORY block contains no valid region definitions.")

    region_map = {r.name: r for r in regions}

    # Parse key symbols (_estack, _Min_Heap_Size, _Min_Stack_Size)
    assigns: dict[str, str] = {}
    for m in _ASSIGN_RE.finditer(stripped):
        assigns[m.group(1)] = m.group(2).strip()

    estack_int = _eval_simple_expr(assigns["_estack"], region_map) if "_estack" in assigns else None
    heap_bytes = _eval_simple_expr(assigns["_Min_Heap_Size"], region_map) if "_Min_Heap_Size" in assigns else None
    stack_bytes = _eval_simple_expr(assigns["_Min_Stack_Size"], region_map) if "_Min_Stack_Size" in assigns else None

    # Parse SECTIONS output placements (>RAM AT> FLASH)
    placements: list[SectionPlacement] = []
    seen_secs: set[str] = set()
    for m in _SECTION_PLACE_RE.finditer(stripped):
        sec_name, vma_r, lma_r = m.group(1), m.group(2), m.group(3)
        if sec_name not in seen_secs:
            seen_secs.add(sec_name)
            placements.append(SectionPlacement(section=sec_name, vma_region=vma_r, lma_region=lma_r))

    # Validation checks
    issues: list[LinkerIssue] = []

    # 1. Overlap & Gap detection across sorted regions
    ordered = sorted(regions, key=lambda r: (r.origin_int, r.end_int))
    for i in range(len(ordered)):
        a = ordered[i]
        for j in range(i + 1, len(ordered)):
            b = ordered[j]
            if b.origin_int < a.end_int:
                overlap_start = max(a.origin_int, b.origin_int)
                overlap_end = min(a.end_int, b.end_int)
                overlap_sz = overlap_end - overlap_start
                issues.append(
                    LinkerIssue(
                        severity="error",
                        code="REGION_OVERLAP",
                        message=(
                            f"Region '{a.name}' ({a.origin}..{a.end_address}) overlaps "
                            f"'{b.name}' ({b.origin}..{b.end_address}) by {_fmt_size(overlap_sz)} "
                            f"[{_fmt_hex(overlap_start)}..{_fmt_hex(overlap_end)}]!"
                        ),
                        regions=[a.name, b.name],
                    )
                )

    for i in range(len(ordered) - 1):
        a, b = ordered[i], ordered[i + 1]
        if a.kind == b.kind and b.origin_int > a.end_int:
            gap = b.origin_int - a.end_int
            issues.append(
                LinkerIssue(
                    severity="info",
                    code="REGION_GAP",
                    message=(
                        f"Unused {_fmt_size(gap)} gap between '{a.name}' (ends {a.end_address}) "
                        f"and '{b.name}' (starts {b.origin})."
                    ),
                    regions=[a.name, b.name],
                )
            )

    # 2. _estack alignment (ARM AAPCS requires 8-byte aligned initial SP) & containment
    sram_regions = [r for r in regions if r.kind == "SRAM"]
    if estack_int is not None:
        if estack_int % 8 != 0:
            issues.append(
                LinkerIssue(
                    severity="error",
                    code="ESTACK_MISALIGNED",
                    message=(
                        f"_estack ({_fmt_hex(estack_int)}) is NOT 8-byte aligned! "
                        "ARM Cortex-M AAPCS requires Initial SP (MSP) to be 8-byte aligned."
                    ),
                )
            )
        if sram_regions and not any(r.origin_int < estack_int <= r.end_int for r in sram_regions):
            issues.append(
                LinkerIssue(
                    severity="error",
                    code="ESTACK_OUT_OF_RAM",
                    message=f"_estack ({_fmt_hex(estack_int)}) does not lie inside any declared SRAM region!",
                )
            )

    # 3. _Min_Heap_Size + _Min_Stack_Size vs total SRAM
    total_sram = sum(r.length_bytes for r in sram_regions)
    if total_sram > 0 and (heap_bytes or 0) + (stack_bytes or 0) > total_sram:
        issues.append(
            LinkerIssue(
                severity="error",
                code="HEAP_STACK_EXCEEDS_RAM",
                message=(
                    f"_Min_Heap_Size ({heap_bytes or 0:,} B) + _Min_Stack_Size ({stack_bytes or 0:,} B) "
                    f"exceeds total declared SRAM ({total_sram:,} B)!"
                ),
            )
        )

    # 4. Verify section placements reference existing MEMORY regions
    for pl in placements:
        if pl.vma_region not in region_map:
            issues.append(
                LinkerIssue(
                    severity="error",
                    code="UNKNOWN_REGION",
                    message=f"Section '{pl.section}' targets undeclared VMA region '{pl.vma_region}'.",
                )
            )
        if pl.lma_region and pl.lma_region not in region_map:
            issues.append(
                LinkerIssue(
                    severity="error",
                    code="UNKNOWN_REGION",
                    message=f"Section '{pl.section}' targets undeclared LMA region '{pl.lma_region}'.",
                )
            )

    error_count = sum(1 for i in issues if i.severity == "error")
    warning_count = sum(1 for i in issues if i.severity == "warning")

    return LinkerAnalyzeResponse(
        filename=filename,
        entry_symbol=entry_symbol,
        estack=_fmt_hex(estack_int) if estack_int is not None else None,
        min_heap_bytes=heap_bytes,
        min_stack_bytes=stack_bytes,
        regions=ordered,
        section_placements=placements,
        issues=issues,
        error_count=error_count,
        warning_count=warning_count,
        raw_content=content,
    )
