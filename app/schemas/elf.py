"""Pydantic v2 models for Target Presets, ELF Memory Map, and Binary Diff."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class TargetPreset(BaseModel):
    """MCU Flash and SRAM memory layout preset."""

    id: str
    name: str
    flash_base: str
    flash_size_bytes: int = Field(gt=0)
    sram_base: str
    sram_size_bytes: int = Field(gt=0)


class TargetListResponse(BaseModel):
    """Response payload for GET /api/v1/targets."""

    targets: list[TargetPreset]


class MemoryBreakdown(BaseModel):
    """Memory usage breakdown by standard ELF logical groups."""

    text: int = Field(ge=0)
    rodata: int = Field(ge=0)
    data: int = Field(ge=0)
    bss: int = Field(ge=0)


class MemorySummary(BaseModel):
    """Aggregate Flash and SRAM usage vs MCU limits."""

    flash_used_bytes: int = Field(ge=0)
    flash_limit_bytes: int = Field(gt=0)
    flash_percent: float = Field(ge=0.0)
    sram_used_bytes: int = Field(ge=0)
    sram_limit_bytes: int = Field(gt=0)
    sram_percent: float = Field(ge=0.0)
    breakdown: MemoryBreakdown


MemoryRegion = Literal["FLASH", "SRAM", "FLASH_AND_SRAM", "OTHER"]


class SectionInfo(BaseModel):
    """Allocated ELF section metadata including VMA and LMA."""

    name: str
    vma: str
    lma: str
    size: int = Field(ge=0)
    region: MemoryRegion


class TreemapNode(BaseModel):
    """Hierarchical node compatible with Apache ECharts Treemap."""

    name: str
    value: int | None = None
    addr: str | None = None
    type: str | None = None
    children: list[TreemapNode] | None = None


TreemapNode.model_rebuild()


class ElfAnalyzeResponse(BaseModel):
    """Response payload for POST /api/v1/elf/analyze."""

    elf_id: str
    filename: str
    arch: str
    entry_point: str
    memory_summary: MemorySummary
    sections: list[SectionInfo]
    treemap: list[TreemapNode]


class SummaryDelta(BaseModel):
    """Net Flash and SRAM byte change between two firmware builds."""

    flash_delta_bytes: int
    sram_delta_bytes: int


DiffStatus = Literal["added", "removed", "modified"]


class SymbolDiffItem(BaseModel):
    """Per-symbol size diff record between base and new ELF."""

    name: str
    section: str
    region: str
    status: DiffStatus
    base_size: int = Field(ge=0)
    new_size: int = Field(ge=0)
    delta: int


class ElfDiffResponse(BaseModel):
    """Response payload for POST /api/v1/elf/diff."""

    base_file: str
    new_file: str
    summary_delta: SummaryDelta
    symbols: list[SymbolDiffItem]
