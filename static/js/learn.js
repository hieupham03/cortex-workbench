/**
 * Learning Mode ("Học bản chất nhúng"):
 * Interactive concept popups with real Linker Script, ARM Assembly, C pointers,
 * stack frame diagrams, interview pitfalls, and equivalent GNU ARM Toolchain commands.
 */

import { escapeHtml } from './app.js?v=31';

const STORAGE_KEY = 'cortex_wb_learning_mode';

export const EMBEDDED_LESSONS = {
  lma_vma: {
    badge: 'MEMORY · LINKER SCRIPT',
    title: 'Tại sao .data tốn CẢ Flash (LMA) lẫn SRAM (VMA)?',
    summary:
      'Biến toàn cục có khởi tạo (vd: int baud = 115200;) phải sống trong SRAM khi chạy để CPU ghi đè được, nhưng SRAM mất sạch dữ liệu khi tắt nguồn. Vì vậy trình biên dịch cất bản gốc trong Flash (LMA = Load Memory Address) và chép sang SRAM (VMA = Virtual Memory Address) trước khi vào main().',
    codeTitle: 'Linker Script (*.ld) & startup_stm32.s thật',
    code: `/* 1. Trong Linker Script (STM32F411RETX_FLASH.ld): */
.data : {
  _sdata = .;        /* VMA bắt đầu trong SRAM (0x20000000) */
  *(.data*)
  _edata = .;
} >RAM AT> FLASH     /* Chạy ở RAM, nhưng lưu bản gốc ở FLASH (LMA)! */

/* 2. Trong startup_stm32.s (chạy trong Reset_Handler trước main()): */
/* Copy từng word 32-bit từ _sidata (Flash LMA) sang _sdata (SRAM VMA) */
CopyDataInit:
  ldr r3, =_sidata   /* Địa chỉ Flash LMA */
  ldr r4, [r3, r1]   /* Đọc từ Flash */
  str r4, [r0, r1]   /* Ghi vào SRAM */`,
    pitfall:
      'Lỗi kinh điển: Nhiều tool tính sai Flash chỉ cộng .text + .rodata mà quên .data! Nếu .data lớn (vd: mảng khởi tạo 4 KB), tổng Flash thực tế nạp xuống chip phải cộng thêm 4 KB đó.',
    cli: 'arm-none-eabi-objdump -h firmware.elf  # So sánh cột VMA và LMA của .data',
  },

  bss_nobits: {
    badge: 'MEMORY · SHT_NOBITS',
    title: 'Tại sao .bss (SHT_NOBITS) tốn 0 byte Flash nhưng tốn SRAM?',
    summary:
      'Mọi biến toàn cục/static chưa khởi tạo hoặc bằng 0 (vd: static uint8_t rx_buf[2048];) được gom vào .bss. Vì toàn bộ đều bằng 0, trình biên dịch KHÔNG lưu 2048 byte số 0 vào Flash (cờ SHT_NOBITS = No Bits in file), mà chỉ ghi lại địa chỉ đầu/cuối để startup tự xóa về 0 trong SRAM.',
    codeTitle: 'Vòng lặp xóa .bss trước khi vào main()',
    code: `/* Trong startup_stm32.s — chạy ngay sau CopyDataInit: */
FillZerobss:
  movs r3, #0
  str  r3, [r2], #4  /* Ghi 0x00000000 vào SRAM và tăng con trỏ 4 byte */
  cmp  r2, r4        /* Đã tới _ebss chưa? */
  bcc  FillZerobss`,
    pitfall:
      'Cẩn thận: Khai báo uint8_t buf[4096] = {1}; (chỉ 1 phần tử khác 0) sẽ đẩy toàn bộ 4096 byte sang .data → tốn gấp đôi (4 KB Flash + 4 KB SRAM)! Còn để = {0} sẽ nằm gọn ở .bss.',
    cli: 'arm-none-eabi-size -A firmware.elf  # Kiểm tra kích thước .bss và .data',
  },

  rmw_bitmask: {
    badge: 'BARE-METAL C · BITWISE',
    title: 'Tại sao PHẢI dùng (REG & ~MASK) | VAL và từ khóa volatile?',
    summary:
      'Trong C nhúng, GPIOB->MODER bản chất chỉ là một con trỏ volatile trỏ tới địa chỉ phần cứng 0x40020400. Khi sửa một bitfield nhiều bit (vd: MODER5 chiếm 2 bit [11:10]), bạn BẮT BUỘC phải xóa sạch 2 bit cũ về 0 (& ~MASK) trước khi ghi giá trị mới (| VAL).',
    codeTitle: 'Bản chất con trỏ thanh ghi & lỗi kinh điển khi dùng |= thẳng',
    code: `/* Bản chất thật của GPIOB->MODER (trong stm32f411xe.h): */
#define GPIOB_MODER  (*(volatile uint32_t *)0x40020400UL)
/* volatile bắt buộc trình biên dịch KHÔNG được tối ưu bỏ lệnh đọc/ghi phần cứng! */

/* ❌ SAI (Bug kinh điển): Giả sử pin đang ở Alternate (0b10), bạn muốn đổi sang Output (0b01): */
GPIOB->MODER |= (1UL << 10);    // 0b10 | 0b01 = 0b11 (Analog Mode — SAI HOÀN TOÀN!)

/* ✅ ĐÚNG (Read-Modify-Write chuẩn): */
GPIOB->MODER = (GPIOB->MODER & ~(0x3UL << 10)) | (0x1UL << 10);
/* Bước 1: & ~(0b11 << 10) xóa sạch [11:10] về 0b00, giữ nguyên 30 bit còn lại.
 * Bước 2: | (0b01 << 10)  ghi đúng 0b01 (Output) vào [11:10].
 * Hậu tố UL (unsigned long) tránh Undefined Behavior khi dịch bit chạm bit 31! */`,
    pitfall:
      'Đừng bao giờ quên hậu tố UL khi dịch tới bit 31 (vd: 1 << 31 trên int 32-bit có dấu là Undefined Behavior trong chuẩn C!). Luôn viết 1UL << 31.',
    cli: 'arm-none-eabi-objdump -d firmware.elf  # Xem lệnh LDR / BIC / ORR / STR thật do GCC sinh ra',
  },

  derived_from: {
    badge: 'CMSIS-SVD · MEMORY-MAPPED I/O',
    title: 'Kế thừa derivedFrom & Struct ánh xạ ngoại vi (GPIO_TypeDef)',
    summary:
      'Trên STM32, các cổng GPIOA, GPIOB, GPIOC có bố cục thanh ghi giống hệt nhau (MODER ở +0x00, ODR ở +0x14…), chỉ khác địa chỉ gốc (baseAddress cách nhau 0x400). Trong file SVD, hãng dùng derivedFrom="GPIOA" để tái sử dụng định nghĩa mà không phải chép lại hàng nghìn dòng XML.',
    codeTitle: 'Cách CMSIS ánh xạ địa chỉ thật sang Struct C',
    code: `typedef struct {
  volatile uint32_t MODER;    /* offset +0x00 */
  volatile uint32_t OTYPER;   /* offset +0x04 */
  volatile uint32_t OSPEEDR;  /* offset +0x08 */
  volatile uint32_t PUPDR;    /* offset +0x0C */
  volatile uint32_t IDR;      /* offset +0x10 */
  volatile uint32_t ODR;      /* offset +0x14 */
} GPIO_TypeDef;

#define GPIOA  ((GPIO_TypeDef *) 0x40020000UL)
#define GPIOB  ((GPIO_TypeDef *) 0x40020400UL)  /* +0x400 so với GPIOA! */`,
    pitfall:
      'Mặc dù GPIOB kế thừa toàn bộ thanh ghi của GPIOA, mỗi ngoại vi vẫn có ngắt (<interrupt>) và bit bật clock riêng trong RCC->AHB1ENR — quên bật clock GPIOBEN là ghi vào GPIOB->MODER sẽ không có tác dụng (hoặc BusFault)!',
    cli: 'grep -n "GPIOB_BASE" Drivers/CMSIS/Device/ST/STM32F4xx/Include/stm32f411xe.h',
  },

  thumb_bit: {
    badge: 'CORTEX-M · VECTOR TABLE',
    title: 'Entry 0 (Initial MSP) và bí mật Thumb Bit (Bit 0 = 1)',
    summary:
      'Khi cấp nguồn cho ARM Cortex-M, phần cứng KHÔNG chạy lệnh tại địa chỉ 0x08000000! Nó đọc word đầu tiên (Entry 0) nạp thẳng vào thanh ghi Stack Pointer (MSP), sau đó đọc word thứ hai (Entry 1 = Reset_Handler) để nhảy vào chạy. Mọi địa chỉ hàm trong bảng vector PHẢI là số lẻ (bit 0 = 1).',
    codeTitle: 'Tại sao địa chỉ hàm 0x08000680 lại lưu là 0x08000681?',
    code: `/* Bộ nhớ .isr_vector tại 0x08000000:
 *  [0] 0x20020000  -> Initial MSP (Đỉnh SRAM 128 KB: 0x20000000 + 0x20000)
 *  [1] 0x08000199  -> Reset_Handler thật ở 0x08000198, bit 0 = 1 báo trạng thái Thumb!
 *  [54] 0x08000681 -> USART2_IRQHandler thật ở 0x08000680, bit 0 = 1 (Hợp lệ!)
 *  [44] 0x08000600 -> Bit 0 = 0 (❌ LỖI!): CPU tưởng bạn muốn chạy ARM 32-bit mode
 *                     (vốn không tồn tại trên Cortex-M) → nổ INVSTATE HardFault ngay lập tức! */

/* Trong file Assembly (.s), LUÔN đặt .thumb_func trước nhãn hàm: */
.thumb_func
TIM2_IRQHandler:
  bx lr`,
    pitfall:
      'Nếu bạn tự viết hàm ngắt bằng Assembly mà quên chỉ thị .thumb_func, trình liên kết (linker) sẽ ghi địa chỉ chẵn (bit 0 = 0) vào bảng vector → chip crash HardFault ngay khoảnh khắc ngắt xảy ra!',
    cli: 'arm-none-eabi-objdump -s -j .isr_vector firmware.elf',
  },

  weak_alias: {
    badge: 'STARTUP · WEAK SYMBOL',
    title: 'Weak Alias & cái bẫy treo im lặng trong Default_Handler',
    summary:
      'File startup của ST định nghĩa sẵn toàn bộ 80+ hàm ngắt với thuộc tính .weak và trỏ chung về Default_Handler (một vòng lặp vô hạn b .). Nếu bạn viết đúng tên hàm void USART2_IRQHandler(void), trình liên kết sẽ tự thay thế bản weak bằng hàm của bạn.',
    codeTitle: 'Cơ chế .weak và .thumb_set trong startup_stm32.s',
    code: `.weak      USART2_IRQHandler
.thumb_set USART2_IRQHandler, Default_Handler

/* Nếu bạn gõ nhầm 1 ký tự trong main.c: */
void USART2_Handler(void) { ... }  // ❌ Thiếu chữ "IRQ"!
/* → Linker KHÔNG báo lỗi biên dịch!
 * → Bảng vector vẫn trỏ vào Default_Handler → bật ngắt là chip đứng hình mãi mãi! */`,
    pitfall:
      'Đây là lỗi phổ biến nhất của người mới học STM32: compile thành công 0 lỗi, 0 cảnh báo, nhưng cứ gửi byte qua UART là chương trình treo cứng. Vector Table Auditor giúp bạn phát hiện lỗi này trong 1 giây trước khi nạp mạch.',
    cli: 'arm-none-eabi-nm -n firmware.elf | grep IRQHandler',
  },

  stack_frame: {
    badge: 'DEBUGGING · EXCEPTION STACKING',
    title: '8-Word Exception Stack Frame & Giải mã CFSR/EXC_RETURN',
    summary:
      'Ngay khoảnh khắc xảy ra ngắt hoặc HardFault, phần cứng ARM Cortex-M TỰ ĐỘNG đẩy 8 thanh ghi (32 bytes) xuống Stack (giảm MSP đi 0x20) rồi mới nhảy vào hàm xử lý. Nhờ vậy, khi mở HardFault_Handler trong GDB, bạn đọc được chính xác địa chỉ lệnh PC gây crash!',
    codeTitle: 'Sơ đồ 32 bytes Stack Frame & lệnh đọc trên GDB',
    code: `/* Địa chỉ cao hơn (MSP trước khi crash: 0x20020000)
 *   [MSP + 0x1C]  xPSR   (Trạng thái cờ & bit T)
 *   [MSP + 0x18]  PC     <-- ĐỊA CHỈ LỆNH GÂY CRASH!
 *   [MSP + 0x14]  LR     (Địa chỉ hàm gọi trước đó)
 *   [MSP + 0x10]  R12
 *   [MSP + 0x0C]  R3
 *   [MSP + 0x08]  R2
 *   [MSP + 0x04]  R1
 *   [MSP + 0x00]  R0     <-- MSP sau khi stacking (0x2001FFE0 = -32 B)
 *
 * Trong GDB khi chip dừng ở HardFault_Handler:
 *   (gdb) p/x *(uint32_t*)0xE000ED28    # Đọc CFSR
 *   (gdb) x/8wx $msp                    # Soi 8 word Stack Frame (word thứ 7 là PC!)
 *   (gdb) info symbol <địa_chỉ_PC>      # Tra ngược tên hàm bị crash! */`,
    pitfall:
      'Trong LR lúc đang ở HardFault_Handler không phải địa chỉ code mà là mã EXC_RETURN (0xFFFFFFF9 = quay về Thread/MSP, 0xFFFFFFFD = quay về Thread/PSP của FreeRTOS task). Đừng nhầm LR này với caller!',
    cli: 'arm-none-eabi-gdb firmware.elf -ex "info symbol 0x08000600"',
  },
};

