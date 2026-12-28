"""Live Hardware Bridge: Pure-Python GDB Remote Serial Protocol (RSP) + Mock STM32 Adapter.

Supports OpenOCD (:3333), ST-Link st-util (:4242), J-Link GDB Server (:2331),
and QEMU Cortex-M (:1234) over TCP using authentic GDB RSP framing ($payload#checksum).
"""

from __future__ import annotations

import ipaddress
import socket
import struct
import threading
from abc import ABC, abstractmethod

from app.core.fault_decoder import decode_cortex_m_fault
from app.schemas.fault import FaultDecodeRequest
from app.schemas.hw import (
    HwBridgeMode,
    HwConnectRequest,
    HwCrashPullResponse,
    HwReadMemResponse,
    HwStatusResponse,
    HwWriteWordResponse,
)

# ARMv7-M System Control Block (SCB) Fault Register Addresses
SCB_CFSR_ADDR = 0xE000ED28
SCB_HFSR_ADDR = 0xE000ED2C
SCB_MMFAR_ADDR = 0xE000ED34
SCB_BFAR_ADDR = 0xE000ED38


class HardwareBridgeError(ValueError):
    """Raised when a hardware bridge connection, address, or RSP transaction fails."""


def parse_hex_u32(raw: str, label: str = "address") -> int:
    cleaned = raw.strip().replace("_", "")
    try:
        val = int(cleaned, 16)
    except ValueError as exc:
        raise HardwareBridgeError(f"Invalid 32-bit hex {label}: {raw!r}") from exc
    if val < 0 or val > 0xFFFFFFFF:
        raise HardwareBridgeError(f"{label} {raw!r} is outside 32-bit unsigned range.")
    return val


def rsp_checksum(payload: str) -> str:
    """Compute 2-digit lowercase hex GDB RSP checksum (sum of payload bytes mod 256)."""
    return f"{sum(payload.encode('ascii')) & 0xFF:02x}"


def encode_rsp_packet(payload: str) -> bytes:
    """Frame a GDB RSP command payload as $<payload>#<checksum>."""
    return f"${payload}#{rsp_checksum(payload)}".encode("ascii")


def decode_rsp_rle(payload: str) -> str:
    """Expand GDB RSP run-length encoding (c*N repeats char c (ord(N)-29) times)."""
    if "*" not in payload:
        return payload
    out: list[str] = []
    i = 0
    n = len(payload)
    while i < n:
        ch = payload[i]
        if i + 2 < n and payload[i + 1] == "*":
            repeat_count = ord(payload[i + 2]) - 29
            if repeat_count < 0:
                out.append(ch)
                i += 1
            else:
                out.append(ch * (repeat_count + 1))
                i += 3
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _validate_local_or_lan_host(host: str) -> None:
    """Restrict GDB TCP targets to loopback or private LAN (RFC1918/link-local) to prevent SSRF."""
    h = host.strip().lower()
    if h in ("localhost", "127.0.0.1", "::1"):
        return
    try:
        ip = ipaddress.ip_address(h)
        if ip.is_loopback or ip.is_private or ip.is_link_local:
            return
    except ValueError:
        pass
    raise HardwareBridgeError(
        f"Refusing GDB TCP connection to non-local host {host!r}. "
        "Only localhost (127.0.0.1) and private LAN debug probes are permitted."
    )


class BaseHardwareAdapter(ABC):
    """Abstract interface shared by GdbRspAdapter and MockHardwareAdapter."""

    mode: HwBridgeMode
    endpoint: str
    target_info: str
    simulated: bool

    @abstractmethod
    def read_memory(self, address: int, size_bytes: int) -> bytes: ...

    @abstractmethod
    def write_memory(self, address: int, data: bytes) -> None: ...

    @abstractmethod
    def read_core_registers(self) -> dict[str, int]: ...

    @abstractmethod
    def close(self) -> None: ...

    def read_word32(self, address: int) -> int:
        raw = self.read_memory(address, 4)
        return struct.unpack("<I", raw)[0]

    def write_word32(self, address: int, value: int) -> None:
        self.write_memory(address, struct.pack("<I", value & 0xFFFFFFFF))


