"""ELF Binary Diff engine comparing Flash/SRAM usage and symbols between two builds."""

from __future__ import annotations

from collections import defaultdict

from app.core.elf_parser import ParsedElfResult, parse_elf_bytes
from app.schemas.elf import (
    ElfDiffResponse,
    SummaryDelta,
    SymbolDiffItem,
    TargetPreset,
)


def _aggregate_symbols(parsed: ParsedElfResult) -> dict[tuple[str, str, str], int]:
    """Aggregate symbol byte sizes keyed by (name, section, region)."""
    totals: dict[tuple[str, str, str], int] = defaultdict(int)
    for sym in parsed.symbols:
        totals[(sym.name, sym.section, sym.region)] += sym.size
    return dict(totals)


def diff_parsed_elves(
    base_parsed: ParsedElfResult,
    new_parsed: ParsedElfResult,
) -> ElfDiffResponse:
    """Compute memory delta and added/removed/modified symbols between two parsed ELFs."""
    base_summary = base_parsed.response.memory_summary
    new_summary = new_parsed.response.memory_summary

    summary_delta = SummaryDelta(
        flash_delta_bytes=new_summary.flash_used_bytes - base_summary.flash_used_bytes,
        sram_delta_bytes=new_summary.sram_used_bytes - base_summary.sram_used_bytes,
    )

    base_map = _aggregate_symbols(base_parsed)
    new_map = _aggregate_symbols(new_parsed)

    diff_items: list[SymbolDiffItem] = []
    all_keys = set(base_map.keys()) | set(new_map.keys())

    for key in all_keys:
        name, section, region = key
        base_size = base_map.get(key, 0)
        new_size = new_map.get(key, 0)
        delta = new_size - base_size

        if key not in base_map:
            diff_items.append(
                SymbolDiffItem(
                    name=name,
                    section=section,
                    region=region,
                    status="added",
                    base_size=0,
                    new_size=new_size,
                    delta=new_size,
                )
            )
        elif key not in new_map:
            diff_items.append(
                SymbolDiffItem(
                    name=name,
                    section=section,
                    region=region,
                    status="removed",
                    base_size=base_size,
                    new_size=0,
                    delta=-base_size,
                )
            )
        elif delta != 0:
            diff_items.append(
                SymbolDiffItem(
                    name=name,
                    section=section,
                    region=region,
                    status="modified",
                    base_size=base_size,
                    new_size=new_size,
                    delta=delta,
                )
            )

    diff_items.sort(key=lambda item: (-abs(item.delta), item.name, item.section))

    return ElfDiffResponse(
        base_file=base_parsed.response.filename,
        new_file=new_parsed.response.filename,
        summary_delta=summary_delta,
        symbols=diff_items,
    )


def diff_elf_bytes(
    base_bytes: bytes,
    base_filename: str,
    new_bytes: bytes,
    new_filename: str,
    target: TargetPreset | None = None,
) -> ElfDiffResponse:
    """Parse two ELF byte buffers and return their binary diff."""
    base_parsed = parse_elf_bytes(
        base_bytes, filename=base_filename, elf_id="diff-base", target=target
    )
    new_parsed = parse_elf_bytes(
        new_bytes, filename=new_filename, elf_id="diff-new", target=target
    )
    return diff_parsed_elves(base_parsed, new_parsed)
