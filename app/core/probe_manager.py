"""1-Click Debug Probe Auto-Detection & Managed OpenOCD Daemon Controller.

Automatically discovers:
1. Already-running OpenOCD Live Tcl (:6666/:6677) or GDB (:3333/:4242/:2331/:1234) servers
   on localhost and (when running inside WSL2) the Windows host IP.
2. Installed OpenOCD / pyOCD binaries across PATH, Windows toolchains (xPack, STM32CubeIDE,
   Embedded-ToolVSC, MSYS2), and Linux/macOS standard paths.
3. Connected USB debug probes (ST-Link V2/V2-1/V3, SEGGER J-Link, CMSIS-DAP/DAPLink/Picoprobe,
   TI XDS110) via Linux sysfs or Windows PnP (even from WSL2!).
4. Silently spawns and manages OpenOCD in the background with automatic port fallback
   (6666 -> 6677 -> 6688) and clean shutdown on app exit.
"""

from __future__ import annotations

import atexit
from collections import deque
import json
import os
from pathlib import Path
import platform
import re
import shutil
import socket
import subprocess
import threading
import time
from typing import Any, Literal

from app.config import CACHE_DIR
from app.core.hw_bridge import HardwareBridgeError, OpenOcdTclAdapter, hw_manager
from app.schemas.hw import (
    HwAutoConnectRequest,
    HwAutoConnectResponse,
    HwConnectRequest,
    HwManagedDaemonInfo,
    HwProbeCandidate,
    HwProbeScanResponse,
)

EnvKind = Literal["windows", "wsl2", "linux", "macos"]

PROBE_CONFIG_FILE: Path = CACHE_DIR.parent / "probe_config.json"

# Known ARM Cortex-M USB Debug Probe VID:PID catalog
KNOWN_USB_PROBES: dict[tuple[str, str], tuple[str, str, str]] = {
    # (vid, pid) -> (probe_type, human_label, openocd_interface_cfg)
    ("0483", "3748"): ("stlink", "ST-Link V2", "interface/stlink.cfg"),
    ("0483", "374B"): ("stlink", "ST-Link V2-1 (Nucleo/Discovery)", "interface/stlink.cfg"),
    ("0483", "374E"): ("stlink", "ST-Link V3", "interface/stlink.cfg"),
    ("0483", "374F"): ("stlink", "ST-Link V3 (Bridge)", "interface/stlink.cfg"),
    ("0483", "3752"): ("stlink", "ST-Link V2-1 (No MSD)", "interface/stlink.cfg"),
    ("0483", "3753"): ("stlink", "ST-Link V3 (2x VCP)", "interface/stlink.cfg"),
    ("0483", "3754"): ("stlink", "ST-Link V3MINIE", "interface/stlink.cfg"),
    ("0483", "3755"): ("stlink", "ST-Link V3PWR", "interface/stlink.cfg"),
    ("0D28", "0204"): ("cmsis_dap", "ARM DAPLink (CMSIS-DAP)", "interface/cmsis-dap.cfg"),
    ("C251", "F001"): ("cmsis_dap", "Keil ULINK / CMSIS-DAP", "interface/cmsis-dap.cfg"),
    ("2E8A", "000C"): ("cmsis_dap", "Raspberry Pi Debug Probe (CMSIS-DAP)", "interface/cmsis-dap.cfg"),
    ("0451", "BEF3"): ("xds110", "TI XDS110 Debug Probe", "interface/xds110.cfg"),
}

KNOWN_USB_VID_FALLBACK: dict[str, tuple[str, str, str]] = {
    "1366": ("jlink", "SEGGER J-Link", "interface/jlink.cfg"),
    "0D28": ("cmsis_dap", "CMSIS-DAP Debug Probe", "interface/cmsis-dap.cfg"),
}

# Candidate port triplets: (tcl_port, gdb_port, telnet_port)
# 6677/6688 act as automatic fallbacks when Windows Hyper-V reserves port 6666.
OPENOCD_PORT_TRIPLETS: tuple[tuple[int, int, int], ...] = (
    (6666, 3333, 4444),
    (6677, 3344, 4455),
    (6688, 3355, 4466),
    (6699, 3366, 4477),
)


