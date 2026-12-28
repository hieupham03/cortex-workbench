/**
 * Tab 4 Controller: ARM Cortex-M HardFault / CFSR / HFSR / EXC_RETURN Crash Decoder.
 * Automatically uses cached currentElfId to resolve PC/LR addresses into function + offset.
 */

import { appState, escapeHtml } from './app.js?v=31';
import { hwPullCrashDump } from './hw_bridge.js?v=31';
import { clientToSvgPoint, enhanceSchematicStage } from './schematic_engine.js?v=31';
import { openDisasmModal } from './tab_elf.js?v=31';

// Exact ARMv7-M bit mapping for live clicking on SCB pills in the schematic
const SCB_BIT_MAP = {
  IACCVIOL: { reg: 'cfsr', bit: 0, tip: 'Nạp lệnh từ vùng MPU cấm thực thi (XN) hoặc con trỏ hàm NULL.' },
  DACCVIOL: { reg: 'cfsr', bit: 1, tip: 'Đọc/ghi dữ liệu vi phạm quyền MPU hoặc vùng nhớ không hợp lệ.' },
  MUNSTKERR: { reg: 'cfsr', bit: 3, tip: 'Lỗi MemManage khi pop Stack Frame lúc thoát ngắt.' },
  MSTKERR: { reg: 'cfsr', bit: 4, tip: 'Tràn Stack chạm vùng bảo vệ MPU khi đẩy 8 thanh ghi vào ngắt.' },
  IBUSERR: { reg: 'cfsr', bit: 8, tip: 'Lỗi Bus khi nạp lệnh từ địa chỉ Flash/bộ nhớ ngoài không tồn tại.' },
  PRECISERR: { reg: 'cfsr', bit: 9, tip: 'Lỗi Bus chính xác (thường do truy cập thanh ghi ngoại vi chưa bật Clock RCC!). Xem địa chỉ lỗi ở BFAR.' },
  IMPRECISERR: { reg: 'cfsr', bit: 10, tip: 'Lỗi Bus ghi bất đồng bộ qua write-buffer (PC có thể lệch vài lệnh).' },
  STKERR: { reg: 'cfsr', bit: 12, tip: 'Tràn Stack vượt đáy SRAM (< 0x20000000) khi phần cứng tự đẩy 8 thanh ghi!' },
  UNDEFINSTR: { reg: 'cfsr', bit: 16, tip: 'CPU thực thi mã lệnh rác (Flash hỏng hoặc nhảy nhầm vào vùng dữ liệu).' },
  INVSTATE: { reg: 'cfsr', bit: 17, tip: 'Trạng thái Thumb sai: địa chỉ hàm hoặc vector có Bit 0 = 0!' },
  NOCP: { reg: 'cfsr', bit: 19, tip: 'Chạy lệnh số thực FPU khi chưa bật CP10/CP11 trong SCB->CPACR.' },
  DIVBYZERO: { reg: 'cfsr', bit: 25, tip: 'Phép chia số nguyên cho 0 (SDIV/UDIV) khi bật SCB->CCR.DIV_0_TRP.' },
  VECTTBL: { reg: 'hfsr', bit: 1, tip: 'Lỗi đọc bảng vector ngắt (kiểm tra lại SCB->VTOR).' },
  FORCED: { reg: 'hfsr', bit: 30, tip: 'Lỗi MemManage/BusFault/UsageFault bị leo thang lên HardFault.' },
  DEBUGEVT: { reg: 'hfsr', bit: 31, tip: 'Gặp lệnh BKPT hoặc sự kiện Debug khi chưa gắn mạch nạp.' },
};

const CRASH_PRESETS = {
  invstate: {
    cfsr: '0x00020000',
    hfsr: '0x40000000',
    mmfar: '',
    bfar: '',
    pc: '0x08000600',
    lr: '0xFFFFFFF9',
  },
  divzero: {
    cfsr: '0x02000000',
    hfsr: '0x40000000',
    mmfar: '',
    bfar: '',
    pc: '0x080022A4',
    lr: '0xFFFFFFF9',
  },
  busfault: {
    cfsr: '0x00008200',
    hfsr: '0x40000000',
    mmfar: '',
    bfar: '0x4000440C',
    pc: '0x080004C0',
    lr: '0xFFFFFFFD',
  },
  stackoverflow: {
    cfsr: '0x00001000',
    hfsr: '0x40000000',
    mmfar: '',
    bfar: '0x1FFFFFF0',
    pc: '0x08001240',
    lr: '0xFFFFFFF1',
  },
};

