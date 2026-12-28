/**
 * Tab 3 Controller: Interrupt Vector Table Auditor.
 * Automatically consumes cached currentElfId (Tab 1) and currentSvdId (Tab 2)
 * without re-uploading, checks Thumb bit validity, and filters by handler status.
 */

import {
  appState,
  escapeHtml,
  formatExactBytes,
  formatHumanBytes,
  switchWorkbenchTab,
} from './app.js?v=31';
import { enhanceSchematicStage } from './schematic_engine.js?v=31';

let auditData = null;
let lastAuditedPair = null;
let statusFilter = 'ALL';

function showVectorError(message) {
  const banner = document.getElementById('vector-error-banner');
  const msgEl = document.getElementById('vector-error-message');
  if (banner && msgEl) {
    msgEl.textContent = message;
    banner.classList.remove('hidden');
    banner.focus();
  }
}

function clearVectorError() {
  document.getElementById('vector-error-banner')?.classList.add('hidden');
}

function renderStatusBadge(status) {
  if (status === 'custom') {
    return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 whitespace-nowrap">CUSTOM</span>';
  }
  if (status === 'default') {
    return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/30 whitespace-nowrap">DEFAULT</span>';
  }
  if (status === 'unassigned') {
    return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-800 text-slate-400 border border-slate-700 whitespace-nowrap">UNASSIGNED</span>';
  }
  return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/50 whitespace-nowrap">ANOMALY</span>';
}

function setStatusFilter(nextStatus) {
  statusFilter = nextStatus;
  document.querySelectorAll('.vec-filter-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.vecStatus === nextStatus);
  });
  renderVectorTable();
}

function renderVectorTable() {
  const tbody = document.getElementById('vector-table-body');
  if (!tbody || !auditData) return;

  const scope = document.getElementById('vec-scope-filter')?.value || 'ALL';
  const q = (document.getElementById('vec-search-input')?.value || '').trim().toLowerCase();

  const filtered = (auditData.entries || []).filter((entry) => {
    if (statusFilter !== 'ALL' && entry.status !== statusFilter) return false;
    if (scope === 'CORE' && entry.irq_number !== null) return false;
    if (scope === 'IRQ' && entry.irq_number === null) return false;
    if (scope === 'SVD_NAMED' && (entry.irq_number === null || !entry.peripheral)) return false;

    if (q) {
      const hay = [
        String(entry.index),
        entry.irq_number !== null ? `irq${entry.irq_number}` : 'core',
        entry.exception_name,
        entry.peripheral || '',
        entry.resolved_symbol || '',
        entry.raw_address,
        entry.handler_address || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="px-4 py-8 text-center text-slate-500">No vector entries match the current filter.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((entry) => {
      const irqCell = entry.irq_number === null
        ? '<span class="px-1.5 py-0.5 rounded text-[10px] bg-slate-800 text-slate-300 border border-slate-700">CORE</span>'
        : `<span class="text-sky-300">IRQ ${entry.irq_number}</span>`;

      const periphSub = entry.peripheral && entry.peripheral !== 'ARM_CORE'
        ? `<span class="ml-1.5 px-1.5 py-0.5 rounded text-[10px] bg-elevated border border-hairline text-slate-400">${escapeHtml(entry.peripheral)}</span>`
        : '';

      const thumbBadge = entry.raw_address === '0x00000000'
        ? ''
        : entry.thumb_bit_valid
          ? '<span class="ml-1.5 px-1 py-0.5 rounded text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/25" title="Thumb bit (bit 0) = 1">T=1</span>'
          : '<span class="ml-1.5 px-1 py-0.5 rounded text-[10px] bg-rose-500/20 text-rose-300 border border-rose-500/50 font-bold" title="Thumb bit (bit 0) = 0 — Invalid Cortex-M vector!">T=0!</span>';

      const symbolHtml = entry.resolved_symbol
        ? `<span class="${entry.status === 'custom' ? 'text-emerald-300 font-semibold' : 'text-slate-300'}">${escapeHtml(entry.resolved_symbol)}</span>`
        : '<span class="text-slate-600">—</span>';

      const warningHtml = entry.warning
        ? `<div class="mt-1 text-[11px] font-sans text-rose-300 leading-snug">${escapeHtml(entry.warning)}</div>`
        : '';

      const sizeHtml = entry.handler_size_bytes > 0
        ? `<span title="${formatExactBytes(entry.handler_size_bytes)}">${formatHumanBytes(entry.handler_size_bytes)}</span> <span class="text-slate-500 text-[11px]">(${formatExactBytes(entry.handler_size_bytes)})</span>`
        : '<span class="text-slate-600">—</span>';

      const rowBg = entry.status === 'anomaly' ? 'bg-rose-950/25 hover:bg-rose-950/40' : 'hover:bg-elevated/60';

      return `
        <tr draggable="true" data-drag-vec-idx="${entry.index}" title="Kéo dòng này thả vào sơ đồ NVIC bên trên để bắn ngắt mô phỏng!" class="${rowBg} transition-colors cursor-grab">
          <td class="px-3.5 py-2.5 text-slate-500 whitespace-nowrap">
            <button type="button" data-row-fire-idx="${entry.index}" class="mr-1 px-1 py-0.5 rounded bg-elevated hover:bg-sky-500/20 border border-hairline text-[10px] text-amber-300" title="Bắn ngắt mô phỏng trên sơ đồ NVIC">⚡</button>${entry.index}
          </td>
          <td class="px-3.5 py-2.5 whitespace-nowrap">${irqCell}</td>
          <td class="px-3.5 py-2.5 text-slate-100 whitespace-nowrap">
            <span class="font-medium">${escapeHtml(entry.exception_name)}</span>${periphSub}
          </td>
          <td class="px-3.5 py-2.5 whitespace-nowrap text-slate-300">
            ${escapeHtml(entry.raw_address)}${thumbBadge}
          </td>
          <td class="px-3.5 py-2.5 whitespace-nowrap text-sky-300/90">${escapeHtml(entry.handler_address || '—')}</td>
          <td class="px-3.5 py-2.5">
            ${symbolHtml}
            ${warningHtml}
          </td>
          <td class="px-3.5 py-2.5 text-right whitespace-nowrap text-slate-200">${sizeHtml}</td>
          <td class="px-3.5 py-2.5 whitespace-nowrap">${renderStatusBadge(entry.status)}</td>
        </tr>
      `;
    })
    .join('');

  // Wire row click-to-fire and drag-into-NVIC-Stage1
  tbody.querySelectorAll('[data-row-fire-idx]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = Number(btn.dataset.rowFireIdx);
      const entry = (auditData.entries || []).find((x) => x.index === idx);
      if (entry) {
        triggerVectorSimulation(auditData, entry);
        document.getElementById('vector-nvic-radar')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  });
  tbody.querySelectorAll('[data-drag-vec-idx]').forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', row.dataset.dragVecIdx || '');
      e.dataTransfer.effectAllowed = 'copy';
    });
  });
}

