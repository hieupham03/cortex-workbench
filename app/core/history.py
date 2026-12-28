"""Lightweight SQLite build history store for tracking Flash/SRAM trends over time."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.config import CACHE_DIR, ensure_cache_dir
from app.schemas.elf import ElfAnalyzeResponse

DEFAULT_HISTORY_DB: Path = CACHE_DIR / "history.db"


def _connect(db_path: Path = DEFAULT_HISTORY_DB) -> sqlite3.Connection:
    ensure_cache_dir(db_path.parent)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS elf_builds (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT NOT NULL,
            elf_id TEXT NOT NULL,
            filename TEXT NOT NULL,
            target_id TEXT NOT NULL,
            flash_used_bytes INTEGER NOT NULL,
            flash_limit_bytes INTEGER NOT NULL,
            flash_percent REAL NOT NULL,
            sram_used_bytes INTEGER NOT NULL,
            sram_limit_bytes INTEGER NOT NULL,
            sram_percent REAL NOT NULL,
            text_bytes INTEGER NOT NULL,
            rodata_bytes INTEGER NOT NULL,
            data_bytes INTEGER NOT NULL,
            bss_bytes INTEGER NOT NULL
        )
        """
    )
    return conn


def record_elf_build(
    analysis: ElfAnalyzeResponse,
    target_id: str,
    db_path: Path = DEFAULT_HISTORY_DB,
) -> int:
    """Insert a build analysis snapshot into SQLite history and return its row ID."""
    ms = analysis.memory_summary
    bd = ms.breakdown
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")

    with _connect(db_path) as conn:
        cur = conn.execute(
            """
            INSERT INTO elf_builds (
                created_at, elf_id, filename, target_id,
                flash_used_bytes, flash_limit_bytes, flash_percent,
                sram_used_bytes, sram_limit_bytes, sram_percent,
                text_bytes, rodata_bytes, data_bytes, bss_bytes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                now_iso,
                analysis.elf_id,
                analysis.filename,
                target_id,
                ms.flash_used_bytes,
                ms.flash_limit_bytes,
                ms.flash_percent,
                ms.sram_used_bytes,
                ms.sram_limit_bytes,
                ms.sram_percent,
                bd.text,
                bd.rodata,
                bd.data,
                bd.bss,
            ),
        )
        # Keep history table tidy (cap at 200 most recent snapshots)
        conn.execute(
            """
            DELETE FROM elf_builds
            WHERE id NOT IN (SELECT id FROM elf_builds ORDER BY id DESC LIMIT 200)
            """
        )
        return int(cur.lastrowid or 0)


def list_elf_builds(limit: int = 50, db_path: Path = DEFAULT_HISTORY_DB) -> list[dict[str, Any]]:
    """Return recent build snapshots ordered chronologically (oldest -> newest) for trend charts."""
    with _connect(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM elf_builds ORDER BY id DESC LIMIT ?",
            (max(1, min(limit, 200)),),
        ).fetchall()
    return [dict(r) for r in reversed(rows)]


def delete_elf_build(entry_id: int, db_path: Path = DEFAULT_HISTORY_DB) -> bool:
    """Delete a single history record by ID."""
    with _connect(db_path) as conn:
        cur = conn.execute("DELETE FROM elf_builds WHERE id = ?", (entry_id,))
        return cur.rowcount > 0


def clear_elf_history(db_path: Path = DEFAULT_HISTORY_DB) -> int:
    """Clear all recorded build history entries and return count deleted."""
    with _connect(db_path) as conn:
        cur = conn.execute("DELETE FROM elf_builds")
        return int(cur.rowcount or 0)
