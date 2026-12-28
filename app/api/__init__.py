"""FastAPI router modules and shared upload validation helpers."""

from __future__ import annotations

from pathlib import Path

from fastapi import HTTPException, UploadFile

from app.config import MAX_UPLOAD_SIZE_BYTES


async def read_and_validate_upload(
    upload: UploadFile,
    *,
    allowed_extensions: frozenset[str],
    field_label: str = "file",
) -> tuple[bytes, str]:
    """Validate upload filename, extension, non-emptiness, and bounded byte size."""
    filename = Path(upload.filename or "").name
    if not filename:
        raise HTTPException(
            status_code=400,
            detail=f"Missing filename for {field_label}.",
        )

    ext = Path(filename).suffix.lower()
    if ext not in allowed_extensions:
        allowed = ", ".join(sorted(allowed_extensions))
        raise HTTPException(
            status_code=400,
            detail=f"Invalid file extension '{ext or '(none)'}' for {filename}. Allowed extensions: {allowed}.",
        )

    # Read at most MAX_UPLOAD_SIZE_BYTES + 1 to prevent unbounded RAM allocation on oversized files.
    content = await upload.read(MAX_UPLOAD_SIZE_BYTES + 1)
    if not content:
        raise HTTPException(status_code=400, detail=f"Uploaded file '{filename}' is empty.")

    if len(content) > MAX_UPLOAD_SIZE_BYTES:
        max_mb = MAX_UPLOAD_SIZE_BYTES // (1024 * 1024)
        raise HTTPException(
            status_code=400,
            detail=f"File '{filename}' exceeds the {max_mb} MB upload limit.",
        )

    return content, filename
