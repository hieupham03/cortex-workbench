"""SQLite build history endpoints for Flash/SRAM trend tracking."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query

from app.core.history import clear_elf_history, delete_elf_build, list_elf_builds

router = APIRouter(prefix="/history", tags=["history"])


@router.get("")
def get_build_history(limit: int = Query(default=30, ge=1, le=200)) -> dict[str, Any]:
    """Return chronological ELF build history snapshots for trend charts."""
    entries = list_elf_builds(limit=limit)
    return {"entries": entries, "count": len(entries)}


@router.delete("/{entry_id}")
def remove_history_entry(entry_id: int) -> dict[str, Any]:
    """Delete a single history entry by ID."""
    deleted = delete_elf_build(entry_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"History entry {entry_id} not found.")
    return {"deleted": True, "id": entry_id}


@router.delete("")
def clear_history() -> dict[str, Any]:
    """Clear all recorded build history snapshots."""
    removed = clear_elf_history()
    return {"cleared": True, "removed_count": removed}