let activeSimEntry = null;
let simTimeout = null;
let stepTimers = [];
let thumbWhatIfOverride = null; // null | true (force T=1) | false (force T=0)

function renderNvicRadar(data, simState = null) {
  const container = document.getElementById('vector-nvic-radar');
  if (!container) return;

  const entries = data.entries || [];
  const highlights = [
    ...entries.filter((e) => e.status === 'anomaly'),
    ...entries.filter((e) => e.status === 'custom'),
    ...entries.filter((e) => e.status === 'default' && e.peripheral && e.peripheral !== 'ARM_CORE').slice(0, 3),
    ...entries.filter((e) => e.status === 'default').slice(0, 3),
  ]
    .filter((v, i, arr) => arr.findIndex((x) => x.index === v.index) === i)
    .slice(0, 8);

  const selectedEntry = (simState && entries.find((e) => e.index === simState.entryIndex)) || highlights[0] || entries[1] || null;
  const hasAnom = data.stats.anomalies > 0;

  const naturalFaulting = simState
    ? simState.mode === 'fault'
    : Boolean(selectedEntry && (!selectedEntry.thumb_bit_valid || selectedEntry.status === 'anomaly'));
  const isFaulting = thumbWhatIfOverride !== null ? !thumbWhatIfOverride : naturalFaulting;
  const isDefault = !isFaulting && (simState ? simState.mode === 'default' : Boolean(selectedEntry && selectedEntry.status === 'default'));
  const isValidBranch = !isFaulting;
  const activeStep = simState?.step || 0; // 0 = all lit, 1..4 = step debugger

  const mspDisplay = simState ? simState.msp : data.initial_sp;
  const baseRawInt = selectedEntry ? (Number.parseInt(selectedEntry.raw_address, 16) >>> 0) : 0;
  const displayRawInt = thumbWhatIfOverride === null
    ? baseRawInt
    : thumbWhatIfOverride
      ? ((baseRawInt | 1) >>> 0)
      : ((baseRawInt & ~1) >>> 0);
  const rawAddr = selectedEntry
    ? '0x' + displayRawInt.toString(16).toUpperCase().padStart(8, '0')
    : data.vector_table_base;
  const handlerAddr = selectedEntry ? (selectedEntry.handler_address || selectedEntry.raw_address) : '—';
  const symName = selectedEntry ? (selectedEntry.resolved_symbol || selectedEntry.exception_name) : '—';
  const excName = selectedEntry ? selectedEntry.exception_name : 'IRQ';
  const irqTag = selectedEntry ? (selectedEntry.irq_number === null ? `CORE #${selectedEntry.index}` : `IRQ ${selectedEntry.irq_number}`) : 'NVIC';
  const periphTag = selectedEntry?.peripheral || 'ARM_CORE';
  const thumbBitVal = isFaulting ? '0' : '1';
  const vtorOffsetHex = selectedEntry ? '0x' + (selectedEntry.index * 4).toString(16).toUpperCase().padStart(3, '0') : '0x000';

  const padsSvg = highlights
    .map((entry, idx) => {
      const px = 16 + idx * 116;
      const isSelected = selectedEntry && selectedEntry.index === entry.index;
      const color = entry.status === 'anomaly' ? '#FB7185' : entry.status === 'custom' ? '#2DD4BF' : '#38BDF8';
      return `
        <g data-trigger-idx="${entry.index}" class="cursor-pointer"
           data-tip-badge="VECTOR #${entry.index} · ${escapeHtml(entry.status.toUpperCase())}"
           data-tip-accent="${color}"
           data-tip-title="${escapeHtml(entry.exception_name)} → ${escapeHtml(entry.resolved_symbol || 'Unassigned')}"
           data-tip-body="${entry.thumb_bit_valid ? 'Địa chỉ handler hợp lệ (Bit 0 = 1). Click để bắn ngắt mô phỏng trên đường ống NVIC.' : 'LỖI NGHIÊM TRỌNG: Bit 0 = 0! Khi ngắt này xảy ra, Cortex-M sẽ lập tức sập HardFault (INVSTATE).'}"
           data-tip-metrics="Raw=${escapeHtml(entry.raw_address)} | Handler=${escapeHtml(entry.handler_address || '—')} | Size=${entry.handler_size_bytes || 0} B"
           data-tip-learn="thumb_bit"
           data-tip-hint="Click để bắn ngắt (hoặc kéo bất kỳ dòng nào từ bảng vào Stage 1)">
          <rect x="${px}" y="20" width="108" height="52" rx="5" fill="${isSelected ? '#162033' : '#0F172A'}" stroke="${isSelected ? '#F59E0B' : color}" stroke-width="${isSelected ? 2 : 1.2}" />
          <rect x="${px}" y="20" width="108" height="3" rx="1" fill="${color}" />
          <text x="${px + 8}" y="38" class="sch-mono" font-size="9" font-weight="700" fill="#F8FAFC">⚡ ${escapeHtml(entry.exception_name.slice(0, 10))}</text>
          <text x="${px + 8}" y="52" class="sch-sub" fill="#94A3B8">${entry.irq_number === null ? 'CORE ' + entry.index : 'IRQ ' + entry.irq_number}</text>
          <text x="${px + 100}" y="52" text-anchor="end" class="sch-mono" font-size="8.5" font-weight="700" fill="${color}">${entry.thumb_bit_valid ? 'T=1' : 'T=0!'}</text>
          <text x="${px + 8}" y="65" class="sch-sub" fill="#64748B">${escapeHtml(entry.raw_address)}</text>
        </g>
      `;
    })
    .join('');

  const s1Op = activeStep && activeStep < 1 ? '0.35' : '1';
  const s2Op = activeStep && activeStep < 2 ? '0.35' : '1';
  const s3Op = activeStep && activeStep < 3 ? '0.35' : '1';
  const validOpacity = activeStep && activeStep < 4 ? '0.25' : (isValidBranch ? '1' : '0.28');
  const faultOpacity = activeStep && activeStep < 4 ? '0.25' : (isFaulting ? '1' : '0.26');

  container.innerHTML = `
    <div class="svg-schematic-frame max-w-[1060px] mx-auto">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 420" role="img" aria-label="4-Stage Cortex-M NVIC Interrupt Pipeline and Thumb Bit 0 Gate Schematic">
        <defs>
          <filter id="vec-glow" x="-30%" y="-60%" width="160%" height="220%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        <!-- Corner Fiducials -->
        <g stroke="#334155" stroke-width="1" fill="none" opacity="0.55">
          <path d="M 8 16 V 8 H 16" /><path d="M 944 8 H 952 V 16" />
          <path d="M 8 404 V 412 H 16" /><path d="M 944 412 H 952 V 404" />
        </g>

        <!-- Top Interactive IRQ Trigger Strip -->
        ${padsSvg}

        <!-- Pipeline Bus Traces -->
        <!-- Stage 1 -> Stage 2 -->
        <path d="M 192 204 H 236" class="sch-trace" />
        <path d="M 192 204 H 236" class="sch-carrier" stroke="#38BDF8" />
        <path d="M 192 204 H 236" class="sch-packet sch-flow-fast" stroke="#38BDF8" filter="url(#vec-glow)" />
        <polygon points="228,200 235,204 228,208" fill="#38BDF8" />

        <!-- Stage 2 -> Stage 3 (Thumb Gate) -->
        <path d="M 412 204 H 458" class="sch-trace" />
        <path d="M 412 204 H 458" class="sch-carrier" stroke="${isFaulting ? '#FB7185' : '#F59E0B'}" />
        <path d="M 412 204 H 458" class="sch-packet sch-flow-fast" stroke="${isFaulting ? '#FB7185' : '#F59E0B'}" filter="url(#vec-glow)" />
        <polygon points="450,200 457,204 450,208" fill="${isFaulting ? '#FB7185' : '#F59E0B'}" />

        <!-- Branch A: Valid T=1 -> Stage 4A (ISR Handler) -->
        <g id="path-valid-isr" opacity="${validOpacity}">
          <path d="M 566 204 H 612 V 164 H 656" class="sch-trace" />
          <path d="M 566 204 H 612 V 164 H 656" class="sch-carrier" stroke="${isDefault ? '#F59E0B' : '#2DD4BF'}" />
          ${isValidBranch ? `<path d="M 566 204 H 612 V 164 H 656" class="sch-packet sch-flow-fast" stroke="${isDefault ? '#F59E0B' : '#2DD4BF'}" filter="url(#vec-glow)" />` : ''}
          <polygon points="648,160 655,164 648,168" fill="${isDefault ? '#F59E0B' : '#2DD4BF'}" />
          <text x="612" y="152" text-anchor="middle" class="sch-bus" fill="${isDefault ? '#F59E0B' : '#2DD4BF'}">T=1 OK</text>
        </g>

        <!-- Branch B: Anomaly T=0! -> Stage 4B (HardFault) -->
        <g id="path-hardfault" opacity="${faultOpacity}">
          <path d="M 512 258 V 324 H 656" class="sch-trace" />
          <path d="M 512 258 V 324 H 656" class="sch-carrier" stroke="#FB7185" />
          ${isFaulting ? `<path d="M 512 258 V 324 H 656" class="sch-packet sch-flow-fast" stroke="#FB7185" filter="url(#vec-glow)" />` : ''}
          <polygon points="648,320 655,324 648,328" fill="#FB7185" />
          <text x="584" y="314" text-anchor="middle" class="sch-bus" fill="#FB7185">⚡ BIT 0 = 0 FAULT</text>
        </g>

        <!-- STAGE 1: PERIPHERAL IRQ (Drop Target for ANY Vector Table Row) -->
        <g id="stage-irq" opacity="${s1Op}"
           data-tip-badge="STAGE 01 · INTERRUPT REQUEST" data-tip-accent="#38BDF8"
           data-tip-title="Peripheral IRQ Trigger (${escapeHtml(excName)})"
           data-tip-body="Ngoại vi bật cờ ngắt (Interrupt Pending) gửi lên NVIC. Bạn có thể KÉO BẤT KỲ DÒNG NÀO từ bảng Vector Table bên dưới thả trực tiếp vào hộp này!"
           data-tip-metrics="Source=${escapeHtml(irqTag)} | Peripheral=${escapeHtml(periphTag)}"
           data-tip-hint="Kéo thả bất kỳ dòng nào trong bảng vào đây!">
          <rect x="16" y="128" width="176" height="152" rx="8" fill="#0F172A" stroke="#38BDF8" stroke-width="${activeStep === 1 ? 2.8 : 1.5}" />
          <rect x="16" y="128" width="176" height="4" rx="2" fill="#38BDF8" />
          <text x="28" y="150" class="sch-sub" fill="#38BDF8">STAGE 01 · SOURCE</text>
          <text x="28" y="170" class="sch-title" fill="#F8FAFC">PERIPHERAL IRQ</text>
          <rect x="28" y="182" width="152" height="44" rx="4" fill="#090D16" stroke="#334155" stroke-width="1" />
          <text x="104" y="200" text-anchor="middle" class="sch-sec" fill="#F8FAFC">${escapeHtml(excName.slice(0, 16))}</text>
          <text x="104" y="216" text-anchor="middle" class="sch-rail" fill="#38BDF8">${escapeHtml(irqTag)} · ${escapeHtml(periphTag.slice(0, 10))}</text>
          <text x="28" y="248" class="sch-rail" fill="#94A3B8">CLICK PAD OR DRAG ROW</text>
          <text x="28" y="264" class="sch-rail" fill="#2DD4BF">DROP HERE TO FIRE IRQ</text>
        </g>

        <!-- STAGE 2: NVIC & VECTOR TABLE FETCH -->
        <g id="stage-nvic" opacity="${s2Op}"
           data-tip-badge="STAGE 02 · VECTOR TABLE LOOKUP" data-tip-accent="#F59E0B"
           data-tip-title="NVIC Vector Fetch (VTOR + 4 × Index)"
           data-tip-body="Phần cứng NVIC tự tính địa chỉ ô vector = VTOR + (Index × 4), đọc word 32-bit địa chỉ hàm ISR, đồng thời đẩy 8 thanh ghi (32 byte) xuống ngăn xếp MSP."
           data-tip-metrics="VTOR=${escapeHtml(data.vector_table_base)} | Offset=+${vtorOffsetHex} | MSP=${escapeHtml(mspDisplay)}"
           data-tip-learn="thumb_bit">
          <rect x="236" y="128" width="176" height="152" rx="8" fill="#0F172A" stroke="${activeStep === 2 ? '#F59E0B' : '#334155'}" stroke-width="${activeStep === 2 ? 2.5 : 1.5}" />
          <rect x="236" y="128" width="176" height="4" rx="2" fill="#F59E0B" />
          <text x="248" y="150" class="sch-sub" fill="#F59E0B">STAGE 02 · NVIC FETCH</text>
          <text x="248" y="170" class="sch-title" fill="#F8FAFC">VECTOR LOOKUP</text>
          <rect x="248" y="182" width="152" height="84" rx="4" fill="#090D16" stroke="#334155" stroke-width="1" />
          <text x="256" y="199" class="sch-sub" fill="#94A3B8">VTOR BASE</text>
          <text x="392" y="199" text-anchor="end" class="sch-rail" fill="#38BDF8">${escapeHtml(data.vector_table_base)}</text>
          <text x="256" y="218" class="sch-sub" fill="#94A3B8">RAW ENTRY</text>
          <text x="392" y="218" text-anchor="end" class="sch-rail" fill="${isFaulting ? '#FB7185' : '#F8FAFC'}" font-weight="700">${escapeHtml(rawAddr)}</text>
          <text x="256" y="237" class="sch-sub" fill="#94A3B8">ACTIVE MSP</text>
          <text x="392" y="237" text-anchor="end" class="sch-rail" fill="#2DD4BF">${escapeHtml(mspDisplay)}</text>
          <text x="256" y="256" class="sch-sub" fill="#94A3B8">LSB THUMB</text>
          <text x="392" y="256" text-anchor="end" class="sch-rail" fill="${isFaulting ? '#FB7185' : '#2DD4BF'}" font-weight="700">BIT 0 = ${thumbBitVal}</text>
        </g>

        <!-- STAGE 3: INTERACTIVE DIAMOND DECISION GATE (CLICK TO FLIP THUMB BIT T=1 <-> T=0!) -->
        <g id="stage-thumb-gate" data-thumb-toggle="1" opacity="${s3Op}" class="cursor-pointer"
           data-tip-badge="STAGE 03 · INTERACTIVE THUMB GATE" data-tip-accent="${isFaulting ? '#FB7185' : '#2DD4BF'}"
           data-tip-title="Kiểm tra Thumb Bit (Bit 0 = ${thumbBitVal}) — Click để đảo thử!"
           data-tip-body="ARM Cortex-M CHỈ chạy tập lệnh Thumb (không hỗ trợ ARM 32-bit cổ điển). Mọi địa chỉ trong bảng vector phải là số LẺ (Bit 0 = 1). Bấm vào hình thoi này để tự thử gạt T=1 ↔ T=0!"
           data-tip-metrics="Raw=${escapeHtml(rawAddr)} | Chế độ=${thumbWhatIfOverride !== null ? 'WHAT-IF OVERRIDE' : 'Dữ liệu ELF thật'}"
           data-tip-learn="thumb_bit"
           data-tip-hint="Click để đảo Bit 0 (T=1 ↔ T=0) xem luồng HardFault!">
          <polygon points="512,146 572,204 512,262 452,204" fill="#0F172A" stroke="${isFaulting ? '#FB7185' : '#2DD4BF'}" stroke-width="${activeStep === 3 ? 3 : 2.2}" class="${isFaulting ? 'sch-fault-pulse' : ''}" />
          <text x="512" y="191" text-anchor="middle" class="sch-sub" fill="#94A3B8">BIT 0 GATE</text>
          <text x="512" y="207" text-anchor="middle" class="sch-sec" fill="${isFaulting ? '#FB7185' : '#2DD4BF'}">T = ${thumbBitVal}?</text>
          <text x="512" y="221" text-anchor="middle" class="sch-mono" font-size="7" font-weight="700" fill="#F59E0B">⇄ CLICK FLIP</text>
        </g>

        <!-- STAGE 4A: VALID ISR HANDLER + STACK PUSH -->
        <g id="stage-valid-isr" opacity="${validOpacity}"
           data-tip-badge="STAGE 04A · VALID EXECUTION" data-tip-accent="#2DD4BF"
           data-tip-title="Thực thi ISR (${escapeHtml(symName)})"
           data-tip-body="Bit 0 = 1 hợp lệ! CPU xóa bit 0 (PC = raw & ~1), nạp EXC_RETURN = 0xFFFFFFF9 vào LR, và nhảy vào hàm ISR. Khi ISR kết thúc (BX LR), phần cứng tự pop 8 thanh ghi trả lại main()."
           data-tip-metrics="PC=${escapeHtml(handlerAddr)} | Size=${selectedEntry?.handler_size_bytes || 0} B"
           data-tip-learn="stack_frame">
          <rect x="656" y="100" width="288" height="128" rx="8" fill="#0F172A" stroke="${isDefault ? '#F59E0B' : '#2DD4BF'}" stroke-width="${isValidBranch ? 2 : 1}" />
          <rect x="656" y="100" width="5" height="128" rx="2" fill="${isDefault ? '#F59E0B' : '#2DD4BF'}" />
          <text x="672" y="122" class="sch-sub" fill="${isDefault ? '#F59E0B' : '#2DD4BF'}">STAGE 04A · ${isDefault ? 'WEAK ALIAS LOOP' : 'VALID THUMB EXECUTION'}</text>
          <text x="672" y="142" class="sch-title" fill="#F8FAFC">${isDefault ? 'DEFAULT_HANDLER (while 1)' : 'ISR HANDLER + PUSH (-32B)'}</text>
          <rect x="672" y="152" width="256" height="62" rx="4" fill="#090D16" stroke="#334155" stroke-width="1" />
          <text x="682" y="170" class="sch-sec" font-size="10.5" fill="${isDefault ? '#F59E0B' : '#2DD4BF'}">${escapeHtml(symName.slice(0, 28))}</text>
          <text x="682" y="188" class="sch-rail" fill="#CBD5E1">PC = ${escapeHtml(handlerAddr)} (raw &amp; ~1)</text>
          <text x="682" y="204" class="sch-rail" fill="#94A3B8">Size: ${selectedEntry?.handler_size_bytes || 0} B · EXC_RETURN 0xFFFFFFF9</text>
        </g>

        <!-- STAGE 4B: HARDFAULT ESCALATION -->
        <g id="stage-hardfault" opacity="${faultOpacity}" class="${isFaulting ? 'sch-fault-pulse' : ''}"
           data-tip-badge="STAGE 04B · FAULT ESCALATION" data-tip-accent="#FB7185"
           data-tip-title="⚡ HardFault (UFSR.INVSTATE = 1)"
           data-tip-body="CPU đọc địa chỉ chẵn (Bit 0 = 0), lập tức kích hoạt UsageFault (CFSR bit 17 = INVSTATE) và leo thang thành HardFault (HFSR.FORCED = 1)."
           data-tip-metrics="CFSR=0x00020000 | HFSR=0x40000000"
           data-tip-learn="thumb_bit">
          <rect x="656" y="256" width="288" height="128" rx="8" fill="#1F0B14" stroke="#FB7185" stroke-width="${isFaulting ? 2.2 : 1}" />
          <rect x="656" y="256" width="5" height="128" rx="2" fill="#FB7185" />
          <text x="672" y="278" class="sch-sub" fill="#FB7185">STAGE 04B · EXCEPTION ESCALATION</text>
          <text x="672" y="298" class="sch-title" fill="#FDA4AF">⚡ HARDFAULT (INVSTATE=1)</text>
          <rect x="672" y="308" width="256" height="62" rx="4" fill="#090D16" stroke="#FB7185" stroke-opacity="0.55" stroke-width="1" />
          <text x="682" y="326" class="sch-rail" fill="#FDA4AF">Fetched ${escapeHtml(rawAddr)} → Bit 0 = 0!</text>
          <text x="682" y="344" class="sch-rail" fill="#F8FAFC">Cortex-M refuses ARM-mode jump</text>
          <text x="682" y="360" class="sch-rail" fill="#94A3B8">Fix: Add .thumb_func on ASM handler</text>
        </g>

        <!-- Bottom Telemetry Status Pill + Step-by-Step Trigger Button -->
        <g id="nvic-telemetry-bar">
          <rect x="16" y="328" width="332" height="56" rx="6" fill="#0F172A" stroke="#334155" stroke-width="1.2" />
          <text x="30" y="348" class="sch-sub" fill="#94A3B8">VECTOR AUDIT SUMMARY (${escapeHtml(data.vector_section)})</text>
          <text x="30" y="370" class="sch-mono" font-size="10.5" font-weight="700">
            <tspan fill="#2DD4BF">${data.stats.custom_handlers} CUSTOM</tspan>
            <tspan fill="#334155"> · </tspan>
            <tspan fill="#38BDF8">${data.stats.default_handlers} DEF</tspan>
            <tspan fill="#334155"> · </tspan>
            <tspan fill="#94A3B8">${data.stats.unassigned_zero ?? 0} EMPTY</tspan>
            <tspan fill="#334155"> · </tspan>
            <tspan fill="${hasAnom ? '#FB7185' : '#2DD4BF'}">${data.stats.anomalies} ANOM</tspan>
          </text>
          <g id="btn-nvic-step-play" class="cursor-pointer"
             data-tip-badge="DEBUGGER · CLOCK STEP" data-tip-accent="#F59E0B"
             data-tip-title="Chạy từng bước (Step 1 → 2 → 3 → 4)"
             data-tip-body="Mô phỏng chậm từng chu kỳ phần cứng: 1) Ngoại vi báo ngắt → 2) NVIC đọc VTOR → 3) Kiểm tra Bit 0 → 4) Nhảy vào ISR hoặc HardFault.">
            <rect x="358" y="328" width="122" height="56" rx="6" fill="#172033" stroke="#F59E0B" stroke-width="1.4" />
            <text x="419" y="352" text-anchor="middle" class="sch-sec" font-size="10.5" fill="#FBBF24">▶ STEP 1→4</text>
            <text x="419" y="369" text-anchor="middle" class="sch-sub" fill="#94A3B8">${thumbWhatIfOverride !== null ? 'WHAT-IF ON' : 'SLOW CYCLE'}</text>
          </g>
        </g>
      </svg>
    </div>
  `;

  enhanceSchematicStage(container, {
    title: `4-Stage NVIC Interrupt Pipeline · ${excName}`,
  });

  // Top 8 pad clicks
  container.querySelectorAll('[data-trigger-idx]').forEach((g) => {
    g.addEventListener('click', (e) => {
      if (e.altKey) return;
      thumbWhatIfOverride = null;
      const idx = Number(g.dataset.triggerIdx);
      const entry = entries.find((item) => item.index === idx);
      if (entry) triggerVectorSimulation(data, entry);
    });
  });

  // Interactive Stage 03 Diamond: Flip Thumb Bit 0 (T=1 <-> T=0) live!
  container.querySelector('[data-thumb-toggle]')?.addEventListener('click', (e) => {
    if (e.altKey || !selectedEntry) return;
    e.stopPropagation();
    thumbWhatIfOverride = isFaulting ? true : false;
    const statusEl = document.getElementById('vec-sim-status');
    if (statusEl) {
      statusEl.textContent = thumbWhatIfOverride
        ? `[WHAT-IF] Đã sửa thử Bit 0 = 1 cho ${selectedEntry.exception_name} → luồng chuyển sang STAGE 04A (Valid ISR)!`
        : `[WHAT-IF] Đã phá thử Bit 0 = 0 cho ${selectedEntry.exception_name} → CPU lập tức sập STAGE 04B (HARDFAULT INVSTATE)!`;
    }
    renderNvicRadar(data, {
      entryIndex: selectedEntry.index,
      mode: thumbWhatIfOverride ? (selectedEntry.status === 'default' ? 'default' : 'custom') : 'fault',
      msp: mspDisplay,
    });
  });

  // Step-by-Step 1 -> 2 -> 3 -> 4 playback
  container.querySelector('#btn-nvic-step-play')?.addEventListener('click', (e) => {
    if (e.altKey || !selectedEntry) return;
    e.stopPropagation();
    stepTimers.forEach((t) => clearTimeout(t));
    stepTimers = [];
    const statusEl = document.getElementById('vec-sim-status');
    const baseSp = Number.parseInt(data.initial_sp, 16) >>> 0;
    const stackedSp = '0x' + ((baseSp - 32) >>> 0).toString(16).toUpperCase().padStart(8, '0');
    const modeNow = isFaulting ? 'fault' : selectedEntry.status === 'default' ? 'default' : 'custom';
    const msgs = [
      `Step 1/4: Ngoại vi ${selectedEntry.exception_name} kích hoạt cờ Pending gửi lên NVIC…`,
      `Step 2/4: NVIC đọc địa chỉ ${rawAddr} tại VTOR + ${vtorOffsetHex} và chuẩn bị đẩy Stack (-32 B)…`,
      `Step 3/4: Bộ giải mã kiểm tra LSB Thumb Bit 0 → T = ${thumbBitVal}!`,
      isFaulting
        ? `Step 4/4: ⚡ Bit 0 = 0! Cortex-M từ chối nhảy và kích hoạt HARDFAULT (UFSR.INVSTATE=1)!`
        : `Step 4/4: ✓ Bit 0 = 1 hợp lệ! Đẩy 8 thanh ghi (MSP=${stackedSp}) → thực thi ${symName}.`,
    ];
    [1, 2, 3, 4].forEach((stepNum, i) => {
      stepTimers.push(
        setTimeout(() => {
          if (statusEl) statusEl.textContent = msgs[i];
          renderNvicRadar(data, {
            entryIndex: selectedEntry.index,
            mode: modeNow,
            msp: stepNum >= 2 ? stackedSp : data.initial_sp,
            step: stepNum,
          });
        }, i * 750)
      );
    });
  });

  // Drop ANY Vector Table row onto the NVIC stage to simulate it!
  const dropZone = container.querySelector('.svg-schematic-frame');
  const stageIrq = container.querySelector('#stage-irq');
  if (dropZone) {
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      stageIrq?.classList.add('vec-drop-active');
    });
    dropZone.addEventListener('dragleave', () => {
      stageIrq?.classList.remove('vec-drop-active');
    });
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      stageIrq?.classList.remove('vec-drop-active');
      const idx = Number(e.dataTransfer.getData('text/plain'));
      const entry = entries.find((item) => item.index === idx);
      if (entry) {
        thumbWhatIfOverride = null;
        triggerVectorSimulation(data, entry);
      }
    });
  }
}

