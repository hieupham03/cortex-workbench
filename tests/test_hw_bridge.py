"""Phase 3D tests for Live Hardware Bridge: GDB RSP framing, Mock STM32, real TCP GDB stub, and API."""

from __future__ import annotations

import socketserver
import struct
import threading

from fastapi.testclient import TestClient
import pytest

from app.core.hw_bridge import (
    DWT_PCSR_ADDR,
    HardwareBridgeError,
    NVIC_IABR0_ADDR,
    NVIC_ISPR0_ADDR,
    OPENOCD_TCL_DELIM,
    SCB_BFAR_ADDR,
    SCB_CFSR_ADDR,
    SCB_CPUID_ADDR,
    SCB_DHCSR_ADDR,
    SCB_HFSR_ADDR,
    SCB_ICSR_ADDR,
    SCB_MMFAR_ADDR,
    decode_rsp_rle,
    encode_rsp_packet,
    hw_manager,
    rsp_checksum,
)
from app.main import app

client = TestClient(app)


class _FakeGdbServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True

    def __init__(self) -> None:
        self.mem: dict[int, int] = {
            0x40020000: 0xA8000400,  # GPIOA->MODER
            0x40020014: 0x00000000,  # GPIOA->ODR
            SCB_CFSR_ADDR: 0x00020000,  # UFSR.INVSTATE (Thumb bit=0!)
            SCB_HFSR_ADDR: 0x40000000,  # HFSR.FORCED
            SCB_MMFAR_ADDR: 0x00000000,
            SCB_BFAR_ADDR: 0x00000000,
            # Stacked 8-word exception frame at MSP = 0x2001FF00
            0x2001FF00: 0x0,
            0x2001FF04: 0x0,
            0x2001FF08: 0x0,
            0x2001FF0C: 0x0,
            0x2001FF10: 0x0,
            0x2001FF14: 0x08000211,  # stacked LR
            0x2001FF18: 0x08000600,  # stacked PC (crashed at bad even Thumb addr)
            0x2001FF1C: 0x01000000,  # stacked xPSR
        }
        super().__init__(("127.0.0.1", 0), _FakeGdbHandler)


class _FakeGdbHandler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        srv: _FakeGdbServer = self.server  # type: ignore[assignment]
        buf = b""
        while True:
            chunk = self.request.recv(1024)
            if not chunk:
                break
            buf += chunk
            while b"$" in buf and b"#" in buf:
                start = buf.index(b"$")
                end = buf.index(b"#", start)
                if len(buf) < end + 3:
                    break
                cmd = buf[start + 1 : end].decode("ascii")
                buf = buf[end + 3 :]
                self.request.sendall(b"+")

                if cmd.startswith("qSupported"):
                    reply = "PacketSize=400;swbreak+;hwbreak+"
                elif cmd.startswith("m"):
                    addr_s, len_s = cmd[1:].split(",")
                    addr = int(addr_s, 16)
                    size = int(len_s, 16)
                    out = bytearray()
                    for off in range(size):
                        ba = addr + off
                        w = srv.mem.get(ba & ~3, 0)
                        out.append((w >> ((ba & 3) * 8)) & 0xFF)
                    reply = out.hex()
                elif cmd.startswith("M"):
                    head, hex_data = cmd[1:].split(":")
                    addr_s, _ = head.split(",")
                    addr = int(addr_s, 16)
                    raw = bytes.fromhex(hex_data)
                    if len(raw) == 4 and (addr & 3) == 0:
                        srv.mem[addr] = struct.unpack("<I", raw)[0]
                    reply = "OK"
                elif cmd == "g":
                    # r0..r12=0, sp=0x2001FF00, lr=0xFFFFFFF9, pc=0x08000100, xpsr=0x01000003
                    words = [0] * 13 + [0x2001FF00, 0xFFFFFFF9, 0x08000100, 0x01000003]
                    reply = struct.pack("<17I", *words).hex()
                else:
                    reply = ""
                self.request.sendall(encode_rsp_packet(reply))


