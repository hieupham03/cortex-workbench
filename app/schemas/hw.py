"""Pydantic v2 schemas for Live Hardware Bridge (GDB RSP / OpenOCD / ST-Link / QEMU / Mock)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.fault import FaultDecodeResponse

HwBridgeMode = Literal["mock", "gdb_rsp", "openocd_tcl"]


class HwConnectRequest(BaseModel):
    """Request to connect to a live GDB RSP debug server or built-in mock STM32 target."""

    mode: HwBridgeMode = "mock"
    host: str = Field(default="127.0.0.1", min_length=1, max_length=128)
    port: int = Field(default=3333, ge=1, le=65535)
    timeout_sec: float = Field(default=2.0, gt=0.1, le=10.0)


class HwStatusResponse(BaseModel):
    """Current Hardware Bridge connection state."""

    connected: bool
    mode: HwBridgeMode | None = None
    endpoint: str | None = None
    target_info: str | None = None
    simulated: bool = False
    non_halting: bool = False
    last_error: str | None = None


class HwReadMemRequest(BaseModel):
    """Read target memory bytes (typically a 4-byte 32-bit peripheral register)."""

    address: str = Field(min_length=1, description="Target hex address, e.g. 0x40020000")
    size_bytes: int = Field(default=4, ge=1, le=256)


class HwReadMemResponse(BaseModel):
    """Memory readback payload."""

    address: str
    size_bytes: int
    hex_bytes: str
    word32: str | None = None
    word32_int: int | None = None
    simulated: bool = False


class HwWriteWordRequest(BaseModel):
    """Write a 32-bit little-endian word to a target peripheral register or RAM address."""

    address: str = Field(min_length=1, description="Target hex address, e.g. 0x40020014")
    value: str = Field(min_length=1, description="32-bit hex value, e.g. 0x00000020")


class HwWriteWordResponse(BaseModel):
    """Write-and-verify response for a 32-bit target register write."""

    address: str
    written_value: str
    readback_value: str
    verified: bool
    simulated: bool = False


class HwCrashPullRequest(BaseModel):
    """Optional ELF ID to cross-reference crashed PC/LR into symbol + offset."""

    elf_id: str | None = None


class HwCrashPullResponse(BaseModel):
    """Live crash registers pulled from MCU SCB + stacked exception frame + decoded diagnosis."""

    simulated: bool
    endpoint: str
    cfsr: str
    hfsr: str
    mmfar: str
    bfar: str
    sp: str
    pc: str
    lr: str
    stacked_pc: str | None = None
    stacked_lr: str | None = None
    decoded: FaultDecodeResponse


class HwLiveTelemetryPacket(BaseModel):
    """Realtime non-halting CoreSight / SCB / NVIC / Peripheral telemetry frame."""

    ts_ms: int
    connected: bool = True
    simulated: bool = False
    non_halting: bool = True
    halted: bool = False
    pcsr: str | None = None
    running_symbol: str | None = None
    vect_active: int = 0
    vect_pending: int = 0
    active_irqs: list[int] = Field(default_factory=list)
    pending_irqs: list[int] = Field(default_factory=list)
    cfsr: str = "0x00000000"
    hfsr: str = "0x00000000"
    bfar: str = "0x00000000"
    fault_detected: bool = False
    watch_addr: str | None = None
    watch_value: str | None = None
    watch_value_int: int | None = None
    stack_used_bytes_est: int | None = None
    stack_limit_bytes: int | None = None


class HwProbeCandidate(BaseModel):
    """Detected hardware debug probe (USB device or already-running debug server)."""

    id: str
    label: str
    probe_type: Literal["stlink", "jlink", "cmsis_dap", "xds110", "openocd_running", "gdb_running"]
    vid_pid: str | None = None
    serial: str | None = None
    interface_cfg: str | None = None
    target_cfg: str = "target/stm32f4x.cfg"
    already_running: bool = False
    host: str = "127.0.0.1"
    port: int = 6666
    mode: HwBridgeMode = "openocd_tcl"
    recommended: bool = False
    detail: str = ""


class HwManagedDaemonInfo(BaseModel):
    """Status of the background OpenOCD process managed by Cortex Workbench."""

    running: bool = False
    pid: int | None = None
    binary: str | None = None
    host: str | None = None
    tcl_port: int | None = None
    gdb_port: int | None = None
    interface_cfg: str | None = None
    target_cfg: str | None = None
    recent_logs: list[str] = Field(default_factory=list)


class HwProbeScanResponse(BaseModel):
    """Result of auto-scanning running debug servers, OpenOCD binaries, and USB probes."""

    environment: Literal["windows", "wsl2", "linux", "macos"]
    openocd_path: str | None = None
    pyocd_path: str | None = None
    target_cfg: str = "target/stm32f4x.cfg"
    managed: HwManagedDaemonInfo
    probes: list[HwProbeCandidate] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


class HwAutoConnectRequest(BaseModel):
    """1-Click Auto-Detect & Connect request (starts OpenOCD silently if needed)."""

    target_id: str | None = None
    probe_id: str | None = None
    openocd_path: str | None = None
    interface_cfg: str | None = None
    target_cfg: str | None = None
    prefer_existing: bool = True
    force_restart: bool = False


class HwAutoConnectResponse(BaseModel):
    """Result of 1-Click Auto-Detect & Connect."""

    status: HwStatusResponse
    action_taken: Literal["reused_running_server", "reused_managed_openocd", "launched_openocd"]
    probe_used: str
    managed: HwManagedDaemonInfo
    openocd_path: str | None = None
    message: str

