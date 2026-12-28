"""Tests for PyInstaller frozen path resolution and desktop launcher utilities."""

from __future__ import annotations

import socket
from pathlib import Path

from app.config import resolve_runtime_paths
from app.launcher import build_arg_parser, find_available_port


def test_resolve_runtime_paths_source_vs_frozen(tmp_path: Path) -> None:
    """Source mode uses repo dirs; frozen mode separates read-only _MEIPASS from writable ~/.cortex-workbench."""
    src_data, src_static, src_cache, src_targets = resolve_runtime_paths(frozen=False)
    assert src_data.name == "data"
    assert src_static.name == "static"
    assert src_cache.name == ".tmp_cache"
    assert src_targets == src_data / "targets.json"

    fake_bundle = tmp_path / "meipass"
    fake_home = tmp_path / "home"
    frz_data, frz_static, frz_cache, frz_targets = resolve_runtime_paths(
        frozen=True,
        meipass=fake_bundle,
        home_dir=fake_home,
    )
    assert frz_data == fake_bundle / "data"
    assert frz_static == fake_bundle / "static"
    assert frz_cache == fake_home / ".cortex-workbench" / "cache"
    assert frz_targets == fake_home / ".cortex-workbench" / "targets.json"


def test_find_available_port_skips_occupied_port() -> None:
    """Launcher automatically selects the next free port when preferred port is already bound."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as blocker:
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        occupied = blocker.getsockname()[1]

        chosen = find_available_port(host="127.0.0.1", preferred=occupied, max_tries=10)
        assert chosen != occupied
        assert chosen > 0


def test_launcher_arg_parser_defaults() -> None:
    """CLI parser exposes --host, --port, --browser, and --no-browser flags cleanly."""
    args = build_arg_parser().parse_args(["--port", "8088", "--no-browser"])
    assert args.host == "127.0.0.1"
    assert args.port == 8088
    assert args.no_browser is True
    assert args.browser is False

    args_b = build_arg_parser().parse_args(["--browser"])
    assert args_b.browser is True
    assert args_b.no_browser is False


def test_uvicorn_server_builder_safe_when_stdout_is_none(monkeypatch) -> None:
    """Windowed PyInstaller (.exe console=False) sets stdout/stderr=None; launcher must handle it."""
    import sys
    from app.launcher import _build_uvicorn_server, _safe_print

    monkeypatch.setattr(sys, "stdout", None)
    monkeypatch.setattr(sys, "stderr", None)
    _safe_print("should not crash when stdout is None")
    srv = _build_uvicorn_server("127.0.0.1", 8199)
    assert srv.config.log_config is None


def test_desktop_ico_icon_valid_header() -> None:
    """Custom Windows desktop .ico icon exists and starts with a valid ICO header."""
    ico = Path(__file__).resolve().parent.parent / "static" / "icon.ico"
    assert ico.is_file()
    raw = ico.read_bytes()
    assert raw[:4] == b"\x00\x00\x01\x00"  # Reserved=0, Type=1 (ICO)
    assert len(raw) > 1000
