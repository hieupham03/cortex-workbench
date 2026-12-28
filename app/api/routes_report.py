"""Report export endpoints (GitHub PR Markdown, Standalone HTML, JSON)."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from app.api.routes_svd import get_parsed_svd
from app.config import get_cached_file, get_target_by_id
from app.core.elf_parser import ElfValidationError, parse_elf_bytes
from app.core.reporter import build_html_report, build_markdown_report
from app.core.vector_auditor import VectorAuditError, audit_vector_table
from app.schemas.elf import TargetPreset
from app.schemas.vector import VectorAuditResponse

router = APIRouter(prefix="/report", tags=["report"])


class ReportExportRequest(BaseModel):
    elf_id: str
    svd_id: str | None = None
    target_id: str | None = None
    format: Literal["markdown", "html", "json"] = "markdown"


@router.post("/export")
def export_firmware_report(payload: ReportExportRequest):
    """Export a complete firmware audit report in Markdown, HTML, or JSON format."""
    try:
        elf_path, elf_filename = get_cached_file(payload.elf_id, kind="elf")
        raw_target = get_target_by_id(payload.target_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    elf_bytes = elf_path.read_bytes()
    target = TargetPreset(**raw_target)

    try:
        elf_res = parse_elf_bytes(
            elf_bytes, filename=elf_filename, elf_id=payload.elf_id, target=target
        ).response
    except ElfValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    vec_res: VectorAuditResponse | None = None
    if payload.svd_id:
        svd_dev = get_parsed_svd(payload.svd_id)
        try:
            vec_res = audit_vector_table(
                elf_bytes, svd_dev, elf_id=payload.elf_id, svd_id=payload.svd_id
            )
        except (VectorAuditError, ElfValidationError):
            vec_res = None

    if payload.format == "json":
        return {
            "elf": elf_res.model_dump(),
            "vector_audit": vec_res.model_dump() if vec_res else None,
        }

    if payload.format == "html":
        html_doc = build_html_report(elf_res, vec_res)
        return PlainTextResponse(content=html_doc, media_type="text/html; charset=utf-8")

    md_doc = build_markdown_report(elf_res, vec_res)
    return PlainTextResponse(content=md_doc, media_type="text/markdown; charset=utf-8")