class GdbRspAdapter(BaseHardwareAdapter):
    """Pure-Python TCP client for GDB Remote Serial Protocol (OpenOCD / ST-Link / J-Link / QEMU)."""

    mode: HwBridgeMode = "gdb_rsp"
    simulated: bool = False

    def __init__(self, host: str, port: int, timeout_sec: float = 2.0) -> None:
        _validate_local_or_lan_host(host)
        self.endpoint = f"{host}:{port}"
        self.target_info = f"GDB RSP Server ({self.endpoint})"
        self._sock: socket.socket | None = None
        try:
            sock = socket.create_connection((host, port), timeout=timeout_sec)
            sock.settimeout(timeout_sec)
            self._sock = sock
            # Send initial '+' and qSupported handshake to confirm live GDB stub
            self._sock.sendall(b"+")
            reply = self._transact("qSupported:multiprocess+;swbreak+;hwbreak+")
            if reply:
                preview = reply[:64] + ("…" if len(reply) > 64 else "")
                self.target_info = f"GDB RSP ({self.endpoint}) · {preview}"
        except OSError as exc:
            self.close()
            raise HardwareBridgeError(
                f"Cannot connect to GDB RSP server at {host}:{port}: {exc}. "
                "Ensure OpenOCD (:3333), st-util (:4242), J-Link (:2331), or QEMU (:1234) is running."
            ) from exc

    def _recv_exact_byte(self) -> bytes:
        assert self._sock is not None
        chunk = self._sock.recv(1)
        if not chunk:
            raise HardwareBridgeError("GDB RSP server closed the TCP connection unexpectedly.")
        return chunk

    def _recv_packet(self) -> str:
        assert self._sock is not None
        for _ in range(16):
            # Sync to '$' start-of-packet
            while True:
                b = self._recv_exact_byte()
                if b == b"$":
                    break
            buf = bytearray()
            while True:
                b = self._recv_exact_byte()
                if b == b"#":
                    break
                buf.extend(b)
            chk_hex = (self._recv_exact_byte() + self._recv_exact_byte()).decode("ascii", errors="replace")
            payload = buf.decode("ascii", errors="replace")
            expected = rsp_checksum(payload)
            if chk_hex.lower() != expected:
                self._sock.sendall(b"-")
                continue
            self._sock.sendall(b"+")
            # Ignore async console output ('O' followed by hex text) and keep waiting for response
            if payload.startswith("O") and len(payload) > 1 and payload != "OK":
                continue
            return decode_rsp_rle(payload)
        raise HardwareBridgeError("Exceeded retries receiving valid GDB RSP packet checksum.")

    def _transact(self, command: str) -> str:
        if self._sock is None:
            raise HardwareBridgeError("GDB RSP socket is not connected.")
        packet = encode_rsp_packet(command)
        for _ in range(3):
            self._sock.sendall(packet)
            # Wait for ACK ('+') or NAK ('-') or immediate '$'
            ack = self._recv_exact_byte()
            if ack == b"-":
                continue
            if ack == b"$":
                # Server skipped ACK (NoAckMode) and sent packet directly
                buf = bytearray()
                while True:
                    b = self._recv_exact_byte()
                    if b == b"#":
                        break
                    buf.extend(b)
                _ = self._recv_exact_byte() + self._recv_exact_byte()
                return decode_rsp_rle(buf.decode("ascii", errors="replace"))
            return self._recv_packet()
        raise HardwareBridgeError(f"GDB RSP command {command!r} NAKed after 3 retries.")

    def read_memory(self, address: int, size_bytes: int) -> bytes:
        reply = self._transact(f"m{address:x},{size_bytes:x}")
        if not reply or reply.startswith("E"):
            raise HardwareBridgeError(
                f"Target memory read failed at 0x{address:08X} ({size_bytes} B): RSP reply {reply!r}"
            )
        try:
            data = bytes.fromhex(reply)
        except ValueError as exc:
            raise HardwareBridgeError(f"Malformed hex in RSP memory reply: {reply!r}") from exc
        if len(data) < size_bytes:
            raise HardwareBridgeError(
                f"Short memory read at 0x{address:08X}: expected {size_bytes} B, got {len(data)} B."
            )
        return data[:size_bytes]

    def write_memory(self, address: int, data: bytes) -> None:
        reply = self._transact(f"M{address:x},{len(data):x}:{data.hex()}")
        if reply != "OK":
            raise HardwareBridgeError(
                f"Target memory write failed at 0x{address:08X}: RSP reply {reply!r}"
            )

    def read_core_registers(self) -> dict[str, int]:
        reply = self._transact("g")
        if not reply or reply.startswith("E"):
            raise HardwareBridgeError(f"Failed to read CPU registers ('g'): RSP reply {reply!r}")
        raw = bytes.fromhex(reply)
        # Standard ARM Cortex-M GDB register order: r0..r12 (0..12), sp (13), lr (14), pc (15)
        regs: dict[str, int] = {}
        names = [f"r{i}" for i in range(13)] + ["sp", "lr", "pc", "xpsr"]
        for idx, name in enumerate(names):
            off = idx * 4
            if off + 4 <= len(raw):
                regs[name] = struct.unpack_from("<I", raw, off)[0]
        if "sp" not in regs or "pc" not in regs or "lr" not in regs:
            raise HardwareBridgeError("Incomplete ARM register block returned by GDB RSP 'g' command.")
        return regs

    def close(self) -> None:
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
            self._sock = None