def test_rsp_checksum_and_rle_expansion() -> None:
    """Verify GDB RSP checksum math, framing, and run-length decoding."""
    assert rsp_checksum("g") == "67"
    assert encode_rsp_packet("g") == b"$g#67"
    # '0' followed by '*' and chr(29 + 7) = '$' repeats '0' 7+1 = 8 times
    assert decode_rsp_rle("0*$12") == "0000000012"


def test_mock_hardware_bridge_api_end_to_end() -> None:
    """Mock STM32 connect -> read GPIOA->ODR -> write & verify -> pull crash dump -> disconnect."""
    hw_manager.disconnect()

    # Disconnected read returns HTTP 400
    r_err = client.post("/api/v1/hw/read-mem", json={"address": "0x40020014", "size_bytes": 4})
    assert r_err.status_code == 400

    # Connect mock STM32
    r_conn = client.post("/api/v1/hw/connect", json={"mode": "mock"})
    assert r_conn.status_code == 200
    assert r_conn.json()["connected"] is True
    assert r_conn.json()["simulated"] is True

    # Read GPIOA->ODR (default PA5 LED ON = 0x00000020)
    r_read = client.post("/api/v1/hw/read-mem", json={"address": "0x40020014", "size_bytes": 4})
    assert r_read.status_code == 200
    assert r_read.json()["word32"] == "0x00000020"

    # Write GPIOA->ODR = 0x000000A0 and verify readback + IDR mirror
    r_wr = client.post("/api/v1/hw/write-word", json={"address": "0x40020014", "value": "0x000000A0"})
    assert r_wr.status_code == 200
    assert r_wr.json()["verified"] is True
    assert r_wr.json()["readback_value"] == "0x000000A0"

    r_idr = client.post("/api/v1/hw/read-mem", json={"address": "0x40020010", "size_bytes": 4})
    assert r_idr.json()["word32"] == "0x000000A0"

    # Pull simulated crash dump (Precise BusFault on USART2->CR1 + stacked PC)
    r_crash = client.post("/api/v1/hw/pull-crash", json={})
    assert r_crash.status_code == 200
    crash = r_crash.json()
    assert crash["cfsr"] == "0x00008200"
    assert crash["bfar"] == "0x4000440C"
    assert crash["stacked_pc"] == "0x080004C0"
    assert any(f["name"] == "PRECISERR" for f in crash["decoded"]["active_faults"])

    # Disconnect cleanly
    r_disc = client.post("/api/v1/hw/disconnect")
    assert r_disc.status_code == 200
    assert r_disc.json()["connected"] is False


def test_real_tcp_gdb_rsp_server_integration() -> None:
    """Connect GdbRspAdapter over real loopback TCP socket to a GDB RSP stub."""
    srv = _FakeGdbServer()
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    try:
        r_conn = client.post(
            "/api/v1/hw/connect",
            json={"mode": "gdb_rsp", "host": "127.0.0.1", "port": port, "timeout_sec": 2.0},
        )
        assert r_conn.status_code == 200
        st = r_conn.json()
        assert st["connected"] is True
        assert st["simulated"] is False
        assert f"127.0.0.1:{port}" in st["endpoint"]

        # Write GPIOA->ODR over real TCP RSP and verify server state updated
        r_wr = client.post("/api/v1/hw/write-word", json={"address": "0x40020014", "value": "0x00000020"})
        assert r_wr.status_code == 200
        assert r_wr.json()["verified"] is True
        assert srv.mem[0x40020014] == 0x00000020

        # Pull live crash dump over TCP RSP and confirm UFSR.INVSTATE + stacked PC = 0x08000600
        r_crash = client.post("/api/v1/hw/pull-crash", json={})
        assert r_crash.status_code == 200
        crash = r_crash.json()
        assert crash["simulated"] is False
        assert crash["stacked_pc"] == "0x08000600"
        assert any(f["name"] == "INVSTATE" for f in crash["decoded"]["active_faults"])
    finally:
        client.post("/api/v1/hw/disconnect")
        srv.shutdown()
        srv.server_close()