export function isLearningModeEnabled() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === null ? true : saved === '1';
  } catch {
    return true;
  }
}

export function setLearningMode(enabled) {
  document.body.classList.toggle('learning-mode', enabled);
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage restriction
  }

  const btn = document.getElementById('btn-toggle-learn');
  if (btn) {
    btn.setAttribute('aria-pressed', String(enabled));
    if (enabled) {
      btn.className =
        'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/45 text-emerald-200 text-xs font-mono font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400';
      btn.textContent = '🎓 Học bản chất: ON';
    } else {
      btn.className =
        'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-elevated hover:bg-slate-800 border border-hairline text-slate-400 text-xs font-mono transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400';
      btn.textContent = '🎓 Học bản chất: OFF';
    }
  }
}

export function openLessonPopup(lessonKey) {
  const lesson = EMBEDDED_LESSONS[lessonKey];
  const modal = document.getElementById('learn-modal');
  if (!lesson || !modal) return;

  document.getElementById('learn-modal-badge').textContent = lesson.badge;
  document.getElementById('learn-modal-title').textContent = lesson.title;
  document.getElementById('learn-modal-summary').textContent = lesson.summary;
  document.getElementById('learn-modal-code-title').textContent = lesson.codeTitle;
  document.getElementById('learn-modal-code').textContent = lesson.code;
  document.getElementById('learn-modal-pitfall').textContent = lesson.pitfall;
  document.getElementById('learn-modal-cli').textContent = lesson.cli;

  modal.classList.remove('hidden');
  document.getElementById('btn-close-learn-modal')?.focus();
}

