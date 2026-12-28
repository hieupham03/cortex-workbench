"""Native Desktop & Portable Launcher for ARM Cortex-M Firmware Workbench.

Default mode (Windows .exe / Desktop):
  Starts the local FastAPI + Uvicorn backend in a background thread, waits until ready,
  and opens a native desktop app window via pywebview (Edge WebView2 on Windows — no
  browser address bar, no console window). Closing the window cleanly disconnects any
  active Hardware Bridge, stops any managed OpenOCD daemon, and exits.

Fallback / CLI modes:
  - `--browser`: open in the system web browser instead of a native desktop window.
  - `--no-browser`: run headless local server only (for CI smoke tests or terminal use).
"""

from __future__ import annotations

import argparse
import os
import socket
import sys
import threading
import time
import urllib.request
import webbrowser

import uvicorn

from app.core.hw_bridge import hw_manager
from app.core.probe_manager import probe_manager
from app.main import app

APP_WINDOW_TITLE = "Cortex Workbench — ARM Cortex-M Firmware Analyzer"


def find_available_port(host: str = "127.0.0.1", preferred: int = 8000, max_tries: int = 50) -> int:
    """Return `preferred` if bindable, otherwise scan upwards or fall back to an OS ephemeral port."""
    for port in range(preferred, preferred + max_tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind((host, port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


def _safe_print(msg: str) -> None:
    """Write status output only when stdout is attached (safe under PyInstaller console=False)."""
    if sys.stdout is not None:
        try:
            print(msg, flush=True)
        except OSError:
            pass


def _wait_for_server_ready(health_url: str, timeout_sec: float = 12.0) -> bool:
    """Poll the local server bypassing system HTTP proxies until it answers HTTP 200."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            with opener.open(health_url, timeout=0.6) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.15)
    return False


def _open_browser_when_ready(url: str, health_url: str, timeout_sec: float = 12.0) -> None:
    """Wait until local FastAPI responds 200 OK, then open the default web browser."""
    if _wait_for_server_ready(health_url, timeout_sec=timeout_sec):
        webbrowser.open(url)


def _has_desktop_display() -> bool:
    """Return True when a GUI session is available (Windows, macOS, or Linux X11/Wayland)."""
    if sys.platform in ("win32", "darwin"):
        return True
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def _can_use_native_window() -> bool:
    """Check whether pywebview is installed and a desktop display session is available."""
    if not _has_desktop_display():
        return False
    try:
        import webview  # noqa: F401
        return True
    except Exception:
        return False


def _build_uvicorn_server(host: str, port: int) -> uvicorn.Server:
    """Create a Uvicorn server configured safely for both console and windowed (.exe) modes."""
    # Under PyInstaller `console=False`, sys.stdout/sys.stderr are None and Uvicorn's
    # default TTY-checking formatter would crash unless log_config=None.
    log_config = None if (sys.stdout is None or sys.stderr is None) else uvicorn.config.LOGGING_CONFIG
    config = uvicorn.Config(
        app,
        host=host,
        port=port,
        log_level="warning",
        log_config=log_config,
    )
    server = uvicorn.Server(config)
    # Disable signal handler registration when Uvicorn runs on a background thread
    server.install_signal_handlers = lambda: None  # type: ignore[method-assign]
    return server


def _run_native_desktop_window(host: str, port: int, url: str) -> int:
    """Run FastAPI in a background thread and display the app inside a native pywebview window."""
    import webview

    server = _build_uvicorn_server(host, port)
    server_thread = threading.Thread(target=server.run, name="cortex-workbench-server", daemon=True)
    server_thread.start()

    if not _wait_for_server_ready(f"{url}/api/v1/targets", timeout_sec=15.0):
        server.should_exit = True
        server_thread.join(timeout=3.0)
        return 1

    webview.create_window(
        title=APP_WINDOW_TITLE,
        url=url,
        width=1420,
        height=880,
        min_size=(1024, 680),
        background_color="#090B10",
        text_select=True,
    )
    try:
        gui_backend = "edgechromium" if sys.platform == "win32" else None
        webview.start(gui=gui_backend, debug=False)
    finally:
        # Cleanly stop hardware bridge, managed OpenOCD daemon, and local HTTP server on window close
        hw_manager.disconnect()
        probe_manager.stop_managed()
        server.should_exit = True
        server_thread.join(timeout=3.0)
    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="CortexWorkbench",
        description="Launch ARM Cortex-M Firmware Workbench as a native desktop app or local web server.",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Preferred TCP port (default: 8000)")
    parser.add_argument(
        "--browser",
        action="store_true",
        help="Open in your default web browser instead of the native desktop window.",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Run headless local server only (no desktop window or browser tab).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    port = find_available_port(host=args.host, preferred=args.port)
    browse_host = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host
    url = f"http://{browse_host}:{port}"

    # Native Desktop App mode (default whenever pywebview + GUI display are available)
    if not args.no_browser and not args.browser and _can_use_native_window():
        try:
            return _run_native_desktop_window(args.host, port, url)
        except Exception as exc:
            _safe_print(f"[CortexWorkbench] Native window fallback to browser: {exc}")

    _safe_print("=" * 64)
    _safe_print("  ARM Cortex-M Firmware Workbench v3.2")
    _safe_print(f"  Running at: {url}")
    _safe_print("  Press Ctrl+C (or close this window) to stop the workbench.")
    _safe_print("=" * 64)

    if not args.no_browser:
        threading.Thread(
            target=_open_browser_when_ready,
            args=(url, f"{url}/api/v1/targets"),
            daemon=True,
        ).start()

    try:
        log_config = None if (sys.stdout is None or sys.stderr is None) else uvicorn.config.LOGGING_CONFIG
        uvicorn.run(app, host=args.host, port=port, log_level="warning", log_config=log_config)
    except KeyboardInterrupt:
        _safe_print("\nShutting down Cortex Workbench...")
    finally:
        hw_manager.disconnect()
        probe_manager.stop_managed()
    return 0


if __name__ == "__main__":
    sys.exit(main())