function triggerVectorSimulation(data, entry) {
  if (simTimeout) clearTimeout(simTimeout);
  activeSimEntry = entry;

  const baseSp = Number.parseInt(data.initial_sp, 16) >>> 0;
  const stackedSp = '0x' + ((baseSp - 32) >>> 0).toString(16).toUpperCase().padStart(8, '0');
  const statusEl = document.getElementById('vec-sim-status');

  if (entry.status === 'anomaly' || !entry.thumb_bit_valid) {
    renderNvicRadar(data, {
      entryIndex: entry.index,
      mode: 'fault',
      msp: stackedSp,
      pc: entry.raw_address,
      title: 'HARDFAULT!',
      detail: 'CFSR.INVSTATE=1 (Bit 0 = 0)',
    });
    if (statusEl) {
      statusEl.textContent = `FAULT on ${entry.exception_name}: Fetched ${entry.raw_address} (Thumb bit 0 = 0) → UsageFault INVSTATE escalated to HardFault!`;
    }
    setStatusFilter('anomaly');
  } else if (entry.status === 'default') {
    renderNvicRadar(data, {
      entryIndex: entry.index,
      mode: 'default',
      msp: stackedSp,
      pc: entry.handler_address || entry.raw_address,
      title: 'DEFAULT LOOP',
      detail: 'Default_Handler (while(1))',
    });
    if (statusEl) {
      statusEl.textContent = `Triggered ${entry.exception_name}: Stacked MSP (${stackedSp}) → jumped to weak Default_Handler (${entry.handler_address}).`;
    }
    setStatusFilter('default');
  } else {
    renderNvicRadar(data, {
      entryIndex: entry.index,
      mode: 'custom',
      msp: stackedSp,
      pc: entry.handler_address || entry.raw_address,
      title: 'EXEC ISR',
      detail: `${(entry.resolved_symbol || entry.exception_name).slice(0, 22)}`,
    });
    if (statusEl) {
      statusEl.textContent = `Triggered ${entry.exception_name}: Stacked 8 regs (${data.initial_sp} → ${stackedSp}), Thumb T=1 OK → executing ${entry.resolved_symbol} (${entry.handler_size_bytes} B).`;
    }
    setStatusFilter('custom');
    simTimeout = setTimeout(() => {
      renderNvicRadar(data, {
        entryIndex: entry.index,
        mode: 'custom',
        msp: data.initial_sp,
        pc: '0xFFFFFFF9',
        title: 'EXC_RETURN',
        detail: 'Unstacked MSP · Returned OK',
      });
    }, 1800);
  }
}