def test_reject_non_local_gdb_host() -> None:
    """Security guardrail blocks SSRF attempts to public hosts."""
    r = client.post(
        "/api/v1/hw/connect",
        json={"mode": "gdb_rsp", "host": "8.8.8.8", "port": 3333},
    )
    assert r.status_code == 400
    assert "non-local" in r.json()["detail"].lower()


class _FakeOpenOcdTclServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True

    def __init__(self) -> None:
        self.mem: dict[int, int] = {
            SCB_CPUID_ADDR: 0x410FC241,  # STM32F411RE Cortex-M4 r0p1
            DWT_PCSR_ADDR: 0x08000248,   # Running PC sample
            SCB_ICSR_ADDR: 15,           # SysTick active
            SCB_DHCSR_ADDR: 0x00000001,  # Running (S_HALT = 0)
            NVIC_ISPR0_ADDR: 1 << 28,    # TIM2 pending
            NVIC_IABR0_ADDR: 0,
            SCB_CFSR_ADDR: 0x00000000,
            SCB_HFSR_ADDR: 0x00000000,
            SCB_BFAR_ADDR: 0x00000000,
            0x40020014: 0x00000020,      # GPIOA->ODR (PA5 LED ON)
        }
        super().__init__(("127.0.0.1", 0), _FakeOpenOcdTclHandler)


class _FakeOpenOcdTclHandler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        srv: _FakeOpenOcdTclServer = self.server  # type: ignore[assignment]
        buf = bytearray()
        while True:
            chunk = self.request.recv(4096)
            if not chunk:
                break
            buf.extend(chunk)
            while OPENOCD_TCL_DELIM in buf:
                idx = buf.index(OPENOCD_TCL_DELIM)
                cmd = bytes(buf[:idx]).decode("utf-8").strip()
                del buf[: idx + 1]
                if cmd.startswith("read_memory "):
                    parts = cmd.split()
                    addr = int(parts[1], 0)
                    count = int(parts[3], 0)
                    vals = [f"0x{srv.mem.get(addr + 4 * i, 0):08x}" for i in range(count)]
                    reply = " ".join(vals)
                elif cmd.startswith("write_memory "):
                    parts = cmd.split()
                    addr = int(parts[1], 0)
                    val_tok = parts[3].strip("{}")
                    srv.mem[addr] = int(val_tok, 0) & 0xFFFFFFFF
                    reply = ""
                elif cmd.startswith("expr "):
                    reply = "42"
                else:
                    reply = ""
                self.request.sendall(reply.encode("utf-8") + OPENOCD_TCL_DELIM)


def test_openocd_tcl_live_non_halting_and_websocket_stream() -> None:
    """Connect OpenOcdTclAdapter over real loopback TCP :6666-style server and stream live WS telemetry."""
    srv = _FakeOpenOcdTclServer()
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    try:
        r_conn = client.post(
            "/api/v1/hw/connect",
            json={"mode": "openocd_tcl", "host": "127.0.0.1", "port": port, "timeout_sec": 2.0},
        )
        assert r_conn.status_code == 200
        st = r_conn.json()
        assert st["connected"] is True
        assert st["non_halting"] is True
        assert "Cortex-M4" in st["target_info"]

        # Non-halting live register write + verify
        r_wr = client.post("/api/v1/hw/write-word", json={"address": "0x40020014", "value": "0x00000060"})
        assert r_wr.status_code == 200
        assert r_wr.json()["verified"] is True
        assert srv.mem[0x40020014] == 0x00000060

        # Live telemetry REST sample
        r_sample = client.get("/api/v1/hw/live-sample?watch_addr=0x40020014")
        assert r_sample.status_code == 200
        smp = r_sample.json()
        assert smp["non_halting"] is True
        assert smp["halted"] is False
        assert smp["pcsr"] == "0x08000248"
        assert smp["vect_active"] == 15
        assert smp["pending_irqs"] == [28]
        assert smp["watch_value"] == "0x00000060"
        assert smp["fault_detected"] is False

        # Live WebSocket stream (/api/v1/hw/live-ws)
        with client.websocket_connect("/api/v1/hw/live-ws") as ws:
            ws.send_json({"action": "configure", "hz": 20, "watch_addr": "0x40020014"})
            pkt = ws.receive_json()
            assert pkt["connected"] is True
            assert pkt["pcsr"] == "0x08000248"
            assert pkt["vect_active"] == 15
    finally:
        client.post("/api/v1/hw/disconnect")
        srv.shutdown()
        srv.server_close()