function showFaultError(msg) {
  const b = document.getElementById('fault-error-banner');
  const m = document.getElementById('fault-error-message');
  if (b && m) {
    m.textContent = msg;
    b.classList.remove('hidden');
  }
}

function clearFaultError() {
  document.getElementById('fault-error-banner')?.classList.add('hidden');
}

function renderFaultAutopsySvg(data) {
  const stage = document.getElementById('fault-autopsy-stage');
  if (!stage) return;

  const activeNames = new Set((data.active_faults || []).map((f) => f.name));
  const hasFault = activeNames.size > 0;
  const primary = (data.active_faults || []).find((f) => f.register_group !== 'HFSR') || (data.active_faults || [])[0] || null;

  const usesPsp = Boolean(data.exc_return_summary && data.exc_return_summary.includes('PSP'));
  const spLabel = usesPsp ? '$PSP' : '$MSP';
  const pcAddr = data.pc_location?.address || document.getElementById('fault-input-pc')?.value?.trim() || '—';
  const lrVal = document.getElementById('fault-input-lr')?.value?.trim() || '—';
  const symDisplay = data.pc_location?.symbol
    ? `${data.pc_location.symbol} + 0x${(data.pc_location.offset_bytes || 0).toString(16).toUpperCase()}`
    : pcAddr !== '—'
      ? `${pcAddr} (no ELF .symtab)`
      : 'Provide PC + Load ELF';

  // 8-Word Cortex-M Hardware Exception Stack Frame (SP+0x00 .. SP+0x1C)
  const frameWords = [
    { reg: 'R0', off: '+0x00', val: 'arg0 / scratch', accent: '#334155', textFill: '#94A3B8', tip: 'Tham số thứ 1 (arg0) & giá trị trả về của hàm theo chuẩn ARM AAPCS — tự động cất tại SP+0x00.' },
    { reg: 'R1', off: '+0x04', val: 'arg1 / scratch', accent: '#334155', textFill: '#94A3B8', tip: 'Tham số thứ 2 (arg1) của hàm đang chạy trước khi xảy ra lỗi — lưu tại SP+0x04.' },
    { reg: 'R2', off: '+0x08', val: 'arg2 / scratch', accent: '#334155', textFill: '#94A3B8', tip: 'Tham số thứ 3 (arg2) / thanh ghi tạm caller-saved — lưu tại SP+0x08.' },
    { reg: 'R3', off: '+0x0C', val: 'arg3 / scratch', accent: '#334155', textFill: '#94A3B8', tip: 'Tham số thứ 4 (arg3) / thanh ghi tạm caller-saved — lưu tại SP+0x0C.' },
    { reg: 'R12', off: '+0x10', val: 'intra-proc IP', accent: '#334155', textFill: '#94A3B8', tip: 'Thanh ghi tạm trung gian (IP) dùng cho lệnh gọi hàm tầm xa — lưu tại SP+0x10.' },
    { reg: 'LR', off: '+0x14', val: lrVal.slice(0, 16), accent: '#2DD4BF', textFill: '#2DD4BF', tip: 'Link Register: địa chỉ hàm gọi (caller) trước khi vào hàm gây lỗi (lưu tại SP+0x14).' },
    { reg: 'PC', off: '+0x18', val: pcAddr.slice(0, 16), accent: hasFault ? '#FB7185' : '#38BDF8', textFill: '#F8FAFC', highlight: true, tip: 'Program Counter (QUAN TRỌNG NHẤT): địa chỉ đúng câu lệnh máy đang thực thi lúc xảy ra HardFault! Tra ngược .symtab sẽ ra đúng tên hàm.' },
    { reg: 'xPSR', off: '+0x1C', val: activeNames.has('INVSTATE') ? 'T-bit = 0 (ERR!)' : 'T-bit = 1 (Thumb)', accent: activeNames.has('INVSTATE') ? '#FB7185' : '#38BDF8', textFill: activeNames.has('INVSTATE') ? '#FDA4AF' : '#94A3B8', tip: 'Program Status Register: chứa cờ N/Z/C/V, số hiệu ngắt IPSR và Bit 24 (Thumb T-bit — bắt buộc bằng 1 trên Cortex-M!).' },
  ];

  const stackCellsSvg = frameWords
    .map((w, idx) => {
      const y = 78 + idx * 36;
      const isPc = Boolean(w.highlight);
      return `
        <g id="cell-${w.reg.toLowerCase()}" class="cursor-pointer" data-stack-idx="${idx}"
           data-tip-badge="STACK FRAME · ${spLabel}${w.off}"
           data-tip-accent="${w.accent}"
           data-tip-title="Stacked ${w.reg} (${w.off})"
           data-tip-body="${escapeHtml(w.tip)}"
           data-tip-metrics="Giá trị=${escapeHtml(w.val)} | Offset=${w.off}"
           data-tip-learn="stack_frame"
           data-tip-hint="Kéo mũi tên ${spLabel} bên trái để soi từng ô Stack!">
          <rect x="64" y="${y}" width="216" height="30" rx="3" fill="${isPc ? (hasFault ? '#2A0F1A' : '#0E2235') : '#090D16'}" stroke="${w.accent}" stroke-width="${isPc ? 1.8 : 1}" />
          <rect x="64" y="${y}" width="4" height="30" rx="1" fill="${w.accent}" />
          <text x="76" y="${y + 19}" class="sch-sec" font-size="10.5" fill="${isPc ? w.accent : '#F8FAFC'}">${w.reg}</text>
          <text x="114" y="${y + 19}" class="sch-sub" fill="#64748B">${w.off}</text>
          <text x="270" y="${y + 19}" text-anchor="end" class="sch-rail" fill="${w.textFill}" font-weight="${isPc ? '700' : '400'}">${escapeHtml(w.val)}</text>
        </g>
      `;
    })
    .join('');

  // Interactive SCB Fault Register Bit LED Pills (click any pill to toggle its bit live!)
  function renderScbCard(y, title, hexVal, bits, groupColor) {
    const pills = bits
      .map((name, i) => {
        const lit = activeNames.has(name);
        const px = 356 + (i % 2) * 124;
        const py = y + 32 + Math.floor(i / 2) * 22;
        const meta = SCB_BIT_MAP[name];
        const clickable = Boolean(meta);
        return `
          <g class="${clickable ? 'cursor-pointer' : ''}" ${clickable ? `data-scb-bit="${name}"` : ''}
             data-tip-badge="SCB BIT · ${escapeHtml(title.split(' ')[0])}"
             data-tip-accent="${lit ? '#FB7185' : groupColor}"
             data-tip-title="${escapeHtml(name)} (${meta ? `bit ${meta.bit}` : 'status'}) — ${lit ? 'ACTIVE (1)' : 'OFF (0)'}"
             data-tip-body="${escapeHtml(meta ? meta.tip : 'Cờ báo địa chỉ lỗi trong MMFAR/BFAR hợp lệ.')}"
             data-tip-hint="${clickable ? 'Click trực tiếp để BẬT / TẮT thử bit lỗi này!' : ''}">
            <rect x="${px}" y="${py}" width="116" height="17" rx="3" fill="${lit ? '#2A0F1A' : '#090D16'}" stroke="${lit ? '#FB7185' : '#263248'}" stroke-width="1" />
            <circle cx="${px + 9}" cy="${py + 8.5}" r="3" fill="${lit ? '#FB7185' : '#334155'}" class="${lit ? 'sch-fault-pulse' : ''}" />
            <text x="${px + 18}" y="${py + 11.5}" class="sch-sub" fill="${lit ? '#FDA4AF' : '#64748B'}" font-weight="${lit ? '700' : '400'}">${name}</text>
          </g>
        `;
      })
      .join('');
    return `
      <rect x="344" y="${y}" width="268" height="82" rx="6" fill="#0F172A" stroke="#334155" stroke-width="1.2" />
      <rect x="344" y="${y}" width="4" height="82" rx="1" fill="${groupColor}" />
      <text x="358" y="${y + 19}" class="sch-blk-title" fill="#F8FAFC">${title}</text>
      <text x="600" y="${y + 19}" text-anchor="end" class="sch-mono" font-size="10.5" font-weight="700" fill="${groupColor}">${escapeHtml(hexVal)}</text>
      ${pills}
    `;
  }

  const mmfsrCard = renderScbCard(24, 'MMFSR [7:0]', data.mmfsr_hex, ['IACCVIOL', 'DACCVIOL', 'MSTKERR', 'MUNSTKERR'], '#38BDF8');
  const bfsrCard = renderScbCard(114, 'BFSR [15:8]', data.bfsr_hex, ['PRECISERR', 'IMPRECISERR', 'STKERR', 'IBUSERR'], '#F59E0B');
  const ufsrCard = renderScbCard(204, 'UFSR [31:16]', data.ufsr_hex, ['INVSTATE', 'DIVBYZERO', 'UNDEFINSTR', 'NOCP'], '#FB7185');
  const hfsrCard = renderScbCard(294, 'HFSR (0xE000ED2C)', data.hfsr_hex, ['FORCED', 'VECTTBL', 'DEBUGEVT', 'MMAR/BFAR'], '#A78BFA');

  const faultColor = hasFault ? '#FB7185' : '#2DD4BF';

  stage.innerHTML = `
    <div class="svg-schematic-frame max-w-[1060px] mx-auto">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 420" role="img" aria-label="Cortex-M 8-Word Exception Stack Frame and SCB HardFault Autopsy Schematic">
        <defs>
          <filter id="flt-glow" x="-30%" y="-60%" width="160%" height="220%">
            <feGaussianBlur stdDeviation="2.2" result="blur" />
            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        <!-- Corner Fiducials -->
        <g stroke="#334155" stroke-width="1" fill="none" opacity="0.55">
          <path d="M 8 16 V 8 H 16" /><path d="M 944 8 H 952 V 16" />
          <path d="M 8 404 V 412 H 16" /><path d="M 944 412 H 952 V 404" />
        </g>

        <!-- Signal Traces Connecting Stack PC & SCB -> Diagnosis -->
        <path d="M 280 309 H 316 V 396 H 644 V 230 H 668" class="sch-trace" />
        <path d="M 280 309 H 316 V 396 H 644 V 230 H 668" class="sch-carrier" stroke="${faultColor}" />
        <path d="M 280 309 H 316 V 396 H 644 V 230 H 668" class="sch-packet sch-flow-fast" stroke="${faultColor}" filter="url(#flt-glow)" />
        <polygon points="660,226 667,230 660,234" fill="${faultColor}" />

        <path d="M 612 155 H 668" class="sch-trace" />
        <path d="M 612 155 H 668" class="sch-packet sch-flow-fwd" stroke="#F59E0B" filter="url(#flt-glow)" />
        <polygon points="660,151 667,155 660,159" fill="#F59E0B" />

        <!-- LEFT: 8-WORD HARDWARE EXCEPTION STACK FRAME -->
        <g id="stack-frame-8w">
          <rect x="16" y="24" width="276" height="352" rx="8" fill="#0F172A" stroke="#334155" stroke-width="1.5" />
          <rect x="28" y="38" width="8" height="8" rx="2" fill="#2DD4BF" />
          <text x="44" y="46" class="sch-title" fill="#F8FAFC">8-WORD STACK FRAME</text>
          <text x="28" y="63" class="sch-sub" fill="#94A3B8">AUTO-PUSHED BY CORTEX-M ON ENTRY</text>

          <!-- Draggable $MSP / $PSP Pointer Arrow -->
          <g id="drag-sp-pointer" data-drag-handle="sp" class="cursor-ns-resize"
             data-tip-badge="INTERACTIVE · STACK POINTER" data-tip-accent="#2DD4BF"
             data-tip-title="Kéo con trỏ ${spLabel} dọc theo 8 ô Stack"
             data-tip-body="Kéo mũi tên này lên/xuống để soi từng thanh ghi được đẩy vào stack (+0x00 .. +0x1C) và xem vì sao lệch SP làm CPU đọc sai PC!"
             data-tip-hint="Nhấn giữ và kéo lên / xuống">
            <rect x="18" y="76" width="44" height="32" rx="4" fill="#0E2926" stroke="#2DD4BF" stroke-width="1.2" />
            <text x="40" y="90" text-anchor="middle" class="sch-bus" fill="#2DD4BF">${spLabel}</text>
            <path d="M 26 98 H 56 M 50 94 L 56 98 L 50 102" fill="none" stroke="#2DD4BF" stroke-width="1.8" stroke-linecap="round" />
          </g>

          ${stackCellsSvg}
          <text id="sp-drag-readout" x="154" y="371" text-anchor="middle" class="sch-sub" fill="#2DD4BF">↕ DRAG ${spLabel} ARROW TO INSPECT STACK</text>
        </g>

        <!-- CENTER: SCB FAULT STATUS REGISTERS -->
        <g id="scb-fault-regs">
          ${mmfsrCard}
          ${bfsrCard}
          ${ufsrCard}
          ${hfsrCard}
        </g>

        <!-- RIGHT: ROOT CAUSE + CRASHING ELF FUNCTION + EXC_RETURN -->
        <g id="fault-symbol-box">
          <!-- Primary Fault Class -->
          <rect x="668" y="24" width="276" height="122" rx="8" fill="${hasFault ? '#1E0C15' : '#0A1E1B'}" stroke="${faultColor}" stroke-width="1.8" />
          <circle cx="686" cy="44" r="5" fill="${faultColor}" class="${hasFault ? 'sch-fault-pulse' : 'sch-led-halo'}" />
          <text x="698" y="48" class="sch-sub" fill="${faultColor}">PRIMARY ROOT CAUSE</text>
          <text x="684" y="76" class="sch-title" font-size="14" fill="#F8FAFC">${escapeHtml(primary ? `${primary.register_group}.${primary.name}` : 'STATUS CLEAN')}</text>
          <text x="684" y="96" class="sch-rail" fill="#CBD5E1">${escapeHtml((primary ? primary.summary : 'No active CFSR/HFSR bits').slice(0, 34))}</text>
          <rect x="682" y="108" width="248" height="26" rx="4" fill="#090D16" stroke="#334155" stroke-width="1" />
          <text x="692" y="124" class="sch-sub" fill="#94A3B8">FAULT ADDR:</text>
          <text x="920" y="124" text-anchor="end" class="sch-mono" font-size="10" font-weight="700" fill="#F59E0B">${escapeHtml(data.fault_address || 'N/A')}</text>

          <!-- Clickable Crashing ELF Function (.symtab -> Jump to Thumb Disassembly!) -->
          <g id="fault-pc-box" class="${data.pc_location?.symbol && appState.currentElfId ? 'cursor-pointer' : ''}"
             data-tip-badge="ELF .SYMTAB · CRASH LOCATION" data-tip-accent="#38BDF8"
             data-tip-title="${escapeHtml(symDisplay)}"
             data-tip-body="${data.pc_location?.symbol ? 'Click vào hộp này để mở ngay cửa sổ Thumb Disassembly và tô đỏ đúng dòng lệnh tại địa chỉ PC gây crash!' : 'Nạp file .elf ở Tab 1 (hoặc bấm ⚡ Load Demo) để tra ngược địa chỉ PC ra tên hàm và mở hợp ngữ Disassembly.'}"
             data-tip-metrics="PC=${escapeHtml(pcAddr)} | Section=${escapeHtml(data.pc_location?.section || 'N/A')}"
             data-tip-hint="${data.pc_location?.symbol && appState.currentElfId ? 'Click để mở Thumb Disassembly ngay!' : ''}">
            <rect x="668" y="162" width="276" height="106" rx="8" fill="#0F172A" stroke="#38BDF8" stroke-width="1.5" />
            <rect x="668" y="162" width="276" height="4" rx="2" fill="#38BDF8" />
            <text x="684" y="185" class="sch-sub" fill="#38BDF8">CRASHING PC → ELF .SYMTAB</text>
            ${data.pc_location?.symbol && appState.currentElfId ? '<text x="932" y="185" text-anchor="end" class="sch-mono" font-size="8.5" font-weight="700" fill="#F59E0B">⚙ CLICK ASM</text>' : ''}
            <rect x="682" y="196" width="248" height="58" rx="4" fill="#090D16" stroke="#334155" stroke-width="1" />
            <text x="692" y="216" class="sch-sec" font-size="11" fill="#F8FAFC">${escapeHtml(symDisplay.slice(0, 28))}</text>
            <text x="692" y="234" class="sch-rail" fill="#38BDF8">PC = ${escapeHtml(pcAddr)}</text>
            <text x="692" y="247" class="sch-sub" fill="#94A3B8">${escapeHtml(data.pc_location?.section ? `Section: ${data.pc_location.section}` : 'Load .elf in Tab 1 to resolve symbol')}</text>
          </g>

          <!-- EXC_RETURN Context -->
          <g data-tip-badge="ARMv7-M · EXC_RETURN" data-tip-accent="#2DD4BF"
             data-tip-title="EXC_RETURN (${escapeHtml(lrVal)})"
             data-tip-body="Giá trị đặc biệt (0xFFFFFFxx) phần cứng nạp vào LR khi vào ngắt để nhớ: khi thoát ngắt sẽ quay về Thread hay Handler mode, dùng MSP hay PSP, và có FPU frame hay không."
             data-tip-learn="stack_frame">
            <rect x="668" y="284" width="276" height="92" rx="8" fill="#0F172A" stroke="#2DD4BF" stroke-width="1.2" />
            <text x="684" y="306" class="sch-sub" fill="#2DD4BF">LR / EXC_RETURN CONTEXT</text>
            <text x="684" y="328" class="sch-sec" font-size="11" fill="#F8FAFC">${escapeHtml(lrVal)}</text>
            <text x="684" y="346" class="sch-rail" fill="#CBD5E1">${escapeHtml((data.exc_return_summary || 'Paste 0xFFFFFFF9 / 0xFFFFFFFD').slice(0, 35))}</text>
            <text x="684" y="362" class="sch-sub" fill="#94A3B8">${usesPsp ? 'Stack: Process Stack (PSP / RTOS)' : 'Stack: Main Stack (MSP)'}</text>
          </g>
        </g>

        <!-- Bottom Legend -->
        <text x="480" y="408" text-anchor="middle" class="sch-sub" fill="#64748B">CLICK ANY SCB BIT TO TOGGLE · DRAG ${spLabel} ARROW · CLICK CRASH PC FOR THUMB DISASM</text>
      </svg>
    </div>
  `;

  const enhanced = enhanceSchematicStage(stage, {
    title: `ARMv7-M HardFault Autopsy Pipeline · ${primary ? `${primary.register_group}.${primary.name}` : 'Clean'}`,
  });

  // 1. Click any SCB Fault Bit Pill to toggle that exact bit in CFSR / HFSR and re-decode live!
  stage.querySelectorAll('[data-scb-bit]').forEach((g) => {
    g.addEventListener('click', (e) => {
      if (e.altKey) return;
      e.stopPropagation();
      const meta = SCB_BIT_MAP[g.dataset.scbBit];
      if (!meta) return;
      const inputId = meta.reg === 'hfsr' ? 'fault-input-hfsr' : 'fault-input-cfsr';
      const inputEl = document.getElementById(inputId);
      if (!inputEl) return;
      const cur = Number.parseInt((inputEl.value || '0').replace(/_/g, ''), 16) >>> 0;
      const next = (cur ^ ((1 << meta.bit) >>> 0)) >>> 0;
      inputEl.value = '0x' + next.toString(16).toUpperCase().padStart(8, '0');
      runFaultDecode();
    });
  });

  // 2. Click Crashing PC -> ELF .symtab box to jump straight into Thumb Disassembly!
  stage.querySelector('#fault-pc-box')?.addEventListener('click', (e) => {
    if (e.altKey) return;
    if (data.pc_location?.symbol && appState.currentElfId) {
      openDisasmModal(data.pc_location.symbol, data.pc_location.address);
    }
  });

  // 3. Drag $MSP / $PSP pointer up & down the 8-word exception stack frame
  const svg = enhanced?.svg;
  const spHandle = stage.querySelector('#drag-sp-pointer');
  const spReadout = stage.querySelector('#sp-drag-readout');
  if (svg && spHandle) {
    let draggingSp = false;
    const setSpSlot = (idx) => {
      const clamped = Math.max(0, Math.min(7, idx));
      const dy = clamped * 36;
      spHandle.setAttribute('transform', `translate(0, ${dy})`);
      const w = frameWords[clamped];
      if (spReadout && w) {
        spReadout.textContent = clamped === 0
          ? `${spLabel}+0x00 (Aligned) → R0 · Crash PC at +0x18`
          : `Inspecting ${spLabel}${w.off} (${w.reg}: ${w.val}) — Shift = +${clamped * 4} B`;
      }
      stage.querySelectorAll('[data-stack-idx]').forEach((cell) => {
        const isCur = Number(cell.dataset.stackIdx) === clamped;
        cell.setAttribute('opacity', isCur ? '1' : '0.68');
      });
    };

    spHandle.addEventListener('pointerdown', (e) => {
      if (e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      draggingSp = true;
      spHandle.setPointerCapture?.(e.pointerId);
    });
    spHandle.addEventListener('pointermove', (e) => {
      if (!draggingSp) return;
      const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
      const slotIdx = Math.round((pt.y - 92) / 36);
      setSpSlot(slotIdx);
    });
    const endSp = () => {
      draggingSp = false;
    };
    spHandle.addEventListener('pointerup', endSp);
    spHandle.addEventListener('pointercancel', endSp);
    spHandle.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      setSpSlot(0);
    });
  }
}

