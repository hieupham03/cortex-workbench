"""Phase 3D tests for Live Hardware Bridge: GDB RSP framing, Mock STM32, real TCP GDB stub, and API."""

from __future__ import annotations

import socketserver
import struct
import threading

from fastapi.testclient import TestClient
import pytest

from app.core.hw_bridge import (
    HardwareBridgeError,
    SCB_BFAR_ADDR,
    SCB_CFSR_ADDR,
    SCB_HFSR_ADDR,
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