function renderAuditResponse(data) {
  auditData = data;
  document.getElementById('vector-empty-state')?.classList.add('hidden');
  document.getElementById('vector-results')?.classList.remove('hidden');

  renderNvicRadar(data);

  document.getElementById('vec-meta-section').textContent = data.vector_section;
  document.getElementById('vec-meta-base').textContent = data.vector_table_base;
  document.getElementById('vec-meta-sp').textContent = data.initial_sp;

  document.getElementById('vec-stat-total').textContent = String(data.stats.total_entries);
  document.getElementById('vec-stat-custom').textContent = String(data.stats.custom_handlers);
  document.getElementById('vec-stat-default').textContent = String(data.stats.default_handlers);
  document.getElementById('vec-stat-unassigned').textContent = String(data.stats.unassigned_zero);
  document.getElementById('vec-stat-anomalies').textContent = String(data.stats.anomalies);

  const anomCard = document.getElementById('vec-card-anomaly');
  if (anomCard) {
    anomCard.classList.toggle('border-rose-500/60', data.stats.anomalies > 0);
    anomCard.classList.toggle('bg-rose-950/25', data.stats.anomalies > 0);
  }

  renderVectorTable();
}

async function runAudit() {
  clearVectorError();
  if (!appState.currentElfId || !appState.currentSvdId) return;

  const btn = document.getElementById('btn-run-vector-audit');
  const prevHtml = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Auditing…';

  try {
    const res = await fetch('/api/v1/vector/audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        elf_id: appState.currentElfId,
        svd_id: appState.currentSvdId,
      }),
    });
    const payload = await res.json();
    if (!res.ok) {
      throw new Error(payload.detail || `Vector audit failed with HTTP ${res.status}`);
    }
    lastAuditedPair = `${appState.currentElfId}:${appState.currentSvdId}`;
    renderAuditResponse(payload);
  } catch (err) {
    showVectorError(err.message || 'Failed to run Interrupt Vector Table Audit.');
  } finally {
    btn.innerHTML = prevHtml;
    btn.disabled = !(appState.currentElfId && appState.currentSvdId);
  }
}