function renderFaultResponse(data) {
  const resWrap = document.getElementById('fault-results');
  if (!resWrap) return;
  resWrap.classList.remove('hidden');

  renderFaultAutopsySvg(data);

  document.getElementById('fault-diagnosis-text').textContent = data.diagnosis;
  document.getElementById('fault-mmfsr').textContent = data.mmfsr_hex;
  document.getElementById('fault-bfsr').textContent = data.bfsr_hex;
  document.getElementById('fault-ufsr').textContent = data.ufsr_hex;
  document.getElementById('fault-hfsr-val').textContent = data.hfsr_hex;

  const metaItems = [];
  if (data.pc_location) {
    metaItems.push(`<div><span class="text-slate-400">Crash PC:</span> <strong class="text-sky-300">${escapeHtml(data.pc_location.display)}</strong></div>`);
  }
  if (data.exc_return_summary) {
    metaItems.push(`<div><span class="text-slate-400">LR Mode:</span> <strong class="text-teal-300">${escapeHtml(data.exc_return_summary)}</strong></div>`);
  } else if (data.lr_location) {
    metaItems.push(`<div><span class="text-slate-400">Caller LR:</span> <strong class="text-slate-200">${escapeHtml(data.lr_location.display)}</strong></div>`);
  }
  if (data.fault_address) {
    metaItems.push(`<div><span class="text-slate-400">Fault Addr:</span> <strong class="text-amber-300">${escapeHtml(data.fault_address)}</strong> <span class="text-slate-500">(${escapeHtml(data.fault_address_source || '')})</span></div>`);
  }
  document.getElementById('fault-context-box').innerHTML = metaItems.length
    ? metaItems.join('')
    : '<div class="text-slate-500">Provide PC, LR, or BFAR/MMFAR above to resolve crashing function &amp; fault address.</div>';

  const listEl = document.getElementById('fault-bits-list');
  if (!data.active_faults || data.active_faults.length === 0) {
    listEl.innerHTML = '<div class="rounded-lg bg-emerald-950/30 border border-emerald-500/35 p-4 text-xs font-mono text-emerald-300">No fault bits set in CFSR or HFSR.</div>';
    return;
  }

  listEl.innerHTML = data.active_faults
    .map((f) => {
      const badgeCls =
        f.severity === 'critical'
          ? 'bg-rose-500/20 text-rose-300 border-rose-500/50'
          : f.severity === 'warning'
            ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
            : 'bg-sky-500/20 text-sky-300 border-sky-500/40';
      return `
        <article class="rounded-lg bg-surface border border-hairline p-4 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 font-mono">
              <span class="px-2 py-0.5 rounded text-[11px] font-semibold border ${badgeCls}">${escapeHtml(f.register_group)}.${escapeHtml(f.name)}</span>
              <span class="text-xs text-slate-500">bit ${f.bit}</span>
            </div>
            <span class="text-xs font-semibold text-slate-200">${escapeHtml(f.summary)}</span>
          </div>
          <p class="text-xs text-slate-300 leading-relaxed"><strong class="text-slate-400">Likely Cause:</strong> ${escapeHtml(f.likely_cause)}</p>
          <p class="text-xs text-emerald-300/90 leading-relaxed"><strong class="text-emerald-400">Remediation:</strong> ${escapeHtml(f.remediation)}</p>
        </article>
      `;
    })
    .join('');
}