class MockHardwareAdapter(BaseHardwareAdapter):
    """Hardware-free simulated STM32F411RE Cortex-M4 target for testing and live demo."""

    mode: HwBridgeMode = "mock"
    simulated: bool = True

    def __init__(self) -> None:
        self.endpoint = "mock://stm32f411re"
        self.target_info = "Mock STM32F411RE Cortex-M4 (Simulated SWD Target — No Physical Board)"
        # Word-aligned simulated register & SRAM store
        self._mem: dict[int, int] = {
            # GPIOA (0x40020000)
            0x40020000: 0xA8000400,  # MODER (PA5 = Output 01)
            0x40020004: 0x00000000,  # OTYPER
            0x40020008: 0x0C000000,  # OSPEEDR
            0x4002000C: 0x64000000,  # PUPDR
            0x40020010: 0x00000020,  # IDR (PA5 HIGH)
            0x40020014: 0x00000020,  # ODR (PA5 LED ON)
            # GPIOB (0x40020400) & GPIOC (0x40020800)
            0x40020400: 0x00000280,
            0x40020414: 0x00000000,
            0x40020800: 0x00000000,
            0x40020814: 0x00002000,  # PC13 LED
            # RCC (0x40023800)
            0x40023800: 0x00000083,  # CR (HSIRDY + HSION)
            0x40023830: 0x00000005,  # AHB1ENR (GPIOA + GPIOC enabled)
            0x40023840: 0x00020001,  # APB1ENR (USART2 + TIM2 enabled)
            # USART2 (0x40004400)
            0x40004400: 0x000000C0,  # SR (TXE + TC)
            0x40004408: 0x0000016D,  # BRR (115200 @ 42MHz)
            0x4000440C: 0x0000200C,  # CR1 (UE + TE + RE)
            # TIM2 (0x40000000)
            0x40000000: 0x00000001,  # CR1 (CEN=1)
            # SCB Fault Status Registers (Simulated Precise BusFault on USART2 clock-off access)
            SCB_CFSR_ADDR: 0x00008200,   # BFSR.PRECISERR (bit 9) + BFSR.BFARVALID (bit 15)
            SCB_HFSR_ADDR: 0x40000000,   # HFSR.FORCED (bit 30)
            SCB_MMFAR_ADDR: 0x00000000,
            SCB_BFAR_ADDR: 0x4000440C,   # Offending peripheral register: USART2->CR1
            # Simulated 8-word Cortex-M hardware exception stack frame at MSP = 0x2001FF80
            0x2001FF80: 0x00000001,  # R0
            0x2001FF84: 0x40004400,  # R1
            0x2001FF88: 0x0000200C,  # R2
            0x2001FF8C: 0x00000000,  # R3
            0x2001FF90: 0x20000010,  # R12
            0x2001FF94: 0x08000511,  # Stacked LR (caller)
            0x2001FF98: 0x080004C0,  # Stacked PC (exact crashing instruction inside main/sensor)
            0x2001FF9C: 0x61000000,  # Stacked xPSR (Thumb bit 24 = 1)
        }
        self._regs: dict[str, int] = {
            **{f"r{i}": 0 for i in range(13)},
            "sp": 0x2001FF80,
            "lr": 0xFFFFFFF9,        # EXC_RETURN: Thread mode, MSP, Basic 8-word frame
            "pc": 0x08000120,        # Halted inside HardFault_Handler
            "xpsr": 0x01000003,      # IPSR=3 (HardFault)
        }

    def read_memory(self, address: int, size_bytes: int) -> bytes:
        out = bytearray()
        for offset in range(size_bytes):
            byte_addr = address + offset
            word_addr = byte_addr & ~3
            word_val = self._mem.get(word_addr, 0)
            shift = (byte_addr & 3) * 8
            out.append((word_val >> shift) & 0xFF)
        return bytes(out)

    def write_memory(self, address: int, data: bytes) -> None:
        if len(data) == 4 and (address & 3) == 0:
            val = struct.unpack("<I", data)[0]
            self._mem[address] = val
            # Mirror GPIO ODR writes into IDR so reading IDR reflects driven output pins
            if address in (0x40020014, 0x40020414, 0x40020814):
                self._mem[address - 4] = val
            return
        for offset, b in enumerate(data):
            byte_addr = address + offset
            word_addr = byte_addr & ~3
            shift = (byte_addr & 3) * 8
            cur = self._mem.get(word_addr, 0)
            cur = (cur & ~(0xFF << shift)) | (b << shift)
            self._mem[word_addr] = cur

    def read_core_registers(self) -> dict[str, int]:
        return dict(self._regs)

    def close(self) -> None:
        pass