export function onVectorArtifactsChanged(tabJustOpened = false) {
  const elfPill = document.getElementById('vector-elf-pill');
  const svdPill = document.getElementById('vector-svd-pill');
  const runBtn = document.getElementById('btn-run-vector-audit');

  if (elfPill) {
    if (appState.currentElfId) {
      const fname = appState.currentElfData?.filename || appState.currentElfId;
      elfPill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-sky-500/10 border border-sky-500/35 text-sky-300';
      elfPill.textContent = `ELF ready: ${fname} (${appState.currentElfId})`;
    } else {
      elfPill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-elevated border border-hairline text-slate-400';
      elfPill.textContent = 'ELF: not loaded';
    }
  }

  if (svdPill) {
    if (appState.currentSvdId) {
      svdPill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-teal-500/10 border border-teal-500/35 text-teal-300';
      svdPill.textContent = `SVD ready: ${appState.currentSvdId}`;
    } else {
      svdPill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-elevated border border-hairline text-slate-400';
      svdPill.textContent = 'SVD: not loaded';
    }
  }

  const ready = Boolean(appState.currentElfId && appState.currentSvdId);
  if (runBtn) runBtn.disabled = !ready;

  // Auto-run audit smoothly whenever the user opens Tab 3 with a fresh ELF+SVD pair!
  const pairKey = `${appState.currentElfId}:${appState.currentSvdId}`;
  if (ready && (tabJustOpened || appState.activeTab === 'vector') && pairKey !== lastAuditedPair) {
    runAudit();
  }
}