def test_probe_target_cfg_and_usb_matching() -> None:
    """Verify MCU target -> OpenOCD config mapping and USB VID:PID probe identification."""
    from app.core.probe_manager import (
        _match_usb_probe,
        _parse_vid_pid_from_pnp_id,
        resolve_openocd_target_cfg,
    )

    assert resolve_openocd_target_cfg("stm32f411re") == "target/stm32f4x.cfg"
    assert resolve_openocd_target_cfg("stm32f103c8") == "target/stm32f1x.cfg"
    assert resolve_openocd_target_cfg("stm32h743vi") == "target/stm32h7x.cfg"
    assert resolve_openocd_target_cfg("nrf52840") == "target/nrf52.cfg"
    assert resolve_openocd_target_cfg("rp2040") == "target/rp2040.cfg"

    vp = _parse_vid_pid_from_pnp_id(r"USB\VID_0483&PID_374B\066DFF555051717867123456")
    assert vp == ("0483", "374B")
    stlink = _match_usb_probe("0483", "374B")
    assert stlink is not None
    assert stlink[0] == "stlink"
    assert stlink[2] == "interface/stlink.cfg"

    jlink = _match_usb_probe("1366", "0101")
    assert jlink is not None and jlink[2] == "interface/jlink.cfg"

    dap = _match_usb_probe("0D28", "0204")
    assert dap is not None and dap[2] == "interface/cmsis-dap.cfg"


def test_auto_connect_reuses_already_running_openocd(monkeypatch: pytest.MonkeyPatch) -> None:
    """1-Click Auto-Connect immediately reuses a running OpenOCD Live Tcl server without spawning."""
    from app.core import probe_manager as pm_mod
    from app.schemas.hw import HwProbeCandidate, HwProbeScanResponse

    srv = _FakeOpenOcdTclServer()
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    try:
        def _fake_scan(target_id=None, openocd_path=None):
            return HwProbeScanResponse(
                environment="linux",
                openocd_path="/usr/bin/openocd",
                target_cfg="target/stm32f4x.cfg",
                managed=pm_mod.probe_manager.managed_info(),
                probes=[
                    HwProbeCandidate(
                        id=f"running-openocd-127.0.0.1-{port}",
                        label=f"OpenOCD Live Running (127.0.0.1:{port})",
                        probe_type="openocd_running",
                        already_running=True,
                        host="127.0.0.1",
                        port=port,
                        mode="openocd_tcl",
                        recommended=True,
                    )
                ],
            )

        monkeypatch.setattr(pm_mod.probe_manager, "scan", _fake_scan)
        r = client.post("/api/v1/hw/auto-connect", json={"target_id": "stm32f411re"})
        assert r.status_code == 200
        body = r.json()
        assert body["action_taken"] == "reused_running_server"
        assert body["status"]["connected"] is True
        assert body["status"]["non_halting"] is True
        assert "Cortex-M4" in body["status"]["target_info"]
    finally:
        client.post("/api/v1/hw/disconnect")
        srv.shutdown()
        srv.server_close()


