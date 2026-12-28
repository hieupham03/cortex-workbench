# ARM Cortex-M Firmware Workbench (`cortex-workbench` v3.1)

A complete, local-first engineering workbench, interactive schematic simulator, real-time non-halting STM32 hardware telemetry bridge, and CI quality gate for **ARM Cortex-M (32-bit Little-Endian)** firmware teams:

1. **Tab 1 — ELF Memory Map, Diff, Build History, Stack Usage & Linker Mapper:**
   - Exact Flash/SRAM accounting (`SHF_ALLOC`, `.data` dual LMA+VMA, `.bss` SRAM-only, STM32 CCM RAM `0x10000000` support).
   - Interactive **CAD SVG Memory Architecture Schematic** with fullscreen lightbox (`⛶ Phóng to`), crisp vector zoom/pan, rich hover popovers, 60fps `Reset_Handler` Boot-Copy replay, and draggable Stack Overflow simulator.
   - 100%-attributed ECharts Treemap, byte-level Binary Diff (`v1` vs `v2`), and **SQLite Build History Trend Chart**.
   - **Static Stack Usage (`-fstack-usage` `.su`) & Thumb Disassembly Inspector**: visualize stack frames against a configurable budget, flag `dynamic` VLA frames, and inspect real ARMv7-M Thumb-16/32 assembly (`arm-none-eabi-objdump` or built-in decoder) for any symbol.
   - **Interactive GNU ld Linker Script (`.ld`) Visual Mapper**: drag-to-move/resize Bootloader/App/NVM/SRAM partitions, catch exact-byte `REGION_OVERLAP`, misaligned `_estack`, and Heap+Stack overflows, and click **`✨ Auto-Fix Overlaps`**.
2. **Tab 2 — CMSIS-SVD Register, Multi-Register Init Builder & Live MCU Read/Write:**
   - Full `<peripheral derivedFrom="...">`, `<cluster>`, and `<dim>`/`<dimIncrement>` array expansion.
   - Interactive **MMIO Register Bus & 32-Channel Drag-to-Paint Logic Analyzer** with fullscreen zoom/pan, hover bitfield popups, 32-bit nibble grid, and enum dropdowns.
   - **Multi-Register C Init Sequence Builder**: drag-to-reorder pinned registers (`RCC->AHB1ENR`, `GPIOA->MODER`, `USART2->CR1`) and download compilable `.c` & `.h` init files.
   - **Live MCU Register Bridge (`⬇ Read MCU` / `⬆ Write MCU`) + 10 Hz Non-Halting Live Sync**: watch physical `GPIOA->ODR` / `GPIOC->ODR` LEDs toggle 1:1 in real time while your board runs unhalted.
3. **Tab 3 — Interrupt Vector Table Auditor (ELF + SVD Bridge):**
   - Cross-checks `.isr_vector` (or `.vectors`) + `.symtab` against SVD IRQs, validating Entry 0 (`MSP`), Thumb bit (`bit 0 == 1`), and weak `Default_Handler` aliases.
   - Interactive **4-Stage NVIC Interrupt Pipeline Schematic**: drag any IRQ row onto Stage 1, toggle Thumb bit (`T=1 ↔ T=0`) on Stage 3 to trigger live `INVSTATE` UsageFaults, and step `1 → 4`.
4. **Tab 4 — ARM Cortex-M HardFault / CFSR Crash Decoder + 1-Click MCU Crash Pull:**
   - Decodes `CFSR` (`MMFSR`, `BFSR`, `UFSR`), `HFSR`, `MMFAR`, `BFAR`, and `EXC_RETURN` (`LR`), resolving crashing `PC` addresses directly to `Function + 0xOffset` from your cached `.elf`.
   - Interactive **Hardware Exception Stack Frame Schematic**: toggle live SCB fault bits, drag `$MSP` to simulate stack corruption, click the crashing `PC` to open Thumb disassembly, or click **`⚡ Pull Crash Dump from MCU`**.