export function closeLessonPopup() {
  document.getElementById('learn-modal')?.classList.add('hidden');
}

export function updateCliBars(filename) {
  const safeName = filename || 'firmware.elf';
  const elfCli = document.getElementById('cli-bar-elf-cmd');
  const vecCli = document.getElementById('cli-bar-vector-cmd');
  if (elfCli) {
    elfCli.textContent = `arm-none-eabi-size -B ${safeName} && arm-none-eabi-objdump -h ${safeName}`;
  }
  if (vecCli) {
    vecCli.textContent = `arm-none-eabi-objdump -s -j .isr_vector ${safeName} && arm-none-eabi-nm -n ${safeName} | grep Handler`;
  }
}

export function initLearningMode() {
  setLearningMode(isLearningModeEnabled());

  document.getElementById('btn-toggle-learn')?.addEventListener('click', () => {
    setLearningMode(!document.body.classList.contains('learning-mode'));
  });

  document.getElementById('btn-close-learn-modal')?.addEventListener('click', closeLessonPopup);
  document.getElementById('learn-modal-backdrop')?.addEventListener('click', closeLessonPopup);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLessonPopup();
  });

  // Delegated click handler for every [data-learn="..."] trigger button anywhere in the app
  document.addEventListener('click', (e) => {
    const trigger = e.target.closest?.('[data-learn]');
    if (trigger) {
      e.preventDefault();
      e.stopPropagation();
      openLessonPopup(trigger.dataset.learn);
    }
  });

  // Copy buttons for Equivalent CLI bars
  document.querySelectorAll('[data-copy-cli]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetEl = document.getElementById(btn.dataset.copyCli);
      if (!targetEl) return;
      try {
        await navigator.clipboard.writeText(targetEl.textContent || '');
        const prev = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => {
          btn.textContent = prev;
        }, 1400);
      } catch {
        // Ignore clipboard denial
      }
    });
  });

  // Ensure lesson list dropdown / quick index in modal works smoothly
  const navWrap = document.getElementById('learn-modal-topics');
  if (navWrap) {
    navWrap.innerHTML = Object.entries(EMBEDDED_LESSONS)
      .map(
        ([key, item]) =>
          `<button type="button" data-learn="${escapeHtml(key)}" class="px-2 py-1 rounded bg-elevated hover:bg-slate-800 border border-hairline text-[11px] font-mono text-slate-300 whitespace-nowrap">${escapeHtml(item.badge.split('·')[1]?.trim() || key)}</button>`
      )
      .join('');
  }
}