export function initVectorTab() {
  document.getElementById('btn-dismiss-vector-error')?.addEventListener('click', clearVectorError);
  document.getElementById('btn-run-vector-audit')?.addEventListener('click', runAudit);
  document.getElementById('btn-goto-elf-tab')?.addEventListener('click', () => switchWorkbenchTab('elf'));
  document.getElementById('btn-goto-svd-tab')?.addEventListener('click', () => switchWorkbenchTab('svd'));

  document.querySelectorAll('.vec-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => setStatusFilter(btn.dataset.vecStatus || 'ALL'));
  });

  document.querySelectorAll('.vec-stat-card').forEach((card) => {
    card.addEventListener('click', () => setStatusFilter(card.dataset.vecCard || 'ALL'));
  });

  document.getElementById('vec-scope-filter')?.addEventListener('change', renderVectorTable);
  document.getElementById('vec-search-input')?.addEventListener('input', renderVectorTable);

  // Realtime NVIC ICSR / ISPR / IABR live status updates without clobbering zoom/pan
  window.addEventListener('workbench:hw-live-tick', (e) => {
    const pkt = e.detail;
    if (!pkt) return;
    const statusEl = document.getElementById('vec-sim-status');
    const stageIrq = document.querySelector('#vector-nvic-radar #stage-irq rect');
    const vectActive = pkt.vect_active || 0;
    const actList = (pkt.active_irqs || []).map((n) => `IRQ${n}`).join(', ') || 'none';
    const pendList = (pkt.pending_irqs || []).map((n) => `IRQ${n}`).join(', ') || 'none';
    if (statusEl) {
      const activeDesc = vectActive === 0
        ? 'Thread Mode (main)'
        : vectActive === 15
          ? 'SysTick (#15)'
          : vectActive >= 16
            ? `IRQ ${vectActive - 16} (Vector #${vectActive})`
            : `Core Exception #${vectActive}`;
      statusEl.textContent = `[LIVE NVIC] Active: ${activeDesc} · IABR: [${actList}] · Pending ISPR: [${pendList}]`;
    }
    if (stageIrq) {
      stageIrq.setAttribute('stroke', vectActive > 0 ? '#2DD4BF' : (pkt.pending_irqs?.length ? '#F59E0B' : '#38BDF8'));
    }
  });

  onVectorArtifactsChanged(false);
}
