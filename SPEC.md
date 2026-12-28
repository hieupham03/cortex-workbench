# Technical Specification V1.0 — ARM Cortex-M Firmware Workbench (`cortex-workbench`)

## 1. Scope & Tech Stack
- **Target Architecture (V1.0):** ARM Cortex-M 32-bit Little-Endian (STM32F4 / F1 / L1 / G4, etc.).
- **Backend:** Python 3.10+, FastAPI, Uvicorn, `pyelftools`, Pydantic v2, `python-multipart`, `xml.etree.ElementTree`.
- **Frontend:** Static HTML + Tailwind CSS (CDN) + ECharts (CDN) + Vanilla JS, served by FastAPI.

## 2. Directory Structure
```text
cortex-workbench/
├── AGENTS.md
├── SPEC.md
├── requirements.txt
├── .agents/
│   └── rules/
│       ├── python-backend.md
│       └── frontend-ui.md
├── app/
│   ├── __init__.py
│   ├── main.py                  # FastAPI entrypoint, mount static & routers
│   ├── config.py                # Temp cache dir, upload limits
│   ├── schemas/
│   │   ├── elf.py               # Memory Map & Binary Diff schemas
│   │   ├── svd.py               # Peripheral, Register, Bitfield schemas
│   │   └── vector.py            # Interrupt Vector Auditor schemas
│   ├── core/
│   │   ├── elf_parser.py        # Sections, LMA/VMA segments, symbols, treemap
│   │   ├── elf_diff.py          # Section & symbol diff between 2 ELFs
│   │   ├── svd_parser.py        # XML SVD parser, derivedFrom, IRQ extraction
│   │   ├── codegen.py           # Bare-metal C bitmask code generator
│   │   └── vector_auditor.py    # .isr_vector + .symtab + SVD IRQ cross-check
│   └── api/
│       ├── routes_targets.py    # GET /api/v1/targets
│       ├── routes_elf.py        # POST /api/v1/elf/analyze, /diff
│       ├── routes_svd.py        # POST /upload, GET /peripherals/{name}, /search, POST /codegen
│       └── routes_vector.py     # POST /api/v1/vector/audit
├── data/
│   ├── targets.json             # Preset Flash/SRAM limits for Cortex-M MCUs
│   └── samples/                 # Optional local .elf and .svd test files
├── static/
│   ├── index.html               # 3-tab UI (ELF / SVD / Vector Auditor)
│   ├── js/
│   │   ├── app.js               # Global state & tab controller
│   │   ├── tab_elf.js           # ECharts Treemap + Binary Diff table
│   │   ├── tab_svd.js           # 32-bit interactive register view + C code copy
│   │   └── tab_vector.js        # Vector table + Custom/Default/Error filters
│   └── css/
│       └── style.css
└── tests/
    ├── test_elf_parser.py
    ├── test_svd_parser.py
    └── test_vector_auditor.py
```

## 3. FastAPI Endpoints (`/api/v1`)
Uploaded `.elf` and `.svd` files are cached locally by UUID (`elf_id`, `svd_id`) so tabs can reuse them without re-uploading.

| Group | Method | Endpoint | Input | Output |
|---|---|---|---|---|
| Targets | `GET` | `/api/v1/targets` | — | List of MCU presets from `data/targets.json` |
| ELF | `POST` | `/api/v1/elf/analyze` | `multipart/form-data`: `file`, `target_id` (optional) | `elf_id`, `memory_summary`, `sections`, `treemap` |
| ELF | `POST` | `/api/v1/elf/diff` | `multipart/form-data`: `base_file`, `new_file` | `summary_delta`, `symbols` (added/removed/modified) |
| SVD | `POST` | `/api/v1/svd/upload` | `multipart/form-data`: `file` | `svd_id`, device name, list of peripherals |
| SVD | `GET` | `/api/v1/svd/{svd_id}/peripherals/{name}` | Path params | Registers, bitfields, enums, reset values |
| SVD | `GET` | `/api/v1/svd/{svd_id}/search` | Query: `q` | Matching registers/bitfields across all peripherals |
| SVD | `POST` | `/api/v1/svd/codegen` | JSON `{peripheral, register, value_hex, modified_fields}` | Bare-metal C snippet (`&= ~(...)`, `|= ...`) |
| Vector | `POST` | `/api/v1/vector/audit` | JSON `{elf_id, svd_id}` | `initial_sp`, `stats`, `entries` (core + IRQs) |

