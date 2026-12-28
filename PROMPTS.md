# Antigravity Prompts — ARM Cortex-M Firmware Workbench

Mẹo dùng hiệu quả trên Antigravity: Mở **1 conversation mới cho mỗi Phase** và luôn bắt đầu bằng `/plan` để duyệt kiến trúc trước khi bấm Approve cho agent viết code.

---

## Prompt Phase 1 — ELF Memory Map & Binary Diff (Khởi đầu)
```text
/plan
Đọc kỹ @AGENTS.md và @SPEC.md. Chúng ta bắt đầu **Phase 1: ELF Memory Map & Binary Diff**.

Hãy lập kế hoạch và triển khai:
1. Tạo cấu trúc thư mục backend (`app/main.py`, `app/config.py`, `app/schemas/elf.py`, `app/core/elf_parser.py`, `app/core/elf_diff.py`, `app/api/routes_targets.py`, `app/api/routes_elf.py`).
2. `elf_parser.py` dùng `pyelftools` phải xử lý đúng:
   - Chỉ lọc section có cờ `SHF_ALLOC`.
   - Tính `.data` cho cả Flash (qua LMA từ Program Header `p_paddr`) và SRAM (VMA `sh_addr`).
   - Xây cây `treemap` gồm FLASH và SRAM -> section -> symbol (gộp phần dư không có symbol vào node `[unattributed]` để tổng diện tích khớp 100%).
3. `elf_diff.py` so sánh 2 file `.elf` và trả về delta Flash/SRAM + danh sách symbol added/removed/modified.
4. Dựng giao diện `static/index.html` (khung 3 Tab, Phase 1 hoạt động Tab 1) dùng Tailwind CDN + ECharts CDN:
   - Chọn chip từ `/api/v1/targets`, kéo-thả `.elf`, hiển thị thanh tiến độ Flash/SRAM (xanh/vàng/đỏ), biểu đồ Treemap tương tác và bảng Binary Diff.
5. Viết unit test trong `tests/test_elf_parser.py` và chạy `pytest` để kiểm chứng trước khi bàn giao.

Không code phần SVD (Phase 2) hay Vector Auditor (Phase 3) trong lượt này.
```

---

## Prompt Phase 2 — CMSIS `.svd` Register & Bitfield Builder
```text
/plan
Đọc @AGENTS.md và @SPEC.md. Phase 1 đã chạy ổn. Giờ triển khai **Phase 2: SVD Register & Bitfield Visual Builder**.

Yêu cầu:
1. Tạo `app/schemas/svd.py`, `app/core/svd_parser.py`, `app/core/codegen.py`, và `app/api/routes_svd.py`.
2. `svd_parser.py` dùng `xml.etree.ElementTree`, bắt buộc xử lý đúng thuộc tính kế thừa `derivedFrom` trên `<peripheral>` (ví dụ `GPIOB` kế thừa từ `GPIOA`), giữ nguyên `resetValue`, `access`, `fields`, `enumeratedValues` và trích xuất danh sách `<interrupt>`.
3. `codegen.py` sinh code C bare-metal chuẩn (dùng bitmask rõ ràng `PERIPH->REG = (PERIPH->REG & ~MASK) | VAL;` và ghi chú các bitfield đã đổi).
4. Hoàn thiện Tab 2 trên `static/index.html` và `static/js/tab_svd.js`:
   - Upload file `.svd`, ô tìm kiếm nhanh thanh ghi/bitfield trên toàn chip.
   - Bảng 32 ô bit tương tác (click toggle bit hoặc chọn dropdown enum theo từng bitfield), cập nhật tức thì Hex / Binary và khung preview code C kèm nút Copy.
5. Viết unit test trong `tests/test_svd_parser.py` (tạo 1 mini SVD XML fixture có test case `derivedFrom` và `enumeratedValues`) và chạy `pytest`.
```

---

## Prompt Phase 3 — Interrupt Vector Table Auditor (Cầu nối ELF + SVD)
```text
/plan
Đọc @AGENTS.md và @SPEC.md. Phase 1 và Phase 2 đã xong. Giờ triển khai **Phase 3: Interrupt Vector Table Auditor**.

Yêu cầu:
1. Tạo `app/schemas/vector.py`, `app/core/vector_auditor.py`, và `app/api/routes_vector.py`.
2. `vector_auditor.py` nhận `elf_id` và `svd_id` đã cache:
   - Đọc section `.isr_vector` (fallback sang section đầu tiên tại Flash base nếu tên section khác như `.vectors`).
   - Entry 0 -> `initial_sp`. Entry 1..15 -> Core Exceptions. Entry 16+N -> map với `IRQ N` trong SVD.
   - Kiểm tra Thumb bit (`raw_addr & 1 == 1`), khử Thumb bit (`raw_addr & ~1`), tra ngược tên hàm và kích thước từ `.symtab` (xử lý đúng weak alias `Default_Handler`).
3. Hoàn thiện Tab 3 (`static/js/tab_vector.js`):
   - Tự động nhận `currentElfId` và `currentSvdId` từ state chung của `app.js`.
   - Hiển thị thống kê (Custom / Default / Unassigned / Anomalies) và bảng lọc nhanh theo trạng thái.
4. Viết unit test `tests/test_vector_auditor.py` (kiểm tra cả case Thumb bit hợp lệ và case lỗi bit 0 = 0), chạy toàn bộ `pytest` và cập nhật `README.md` hướng dẫn chạy + đối chiếu chéo với `arm-none-eabi-size`.
```
