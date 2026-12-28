# Workspace Rules — ARM Cortex-M Firmware Workbench (`cortex-workbench`)

## 1. Project Context
This project is a local-first web workbench for ARM Cortex-M (32-bit Little-Endian) firmware developers, combining:
1. **ELF Memory Map & Binary Diff** (Flash/SRAM Treemap + byte-level symbol diff)
2. **CMSIS `.svd` Register & Bitfield Visual Builder** (interactive 32-bit view + bare-metal C codegen)
3. **Interrupt Vector Table Auditor** (cross-referencing `.isr_vector` + `.symtab` in `.elf` with IRQ definitions in `.svd`)

Always treat @SPEC.md as the single source of truth for directory structure, FastAPI routes, and JSON schemas.

## 2. Hard Embedded & Technical Invariants (NEVER VIOLATE)
- **ELF Flash vs SRAM (LMA vs VMA):**
  - Only include sections with `SHF_ALLOC` flag. Ignore `.debug_*`, `.comment`, `.symtab`, `.strtab`.
  - `.data` occupies **both** SRAM (VMA = `sh_addr`) and Flash (LMA = Program Header `p_paddr`). Never omit `.data` from Flash total.
  - `.bss` (`SHT_NOBITS`) occupies **only** SRAM.
- **CMSIS-SVD Inheritance:**
  - Must resolve `derivedFrom` attributes on `<peripheral>` (e.g., `GPIOB` derived from `GPIOA`) by deep-copying registers before overriding `baseAddress` and `<interrupt>`.
- **Cortex-M Vector Table (`.isr_vector`):**
  - Entry `0` is Initial Stack Pointer (`MSP`), NOT a function pointer.
  - Entries `1..15` are ARM Core Exceptions (`Reset_Handler`, `NMI_Handler`, `HardFault_Handler`, ..., `SysTick_Handler`).
  - Entry `16 + N` maps to `IRQ N` from SVD.
  - For any non-zero handler address (entry >= 1): bit 0 (Thumb bit) MUST be `1`. Real symbol address = `raw_addr & ~1`. If bit 0 is `0`, flag `thumb_bit_valid = false` with a warning.

## 3. Architecture & Coding Discipline
- Keep frontend build-free: static HTML + Tailwind CSS (CDN) + ECharts (CDN) + modular Vanilla JS served by FastAPI `StaticFiles`. Do NOT introduce React, Vite, Webpack, or Node.js.
- Keep backend clean and modular under `app/core/`, `app/schemas/`, and `app/api/`.
- Never fabricate test results or hardware benchmarks. If no real `.elf` is provided during testing, write a minimal synthetic ELF/SVD fixture in `tests/` and clearly label it as synthetic.
- Before marking any phase complete, run `pytest` and verify the FastAPI server starts cleanly with `uvicorn app.main:app`.

## 4. Workflow Discipline
- Always present a concise implementation plan before writing multi-file changes.
- Implement strictly **one phase at a time** (Phase 1 -> Phase 2 -> Phase 3). Do not over-engineer features from later phases prematurely.
