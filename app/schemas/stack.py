"""Pydantic v2 schemas for GCC -fstack-usage (.su) analysis and Thumb Disassembly."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

StackRisk = Literal["ok", "warning", "critical"]


class StackFunctionEntry(BaseModel):
    """Single function stack frame record parsed from a GCC .su file."""

    file: str
    line: int = Field(ge=0)
    column: int = Field(ge=0)
    function: str
    stack_bytes: int = Field(ge=0)
    qualifier: str
    risk: StackRisk
    note: str | None = None


class StackUsageResponse(BaseModel):
    """Response payload for POST /api/v1/elf/stack-usage."""

    filename: str
    stack_limit_bytes: int = Field(gt=0)
    total_functions: int = Field(ge=0)
    max_single_frame_bytes: int = Field(ge=0)
    max_frame_percent: float = Field(ge=0.0)
    dynamic_count: int = Field(ge=0)
    warnings: list[str]
    functions: list[StackFunctionEntry]


class DisasmLine(BaseModel):
    """Single decoded Thumb instruction line."""

    address: str
    raw_bytes: str
    mnemonic: str
    operands: str
    comment: str | None = None


class DisasmResponse(BaseModel):
    """Response payload for GET /api/v1/elf/{elf_id}/disasm."""

    elf_id: str
    symbol: str
    section: str
    start_address: str
    size_bytes: int = Field(ge=0)
    backend: Literal["arm-none-eabi-objdump", "builtin-thumb-decoder"]
    lines: list[DisasmLine]