class HardwareBridgeManager:
    """Thread-safe singleton managing the active Hardware Bridge session."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._adapter: BaseHardwareAdapter | None = None
        self._last_error: str | None = None

    def connect(self, req: HwConnectRequest) -> HwStatusResponse:
        with self._lock:
            if self._adapter is not None:
                self._adapter.close()
                self._adapter = None
            try:
                if req.mode == "mock":
                    self._adapter = MockHardwareAdapter()
                else:
                    self._adapter = GdbRspAdapter(
                        host=req.host,
                        port=req.port,
                        timeout_sec=req.timeout_sec,
                    )
                self._last_error = None
                return self._status_locked()
            except HardwareBridgeError as exc:
                self._last_error = str(exc)
                raise

    def disconnect(self) -> HwStatusResponse:
        with self._lock:
            if self._adapter is not None:
                self._adapter.close()
                self._adapter = None
            self._last_error = None
            return self._status_locked()

    def status(self) -> HwStatusResponse:
        with self._lock:
            return self._status_locked()

    def _status_locked(self) -> HwStatusResponse:
        if self._adapter is None:
            return HwStatusResponse(connected=False, last_error=self._last_error)
        return HwStatusResponse(
            connected=True,
            mode=self._adapter.mode,
            endpoint=self._adapter.endpoint,
            target_info=self._adapter.target_info,
            simulated=self._adapter.simulated,
            last_error=None,
        )

    def _require_adapter_locked(self) -> BaseHardwareAdapter:
        if self._adapter is None:
            raise HardwareBridgeError(
                "Hardware Bridge is not connected. Connect to OpenOCD/ST-Link/QEMU or Mock STM32 first."
            )
        return self._adapter

    def read_mem(self, address_hex: str, size_bytes: int = 4) -> HwReadMemResponse:
        addr = parse_hex_u32(address_hex, "address")
        with self._lock:
            adapter = self._require_adapter_locked()
            raw = adapter.read_memory(addr, size_bytes)
            word_int: int | None = None
            word_hex: str | None = None
            if size_bytes == 4:
                word_int = struct.unpack("<I", raw)[0]
                word_hex = f"0x{word_int:08X}"
            return HwReadMemResponse(
                address=f"0x{addr:08X}",
                size_bytes=size_bytes,
                hex_bytes=raw.hex(),
                word32=word_hex,
                word32_int=word_int,
                simulated=adapter.simulated,
            )

    def write_word(self, address_hex: str, value_hex: str) -> HwWriteWordResponse:
        addr = parse_hex_u32(address_hex, "address")
        val = parse_hex_u32(value_hex, "value")
        with self._lock:
            adapter = self._require_adapter_locked()
            adapter.write_word32(addr, val)
            readback = adapter.read_word32(addr)
            return HwWriteWordResponse(
                address=f"0x{addr:08X}",
                written_value=f"0x{val:08X}",
                readback_value=f"0x{readback:08X}",
                verified=(readback == val),
                simulated=adapter.simulated,
            )

    def pull_crash_dump(self, elf_bytes: bytes | None = None) -> HwCrashPullResponse:
        """Read SCB fault registers + CPU registers + stacked exception frame and decode."""
        with self._lock:
            adapter = self._require_adapter_locked()
            cfsr = adapter.read_word32(SCB_CFSR_ADDR)
            hfsr = adapter.read_word32(SCB_HFSR_ADDR)
            mmfar = adapter.read_word32(SCB_MMFAR_ADDR)
            bfar = adapter.read_word32(SCB_BFAR_ADDR)
            regs = adapter.read_core_registers()

            sp = regs.get("sp", 0)
            lr = regs.get("lr", 0)
            pc = regs.get("pc", 0)

            stacked_pc: int | None = None
            stacked_lr: int | None = None
            # When halted inside HardFault_Handler, LR holds EXC_RETURN (0xFFFFFFxx)
            # and the faulting PC/LR sit on the exception stack frame at SP+24 / SP+20.
            if (lr & 0xFFFFFF00) == 0xFFFFFF00 and sp >= 0x20000000:
                try:
                    frame = adapter.read_memory(sp, 32)
                    _, _, _, _, _, s_lr, s_pc, _ = struct.unpack("<8I", frame)
                    stacked_lr = s_lr
                    stacked_pc = s_pc
                except HardwareBridgeError:
                    pass

            effective_pc = stacked_pc if stacked_pc is not None else pc
            decoded = decode_cortex_m_fault(
                FaultDecodeRequest(
                    cfsr=f"0x{cfsr:08X}",
                    hfsr=f"0x{hfsr:08X}",
                    mmfar=f"0x{mmfar:08X}",
                    bfar=f"0x{bfar:08X}",
                    pc=f"0x{effective_pc:08X}",
                    lr=f"0x{lr:08X}",
                ),
                elf_bytes=elf_bytes,
            )
            return HwCrashPullResponse(
                simulated=adapter.simulated,
                endpoint=adapter.endpoint,
                cfsr=f"0x{cfsr:08X}",
                hfsr=f"0x{hfsr:08X}",
                mmfar=f"0x{mmfar:08X}",
                bfar=f"0x{bfar:08X}",
                sp=f"0x{sp:08X}",
                pc=f"0x{pc:08X}",
                lr=f"0x{lr:08X}",
                stacked_pc=f"0x{stacked_pc:08X}" if stacked_pc is not None else None,
                stacked_lr=f"0x{stacked_lr:08X}" if stacked_lr is not None else None,
                decoded=decoded,
            )


hw_manager = HardwareBridgeManager()
