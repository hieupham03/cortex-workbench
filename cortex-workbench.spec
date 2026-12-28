# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller specification for ARM Cortex-M Firmware Workbench (Native Desktop App bundle)."""

import importlib.util
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_all, collect_submodules

IS_WINDOWS = sys.platform == "win32"

extra_datas = [
    ("static", "static"),
    ("data", "data"),
]
extra_binaries = []
hidden_imports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.protocols.websockets.websockets_sansio_impl",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "multipart",
    "python_multipart",
    *collect_submodules("websockets"),
    *collect_submodules("elftools"),
    *collect_submodules("app"),
]

# Bundle pywebview + WebView2 / pythonnet native desktop window dependencies when installed
if importlib.util.find_spec("webview") is not None:
    for pkg in ("webview", "pythonnet", "clr_loader"):
        if importlib.util.find_spec(pkg) is not None:
            d, b, h = collect_all(pkg)
            extra_datas.extend(d)
            extra_binaries.extend(b)
            hidden_imports.extend(h)
    if IS_WINDOWS:
        hidden_imports.extend([
            "clr",
            "clr_loader",
            "pythonnet",
            "webview.platforms.edgechromium",
            "webview.platforms.winforms",
        ])

icon_file = "static/icon.ico" if (IS_WINDOWS and Path("static/icon.ico").is_file()) else None

a = Analysis(
    ["app/launcher.py"],
    pathex=["."],
    binaries=extra_binaries,
    datas=extra_datas,
    hiddenimports=hidden_imports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "matplotlib", "numpy", "pandas"],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="CortexWorkbench",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=(not IS_WINDOWS),
    icon=icon_file,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="CortexWorkbench",
)