## 4. Key JSON Contracts

### 4.1 `POST /api/v1/elf/analyze`
```json
{
  "elf_id": "e7a1c4b2",
  "filename": "firmware_v1.elf",
  "arch": "ARM-32-LE",
  "entry_point": "0x08000189",
  "memory_summary": {
    "flash_used_bytes": 18432,
    "flash_limit_bytes": 524288,
    "flash_percent": 3.52,
    "sram_used_bytes": 4216,
    "sram_limit_bytes": 131072,
    "sram_percent": 3.22,
    "breakdown": { "text": 15200, "rodata": 2980, "data": 252, "bss": 3964 }
  },
  "sections": [
    { "name": ".isr_vector", "vma": "0x08000000", "lma": "0x08000000", "size": 408, "region": "FLASH" },
    { "name": ".data", "vma": "0x20000000", "lma": "0x08004704", "size": 252, "region": "FLASH_AND_SRAM" }
  ],
  "treemap": [
    {
      "name": "FLASH",
      "children": [
        {
          "name": ".text",
          "children": [
            { "name": "UART2_Init", "value": 312, "addr": "0x08000420", "type": "FUNC" }
          ]
        }
      ]
    }
  ]
}
```

### 4.2 `POST /api/v1/elf/diff`
```json
{
  "base_file": "firmware_v1.elf",
  "new_file": "firmware_v2.elf",
  "summary_delta": { "flash_delta_bytes": 640, "sram_delta_bytes": -128 },
  "symbols": [
    {
      "name": "DMA_Transfer_Handler",
      "section": ".text",
      "region": "FLASH",
      "status": "added",
      "base_size": 0,
      "new_size": 512,
      "delta": 512
    }
  ]
}
```

### 4.3 `GET /api/v1/svd/{svd_id}/peripherals/{name}`
```json
{
  "peripheral": "GPIOA",
  "base_address": "0x40020000",
  "derived_from": null,
  "registers": [
    {
      "name": "MODER",
      "description": "GPIO port mode register",
      "address_offset": "0x00",
      "absolute_address": "0x40020000",
      "size_bits": 32,
      "reset_value": "0xA8000000",
      "access": "read-write",
      "fields": [
        {
          "name": "MODER5",
          "description": "Port x configuration bits (y = 5)",
          "bit_offset": 10,
          "bit_width": 2,
          "access": "read-write",
          "enums": [
            { "value": 0, "name": "Input", "description": "Input (reset state)" },
            { "value": 1, "name": "Output", "description": "General purpose output mode" }
          ]
        }
      ]
    }
  ]
}
```

### 4.4 `POST /api/v1/vector/audit`
```json
{
  "elf_id": "e7a1c4b2",
  "svd_id": "s9d0f1a4",
  "vector_table_base": "0x08000000",
  "initial_sp": "0x20020000",
  "stats": {
    "total_entries": 102,
    "custom_handlers": 5,
    "default_handlers": 80,
    "unassigned_zero": 17,
    "anomalies": 0
  },
  "entries": [
    {
      "index": 54,
      "irq_number": 38,
      "exception_name": "USART2",
      "peripheral": "USART2",
      "raw_address": "0x08000615",
      "handler_address": "0x08000614",
      "thumb_bit_valid": true,
      "resolved_symbol": "USART2_IRQHandler",
      "handler_size_bytes": 142,
      "status": "custom",
      "warning": null
    }
  ]
}
```

## 5. Phased Implementation Plan
- **Phase 1:** Scaffold project + `targets.json` + ELF Parser (`elf_parser.py`, `elf_diff.py`) + Tab 1 UI (ECharts Treemap + Binary Diff) + unit tests.
- **Phase 2:** SVD Parser (`svd_parser.py` with `derivedFrom`) + C Codegen (`codegen.py`) + Tab 2 UI (32-bit interactive bitfield grid + live search + copy C code) + unit tests.
- **Phase 3:** Interrupt Vector Table Auditor (`vector_auditor.py`) + Tab 3 UI + cross-validation scripts + `README.md`.
