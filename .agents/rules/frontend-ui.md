---
trigger: glob
globs: "static/**/*"
---

# Frontend UI Rules
- Tech stack: Vanilla HTML5 + Tailwind CSS (CDN) + Apache ECharts (CDN) + ES Modules (`static/js/*.js`). Zero build step.
- Design style: Clean, high-contrast engineering dark theme (slate/zinc palette, monospace fonts for hex addresses, byte sizes, and C code).
- Always display both human-readable sizes (e.g., `18.0 KB`) and exact byte counts (`18,432 B`) on hover/tables.
- Keep state synchronized across tabs in `static/js/app.js` (`activeTarget`, `currentElfId`, `currentSvdId`) so uploading an ELF in Tab 1 and an SVD in Tab 2 immediately enables Tab 3 (Vector Auditor) without re-uploading.
- Handle empty states and API errors gracefully with clear inline banners.