def detect_environment() -> EnvKind:
    """Detect whether Workbench runs on native Windows, WSL2, Linux, or macOS."""
    sys_name = platform.system().lower()
    if sys_name == "windows":
        return "windows"
    if sys_name == "darwin":
        return "macos"
    try:
        proc_ver = Path("/proc/version").read_text(encoding="utf-8", errors="ignore").lower()
        if "microsoft" in proc_ver or "wsl" in proc_ver:
            return "wsl2"
    except OSError:
        pass
    return "linux"


def detect_wsl_host_ip() -> str | None:
    """Return Windows host IP reachable from WSL2 (via default route or resolv.conf)."""
    try:
        out = subprocess.check_output(
            ["ip", "route", "show", "default"],
            text=True,
            timeout=1.5,
            stderr=subprocess.DEVNULL,
        )
        match = re.search(r"default\s+via\s+(\d+\.\d+\.\d+\.\d+)", out)
        if match:
            return match.group(1)
    except Exception:
        pass
    try:
        for line in Path("/etc/resolv.conf").read_text(encoding="utf-8", errors="ignore").splitlines():
            m = re.match(r"^\s*nameserver\s+(\d+\.\d+\.\d+\.\d+)", line)
            if m:
                return m.group(1)
    except OSError:
        pass
    return None


def resolve_openocd_target_cfg(target_id: str | None) -> str:
    """Map a Cortex Workbench target_id (e.g. 'stm32f411re') to an OpenOCD target script."""
    slug = (target_id or "stm32f411re").strip().lower()
    prefix_map = (
        ("stm32f0", "target/stm32f0x.cfg"),
        ("stm32f1", "target/stm32f1x.cfg"),
        ("stm32f2", "target/stm32f2x.cfg"),
        ("stm32f3", "target/stm32f3x.cfg"),
        ("stm32f4", "target/stm32f4x.cfg"),
        ("stm32f7", "target/stm32f7x.cfg"),
        ("stm32g0", "target/stm32g0x.cfg"),
        ("stm32g4", "target/stm32g4x.cfg"),
        ("stm32h7", "target/stm32h7x.cfg"),
        ("stm32l0", "target/stm32l0.cfg"),
        ("stm32l1", "target/stm32l1.cfg"),
        ("stm32l4", "target/stm32l4x.cfg"),
        ("stm32u5", "target/stm32u5x.cfg"),
        ("stm32wb", "target/stm32wbx.cfg"),
        ("stm32wl", "target/stm32wlx.cfg"),
        ("nrf52", "target/nrf52.cfg"),
        ("nrf51", "target/nrf51.cfg"),
        ("rp2040", "target/rp2040.cfg"),
        ("lpc17", "target/lpc17xx.cfg"),
        ("gd32f", "target/gd32f4x.cfg"),
    )
    for prefix, cfg in prefix_map:
        if slug.startswith(prefix):
            return cfg
    return "target/stm32f4x.cfg"


