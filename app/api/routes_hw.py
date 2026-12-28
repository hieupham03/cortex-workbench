"""Live Hardware Bridge API endpoints (OpenOCD Tcl :6666 Live, GDB RSP, Mock STM32 & WebSocket)."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect

from app.config import get_cached_file
from app.core.hw_bridge import HardwareBridgeError, hw_manager
from app.core.probe_manager import probe_manager
from app.schemas.hw import (
    HwAutoConnectRequest,
    HwAutoConnectResponse,
    HwConnectRequest,
    HwCrashPullRequest,
    HwCrashPullResponse,
    HwLiveTelemetryPacket,
    HwManagedDaemonInfo,
    HwProbeScanResponse,
    HwReadMemRequest,
    HwReadMemResponse,
    HwStatusResponse,
    HwWriteWordRequest,
    HwWriteWordResponse,
)

router = APIRouter(prefix="/hw", tags=["hardware-bridge"])


@router.get("/status", response_model=HwStatusResponse)
def hw_status() -> HwStatusResponse:
    """Return current Hardware Bridge connection state."""
    return hw_manager.status()


@router.get("/probes", response_model=HwProbeScanResponse)
def hw_scan_probes(
    target_id: str | None = Query(default=None),
    openocd_path: str | None = Query(default=None),
) -> HwProbeScanResponse:
    """Auto-scan USB debug probes (ST-Link/J-Link/CMSIS-DAP), OpenOCD binary, and running servers."""
    return probe_manager.scan(target_id=target_id, openocd_path=openocd_path)


@router.post("/auto-connect", response_model=HwAutoConnectResponse)
def hw_auto_connect(req: HwAutoConnectRequest) -> HwAutoConnectResponse:
    """1-Click Auto-Detect Probe: silently launch OpenOCD if needed and attach Live telemetry."""
    try:
        return probe_manager.auto_connect(req)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/stop-managed", response_model=HwManagedDaemonInfo)
def hw_stop_managed() -> HwManagedDaemonInfo:
    """Disconnect active bridge and cleanly stop any OpenOCD process launched by Workbench."""
    hw_manager.disconnect()
    return probe_manager.stop_managed()


@router.post("/connect", response_model=HwStatusResponse)
def hw_connect(req: HwConnectRequest) -> HwStatusResponse:
    """Connect to a live GDB RSP debug server or built-in Mock STM32 target."""
    try:
        return hw_manager.connect(req)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/disconnect", response_model=HwStatusResponse)
def hw_disconnect() -> HwStatusResponse:
    """Close active Hardware Bridge connection."""
    return hw_manager.disconnect()


@router.post("/read-mem", response_model=HwReadMemResponse)
def hw_read_mem(req: HwReadMemRequest) -> HwReadMemResponse:
    """Read raw memory bytes (or a 32-bit peripheral register) from the connected MCU."""
    try:
        return hw_manager.read_mem(req.address, req.size_bytes)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/write-word", response_model=HwWriteWordResponse)
def hw_write_word(req: HwWriteWordRequest) -> HwWriteWordResponse:
    """Write a 32-bit word to a target register and read back to verify."""
    try:
        return hw_manager.write_word(req.address, req.value)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/pull-crash", response_model=HwCrashPullResponse)
def hw_pull_crash(req: HwCrashPullRequest) -> HwCrashPullResponse:
    """Pull live SCB fault registers + exception stack frame from MCU and decode."""
    elf_bytes: bytes | None = None
    if req.elf_id:
        try:
            elf_path, _ = get_cached_file(req.elf_id, kind="elf")
            elf_bytes = elf_path.read_bytes()
        except (ValueError, FileNotFoundError):
            elf_bytes = None
    try:
        return hw_manager.pull_crash_dump(elf_bytes=elf_bytes)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/live-sample", response_model=HwLiveTelemetryPacket)
def hw_live_sample(
    watch_addr: str | None = Query(default=None),
    elf_id: str | None = Query(default=None),
) -> HwLiveTelemetryPacket:
    """Read a single live non-halting CoreSight/SCB/NVIC/peripheral snapshot."""
    elf_bytes: bytes | None = None
    if elf_id:
        try:
            elf_path, _ = get_cached_file(elf_id, kind="elf")
            elf_bytes = elf_path.read_bytes()
        except (ValueError, FileNotFoundError):
            elf_bytes = None
    try:
        return hw_manager.sample_live_telemetry(watch_addr_hex=watch_addr, elf_bytes=elf_bytes)
    except HardwareBridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.websocket("/live-ws")
async def hw_live_websocket(websocket: WebSocket) -> None:
    """Stream non-halting live STM32F411RE telemetry (1-20 Hz) to all 4 interactive schematics."""
    await websocket.accept()
    state: dict[str, object] = {
        "hz": 10.0,
        "watch_addr": None,
        "elf_id": None,
        "elf_bytes": None,
    }

    async def _recv_controls() -> None:
        while True:
            msg = await websocket.receive_json()
            action = str(msg.get("action") or "")
            if action == "configure":
                hz = float(msg.get("hz", 10.0))
                state["hz"] = max(1.0, min(20.0, hz))
                watch = msg.get("watch_addr")
                state["watch_addr"] = str(watch).strip() if watch else None
                new_elf_id = msg.get("elf_id")
                if new_elf_id != state["elf_id"]:
                    state["elf_id"] = new_elf_id
                    if new_elf_id:
                        try:
                            elf_path, _ = get_cached_file(str(new_elf_id), kind="elf")
                            state["elf_bytes"] = elf_path.read_bytes()
                        except (ValueError, FileNotFoundError):
                            state["elf_bytes"] = None
                    else:
                        state["elf_bytes"] = None
            elif action == "inject_mock_fault":
                hw_manager.set_mock_live_fault(True)
            elif action == "clear_mock_fault":
                hw_manager.set_mock_live_fault(False)

    recv_task = asyncio.create_task(_recv_controls())
    try:
        while True:
            if recv_task.done():
                break
            try:
                pkt = await asyncio.to_thread(
                    hw_manager.sample_live_telemetry,
                    state["watch_addr"],  # type: ignore[arg-type]
                    state["elf_bytes"],  # type: ignore[arg-type]
                )
                await websocket.send_json(pkt.model_dump())
            except HardwareBridgeError as exc:
                await websocket.send_json({"connected": False, "error": str(exc)})
                await asyncio.sleep(0.8)
                continue
            await asyncio.sleep(1.0 / float(state["hz"]))  # type: ignore[arg-type]
    except WebSocketDisconnect:
        pass
    finally:
        recv_task.cancel()
        try:
            await recv_task
        except (asyncio.CancelledError, WebSocketDisconnect, Exception):
            pass
