"""Pydantic v2 schemas for CMSIS-SVD parsing, search, and bare-metal C codegen."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class SvdEnumValue(BaseModel):
    """Single enumerated value definition for a register bitfield."""

    value: int = Field(ge=0)
    name: str
    description: str = ""


class SvdField(BaseModel):
    """Bitfield inside a peripheral register."""

    name: str
    description: str = ""
    bit_offset: int = Field(ge=0, le=63)
    bit_width: int = Field(ge=1, le=64)
    access: str = "read-write"
    enums: list[SvdEnumValue] = Field(default_factory=list)


class SvdRegister(BaseModel):
    """Register belonging to a peripheral."""

    name: str
    description: str = ""
    address_offset: str
    absolute_address: str
    size_bits: int = Field(default=32, ge=1, le=64)
    reset_value: str = "0x00000000"
    access: str = "read-write"
    fields: list[SvdField] = Field(default_factory=list)


class SvdInterrupt(BaseModel):
    """IRQ interrupt entry declared in a CMSIS-SVD peripheral."""

    name: str
    value: int = Field(ge=0)
    peripheral: str
    description: str = ""


class SvdPeripheralSummary(BaseModel):
    """Lightweight peripheral metadata returned on SVD upload."""

    name: str
    base_address: str
    derived_from: str | None = None
    group_name: str | None = None
    description: str = ""
    register_count: int = Field(ge=0)
    interrupt_count: int = Field(ge=0)


class SvdUploadResponse(BaseModel):
    """Response payload for POST /api/v1/svd/upload."""

    svd_id: str
    filename: str
    device_name: str
    description: str = ""
    peripherals: list[SvdPeripheralSummary]
    interrupt_count: int = Field(ge=0)


class SvdPeripheralDetailResponse(BaseModel):
    """Response payload for GET /api/v1/svd/{svd_id}/peripherals/{name}."""

    peripheral: str
    base_address: str
    derived_from: str | None = None
    description: str = ""
    registers: list[SvdRegister]
    interrupts: list[SvdInterrupt] = Field(default_factory=list)


class SvdSearchMatch(BaseModel):
    """Single register or bitfield match returned by global SVD search."""

    match_type: Literal["register", "field"]
    peripheral: str
    register_name: str = Field(alias="register")
    field: str | None = None
    address: str
    bit_range: str | None = None
    description: str = ""

    model_config = ConfigDict(populate_by_name=True)


class SvdSearchResponse(BaseModel):
    """Response payload for GET /api/v1/svd/{svd_id}/search."""

    svd_id: str
    query: str
    total_matches: int = Field(ge=0)
    matches: list[SvdSearchMatch]


class ModifiedFieldInput(BaseModel):
    """Single modified bitfield passed to C bitmask code generator."""

    name: str
    bit_offset: int = Field(ge=0, le=31)
    bit_width: int = Field(ge=1, le=32)
    value: int = Field(ge=0)
    enum_name: str | None = None


class CodegenRequest(BaseModel):
    """Request payload for POST /api/v1/svd/codegen."""

    peripheral: str = Field(min_length=1)
    register_name: str = Field(alias="register", min_length=1)
    value_hex: str = Field(min_length=1)
    reset_value_hex: str | None = None
    modified_fields: list[ModifiedFieldInput] = Field(default_factory=list)

    model_config = ConfigDict(populate_by_name=True)


class CodegenResponse(BaseModel):
    """Response payload for POST /api/v1/svd/codegen."""

    peripheral: str
    register_name: str = Field(alias="register")
    value_hex: str
    clear_mask_hex: str
    set_value_hex: str
    c_code: str
    direct_write_code: str

    model_config = ConfigDict(populate_by_name=True)


class SequenceCodegenRequest(BaseModel):
    """Request payload for POST /api/v1/svd/codegen/sequence."""

    function_name: str = Field(default="Board_Peripheral_Init", min_length=1)
    steps: list[CodegenRequest] = Field(min_length=1)


class SequenceCodegenResponse(BaseModel):
    """Response payload for multi-register bare-metal C initialization function."""

    function_name: str
    step_count: int = Field(ge=1)
    c_file_content: str
    h_file_content: str