5. **Realtime Hardware Telemetry (OpenOCD Live Tcl + WebSocket 1–20 Hz) & GDB RSP Bridge:**
   - **Non-Halting Live Telemetry (`OpenOCD Tcl :6666` + `WS /api/v1/hw/live-ws`)**: streams `DWT->PCSR`, `SCB->ICSR`, `SCB->DHCSR`, `NVIC->ISPR0/IABR0`, `CFSR/HFSR/BFAR`, and watched MMIO registers via SWD AHB-AP without halting the CPU (tested live on physical **STM32F411RE** with included bare-metal [`firmware_demo/`](firmware_demo/main.c)).
   - Pure-Python GDB RSP TCP client compatible with **OpenOCD (`:3333`)**, **ST-Link `st-util` (`:4242`)**, **J-Link GDB (`:2331`)**, and **QEMU Cortex-M (`:1234`)**, plus a built-in **Mock STM32F411** target for hardware-free testing.
   - **`🎓 Learning Mode`**: 7 interactive embedded concept explainers, Annotated C mode, Self-Check Bitwise Mask Quiz, and Equivalent `arm-none-eabi-*` / GDB CLI bars.
   - **⚡ 1-Click Demo Mode** (`v1`, `v2`, and real flashed `STM32F411RE` firmware), **Custom MCU Target Editor**, **`Ctrl+K` Command Palette**, **One-Click Report Export** (GitHub PR Markdown / Offline HTML / JSON), and **`cortex-wb` CLI** for CI/CD quality gates.

---

## Quick Start

### Option A — Native Windows Desktop App (`.exe`) & Linux Binary (No Python Needed)
Download `CortexWorkbench-windows-x64.zip` (or `CortexWorkbench-linux-x64.tar.gz`) from **GitHub Releases**, unzip, and double-click **`CortexWorkbench.exe`**.
- **Windows:** Opens directly as a **Native Desktop App window** (powered by Edge WebView2 — no `localhost` address bar, no console window, custom taskbar icon). Closing the window automatically disconnects the board and stops any managed OpenOCD daemon.
- Optional CLI flags: `--browser` (open in Chrome/Edge tab instead) or `--no-browser --port 8080` (headless server mode).

To build locally with PyInstaller:
```bash
pip install pyinstaller pywebview
pyinstaller --clean --noconfirm cortex-workbench.spec
# Output: dist/CortexWorkbench/CortexWorkbench(.exe)
```

### Option B — 1-Command Local Launch (Linux/macOS Source)
```bash
chmod +x start.sh
./start.sh
```
Open **http://127.0.0.1:8000** and click **⚡ Load Demo** in the top bar to populate all 4 tabs immediately.

### Option C — Manual Python Setup
```bash
uv venv .venv
uv pip install --python .venv/bin/python -r requirements.txt
.venv/bin/python -m app.launcher
```

### Option D — Docker
```bash
docker build -t cortex-workbench:3.0 .
docker run --rm -p 8000:8000 cortex-workbench:3.0
```

### Connecting Real Hardware (1-Click Auto-Detect Probe — Zero CLI Required)
Plug in your **ST-Link V2/V2-1/V3**, **SEGGER J-Link**, or **CMSIS-DAP** probe via USB, open Cortex Workbench, and click **`🔌 Auto-Connect`** in the top bar:
- Automatically detects connected USB debug probes (`0483:374B`, `1366:*`, `0D28:*`) on **Windows, WSL2, Linux, and macOS**.
- Automatically locates installed `openocd(.exe)` (xPack, STM32CubeIDE, MSYS2, or PATH), skips blocked ports (`6666 → 6677 → 6688`), launches OpenOCD silently in the background, and streams **10 Hz Non-Halting Live Telemetry** to all 4 schematics.
- Cleanly terminates the managed OpenOCD daemon when you click **`■ Stop OpenOCD`** or close the app.
- Without a physical board, click **`HW: Disconnected` → `Mock STM32F411`** to test live register reads/writes and crash dump pulls immediately.

---

## CI/CD Quality Gate CLI (`cortex-wb`)

Run memory budget and interrupt vector integrity checks in terminal or GitHub Actions:

```bash
.venv/bin/python -m app.cli check data/samples/synthetic_stm32_v1.elf \
  --target stm32f411re \
  --svd data/samples/synthetic_stm32f411.svd \
  --max-flash-pct 85 \
  --max-sram-pct 80 \
  --fail-on-anomaly \
  --markdown firmware_report.md
```

### Example GitHub Actions Step
```yaml
- name: Firmware Memory & Vector Quality Gate
  run: |
    python -m app.cli check build/firmware.elf \
      --target stm32f411re \
      --svd docs/STM32F411.svd \
      --max-flash-pct 85 \
      --max-sram-pct 80 \
      --fail-on-anomaly \
      --markdown "$GITHUB_STEP_SUMMARY"
```

---

## Cross-Validating Against `arm-none-eabi-size`

```bash
arm-none-eabi-size -B path/to/firmware.elf
arm-none-eabi-objdump -h path/to/firmware.elf
```

| Metric | `arm-none-eabi-size -B` | Cortex Workbench |
|---|---|---|
| **Flash Used** | `text + data` | `memory_summary.flash_used_bytes` |
| **SRAM Used** | `data + bss` | `memory_summary.sram_used_bytes` |

---

## Automated Tests
```bash
.venv/bin/pytest -v
```