async function runFaultDecode() {
  clearFaultError();
  const payload = {
    cfsr: document.getElementById('fault-input-cfsr')?.value || '0x00000000',
    hfsr: document.getElementById('fault-input-hfsr')?.value || '0x00000000',
    mmfar: document.getElementById('fault-input-mmfar')?.value || null,
    bfar: document.getElementById('fault-input-bfar')?.value || null,
    pc: document.getElementById('fault-input-pc')?.value || null,
    lr: document.getElementById('fault-input-lr')?.value || null,
    elf_id: appState.currentElfId || null,
  };

  try {
    const res = await fetch('/api/v1/fault/decode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || `Decode failed (HTTP ${res.status})`);
    renderFaultResponse(data);
  } catch (err) {
    showFaultError(err.message || 'Failed to decode fault registers.');
  }
}

export function applyCrashPreset(presetKey) {
  const p = CRASH_PRESETS[presetKey];
  if (!p) return;
  document.getElementById('fault-input-cfsr').value = p.cfsr;
  document.getElementById('fault-input-hfsr').value = p.hfsr;
  document.getElementById('fault-input-mmfar').value = p.mmfar;
  document.getElementById('fault-input-bfar').value = p.bfar;
  document.getElementById('fault-input-pc').value = p.pc;
  document.getElementById('fault-input-lr').value = p.lr;
  runFaultDecode();
}

export function initFaultTab() {
  document.getElementById('btn-dismiss-fault-error')?.addEventListener('click', clearFaultError);
  document.getElementById('btn-decode-fault')?.addEventListener('click', runFaultDecode);

  // Pull Live Crash Dump from connected MCU / Mock Target (Phase 3D)
  document.getElementById('btn-fault-hw-pull')?.addEventListener('click', async () => {
    clearFaultError();
    const metaEl = document.getElementById('fault-hw-meta');
    try {
      const data = await hwPullCrashDump(appState.currentElfId || null);
      document.getElementById('fault-input-cfsr').value = data.cfsr;
      document.getElementById('fault-input-hfsr').value = data.hfsr;
      document.getElementById('fault-input-mmfar').value = data.mmfar;
      document.getElementById('fault-input-bfar').value = data.bfar;
      document.getElementById('fault-input-pc').value = data.stacked_pc || data.pc;
      document.getElementById('fault-input-lr').value = data.lr;
      if (metaEl) {
        metaEl.textContent = `⚡ Pulled from ${data.endpoint}${data.simulated ? ' [MOCK]' : ' [LIVE]'} · SP=${data.sp} · Halted PC=${data.pc}${data.stacked_pc ? ` · Stacked Crash PC=${data.stacked_pc}` : ''}`;
        metaEl.classList.remove('hidden');
      }
      renderFaultResponse(data.decoded);
    } catch (err) {
      showFaultError(err.message || 'Failed to pull crash dump from MCU.');
    }
  });

  document.querySelectorAll('[data-crash-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyCrashPreset(btn.dataset.crashPreset));
  });

  ['fault-input-cfsr', 'fault-input-hfsr', 'fault-input-mmfar', 'fault-input-bfar', 'fault-input-pc', 'fault-input-lr'].forEach((id) => {
    document.getElementById(id)?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runFaultDecode();
      }
    });
  });

  // Live HardFault Auto-Watchdog: automatically decodes the instant CFSR/HFSR triggers on MCU!
  let prevFaultState = false;
  window.addEventListener('workbench:hw-live-tick', (e) => {
    const pkt = e.detail;
    if (!pkt) return;
    const nowFault = Boolean(pkt.fault_detected);
    if (nowFault && !prevFaultState) {
      document.getElementById('fault-input-cfsr').value = pkt.cfsr || '0x00000000';
      document.getElementById('fault-input-hfsr').value = pkt.hfsr || '0x00000000';
      if (pkt.bfar && pkt.bfar !== '0x00000000') {
        document.getElementById('fault-input-bfar').value = pkt.bfar;
      }
      if (pkt.pcsr && pkt.pcsr !== '0x00000000') {
        document.getElementById('fault-input-pc').value = pkt.pcsr;
      }
      const metaEl = document.getElementById('fault-hw-meta');
      if (metaEl) {
        metaEl.textContent = `⚡ LIVE HARDFAULT AUTO-CAPTURED (${pkt.simulated ? 'MOCK' : 'STM32F411RE'}) · CFSR=${pkt.cfsr} · HFSR=${pkt.hfsr} · BFAR=${pkt.bfar}`;
        metaEl.classList.remove('hidden');
      }
      runFaultDecode();
    }
    prevFaultState = nowFault;
  });
}