def _load_saved_probe_config() -> dict[str, Any]:
    try:
        if PROBE_CONFIG_FILE.is_file():
            return json.loads(PROBE_CONFIG_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        pass
    return {}


def _save_probe_config(updates: dict[str, Any]) -> None:
    try:
        data = _load_saved_probe_config()
        data.update(updates)
        PROBE_CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
        PROBE_CONFIG_FILE.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    except OSError:
        pass


def _glob_candidates(patterns: list[str]) -> list[Path]:
    found: list[Path] = []
    for pat in patterns:
        p = Path(pat)
        if "*" not in pat:
            if p.is_file():
                found.append(p)
            continue
        # Split prefix before first wildcard for safe Path.glob
        parts = p.parts
        idx = next((i for i, part in enumerate(parts) if "*" in part), len(parts))
        base = Path(*parts[:idx]) if idx > 0 else Path(".")
        rel = str(Path(*parts[idx:]))
        if base.is_dir():
            try:
                for hit in sorted(base.glob(rel), reverse=True):
                    if hit.is_file():
                        found.append(hit)
            except OSError:
                pass
    return found


def discover_openocd_binary(
    preferred_path: str | None = None,
    env: EnvKind | None = None,
) -> str | None:
    """Locate an installed OpenOCD binary automatically across Windows, WSL2, Linux & macOS."""
    active_env = env or detect_environment()

    # 1. Explicit request path -> env var -> persisted last working path
    saved = _load_saved_probe_config().get("openocd_path")
    for explicit in (
        preferred_path,
        os.environ.get("CORTEX_OPENOCD_PATH"),
        os.environ.get("OPENOCD_PATH"),
        saved,
    ):
        if explicit and Path(explicit).is_file():
            return str(Path(explicit))

    # 2. PATH lookup
    if active_env == "windows":
        for name in ("openocd.exe", "openocd"):
            hit = shutil.which(name)
            if hit:
                return hit
    elif active_env == "wsl2":
        # In WSL2, Windows openocd.exe has direct USB access to ST-Link/J-Link!
        hit_exe = shutil.which("openocd.exe")
        if hit_exe:
            return hit_exe
    else:
        hit = shutil.which("openocd")
        if hit:
            return hit

    # 3. Common Windows & WSL2 toolchain install roots
    win_patterns: list[str] = []
    if active_env == "windows":
        home = str(Path.home())
        win_patterns = [
            r"D:\Embedded-ToolVSC\openocd\*\bin\openocd.exe",
            r"D:\openocd\*\bin\openocd.exe",
            r"C:\Program Files\xPack\OpenOCD\*\bin\openocd.exe",
            r"C:\xpack-openocd*\bin\openocd.exe",
            r"C:\OpenOCD\bin\openocd.exe",
            r"C:\msys64\mingw64\bin\openocd.exe",
            r"C:\msys64\ucrt64\bin\openocd.exe",
            r"C:\ST\STM32CubeIDE*\STM32CubeIDE\plugins\*openocd*\tools\bin\openocd.exe",
            rf"{home}\AppData\Roaming\xPacks\@xpack-dev-tools\openocd\*\bin\openocd.exe",
            rf"{home}\.xpack\*\bin\openocd.exe",
        ]
    elif active_env == "wsl2":
        win_patterns = [
            "/mnt/d/Embedded-ToolVSC/openocd/*/bin/openocd.exe",
            "/mnt/d/openocd/*/bin/openocd.exe",
            "/mnt/c/Program Files/xPack/OpenOCD/*/bin/openocd.exe",
            "/mnt/c/xpack-openocd*/bin/openocd.exe",
            "/mnt/c/OpenOCD/bin/openocd.exe",
            "/mnt/c/msys64/mingw64/bin/openocd.exe",
            "/mnt/c/msys64/ucrt64/bin/openocd.exe",
            "/mnt/c/ST/STM32CubeIDE*/STM32CubeIDE/plugins/*openocd*/tools/bin/openocd.exe",
            "/mnt/c/Users/*/AppData/Roaming/xPacks/@xpack-dev-tools/openocd/*/bin/openocd.exe",
            "/usr/bin/openocd",
            "/usr/local/bin/openocd",
        ]
    else:
        win_patterns = [
            "/usr/bin/openocd",
            "/usr/local/bin/openocd",
            "/opt/homebrew/bin/openocd",
            str(Path.home() / ".local/bin/openocd"),
        ]

    hits = _glob_candidates(win_patterns)
    if hits:
        return str(hits[0])

    # Fallback: Linux openocd on WSL2 if no Windows openocd.exe found (e.g. usbipd attached)
    if active_env == "wsl2":
        return shutil.which("openocd")
    return None


def discover_pyocd_binary() -> str | None:
    """Locate pyOCD if installed as an alternative probe backend."""
    return shutil.which("pyocd") or shutil.which("pyocd.exe")


def _parse_vid_pid_from_pnp_id(instance_id: str) -> tuple[str, str] | None:
    m = re.search(r"VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})", instance_id)
    if not m:
        return None
    return m.group(1).upper(), m.group(2).upper()


def _match_usb_probe(vid: str, pid: str, friendly_name: str = "") -> tuple[str, str, str] | None:
    v, p = vid.upper(), pid.upper()
    if (v, p) in KNOWN_USB_PROBES:
        return KNOWN_USB_PROBES[(v, p)]
    if v in KNOWN_USB_VID_FALLBACK:
        return KNOWN_USB_VID_FALLBACK[v]
    low = friendly_name.lower()
    if "st-link" in low or "stlink" in low:
        return ("stlink", friendly_name or "ST-Link", "interface/stlink.cfg")
    if "j-link" in low or "jlink" in low:
        return ("jlink", friendly_name or "SEGGER J-Link", "interface/jlink.cfg")
    if "cmsis-dap" in low or "daplink" in low:
        return ("cmsis_dap", friendly_name or "CMSIS-DAP", "interface/cmsis-dap.cfg")
    return None


def _scan_usb_probes_linux_sysfs(target_cfg: str) -> list[HwProbeCandidate]:
    """Scan connected USB debug probes via /sys/bus/usb/devices (zero external dependencies)."""
    usb_root = Path("/sys/bus/usb/devices")
    if not usb_root.is_dir():
        return []
    probes: list[HwProbeCandidate] = []
    seen: set[str] = set()
    for dev in sorted(usb_root.iterdir()):
        vid_file = dev / "idVendor"
        pid_file = dev / "idProduct"
        if not (vid_file.is_file() and pid_file.is_file()):
            continue
        try:
            vid = vid_file.read_text(encoding="utf-8", errors="ignore").strip().upper()
            pid = pid_file.read_text(encoding="utf-8", errors="ignore").strip().upper()
            product = (dev / "product").read_text(encoding="utf-8", errors="ignore").strip() if (dev / "product").is_file() else ""
            serial = (dev / "serial").read_text(encoding="utf-8", errors="ignore").strip() if (dev / "serial").is_file() else None
        except OSError:
            continue
        matched = _match_usb_probe(vid, pid, product)
        if not matched:
            continue
        probe_type, default_label, iface_cfg = matched
        key = f"{vid}:{pid}:{serial or dev.name}"
        if key in seen:
            continue
        seen.add(key)
        probes.append(
            HwProbeCandidate(
                id=f"usb-{probe_type}-{vid.lower()}{pid.lower()}-{len(probes) + 1}",
                label=product or default_label,
                probe_type=probe_type,  # type: ignore[arg-type]
                vid_pid=f"{vid}:{pid}",
                serial=serial,
                interface_cfg=iface_cfg,
                target_cfg=target_cfg,
                already_running=False,
                host="127.0.0.1",
                port=6666,
                mode="openocd_tcl",
                recommended=(len(probes) == 0),
                detail=f"USB {vid}:{pid} · Auto-launch OpenOCD ({iface_cfg})",
            )
        )
    return probes


def _scan_usb_probes_windows_pnp(target_cfg: str, env: EnvKind) -> list[HwProbeCandidate]:
    """Query Windows PnP present USB debug probes (works on native Windows AND WSL2)."""
    ps_exe = shutil.which("powershell.exe") or (
        "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
        if env == "wsl2"
        else None
    )
    if not ps_exe or not Path(ps_exe).exists():
        return []

    ps_script = (
        "$devs = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | "
        "Where-Object { $_.InstanceId -match 'USB\\\\VID_(0483|1366|0D28|C251|2E8A|0451)&PID_' } | "
        "Select-Object FriendlyName, InstanceId, Status; "
        "if ($devs) { $devs | ConvertTo-Json -Compress } else { '[]' }"
    )
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if env == "windows" else 0
    try:
        proc = subprocess.run(
            [ps_exe, "-NoProfile", "-NonInteractive", "-Command", ps_script],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=4.0,
            creationflags=creationflags,
        )
        raw = proc.stdout.strip()
        if not raw:
            return []
        parsed = json.loads(raw)
        items = parsed if isinstance(parsed, list) else [parsed]
    except Exception:
        return []

    probes: list[HwProbeCandidate] = []
    seen_vp: set[str] = set()
    connect_host = detect_wsl_host_ip() or "127.0.0.1" if env == "wsl2" else "127.0.0.1"
    for item in items:
        if not isinstance(item, dict):
            continue
        inst = str(item.get("InstanceId") or "")
        fname = str(item.get("FriendlyName") or "")
        vp = _parse_vid_pid_from_pnp_id(inst)
        if not vp:
            continue
        vid, pid = vp
        matched = _match_usb_probe(vid, pid, fname)
        if not matched:
            continue
        probe_type, default_label, iface_cfg = matched
        # Deduplicate composite USB interfaces (e.g. ST-Link VCP + Debug + MSD share VID:PID)
        vp_key = f"{vid}:{pid}"
        if vp_key in seen_vp:
            continue
        seen_vp.add(vp_key)
        serial_parts = inst.split("\\")
        serial = serial_parts[-1] if len(serial_parts) >= 3 else None
        label_clean = (
            default_label
            if (not fname or "composite" in fname.lower() or "virtual com" in fname.lower())
            else fname
        )
        probes.append(
            HwProbeCandidate(
                id=f"usb-{probe_type}-{vid.lower()}{pid.lower()}-{len(probes) + 1}",
                label=label_clean,
                probe_type=probe_type,  # type: ignore[arg-type]
                vid_pid=vp_key,
                serial=serial,
                interface_cfg=iface_cfg,
                target_cfg=target_cfg,
                already_running=False,
                host=connect_host,
                port=6666,
                mode="openocd_tcl",
                recommended=(len(probes) == 0),
                detail=f"USB {vp_key} · Auto-launch OpenOCD ({iface_cfg})",
            )
        )
    return probes


def _tcp_port_open(host: str, port: int, timeout: float = 0.25) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _verify_openocd_tcl_endpoint(host: str, port: int, timeout: float = 0.6) -> str | None:
    """Confirm a TCP endpoint speaks OpenOCD 0x1A-framed Tcl RPC and return summary text."""
    sock: socket.socket | None = None
    try:
        sock = socket.create_connection((host, port), timeout=timeout)
        sock.settimeout(timeout)
        # Note: OpenOCD `echo` writes to server stdout, NOT the Tcl socket return value.
        # `expr 40+2` evaluates inside Jim Tcl and returns "42\x1a" directly on the socket.
        sock.sendall(b"expr 40+2\x1a")
        buf = bytearray()
        while True:
            chunk = sock.recv(1024)
            if not chunk:
                return None
            if 0x1A in chunk:
                buf.extend(chunk[: chunk.index(0x1A)])
                break
            buf.extend(chunk)
            if len(buf) > 4096:
                break
        text = buf.decode("utf-8", errors="ignore").strip()
        if text == "42":
            return f"OpenOCD Live Tcl ({host}:{port})"
    except OSError:
        return None
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
    return None


def _scan_running_servers(env: EnvKind, target_cfg: str) -> list[HwProbeCandidate]:
    """Discover already-running OpenOCD Live Tcl or GDB servers on localhost / WSL2 Windows host."""
    hosts: list[str] = ["127.0.0.1"]
    if env == "wsl2":
        win_ip = detect_wsl_host_ip()
        if win_ip and win_ip not in hosts:
            hosts.append(win_ip)

    found: list[HwProbeCandidate] = []
    # 1. OpenOCD Live Tcl (non-halting — highest priority!)
    for host in hosts:
        for tcl_port in (6666, 6677, 6688):
            if _tcp_port_open(host, tcl_port, timeout=0.2):
                verified = _verify_openocd_tcl_endpoint(host, tcl_port, timeout=0.5)
                if verified:
                    found.append(
                        HwProbeCandidate(
                            id=f"running-openocd-{host}-{tcl_port}",
                            label=f"OpenOCD Live Running ({host}:{tcl_port})",
                            probe_type="openocd_running",
                            target_cfg=target_cfg,
                            already_running=True,
                            host=host,
                            port=tcl_port,
                            mode="openocd_tcl",
                            recommended=True,
                            detail="Ready now · Non-halting SWD Live Telemetry (10 Hz)",
                        )
                    )
    # 2. Running GDB RSP servers (fallback if no Tcl port exposed)
    gdb_ports = (
        (3333, "OpenOCD GDB (:3333)"),
        (3344, "OpenOCD GDB (:3344)"),
        (4242, "ST-Link st-util (:4242)"),
        (2331, "SEGGER J-Link GDB (:2331)"),
        (1234, "QEMU Cortex-M (:1234)"),
    )
    for host in hosts:
        for port, label in gdb_ports:
            if _tcp_port_open(host, port, timeout=0.15):
                found.append(
                    HwProbeCandidate(
                        id=f"running-gdb-{host}-{port}",
                        label=f"{label} @ {host}",
                        probe_type="gdb_running",
                        target_cfg=target_cfg,
                        already_running=True,
                        host=host,
                        port=port,
                        mode="gdb_rsp",
                        recommended=(len(found) == 0),
                        detail="Already running GDB RSP server",
                    )
                )
    return found


class ProbeManager:
    """Thread-safe manager for USB probe scanning and background OpenOCD lifecycle."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self._binary: str | None = None
        self._host: str | None = None
        self._tcl_port: int | None = None
        self._gdb_port: int | None = None
        self._interface_cfg: str | None = None
        self._target_cfg: str | None = None
        self._logs: deque[str] = deque(maxlen=40)

    def _is_proc_running_locked(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def managed_info(self) -> HwManagedDaemonInfo:
        with self._lock:
            return self._managed_info_locked()

    def _managed_info_locked(self) -> HwManagedDaemonInfo:
        running = self._is_proc_running_locked()
        return HwManagedDaemonInfo(
            running=running,
            pid=self._proc.pid if (running and self._proc is not None) else None,
            binary=self._binary if running else None,
            host=self._host if running else None,
            tcl_port=self._tcl_port if running else None,
            gdb_port=self._gdb_port if running else None,
            interface_cfg=self._interface_cfg if running else None,
            target_cfg=self._target_cfg if running else None,
            recent_logs=list(self._logs)[-15:],
        )

    def _reader_thread(self, proc: subprocess.Popen[str]) -> None:
        if proc.stdout is None:
            return
        try:
            for line in proc.stdout:
                clean = line.rstrip("\r\n")
                if clean:
                    with self._lock:
                        self._logs.append(clean)
        except Exception:
            pass

    def stop_managed(self) -> HwManagedDaemonInfo:
        """Cleanly terminate any OpenOCD process spawned by Cortex Workbench."""
        with self._lock:
            self._stop_managed_locked()
            return self._managed_info_locked()

    def _stop_managed_locked(self) -> None:
        proc = self._proc
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=2.5)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=1.5)
                except Exception:
                    pass
        self._proc = None
        self._host = None
        self._tcl_port = None
        self._gdb_port = None

    def scan(
        self,
        target_id: str | None = None,
        openocd_path: str | None = None,
    ) -> HwProbeScanResponse:
        """Scan running debug servers, OpenOCD binaries, and plugged-in USB debug probes."""
        env = detect_environment()
        target_cfg = resolve_openocd_target_cfg(target_id)
        found_openocd = discover_openocd_binary(preferred_path=openocd_path, env=env)
        found_pyocd = discover_pyocd_binary()

        running_probes = _scan_running_servers(env, target_cfg)
        usb_probes: list[HwProbeCandidate] = []
        if env in ("windows", "wsl2"):
            usb_probes = _scan_usb_probes_windows_pnp(target_cfg, env)
        if not usb_probes and env in ("linux", "wsl2"):
            usb_probes = _scan_usb_probes_linux_sysfs(target_cfg)

        # Recommend already-running OpenOCD Live first, else first USB probe
        all_probes: list[HwProbeCandidate] = []
        has_live_running = any(p.probe_type == "openocd_running" for p in running_probes)
        for p in running_probes:
            all_probes.append(p)
        for idx, p in enumerate(usb_probes):
            if has_live_running:
                p = p.model_copy(update={"recommended": False})
            elif idx == 0 and not running_probes:
                p = p.model_copy(update={"recommended": True})
            all_probes.append(p)

        notes: list[str] = []
        if env == "wsl2":
            win_ip = detect_wsl_host_ip()
            notes.append(f"WSL2 detected — Windows host bridge IP: {win_ip or '127.0.0.1'}")
        if not found_openocd:
            notes.append(
                "Không tìm thấy openocd tự động. Cài xPack OpenOCD hoặc nhập đường dẫn openocd(.exe) trong ô cài đặt."
            )
        if not all_probes:
            notes.append(
                "Chưa thấy mạch nạp USB nào (ST-Link / J-Link / CMSIS-DAP). Hãy cắm cáp USB ST-Link vào máy tính rồi bấm Scan lại."
            )

        return HwProbeScanResponse(
            environment=env,
            openocd_path=found_openocd,
            pyocd_path=found_pyocd,
            target_cfg=target_cfg,
            managed=self.managed_info(),
            probes=all_probes,
            notes=notes,
        )

    def _spawn_openocd_with_fallback(
        self,
        openocd_bin: str,
        interface_cfg: str,
        target_cfg: str,
        env: EnvKind,
    ) -> tuple[str, int, int]:
        """Launch OpenOCD in the background, automatically falling back across port triplets."""
        is_windows_exe = openocd_bin.lower().endswith(".exe")
        bind_addr = "0.0.0.0" if (env == "wsl2" and is_windows_exe) else "127.0.0.1"
        connect_host = (detect_wsl_host_ip() or "127.0.0.1") if (env == "wsl2" and is_windows_exe) else "127.0.0.1"
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if env == "windows" else 0

        last_err_lines: list[str] = []
        for tcl_port, gdb_port, telnet_port in OPENOCD_PORT_TRIPLETS:
            # Skip ports already in use on connect_host
            if _tcp_port_open(connect_host, tcl_port, timeout=0.15):
                continue

            cmd = [
                openocd_bin,
                "-c", f"bindto {bind_addr}",
                "-c", f"tcl_port {tcl_port}",
                "-c", f"gdb_port {gdb_port}",
                "-c", f"telnet_port {telnet_port}",
                "-f", interface_cfg,
                "-c", "transport select swd",
                "-f", target_cfg,
            ]
            with self._lock:
                self._stop_managed_locked()
                self._logs.clear()
                self._logs.append(f"$ {' '.join(cmd)}")
                try:
                    proc = subprocess.Popen(
                        cmd,
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT,
                        text=True,
                        errors="replace",
                        creationflags=creationflags,
                    )
                except OSError as exc:
                    raise HardwareBridgeError(f"Không thể chạy OpenOCD ({openocd_bin}): {exc}") from exc

                self._proc = proc
                self._binary = openocd_bin
                self._host = connect_host
                self._tcl_port = tcl_port
                self._gdb_port = gdb_port
                self._interface_cfg = interface_cfg
                self._target_cfg = target_cfg

            t = threading.Thread(target=self._reader_thread, args=(proc,), daemon=True)
            t.start()

            # Poll up to 4.5s for Tcl socket readiness OR early OpenOCD exit
            deadline = time.monotonic() + 4.5
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    # Wait briefly for reader thread to flush stderr lines
                    t.join(timeout=0.3)
                    break
                if _verify_openocd_tcl_endpoint(connect_host, tcl_port, timeout=0.35):
                    _save_probe_config({"openocd_path": openocd_bin})
                    return connect_host, tcl_port, gdb_port
                time.sleep(0.18)

            with self._lock:
                recent = list(self._logs)[-12:]
                last_err_lines = recent
                joined = "\n".join(recent).lower()
                self._stop_managed_locked()

            # If it failed ONLY because Windows/Hyper-V blocked the socket port, try next triplet!
            if "couldn't bind" in joined or "address already in use" in joined:
                continue

            # Hardware error (no ST-Link plugged in, target not powered, SWD init failed) -> fail fast!
            detail = " | ".join(recent[-4:]) if recent else "OpenOCD exited before ready."
            raise HardwareBridgeError(f"OpenOCD khởi động thất bại: {detail}")

        detail = " | ".join(last_err_lines[-4:]) if last_err_lines else "All candidate ports busy/blocked."
        raise HardwareBridgeError(f"Không thể mở cổng OpenOCD Live (6666/6677/6688/6699): {detail}")

    def auto_connect(self, req: HwAutoConnectRequest) -> HwAutoConnectResponse:
        """1-Click Auto-Detect & Connect: reuse live server or silently spawn OpenOCD & attach."""
        env = detect_environment()
        target_cfg = req.target_cfg or resolve_openocd_target_cfg(req.target_id)

        # 1. If we already own a healthy managed OpenOCD and caller doesn't request restart
        if not req.force_restart:
            with self._lock:
                managed_ready = (
                    self._is_proc_running_locked()
                    and self._host is not None
                    and self._tcl_port is not None
                )
                m_host, m_port = self._host, self._tcl_port
                m_iface = self._interface_cfg
            if managed_ready and m_host and m_port and _verify_openocd_tcl_endpoint(m_host, m_port, timeout=0.5):
                status = hw_manager.connect(
                    HwConnectRequest(mode="openocd_tcl", host=m_host, port=m_port, timeout_sec=2.5)
                )
                return HwAutoConnectResponse(
                    status=status,
                    action_taken="reused_managed_openocd",
                    probe_used=f"Managed OpenOCD ({m_iface or 'swd'}) @ {m_host}:{m_port}",
                    managed=self.managed_info(),
                    openocd_path=self._binary,
                    message=f"Đã kết nối lại OpenOCD ngầm tại {m_host}:{m_port} (Non-Halting Live).",
                )

        # 2. Scan running servers & USB probes
        scan_res = self.scan(target_id=req.target_id, openocd_path=req.openocd_path)

        # If user selected a specific probe_id, honor it
        selected: HwProbeCandidate | None = None
        if req.probe_id:
            selected = next((p for p in scan_res.probes if p.id == req.probe_id), None)

        # 3. Prefer already-running OpenOCD Live Tcl server (zero USB contention!)
        if req.prefer_existing and not req.force_restart:
            running_live = (
                selected
                if (selected and selected.already_running)
                else next((p for p in scan_res.probes if p.probe_type == "openocd_running"), None)
            )
            if running_live is not None:
                status = hw_manager.connect(
                    HwConnectRequest(
                        mode=running_live.mode,
                        host=running_live.host,
                        port=running_live.port,
                        timeout_sec=2.5,
                    )
                )
                return HwAutoConnectResponse(
                    status=status,
                    action_taken="reused_running_server",
                    probe_used=running_live.label,
                    managed=self.managed_info(),
                    openocd_path=scan_res.openocd_path,
                    message=f"Phát hiện OpenOCD đang chạy sẵn tại {running_live.host}:{running_live.port} — đã nối Live ngay!",
                )

        # 4. Otherwise launch OpenOCD silently in background
        openocd_bin = scan_res.openocd_path
        if not openocd_bin:
            raise HardwareBridgeError(
                "Không tìm thấy OpenOCD trên máy. Hãy cài xPack OpenOCD (hoặc nhập đường dẫn openocd.exe trong mục Cài đặt OpenOCD)."
            )

        usb_probe = (
            selected
            if (selected and not selected.already_running)
            else next((p for p in scan_res.probes if not p.already_running), None)
        )
        interface_cfg = req.interface_cfg or (usb_probe.interface_cfg if usb_probe else None) or "interface/stlink.cfg"

        host, tcl_port, _ = self._spawn_openocd_with_fallback(
            openocd_bin=openocd_bin,
            interface_cfg=interface_cfg,
            target_cfg=target_cfg,
            env=env,
        )

        # Connect hw_manager in non-halting OpenOCD Live Tcl mode
        status = hw_manager.connect(
            HwConnectRequest(mode="openocd_tcl", host=host, port=tcl_port, timeout_sec=3.0)
        )
        probe_label = usb_probe.label if usb_probe else f"Auto ({interface_cfg})"
        return HwAutoConnectResponse(
            status=status,
            action_taken="launched_openocd",
            probe_used=f"{probe_label} → {host}:{tcl_port}",
            managed=self.managed_info(),
            openocd_path=openocd_bin,
            message=f"Đã tự động phát hiện {probe_label}, bật OpenOCD ngầm tại {host}:{tcl_port} và nối Live STM32!",
        )


probe_manager = ProbeManager()
atexit.register(probe_manager.stop_managed)
