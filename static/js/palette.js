/**
 * Global Command Palette (Ctrl+K / Cmd+K) for instant navigation across
 * ELF symbols, SVD registers/bitfields, Vector IRQs, and workbench actions.
 */

import { appState, escapeHtml, switchWorkbenchTab } from './app.js?v=31';

let isOpen = false;
let activeIdx = 0;
let currentItems = [];

function getModal() {
  return document.getElementById('cmd-palette-modal');
}

function getInput() {
  return document.getElementById('cmd-palette-input');
}

function getList() {
  return document.getElementById('cmd-palette-list');
}

function buildStaticActions() {
  return [
    { kind: 'ACTION', label: 'Load 1-Click Demo Workspace (STM32 ELF + SVD)', hint: 'Populates all 4 tabs', run: () => document.getElementById('btn-load-demo')?.click() },
    { kind: 'ACTION', label: 'Export Firmware Report (Markdown PR / HTML)', hint: 'Open Export Modal', run: () => document.getElementById('btn-open-export')?.click() },
    { kind: 'ACTION', label: 'Add / Edit Custom MCU Target', hint: 'Open Target Modal', run: () => document.getElementById('btn-open-custom-mcu')?.click() },
    { kind: 'TAB', label: 'Go to Tab 1: ELF Memory Map & Diff', hint: 'Memory Treemap & History', run: () => switchWorkbenchTab('elf') },
    { kind: 'TAB', label: 'Go to Tab 2: SVD Register Builder', hint: '32-bit Grid & C Codegen', run: () => switchWorkbenchTab('svd') },
    { kind: 'TAB', label: 'Go to Tab 3: Vector Table Auditor', hint: 'NVIC & Thumb Bit Audit', run: () => switchWorkbenchTab('vector') },
    { kind: 'TAB', label: 'Go to Tab 4: HardFault / CFSR Crash Decoder', hint: 'Decode CFSR/HFSR/PC', run: () => switchWorkbenchTab('fault') },
  ];
}

function collectElfSymbols(q) {
  const data = appState.currentElfData;
  if (!data || !q) return [];
  const found = [];
  for (const regNode of data.treemap || []) {
    for (const secNode of regNode.children || []) {
      for (const sym of secNode.children || []) {
        if (sym.name === '[unattributed]') continue;
        if (sym.name.toLowerCase().includes(q) || secNode.name.toLowerCase().includes(q)) {
          found.push({
            kind: 'SYMBOL',
            label: sym.name,
            hint: `${regNode.name} · ${secNode.name} · ${sym.addr || ''} · ${sym.value} B`,
            run: () => {
              switchWorkbenchTab('elf');
              document.getElementById('submode-btn-map')?.click();
              document.getElementById('table-tab-symbols')?.click();
              const inp = document.getElementById('symbol-search-input');
              if (inp) {
                inp.value = sym.name;
                inp.dispatchEvent(new Event('input'));
              }
            },
          });
        }
        if (found.length >= 10) return found;
      }
    }
  }
  return found;
}

async function collectSvdMatches(q) {
  if (!appState.currentSvdId || q.length < 2) return [];
  try {
    const res = await fetch(`/api/v1/svd/${encodeURIComponent(appState.currentSvdId)}/search?q=${encodeURIComponent(q)}`);
    if (!res.ok) return [];
    const data = await res.json();
    return (data.matches || []).slice(0, 10).map((m) => ({
      kind: m.match_type === 'field' ? 'BITFIELD' : 'REGISTER',
      label: m.field ? `${m.peripheral}->${m.register}.${m.field}` : `${m.peripheral}->${m.register}`,
      hint: `${m.address} ${m.bit_range || ''} · ${m.description || ''}`,
      run: () => {
        switchWorkbenchTab('svd');
        window.dispatchEvent(new CustomEvent('workbench:jump-svd', { detail: m }));
      },
    }));
  } catch {
    return [];
  }
}

function renderPaletteItems() {
  const list = getList();
  if (!list) return;
  if (currentItems.length === 0) {
    list.innerHTML = '<div class="p-6 text-center text-xs font-mono text-slate-500">No matching actions, symbols, or registers.</div>';
    return;
  }

  list.innerHTML = currentItems
    .map((item, idx) => {
      const isAct = idx === activeIdx;
      const kindCls =
        item.kind === 'SYMBOL'
          ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
          : item.kind === 'REGISTER' || item.kind === 'BITFIELD'
            ? 'bg-teal-500/15 text-teal-300 border-teal-500/30'
            : 'bg-slate-800 text-slate-300 border-slate-700';

      return `
        <button
          type="button"
          data-pal-idx="${idx}"
          class="w-full text-left px-4 py-2.5 flex items-center justify-between gap-3 transition-colors ${isAct ? 'bg-sky-500/15' : 'hover:bg-elevated/80'}"
        >
          <div class="min-w-0">
            <div class="text-xs sm:text-sm font-mono font-semibold text-slate-100 truncate">${escapeHtml(item.label)}</div>
            <div class="text-[11px] text-slate-400 truncate">${escapeHtml(item.hint)}</div>
          </div>
          <span class="px-1.5 py-0.5 rounded text-[10px] font-mono border shrink-0 ${kindCls}">${escapeHtml(item.kind)}</span>
        </button>
      `;
    })
    .join('');

  list.querySelectorAll('[data-pal-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = currentItems[Number(btn.dataset.palIdx)];
      closePalette();
      item?.run();
    });
  });
}

let searchSeq = 0;

async function refreshPalette(rawQuery) {
  const seq = ++searchSeq;
  const q = rawQuery.trim().toLowerCase();
  const actions = buildStaticActions().filter(
    (a) => !q || a.label.toLowerCase().includes(q) || a.hint.toLowerCase().includes(q)
  );
  const syms = collectElfSymbols(q);
  const svdMatches = await collectSvdMatches(q);
  if (seq !== searchSeq) return;

  currentItems = [...actions, ...syms, ...svdMatches].slice(0, 18);
  activeIdx = 0;
  renderPaletteItems();
}

export function openPalette() {
  const modal = getModal();
  const inp = getInput();
  if (!modal || !inp) return;
  isOpen = true;
  modal.classList.remove('hidden');
  inp.value = '';
  inp.focus();
  refreshPalette('');
}

export function closePalette() {
  const modal = getModal();
  if (!modal) return;
  isOpen = false;
  modal.classList.add('hidden');
}

export function initCommandPalette() {
  document.getElementById('btn-open-palette')?.addEventListener('click', openPalette);
  document.getElementById('cmd-palette-backdrop')?.addEventListener('click', closePalette);

  const inp = getInput();
  inp?.addEventListener('input', () => refreshPalette(inp.value));
  inp?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % Math.max(1, currentItems.length);
      renderPaletteItems();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + Math.max(1, currentItems.length)) % Math.max(1, currentItems.length);
      renderPaletteItems();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = currentItems[activeIdx];
      if (item) {
        closePalette();
        item.run();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (isOpen) closePalette();
      else openPalette();
    } else if (e.key === 'Escape' && isOpen) {
      closePalette();
    }
  });
}
