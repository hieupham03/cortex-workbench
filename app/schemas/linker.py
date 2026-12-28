"""Pydantic v2 schemas for GNU ld Linker Script (.ld) analysis and validation."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

LinkerRegionKind = Literal["FLASH", "SRAM", "OTHER"]
LinkerIssueSeverity = Literal["error", "warning", "info"]


class MemoryRegionDef(BaseModel):
    """Single memory region parsed from a GNU ld MEMORY { ... } block."""

    name: str
    attributes: str = ""
    origin: str
    origin_int: int = Field(ge=0)
    length_bytes: int = Field(gt=0)
    end_address: str
    end_int: int = Field(ge=0)
    kind: LinkerRegionKind


class SectionPlacement(BaseModel):
    """Output section placement parsed from SECTIONS { ... }."""

    section: str
    vma_region: str
    lma_region: str | None = None


class LinkerIssue(BaseModel):
    """Overlap, gap, alignment, or budget issue detected in a Linker Script."""

    severity: LinkerIssueSeverity
    code: str
    message: str
    regions: list[str] = Field(default_factory=list)


class LinkerTextRequest(BaseModel):
    """Request payload for live text analysis of an edited Linker Script."""

    filename: str = "custom.ld"
    content: str = Field(min_length=1)


class LinkerAnalyzeResponse(BaseModel):
    """Response payload for Linker Script analysis."""

    filename: str
    entry_symbol: str | None = None
    estack: str | None = None
    min_heap_bytes: int | None = None
    min_stack_bytes: int | None = None
    regions: list[MemoryRegionDef]
    section_placements: list[SectionPlacement]
    issues: list[LinkerIssue]
    error_count: int = Field(ge=0)
    warning_count: int = Field(ge=0)
    raw_content: str
