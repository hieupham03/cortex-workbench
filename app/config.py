"""Application configuration, target presets loader, and local UUID file cache."""

from __future__ import annotations

import json
import re
import sys
import uuid
from pathlib import Path
from typing import Any

BASE_DIR: Path = Path(__file__).resolve().parent.parent


def resolve_runtime_paths(
    frozen: bool | None = None,
    meipass: str | Path | None = None,
    home_dir: Path | None = None,
) -> tuple[Path, Path, Path, Path]:
    """Return (data_dir, static_dir, cache_dir, writable_targets_file).

    In PyInstaller frozen builds, read-only assets live under sys._MEIPASS while
    mutable caches, SQLite history, and custom MCU targets live under ~/.cortex-workbench.
    """
    is_frozen = bool(getattr(sys, "frozen", False)) if frozen is None else frozen
    if is_frozen:
        bundle_root = (
            Path(meipass)
            if meipass is not None
            else Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
        )
        user_root = (home_dir or Path.home()) / ".cortex-workbench"
        return (
            bundle_root / "data",
            bundle_root / "static",
            user_root / "cache",
            user_root / "targets.json",
        )
    return (
        BASE_DIR / "data",
        BASE_DIR / "static",
        BASE_DIR / ".tmp_cache",
        BASE_DIR / "data" / "targets.json",
    )


DATA_DIR, STATIC_DIR, CACHE_DIR, WRITABLE_TARGETS_FILE = resolve_runtime_paths()
TARGETS_FILE: Path = DATA_DIR / "targets.json"

MAX_UPLOAD_SIZE_BYTES: int = 50 * 1024 * 1024  # 50 MB
MAX_DISK_CACHE_FILES: int = 50
ALLOWED_ELF_EXTENSIONS: frozenset[str] = frozenset({".elf", ".axf", ".out"})
ALLOWED_SVD_EXTENSIONS: frozenset[str] = frozenset({".svd", ".xml"})

_SAFE_ID_RE = re.compile(r"^[a-fA-F0-9]{8,32}$")


def ensure_cache_dir(cache_dir: Path = CACHE_DIR) -> Path:
    """Ensure the temporary upload cache directory exists."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    return cache_dir


def _prune_old_cache_files(cache_dir: Path, kind: str, max_items: int = MAX_DISK_CACHE_FILES) -> None:
    """Keep disk cache bounded by evicting oldest artifacts of the same kind."""
    artifacts = sorted(
        (p for p in cache_dir.glob(f"*.{kind}") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for stale in artifacts[max_items:]:
        stale.unlink(missing_ok=True)
        meta = cache_dir / f"{stale.name}.meta.json"
        meta.unlink(missing_ok=True)


def save_cached_file(
    content: bytes,
    filename: str,
    kind: str,
    cache_dir: Path = CACHE_DIR,
) -> str:
    """Persist an uploaded artifact by short UUID and return its ID."""
    target_dir = ensure_cache_dir(cache_dir)
    file_id = uuid.uuid4().hex[:8]
    data_path = target_dir / f"{file_id}.{kind}"
    meta_path = target_dir / f"{file_id}.{kind}.meta.json"

    data_path.write_bytes(content)
    meta_path.write_text(
        json.dumps({"id": file_id, "filename": filename, "kind": kind}, indent=2),
        encoding="utf-8",
    )
    _prune_old_cache_files(target_dir, kind)
    return file_id


def get_cached_file(
    file_id: str,
    kind: str,
    cache_dir: Path = CACHE_DIR,
) -> tuple[Path, str]:
    """Retrieve a cached artifact path and original filename by UUID."""
    if not _SAFE_ID_RE.match(file_id):
        raise ValueError(f"Invalid {kind}_id format: {file_id!r}")

    data_path = cache_dir / f"{file_id}.{kind}"
    meta_path = cache_dir / f"{file_id}.{kind}.meta.json"
    if not data_path.is_file():
        raise FileNotFoundError(f"Cached {kind} artifact not found for id={file_id!r}")

    original_filename = data_path.name
    if meta_path.is_file():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            original_filename = str(meta.get("filename") or original_filename)
        except (json.JSONDecodeError, OSError):
            pass

    return data_path, original_filename


def load_targets(targets_file: Path | None = None) -> list[dict[str, Any]]:
    """Load MCU memory target presets (prefers user writable targets.json if present)."""
    if targets_file is not None:
        source = targets_file
    elif WRITABLE_TARGETS_FILE.is_file():
        source = WRITABLE_TARGETS_FILE
    else:
        source = TARGETS_FILE
    raw = json.loads(source.read_text(encoding="utf-8"))
    targets = raw.get("targets", [])
    if not isinstance(targets, list):
        raise ValueError("Invalid targets.json format: 'targets' must be a list")
    return targets


def save_targets(targets: list[dict[str, Any]], targets_file: Path | None = None) -> Path:
    """Persist MCU target presets to the writable targets.json path."""
    dest = targets_file or WRITABLE_TARGETS_FILE
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps({"targets": targets}, indent=2) + "\n", encoding="utf-8")
    return dest


def get_target_by_id(
    target_id: str | None,
    targets_file: Path | None = None,
) -> dict[str, Any]:
    """Return matching target preset, or the default (first) target if target_id is None."""
    targets = load_targets(targets_file)
    if not targets:
        raise ValueError("No target presets found in targets.json")

    if target_id is None or target_id.strip() == "":
        return targets[0]

    for target in targets:
        if target.get("id") == target_id:
            return target

    available = ", ".join(str(t.get("id")) for t in targets)
    raise ValueError(f"Unknown target_id {target_id!r}. Available targets: {available}")
