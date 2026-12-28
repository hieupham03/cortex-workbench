"""Pydantic v2 schemas for ARM Cortex-M HardFault / CFSR Crash Decoder."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class FaultDecodeRequest(BaseModel):
    """Request payload for POST /api/v1/fault/decode."""

    cfsr: str = Field(default="0x00000000", description="Configurable Fault Status Register (0xE000ED28)")
    hfsr: str = Field(default="0x00000000", description="HardFault Status Register (0xE000ED2C)")
    mmfar: str | None = Field(default=None, description="MemManage Fault Address Register (0xE000ED34)")
    bfar: str | None = Field(default=None, description="BusFault Address Register (0xE000ED38)")
    pc: str | None = Field(default=None, description="Stacked Program Counter at fault time")
    lr: str | None = Field(default=None, description="Link Register / EXC_RETURN value")
    elf_id: str | None = Field(default=None, description="Optional cached elf_id for PC/LR symbol lookup")


class DecodedFaultBit(BaseModel):
    """Single active fault flag decoded from CFSR or HFSR."""

    register_group: Literal["MMFSR", "BFSR", "UFSR", "HFSR"]
    bit: int = Field(ge=0, le=31)
    name: str
    severity: Literal["critical", "warning", "info"]
    summary: str
    likely_cause: str
    remediation: str


class ResolvedCrashLocation(BaseModel):
    """Symbol resolved from cached ELF .symtab for a crash PC or LR address."""

    address: str
    symbol: str | None = None
    offset_bytes: int = 0
    section: str | None = None
    display: str


class FaultDecodeResponse(BaseModel):
    """Response payload for POST /api/v1/fault/decode."""

    cfsr_hex: str
    hfsr_hex: str
    mmfsr_hex: str
    bfsr_hex: str
    ufsr_hex: str
    fault_address: str | None = None
    fault_address_source: str | None = None
    exc_return_summary: str | None = None
    pc_location: ResolvedCrashLocation | None = None
    lr_location: ResolvedCrashLocation | None = None
    active_faults: list[DecodedFaultBit]
    diagnosis: str
