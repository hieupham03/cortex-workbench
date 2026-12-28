---
trigger: glob
globs: "app/**/*.py, tests/**/*.py"
---

# Python Backend Rules
- Target Python 3.10+ with strict type annotations and Pydantic v2 models in `app/schemas/`.
- Keep parsing logic (`app/core/`) completely decoupled from FastAPI HTTP layers (`app/api/`). Core functions must be unit-testable without running an HTTP server.
- Validate uploaded file extensions and basic magic headers (`\x7fELF` for ELF, valid XML root `<device>` for SVD). Return HTTP 400 with actionable error messages on invalid files.
- Use `pyelftools` for ELF parsing and `xml.etree.ElementTree` (stdlib) for SVD parsing. Avoid heavy external dependencies.
- For symbol resolution in `.symtab`, handle multiple symbols sharing the same address (weak aliases like `Default_Handler` vs `EXTI0_IRQHandler`): prefer non-weak or explicitly distinguish `Default_Handler` so the Vector Auditor reports accurate status.
