"""Live Hardware Bridge: Pure-Python GDB Remote Serial Protocol (RSP) + Mock STM32 Adapter.

Supports OpenOCD (:3333), ST-Link st-util (:4242), J-Link GDB Server (:2331),
and QEMU Cortex-M (:1234) over TCP using authentic GDB RSP framing ($payload#checksum).
"""

from __future__ import annotations

import ipaddress
import math
import re
import socket
import struct
import threading
import time
from abc import ABC, abstractmethod

from app.core.fault_decoder import _resolve_addr_in_elf, decode_cortex_m_fault
from app.schemas.fault import FaultDecodeRequest
from app.schemas.hw import (
    HwBridgeMode,
    HwConnectRequest,
    HwCrashPullResponse,
    HwLiveTelemetryPacket,
    HwReadMemResponse,
    HwStatusResponse,
    HwWriteWordResponse,
)

# ARMv7-M CoreSight / System Control Block (SCB) / NVIC Register Addresses
DWT_PCSR_ADDR = 0xE000101C   # Program Counter Sample Register (live non-halting PC sample!)
SCB_CPUID_ADDR = 0xE000ED00  # CPUID Base Register (Cortex-M4 = 0x410FC241)
SCB_ICSR_ADDR = 0xE000ED04   # Interrupt Control & State (VECTACTIVE[8:0], VECTPENDING[20:12])
SCB_CFSR_ADDR = 0xE000ED28
SCB_HFSR_ADDR = 0xE000ED2C
SCB_MMFAR_ADDR = 0xE000ED34
SCB_BFAR_ADDR = 0xE000ED38
SCB_DHCSR_ADDR = 0xE000EDF0  # Debug Halting Control & Status (bit 17 = S_HALT)
NVIC_ISPR0_ADDR = 0xE000E200  # Interrupt Set-Pending Register 0 (IRQ 0..31)
NVIC_IABR0_ADDR = 0xE000E300  # Interrupt Active Bit Register 0 (IRQ 0..31)
OPENOCD_TCL_DELIM = b"\x1a"
_HEX_WORD_RE = re.compile(r"0x[0-9a-fA-F]{1,8}")
_MDW_LINE_RE = re.compile(r"0x[0-9a-fA-F]+:\s*([0-9a-fA-F\s]+)")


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
    """Abstract interface shared by GdbRspAdapter, OpenOcdTclAdapter, and MockHardwareAdapter."""

    mode: HwBridgeMode
    endpoint: str
    target_info: str
    simulated: bool
    non_halting: bool = False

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


