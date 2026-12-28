"""CLI & CI/CD Quality Gate for ARM Cortex-M Firmware Workbench (`cortex-wb`).

Examples:
    cortex-wb serve --port 8000
    cortex-wb check firmware.elf --target stm32f411re --svd device.svd \\
        --max-flash-pct 85 --max-sram-pct 80 --fail-on-anomaly --markdown report.md
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from app.config import get_target_by_id
from app.core.elf_parser import ElfValidationError, parse_elf_bytes
from app.core.reporter import build_html_report, build_markdown_report
from app.core.svd_parser import SvdValidationError, parse_svd_bytes
from app.core.vector_auditor import VectorAuditError, audit_vector_table
from app.schemas.elf import TargetPreset
from app.schemas.vector import VectorAuditResponse


def _cmd_check(args: argparse.Namespace) -> int:
    elf_path = Path(args.elf)
    if not elf_path.is_file():
        print(f"[ERROR] ELF file not found: {elf_path}", file=sys.stderr)
        return 2

    try:
        target = TargetPreset(**get_target_by_id(args.target))
    except ValueError as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 2

    elf_bytes = elf_path.read_bytes()
    try:
        elf_res = parse_elf_bytes(elf_bytes, filename=elf_path.name, elf_id="cli-run", target=target).response
    except ElfValidationError as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 2

    vec_res: VectorAuditResponse | None = None
    if args.svd:
        svd_path = Path(args.svd)
        if not svd_path.is_file():
            print(f"[ERROR] SVD file not found: {svd_path}", file=sys.stderr)
            return 2
        try:
            svd_dev = parse_svd_bytes(svd_path.read_bytes())
            vec_res = audit_vector_table(elf_bytes, svd_dev, elf_id="cli-run", svd_id="cli-svd")
        except (SvdValidationError, VectorAuditError) as exc:
            print(f"[ERROR] {exc}", file=sys.stderr)
            return 2

    ms = elf_res.memory_summary
    failures: list[str] = []

    if args.max_flash_pct is not None and ms.flash_percent > args.max_flash_pct:
        failures.append(
            f"FLASH usage {ms.flash_percent:.2f}% exceeds limit {args.max_flash_pct:.2f}% "
            f"({ms.flash_used_bytes:,} / {ms.flash_limit_bytes:,} B)"
        )
    if args.max_sram_pct is not None and ms.sram_percent > args.max_sram_pct:
        failures.append(
            f"SRAM usage {ms.sram_percent:.2f}% exceeds limit {args.max_sram_pct:.2f}% "
            f"({ms.sram_used_bytes:,} / {ms.sram_limit_bytes:,} B)"
        )
    if args.fail_on_anomaly and vec_res is not None and vec_res.stats.anomalies > 0:
        failures.append(
            f"Vector Table Auditor detected {vec_res.stats.anomalies} anomaly/anomalies "
            "(e.g. Thumb bit 0 = 0 or unresolved vector)"
        )

    if args.markdown:
        md = build_markdown_report(elf_res, vec_res)
        if args.markdown == "-":
            print(md)
        else:
            Path(args.markdown).write_text(md, encoding="utf-8")

    if args.html:
        html_doc = build_html_report(elf_res, vec_res)
        Path(args.html).write_text(html_doc, encoding="utf-8")

    # Crisp terminal summary
    print(f"=== Cortex Workbench CI Check: {elf_res.filename} ({target.id}) ===")
    print(
        f"  FLASH : {ms.flash_used_bytes:>8,} / {ms.flash_limit_bytes:>8,} B ({ms.flash_percent:5.2f}%)"
        f"  [.text={ms.breakdown.text:,} .rodata={ms.breakdown.rodata:,} .data={ms.breakdown.data:,}]"
    )
    print(
        f"  SRAM  : {ms.sram_used_bytes:>8,} / {ms.sram_limit_bytes:>8,} B ({ms.sram_percent:5.2f}%)"
        f"  [.data={ms.breakdown.data:,} .bss={ms.breakdown.bss:,}]"
    )
    if vec_res is not None:
        st = vec_res.stats
        print(
            f"  VECTOR: base={vec_res.vector_table_base} msp={vec_res.initial_sp} "
            f"custom={st.custom_handlers} default={st.default_handlers} anomalies={st.anomalies}"
        )

    if failures:
        print("\n[FAIL] Quality Gate Violations:", file=sys.stderr)
        for msg in failures:
            print(f"  - {msg}", file=sys.stderr)
        return 1

    print("[PASS] All firmware quality gates passed.")
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    uvicorn.run("app.main:app", host=args.host, port=args.port, reload=args.reload)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="cortex-wb",
        description="ARM Cortex-M Firmware Workbench CLI & CI/CD Quality Gate.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_check = sub.add_parser("check", help="Run ELF memory and optional SVD vector audit gates")
    p_check.add_argument("elf", help="Path to ARM Cortex-M .elf binary")
    p_check.add_argument("--target", default="stm32f411re", help="Target preset ID from data/targets.json")
    p_check.add_argument("--svd", default=None, help="Optional CMSIS .svd file to run Vector Table Audit")
    p_check.add_argument("--max-flash-pct", type=float, default=None, help="Fail if Flash %% exceeds threshold")
    p_check.add_argument("--max-sram-pct", type=float, default=None, help="Fail if SRAM %% exceeds threshold")
    p_check.add_argument("--fail-on-anomaly", action="store_true", help="Fail if Vector Auditor finds anomalies")
    p_check.add_argument("--markdown", default=None, help="Write Markdown PR report to path (or '-' for stdout)")
    p_check.add_argument("--html", default=None, help="Write standalone HTML report to path")
    p_check.set_defaults(func=_cmd_check)

    p_serve = sub.add_parser("serve", help="Start the local Cortex Workbench web server")
    p_serve.add_argument("--host", default="127.0.0.1")
    p_serve.add_argument("--port", type=int, default=8000)
    p_serve.add_argument("--reload", action="store_true")
    p_serve.set_defaults(func=_cmd_serve)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
