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
} from './app.js';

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
        <tr class="${rowBg} transition-colors">
          <td class="px-3.5 py-2.5 text-slate-500">${entry.index}</td>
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
}

let activeSimEntry = null;
let simTimeout = null;

function renderNvicRadar(data, simState = null) {
  const container = document.getElementById('vector-nvic-radar');
  if (!container) return;

  // Map 8 key vectors directly onto the 8 photographed circular solder pads of nvic_core_board.jpg (1600x900)
  const entries = data.entries || [];
  const highlights = [
    ...entries.filter((e) => e.status === 'anomaly'),
    ...entries.filter((e) => e.status === 'custom'),
    ...entries.filter((e) => e.status === 'default' && e.peripheral && e.peripheral !== 'ARM_CORE').slice(0, 3),
    ...entries.filter((e) => e.status === 'default').slice(0, 3),
  ]
    .filter((v, i, arr) => arr.findIndex((x) => x.index === v.index) === i)
    .slice(0, 8);

  const pads = [
    { px: 800, py: 52, lx: 800, ly: 108, tx: 800, ty: 316 },      // 12:00
    { px: 1188, py: 76, lx: 1338, ly: 82, tx: 944, ty: 316 },     // 1:30
    { px: 1340, py: 450, lx: 1475, ly: 450, tx: 944, ty: 450 },   // 3:00
    { px: 1188, py: 824, lx: 1338, ly: 824, tx: 944, ty: 584 },   // 4:30
    { px: 800, py: 848, lx: 800, ly: 790, tx: 800, ty: 584 },     // 6:00
    { px: 412, py: 824, lx: 262, ly: 824, tx: 656, ty: 584 },     // 7:30
    { px: 260, py: 450, lx: 125, ly: 450, tx: 656, ty: 450 },     // 9:00
    { px: 412, py: 76, lx: 262, ly: 82, tx: 656, ty: 316 },       // 10:30
  ];

  const hasAnom = data.stats.anomalies > 0;
  const isFaulting = simState?.mode === 'fault';
  const isExec = simState?.mode === 'custom';
  const isStall = simState?.mode === 'default';

  const coreColor = isFaulting
    ? '#f43f5e'
    : isStall
      ? '#f59e0b'
      : isExec
        ? '#10b981'
        : hasAnom
          ? '#f43f5e'
          : '#10b981';

  const nodesSvg = highlights
    .map((entry, idx) => {
      const pad = pads[idx];
      const isActivePad = simState && simState.entryIndex === entry.index;
      const color =
        entry.status === 'anomaly'
          ? '#f43f5e'
          : entry.status === 'custom'
            ? '#10b981'
            : '#38bdf8';
      const animCls =
        entry.status === 'anomaly' || isActivePad
          ? entry.status === 'anomaly'
            ? 'anim-alert-beacon'
            : 'anim-bus-amber'
          : 'anim-bus-flow';

      return `
        <g data-trigger-idx="${entry.index}" class="cursor-pointer">
          <line x1="${pad.px}" y1="${pad.py}" x2="${pad.tx}" y2="${pad.ty}" stroke="${color}" stroke-width="${isActivePad ? 6 : 3}" stroke-opacity="${isActivePad ? 1 : 0.75}" class="${animCls}" />
          <circle cx="${pad.px}" cy="${pad.py}" r="${isActivePad ? 38 : 30}" fill="${color}" fill-opacity="${isActivePad ? 0.45 : 0.25}" stroke="${color}" stroke-width="${isActivePad ? 4 : 2.5}" class="${entry.status === 'anomaly' ? 'anim-alert-beacon' : ''}" />
          <text x="${pad.px}" y="${pad.py + 5}" text-anchor="middle" fill="#f8fafc" font-family="JetBrains Mono, monospace" font-size="14" font-weight="700">${escapeHtml(entry.irq_number === null ? 'C' + entry.index : 'Q' + entry.irq_number)}</text>
          <rect x="${pad.lx - 102}" y="${pad.ly - 20}" width="204" height="40" rx="6" fill="#090d16" fill-opacity="0.9" stroke="${isActivePad ? '#fbbf24' : color}" stroke-width="1.5" />
          <text x="${pad.lx}" y="${pad.ly - 2}" text-anchor="middle" fill="#f8fafc" font-family="JetBrains Mono, monospace" font-size="13" font-weight="700">⚡ ${escapeHtml(entry.exception_name.slice(0, 12))}</text>
          <text x="${pad.lx}" y="${pad.ly + 14}" text-anchor="middle" fill="${color}" font-family="JetBrains Mono, monospace" font-size="11">${escapeHtml(entry.raw_address)} ${entry.thumb_bit_valid ? 'T=1' : 'T=0!'}</text>
        </g>
      `;
    })
    .join('');

  const mspDisplay = simState ? simState.msp : data.initial_sp;
  const pcDisplay = simState ? simState.pc : data.vector_table_base;
  const stateTitle = simState ? simState.title : hasAnom ? `${data.stats.anomalies} ANOMALY` : 'NVIC READY';
  const stateDetail = simState ? simState.detail : 'Click any pad to trigger IRQ';

  container.innerHTML = `
    <div class="pcb-sim-frame max-w-[1000px] mx-auto">
      <img src="/static/img/nvic_core_board.jpg" alt="ARM Cortex-M NVIC Interrupt Controller silicon board" class="pcb-sim-photo" />
      <svg viewBox="0 0 1600 900" class="pcb-sim-svg" role="img" aria-label="Interactive Cortex-M NVIC Interrupt Trigger and HardFault Simulator">
        <!-- Concentric PCB Ring Alert/Activity Glow -->
        <circle cx="800" cy="450" r="286" fill="none" stroke="${coreColor}" stroke-width="${isFaulting ? 8 : 3.5}" stroke-opacity="${isFaulting ? 0.9 : 0.35}" class="${isFaulting ? 'anim-alert-beacon' : 'anim-core-pulse'}" />
        ${nodesSvg}
        <!-- Center NVIC Silicon Die Readout -->
        <rect x="660" y="320" width="280" height="260" rx="14" fill="#090d16" fill-opacity="0.78" stroke="${coreColor}" stroke-width="3" />
        <text x="800" y="376" text-anchor="middle" fill="${coreColor}" font-family="JetBrains Mono, monospace" font-size="22" font-weight="700">${escapeHtml(stateTitle)}</text>
        <text x="800" y="422" text-anchor="middle" fill="#f8fafc" font-family="JetBrains Mono, monospace" font-size="17">MSP ${escapeHtml(mspDisplay)}</text>
        <text x="800" y="456" text-anchor="middle" fill="#38bdf8" font-family="JetBrains Mono, monospace" font-size="17">PC  ${escapeHtml(pcDisplay)}</text>
        <text x="800" y="502" text-anchor="middle" fill="${isFaulting ? '#fda4af' : '#94a3b8'}" font-family="JetBrains Mono, monospace" font-size="13">${escapeHtml(stateDetail)}</text>
        <text x="800" y="544" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="12">${data.stats.custom_handlers} custom · ${data.stats.default_handlers} default · ${data.stats.anomalies} fault</text>
      </svg>
    </div>
  `;

  container.querySelectorAll('[data-trigger-idx]').forEach((g) => {
    g.addEventListener('click', () => {
      const idx = Number(g.dataset.triggerIdx);
      const entry = entries.find((e) => e.index === idx);
      if (entry) triggerVectorSimulation(data, entry);
    });
  });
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

  onVectorArtifactsChanged(false);
}