class OpenOcdTclAdapter(BaseHardwareAdapter):
    """Non-halting live SWD/AHB-AP client over OpenOCD Tcl RPC port (default 127.0.0.1:6666).

    OpenOCD listens on port 6666 using 0x1A as the request/response delimiter and allows
    reading STM32F411RE SRAM, peripherals, DWT->PCSR, SCB->ICSR, NVIC->IABR, and CFSR
    at 10-20 Hz WITHOUT halting the running Cortex-M4 CPU!
    """

    mode: HwBridgeMode = "openocd_tcl"
    simulated: bool = False
    non_halting: bool = True

    def __init__(self, host: str, port: int = 6666, timeout_sec: float = 2.0) -> None:
        _validate_local_or_lan_host(host)
        self.endpoint = f"{host}:{port}"
        self.target_info = f"OpenOCD Live Tcl ({self.endpoint} · Non-Halting SWD)"
        self._sock: socket.socket | None = None
        self._use_mdw_fallback: bool = False
        try:
            sock = socket.create_connection((host, port), timeout=timeout_sec)
            sock.settimeout(timeout_sec)
            self._sock = sock
            # Probe CPUID (0xE000ED00) to confirm live SWD AHB-AP access & OpenOCD command syntax
            cpuid = self.read_word32(SCB_CPUID_ADDR)
            partno = (cpuid >> 4) & 0xFFF
            core_name = {0xC24: "Cortex-M4", 0xC23: "Cortex-M3", 0xC27: "Cortex-M7", 0xC20: "Cortex-M0"}.get(
                partno, f"ARM Part 0x{partno:03X}"
            )
            self.target_info = f"OpenOCD Live ({self.endpoint}) · {core_name} (CPUID 0x{cpuid:08X})"
        except OSError as exc:
            self.close()
            raise HardwareBridgeError(
                f"Cannot connect to OpenOCD Tcl server at {host}:{port}: {exc}. "
                "Start OpenOCD for STM32F411RE with: openocd -f interface/stlink.cfg -f target/stm32f4x.cfg"
            ) from exc

    def _exec_tcl(self, cmd: str) -> str:
        if self._sock is None:
            raise HardwareBridgeError("OpenOCD Tcl socket is not connected.")
        try:
            self._sock.sendall(cmd.encode("ascii") + OPENOCD_TCL_DELIM)
            buf = bytearray()
            while True:
                chunk = self._sock.recv(4096)
                if not chunk:
                    raise HardwareBridgeError("OpenOCD Tcl server closed connection unexpectedly.")
                idx = chunk.find(OPENOCD_TCL_DELIM)
                if idx >= 0:
                    buf.extend(chunk[:idx])
                    break
                buf.extend(chunk)
            return buf.decode("utf-8", errors="replace").strip()
        except OSError as exc:
            raise HardwareBridgeError(f"OpenOCD Tcl RPC error: {exc}") from exc

    def read_words32(self, address: int, count: int = 1) -> list[int]:
        if not self._use_mdw_fallback:
            reply = self._exec_tcl(f"read_memory 0x{address:08x} 32 {count}")
            if "invalid command" in reply.lower():
                self._use_mdw_fallback = True
            else:
                matches = _HEX_WORD_RE.findall(reply)
                if len(matches) >= count:
                    return [int(m, 16) & 0xFFFFFFFF for m in matches[:count]]
                # Some OpenOCD builds omit 0x prefix in read_memory
                tokens = reply.split()
                if len(tokens) >= count:
                    try:
                        return [int(t, 0) & 0xFFFFFFFF for t in tokens[:count]]
                    except ValueError:
                        pass
                raise HardwareBridgeError(
                    f"OpenOCD read_memory failed at 0x{address:08X}: {reply!r}"
                )

        # Fallback for OpenOCD <= 0.10: capture "mdw 0x... count"
        reply = self._exec_tcl(f'capture "mdw 0x{address:08x} {count}"')
        words: list[int] = []
        for line in reply.splitlines():
            m = _MDW_LINE_RE.search(line)
            if m:
                for tok in m.group(1).strip().split():
                    words.append(int(tok, 16) & 0xFFFFFFFF)
        if len(words) < count:
            raise HardwareBridgeError(f"OpenOCD mdw failed at 0x{address:08X}: {reply!r}")
        return words[:count]

    def read_memory(self, address: int, size_bytes: int) -> bytes:
        aligned = address & ~3
        end = address + size_bytes
        word_count = ((end - aligned) + 3) // 4
        words = self.read_words32(aligned, word_count)
        raw = b"".join(struct.pack("<I", w) for w in words)
        start_off = address - aligned
        return raw[start_off : start_off + size_bytes]

    def write_memory(self, address: int, data: bytes) -> None:
        if len(data) == 4 and (address & 3) == 0:
            val = struct.unpack("<I", data)[0]
            if not self._use_mdw_fallback:
                reply = self._exec_tcl(f"write_memory 0x{address:08x} 32 {{0x{val:08x}}}")
                if "invalid command" in reply.lower():
                    self._use_mdw_fallback = True
                elif "error" in reply.lower():
                    raise HardwareBridgeError(f"OpenOCD write_memory failed at 0x{address:08X}: {reply!r}")
                else:
                    return
            reply = self._exec_tcl(f"mww 0x{address:08x} 0x{val:08x}")
            if "error" in reply.lower():
                raise HardwareBridgeError(f"OpenOCD mww failed at 0x{address:08X}: {reply!r}")
            return
        raise HardwareBridgeError("OpenOCD Tcl live write currently supports 32-bit aligned word writes.")

    def read_core_registers(self) -> dict[str, int]:
        # Live non-halting PC sample via DWT->PCSR; if halted, OpenOCD 'reg' provides sp/lr/pc
        pcsr = 0
        try:
            pcsr = self.read_word32(DWT_PCSR_ADDR)
        except HardwareBridgeError:
            pass
        regs: dict[str, int] = {"pc": pcsr, "sp": 0, "lr": 0}
        reply = self._exec_tcl('capture "reg"')
        for name in ("sp", "lr", "pc"):
            m = re.search(rf"\b{name}\b[^:]*:\s*(0x[0-9a-fA-F]+)", reply, re.IGNORECASE)
            if m:
                regs[name] = int(m.group(1), 16) & 0xFFFFFFFF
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
    non_halting: bool = True

    def __init__(self) -> None:
        self.endpoint = "mock://stm32f411re"
        self.target_info = "Mock STM32F411RE Cortex-M4 (Simulated SWD/AHB-AP Target — No Physical Board)"
        self._tick: int = 0
        self._live_fault_active: bool = False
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
            0x40000024: 0x00001000,  # CNT
            # CoreSight / SCB / NVIC
            SCB_CPUID_ADDR: 0x410FC241,  # Cortex-M4 r0p1
            DWT_PCSR_ADDR: 0x080001A4,
            SCB_ICSR_ADDR: 0x00000000,
            SCB_DHCSR_ADDR: 0x00000001,  # C_DEBUGEN=1, S_HALT=0 (running!)
            NVIC_ISPR0_ADDR: 0x00000000,
            NVIC_IABR0_ADDR: 0x00000000,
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

    def advance_live_tick(self) -> int:
        """Advance realistic STM32F411RE runtime activity (PA5 blink, TIM2 counter, PCSR, Stack)."""
        self._tick += 1
        # Toggle Nucleo-F411RE LD2 (PA5, bit 5) every 5 ticks (~0.5s at 10Hz) & PA6 PWM pattern
        if self._tick % 5 == 0:
            odr = self._mem.get(0x40020014, 0) ^ 0x00000020
            self._mem[0x40020014] = odr
            self._mem[0x40020010] = odr
        # Increment TIM2->CNT
        self._mem[0x40000024] = (self._mem.get(0x40000024, 0) + 128) & 0xFFFFFFFF
        # Cycle DWT->PCSR across realistic firmware code addresses
        pcsr_cycle = (0x080001A4, 0x08000248, 0x08000310, 0x080004C0)
        self._mem[DWT_PCSR_ADDR] = pcsr_cycle[(self._tick // 2) % len(pcsr_cycle)]
        # Periodic SysTick (15) and TIM2 (IRQ 28 -> vector 44) activity
        if self._tick % 7 == 0:
            self._mem[SCB_ICSR_ADDR] = 15  # SysTick active
            self._mem[NVIC_IABR0_ADDR] = 0
            self._mem[NVIC_ISPR0_ADDR] = 1 << 28  # TIM2 pending
        elif self._tick % 11 == 0:
            self._mem[SCB_ICSR_ADDR] = 16 + 28  # TIM2 active
            self._mem[NVIC_IABR0_ADDR] = 1 << 28
            self._mem[NVIC_ISPR0_ADDR] = 0
        else:
            self._mem[SCB_ICSR_ADDR] = 0  # Thread mode main()
            self._mem[NVIC_IABR0_ADDR] = 0
            self._mem[NVIC_ISPR0_ADDR] = 0
        # Smooth oscillating stack watermark (1.5 KB .. 5.5 KB on 128 KB STM32F411RE)
        wave = 0.5 + 0.5 * math.sin(self._tick * 0.35)
        return int(1536 + wave * 4096)

    def set_live_fault(self, enabled: bool) -> None:
        self._live_fault_active = enabled
        if enabled:
            self._mem[SCB_DHCSR_ADDR] = 0x00020001  # S_HALT = 1
            self._mem[SCB_CFSR_ADDR] = 0x00008200   # PRECISERR + BFARVALID
            self._mem[SCB_HFSR_ADDR] = 0x40000000   # FORCED
            self._mem[SCB_BFAR_ADDR] = 0x4000440C
        else:
            self._mem[SCB_DHCSR_ADDR] = 0x00000001  # Running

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
                elif req.mode == "openocd_tcl":
                    self._adapter = OpenOcdTclAdapter(
                        host=req.host,
                        port=req.port,
                        timeout_sec=req.timeout_sec,
                    )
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
            non_halting=self._adapter.non_halting,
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

    def set_mock_live_fault(self, enabled: bool) -> None:
        with self._lock:
            if isinstance(self._adapter, MockHardwareAdapter):
                self._adapter.set_live_fault(enabled)

    def sample_live_telemetry(
        self,
        watch_addr_hex: str | None = None,
        elf_bytes: bytes | None = None,
    ) -> HwLiveTelemetryPacket:
        """Read non-halting live telemetry frame (DWT->PCSR, SCB->ICSR, NVIC, CFSR, watch register)."""
        watch_addr_int = parse_hex_u32(watch_addr_hex, "watch_addr") if watch_addr_hex else None
        with self._lock:
            adapter = self._require_adapter_locked()
            stack_est: int | None = None
            if isinstance(adapter, MockHardwareAdapter):
                stack_est = adapter.advance_live_tick()

            pcsr_val = adapter.read_word32(DWT_PCSR_ADDR)
            icsr_val = adapter.read_word32(SCB_ICSR_ADDR)
            dhcsr_val = adapter.read_word32(SCB_DHCSR_ADDR)
            ispr0_val = adapter.read_word32(NVIC_ISPR0_ADDR)
            iabr0_val = adapter.read_word32(NVIC_IABR0_ADDR)

            if isinstance(adapter, MockHardwareAdapter) and not adapter._live_fault_active:
                cfsr_val = 0
                hfsr_val = 0
                bfar_val = 0
            else:
                cfsr_val = adapter.read_word32(SCB_CFSR_ADDR)
                hfsr_val = adapter.read_word32(SCB_HFSR_ADDR)
                bfar_val = adapter.read_word32(SCB_BFAR_ADDR)

            watch_val_int: int | None = None
            watch_val_hex: str | None = None
            watch_addr_norm: str | None = None
            if watch_addr_int is not None:
                watch_addr_norm = f"0x{watch_addr_int:08X}"
                watch_val_int = adapter.read_word32(watch_addr_int)
                watch_val_hex = f"0x{watch_val_int:08X}"

            running_sym: str | None = None
            if pcsr_val and pcsr_val != 0xFFFFFFFF and elf_bytes:
                loc = _resolve_addr_in_elf(elf_bytes, pcsr_val)
                running_sym = loc.display

            active_irqs = [bit for bit in range(32) if (iabr0_val >> bit) & 1]
            pending_irqs = [bit for bit in range(32) if (ispr0_val >> bit) & 1]

            return HwLiveTelemetryPacket(
                ts_ms=int(time.time() * 1000),
                connected=True,
                simulated=adapter.simulated,
                non_halting=adapter.non_halting,
                halted=bool((dhcsr_val >> 17) & 1),
                pcsr=f"0x{pcsr_val:08X}",
                running_symbol=running_sym,
                vect_active=icsr_val & 0x1FF,
                vect_pending=(icsr_val >> 12) & 0x1FF,
                active_irqs=active_irqs,
                pending_irqs=pending_irqs,
                cfsr=f"0x{cfsr_val:08X}",
                hfsr=f"0x{hfsr_val:08X}",
                bfar=f"0x{bfar_val:08X}",
                fault_detected=(cfsr_val != 0 or (hfsr_val & 0x40000002) != 0),
                watch_addr=watch_addr_norm,
                watch_value=watch_val_hex,
                watch_value_int=watch_val_int,
                stack_used_bytes_est=stack_est,
                stack_limit_bytes=128 * 1024 if stack_est is not None else None,
            )


hw_manager = HardwareBridgeManager()
