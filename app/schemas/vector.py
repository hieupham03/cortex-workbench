"""Pydantic v2 schemas for Interrupt Vector Table Auditor."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

VectorEntryStatus = Literal["custom", "default", "unassigned", "anomaly"]


class VectorAuditRequest(BaseModel):
    """Request payload for POST /api/v1/vector/audit."""

    elf_id: str = Field(min_length=1)
    svd_id: str = Field(min_length=1)


class VectorAuditStats(BaseModel):
    """Aggregate audit counts across all vector table handler entries."""

    total_entries: int = Field(ge=0)
    custom_handlers: int = Field(ge=0)
    default_handlers: int = Field(ge=0)
    unassigned_zero: int = Field(ge=0)
    anomalies: int = Field(ge=0)


class VectorEntry(BaseModel):
    """Single audited Cortex-M exception or IRQ vector table slot."""

    index: int = Field(ge=1)
    irq_number: int | None = None
    exception_name: str
    peripheral: str | None = None
    raw_address: str
    handler_address: str | None = None
    thumb_bit_valid: bool
    resolved_symbol: str | None = None
    handler_size_bytes: int = Field(default=0, ge=0)
    status: VectorEntryStatus
    warning: str | None = None


class VectorAuditResponse(BaseModel):
    """Response payload for POST /api/v1/vector/audit."""

    elf_id: str
    svd_id: str
    vector_section: str
    vector_table_base: str
    initial_sp: str
    stats: VectorAuditStats
    entries: list[VectorEntry]
