"""Desktop launcher for ARM Cortex-M Firmware Workbench (PyInstaller .exe / local binary).

Automatically finds a free local port, starts the embedded FastAPI + Uvicorn server,
waits until it is ready, and opens the default web browser.
"""

from __future__ import annotations

import argparse
import socket
import sys
import threading
import time
import urllib.request
import webbrowser

import uvicorn

from app.main import app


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


def _open_browser_when_ready(url: str, health_url: str, timeout_sec: float = 12.0) -> None:
    """Poll the local server bypassing system HTTP proxies, then open the user's browser."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            with opener.open(health_url, timeout=0.6) as resp:
                if resp.status == 200:
                    webbrowser.open(url)
                    return
        except Exception:
            time.sleep(0.2)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="CortexWorkbench",
        description="Launch ARM Cortex-M Firmware Workbench local server and open browser.",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Preferred TCP port (default: 8000)")
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Start server without automatically opening the web browser.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    port = find_available_port(host=args.host, preferred=args.port)
    browse_host = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host
    url = f"http://{browse_host}:{port}"

    print("=" * 64)
    print("  ARM Cortex-M Firmware Workbench v3.0")
    print(f"  Running at: {url}")
    print("  Press Ctrl+C (or close this window) to stop the workbench.")
    print("=" * 64, flush=True)

    if not args.no_browser:
        threading.Thread(
            target=_open_browser_when_ready,
            args=(url, f"{url}/api/v1/targets"),
            daemon=True,
        ).start()

    try:
        uvicorn.run(app, host=args.host, port=port, log_level="warning")
    except KeyboardInterrupt:
        print("\nShutting down Cortex Workbench...")
    return 0


if __name__ == "__main__":
    sys.exit(main())