def test_auto_connect_spawns_managed_openocd_and_stops_cleanly(
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """1-Click Auto-Connect launches a managed OpenOCD subprocess, attaches live, and stops cleanly."""
    import os
    import socket
    import sys
    from app.core import probe_manager as pm_mod
    from app.schemas.hw import HwProbeCandidate, HwProbeScanResponse

    # Pick a guaranteed free ephemeral port triplet
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        free_tcl_port = s.getsockname()[1]

    fake_script = tmp_path / "fake_openocd.py"
    fake_script.write_text(
        "import socketserver, sys\n"
        "tcl_port = 6666\n"
        "for a in sys.argv[1:]:\n"
        "    if a.startswith('tcl_port '):\n"
        "        tcl_port = int(a.split()[1])\n"
        "class H(socketserver.BaseRequestHandler):\n"
        "    def handle(self):\n"
        "        buf = bytearray()\n"
        "        while True:\n"
        "            c = self.request.recv(1024)\n"
        "            if not c: break\n"
        "            buf.extend(c)\n"
        "            while 0x1a in buf:\n"
        "                i = buf.index(0x1a)\n"
        "                cmd = bytes(buf[:i]).decode().strip()\n"
        "                del buf[:i+1]\n"
        "                if cmd.startswith('expr '): rep = '42'\n"
        "                elif cmd.startswith('read_memory '): rep = '0x410fc241'\n"
        "                else: rep = ''\n"
        "                self.request.sendall(rep.encode() + b'\\x1a')\n"
        "class S(socketserver.ThreadingTCPServer):\n"
        "    allow_reuse_address = True\n"
        "print('Info : fake OpenOCD ready', flush=True)\n"
        "S(('127.0.0.1', tcl_port), H).serve_forever()\n",
        encoding="utf-8",
    )

    if sys.platform == "win32":
        launcher = tmp_path / "fake_openocd.cmd"
        launcher.write_text(f'@"{sys.executable}" "{fake_script}" %*\r\n', encoding="utf-8")
    else:
        launcher = tmp_path / "fake_openocd.sh"
        launcher.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{fake_script}" "$@"\n', encoding="utf-8")
        os.chmod(launcher, 0o755)

    monkeypatch.setattr(pm_mod, "detect_environment", lambda: "windows" if sys.platform == "win32" else "linux")
    monkeypatch.setattr(pm_mod, "OPENOCD_PORT_TRIPLETS", ((free_tcl_port, free_tcl_port + 1, free_tcl_port + 2),))
    monkeypatch.setattr(pm_mod, "_save_probe_config", lambda updates: None)

    def _fake_scan(target_id=None, openocd_path=None):
        return HwProbeScanResponse(
            environment="windows" if sys.platform == "win32" else "linux",
            openocd_path=str(launcher),
            target_cfg="target/stm32f4x.cfg",
            managed=pm_mod.probe_manager.managed_info(),
            probes=[
                HwProbeCandidate(
                    id="usb-stlink-0483374b-1",
                    label="ST-Link V2-1 (Nucleo/Discovery)",
                    probe_type="stlink",
                    vid_pid="0483:374B",
                    interface_cfg="interface/stlink.cfg",
                    target_cfg="target/stm32f4x.cfg",
                    already_running=False,
                    recommended=True,
                )
            ],
        )

    monkeypatch.setattr(pm_mod.probe_manager, "scan", _fake_scan)

    try:
        r = client.post(
            "/api/v1/hw/auto-connect",
            json={"target_id": "stm32f411re", "prefer_existing": False},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["action_taken"] == "launched_openocd"
        assert body["status"]["connected"] is True
        assert body["status"]["non_halting"] is True
        assert body["managed"]["running"] is True
        assert body["managed"]["pid"] is not None
        assert body["managed"]["tcl_port"] == free_tcl_port

        # Clean stop via API terminates the managed subprocess
        r_stop = client.post("/api/v1/hw/stop-managed")
        assert r_stop.status_code == 200
        assert r_stop.json()["running"] is False
    finally:
        client.post("/api/v1/hw/stop-managed")


