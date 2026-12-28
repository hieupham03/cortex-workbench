/**
 * Tab 1 Controller: ELF Memory Map (ECharts Treemap + Accessible Tables) & Binary Diff.
 */

import {
  appState,
  escapeHtml,
  formatExactBytes,
  formatHumanBytes,
  formatSignedBytes,
  syncArtifactBadges,
} from './app.js?v=31';
import { clientToSvgPoint, enhanceSchematicStage } from './schematic_engine.js?v=31';

let treemapChart = null;
let historyChart = null;
let stackChart = null;
let treemapRegionFilter = 'ALL';
let flatSymbols = [];

let diffBaseFile = null;
let diffNewFile = null;
let diffData = null;
let diffStatusFilter = 'ALL';

/* ========================================================================== */
/* Error Banner Helpers                                                       */
/* ========================================================================== */
function showError(message) {
  const banner = document.getElementById('elf-error-banner');
  const msgEl = document.getElementById('elf-error-message');
  if (banner && msgEl) {
    msgEl.textContent = message;
    banner.classList.remove('hidden');
  }
}

function clearError() {
  const banner = document.getElementById('elf-error-banner');
  if (banner) banner.classList.add('hidden');
}

/* ========================================================================== */
/* Threshold Styling (Color + Text Label for WCAG Accessibility)              */
/* ========================================================================== */
function getUsageTheme(percent) {
  if (percent >= 90) {
    return {
      label: 'CRITICAL',
      barClass: 'bg-rose-500',
      badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
      pctClass: 'text-rose-400',
    };
  }
  if (percent >= 70) {
    return {
      label: 'HIGH',
      barClass: 'bg-amber-400',
      badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
      pctClass: 'text-amber-300',
    };
  }
  return {
    label: 'NOMINAL',
    barClass: 'bg-emerald-500',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    pctClass: 'text-emerald-400',
  };
}

function renderRegionBadge(region) {
  if (region === 'FLASH') {
    return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-sky-500/15 text-sky-300 border border-sky-500/30 whitespace-nowrap">FLASH</span>';
  }
  if (region === 'SRAM') {
    return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-teal-500/15 text-teal-300 border border-teal-500/30 whitespace-nowrap">SRAM</span>';
  }
  if (region === 'FLASH_AND_SRAM') {
    return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/35 whitespace-nowrap">FLASH + SRAM</span>';
  }
  return `<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-slate-700/60 text-slate-300 border border-slate-600 whitespace-nowrap">${escapeHtml(region)}</span>`;
}

/* ========================================================================== */
/* Memory Map Rendering                                                       */
/* ========================================================================== */
function renderMemorySummary(summary) {
  const flashTheme = getUsageTheme(summary.flash_percent);
  const sramTheme = getUsageTheme(summary.sram_percent);

  // FLASH card
  document.getElementById('flash-used-human').textContent = formatHumanBytes(summary.flash_used_bytes);
  document.getElementById('flash-limit-human').textContent = formatHumanBytes(summary.flash_limit_bytes);
  document.getElementById('flash-exact-bytes').textContent = `(${formatExactBytes(summary.flash_used_bytes)} / ${formatExactBytes(summary.flash_limit_bytes)})`;

  const flashPctEl = document.getElementById('flash-percent-text');
  flashPctEl.textContent = `${summary.flash_percent.toFixed(2)}%`;
  flashPctEl.className = `block font-mono text-lg font-semibold tabular-nums ${flashTheme.pctClass}`;

  const flashBadge = document.getElementById('flash-status-badge');
  flashBadge.textContent = flashTheme.label;
  flashBadge.className = `inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold uppercase tracking-wide border mt-0.5 ${flashTheme.badgeClass}`;

  const flashBar = document.getElementById('flash-progress-bar');
  flashBar.style.width = `${Math.min(100, summary.flash_percent)}%`;
  flashBar.className = `h-full rounded-full transition-all duration-300 ${flashTheme.barClass}`;
  document.getElementById('flash-progress-track').setAttribute('aria-valuenow', String(Math.round(summary.flash_percent)));

  // SRAM card
  document.getElementById('sram-used-human').textContent = formatHumanBytes(summary.sram_used_bytes);
  document.getElementById('sram-limit-human').textContent = formatHumanBytes(summary.sram_limit_bytes);
  document.getElementById('sram-exact-bytes').textContent = `(${formatExactBytes(summary.sram_used_bytes)} / ${formatExactBytes(summary.sram_limit_bytes)})`;

  const sramPctEl = document.getElementById('sram-percent-text');
  sramPctEl.textContent = `${summary.sram_percent.toFixed(2)}%`;
  sramPctEl.className = `block font-mono text-lg font-semibold tabular-nums ${sramTheme.pctClass}`;

  const sramBadge = document.getElementById('sram-status-badge');
  sramBadge.textContent = sramTheme.label;
  sramBadge.className = `inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold uppercase tracking-wide border mt-0.5 ${sramTheme.badgeClass}`;

  const sramBar = document.getElementById('sram-progress-bar');
  sramBar.style.width = `${Math.min(100, summary.sram_percent)}%`;
  sramBar.className = `h-full rounded-full transition-all duration-300 ${sramTheme.barClass}`;
  document.getElementById('sram-progress-track').setAttribute('aria-valuenow', String(Math.round(summary.sram_percent)));

  // Breakdown pills
  const bd = summary.breakdown;
  document.getElementById('bd-text').textContent = `${formatHumanBytes(bd.text)} (${formatExactBytes(bd.text)})`;
  document.getElementById('bd-rodata').textContent = `${formatHumanBytes(bd.rodata)} (${formatExactBytes(bd.rodata)})`;
  document.getElementById('bd-data-flash').textContent = `${formatHumanBytes(bd.data)} (${formatExactBytes(bd.data)})`;
  document.getElementById('bd-data-sram').textContent = `${formatHumanBytes(bd.data)} (${formatExactBytes(bd.data)})`;
  document.getElementById('bd-bss').textContent = `${formatHumanBytes(bd.bss)} (${formatExactBytes(bd.bss)})`;
}

function buildStyledTreemapData(treemapNodes) {
  const filtered = treemapRegionFilter === 'ALL'
    ? treemapNodes
    : treemapNodes.filter((node) => node.name === treemapRegionFilter);

  const flashPalette = ['#0369A1', '#0284C7', '#0E7490', '#075985', '#155E75'];
  const sramPalette = ['#0F766E', '#0D9488', '#047857', '#115E59', '#065F46'];

  return filtered.map((regionNode) => {
    const isFlash = regionNode.name === 'FLASH';
    const baseColor = isFlash ? '#0C4A6E' : '#134E4A';
    const palette = isFlash ? flashPalette : sramPalette;

    return {
      name: regionNode.name,
      itemStyle: {
        color: baseColor,
        borderColor: isFlash ? '#38BDF8' : '#2DD4BF',
      },
      children: (regionNode.children || []).map((secNode, idx) => {
        const isDataSec = secNode.name.startsWith('.data');
        const secColor = isDataSec ? '#B45309' : palette[idx % palette.length];
        return {
          name: secNode.name,
          region: regionNode.name,
          itemStyle: {
            color: secColor,
            borderColor: isDataSec ? '#F59E0B' : '#0B0E14',
          },
          children: (secNode.children || []).map((symNode) => ({
            name: symNode.name,
            value: symNode.value,
            addr: symNode.addr,
            symType: symNode.type,
            section: secNode.name,
            region: regionNode.name,
            itemStyle: symNode.name === '[unattributed]'
              ? { color: '#334155', borderColor: '#0F172A' }
              : undefined,
          })),
        };
      }),
    };
  });
}

function renderTreemap(treemapNodes) {
  const container = document.getElementById('elf-treemap-chart');
  if (!container || typeof echarts === 'undefined') return;

  if (!treemapChart) {
    treemapChart = echarts.init(container, null, { renderer: 'canvas' });
    window.addEventListener('resize', () => {
      if (treemapChart) treemapChart.resize();
    });
  }

  const styledData = buildStyledTreemapData(treemapNodes);

  treemapChart.setOption(
    {
      backgroundColor: '#0B0E14',
      tooltip: {
        backgroundColor: '#11141C',
        borderColor: '#334155',
        borderWidth: 1,
        textStyle: {
          color: '#F1F5F9',
          fontFamily: '"JetBrains Mono", monospace',
          fontSize: 12,
        },
        formatter(info) {
          const val = Number(info.value || 0);
          const path = (info.treePathInfo || [])
            .slice(1)
            .map((p) => escapeHtml(p.name))
            .join(' <span style="color:#64748B">/</span> ');
          const d = info.data || {};
          const metaLines = [];
          if (d.addr) metaLines.push(`Addr: <span style="color:#38BDF8">${escapeHtml(d.addr)}</span>`);
          if (d.symType) metaLines.push(`Type: <span style="color:#CBD5E1">${escapeHtml(d.symType)}</span>`);
          const metaHtml = metaLines.length
            ? `<div style="margin-top:4px;color:#94A3B8;font-size:11px">${metaLines.join(' · ')}</div>`
            : '';

          return `
            <div style="min-width:210px">
              <div style="font-weight:600;color:#F8FAFC;margin-bottom:4px">${path || escapeHtml(info.name)}</div>
              <div style="color:#E2E8F0">
                Size: <strong>${formatHumanBytes(val)}</strong>
                <span style="color:#94A3B8">(${formatExactBytes(val)})</span>
              </div>
              ${metaHtml}
            </div>
          `;
        },
      },
      series: [
        {
          name: 'Memory Map',
          type: 'treemap',
          roam: false,
          nodeClick: 'zoomToNode',
          width: '100%',
          height: '92%',
          top: 6,
          breadcrumb: {
            show: true,
            bottom: 4,
            height: 24,
            itemStyle: {
              color: '#171B26',
              borderColor: '#334155',
              borderWidth: 1,
              shadowBlur: 0,
              textStyle: {
                color: '#E2E8F0',
                fontFamily: '"JetBrains Mono", monospace',
                fontSize: 11,
              },
            },
          },
          label: {
            show: true,
            formatter(params) {
              return `${params.name}\n${formatHumanBytes(params.value || 0)}`;
            },
            fontFamily: '"JetBrains Mono", monospace',
            fontSize: 11,
            color: '#F8FAFC',
          },
          upperLabel: {
            show: true,
            height: 22,
            color: '#F1F5F9',
            fontFamily: '"JetBrains Mono", monospace',
            fontSize: 11,
            fontWeight: 600,
            padding: [0, 6],
          },
          levels: [
            {
              itemStyle: {
                borderColor: '#090B10',
                borderWidth: 3,
                gapWidth: 4,
              },
              upperLabel: { show: false },
            },
            {
              itemStyle: {
                borderColor: '#0F172A',
                borderWidth: 2,
                gapWidth: 2,
              },
              upperLabel: { show: true },
            },
            {
              colorSaturation: [0.35, 0.7],
              itemStyle: {
                borderColor: '#0B0E14',
                borderWidth: 1,
                gapWidth: 1,
              },
              upperLabel: { show: true },
            },
            {
              itemStyle: {
                borderColor: 'rgba(9, 11, 16, 0.75)',
                borderWidth: 1,
                gapWidth: 1,
              },
            },
          ],
          data: styledData,
        },
      ],
    },
    true
  );
}

function renderSectionsTable(sections) {
  const tbody = document.getElementById('sections-table-body');
  const countEl = document.getElementById('count-sections');
  if (!tbody) return;
  if (countEl) countEl.textContent = String(sections.length);

  if (sections.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="px-4 py-8 text-center text-slate-500">No SHF_ALLOC sections found.</td></tr>';
    return;
  }

  tbody.innerHTML = sections
    .map((sec) => {
      const relocated = sec.lma !== sec.vma;
      const lmaHtml = relocated
        ? `<span class="text-amber-300" title="Load address differs from runtime VMA (copied from Flash to SRAM at boot)">${escapeHtml(sec.lma)}</span>`
        : `<span class="text-slate-400">${escapeHtml(sec.lma)}</span>`;
      const hlGroup = sec.name.startsWith('.text') || sec.name.includes('isr_vector')
        ? 'text'
        : sec.name.startsWith('.rodata')
          ? 'rodata'
          : sec.name.startsWith('.data') || sec.region === 'FLASH_AND_SRAM'
            ? 'data'
            : sec.name.startsWith('.bss')
              ? 'bss'
              : '';
      return `
        <tr ${hlGroup ? `data-hl-group="${hlGroup}"` : ''} class="hover:bg-elevated/60 transition-colors">
          <td class="px-4 py-2.5 text-slate-100 font-medium">${escapeHtml(sec.name)}</td>
          <td class="px-4 py-2.5">${renderRegionBadge(sec.region)}</td>
          <td class="px-4 py-2.5 text-slate-300">${escapeHtml(sec.vma)}</td>
          <td class="px-4 py-2.5">${lmaHtml}</td>
          <td class="px-4 py-2.5 text-right text-slate-200">${formatHumanBytes(sec.size)}</td>
          <td class="px-4 py-2.5 text-right text-slate-400">${formatExactBytes(sec.size)}</td>
        </tr>
      `;
    })
    .join('');
}

function extractFlatSymbols(treemapNodes) {
  const list = [];
  for (const regionNode of treemapNodes || []) {
    for (const secNode of regionNode.children || []) {
      for (const sym of secNode.children || []) {
        list.push({
          name: sym.name,
          section: secNode.name,
          region: regionNode.name,
          type: sym.type || 'NOTYPE',
          addr: sym.addr || '—',
          value: Number(sym.value || 0),
        });
      }
    }
  }
  list.sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  return list;
}

function renderSymbolsTable() {
  const tbody = document.getElementById('symbols-table-body');
  const countEl = document.getElementById('count-symbols');
  const searchInput = document.getElementById('symbol-search-input');
  const regionFilter = document.getElementById('symbol-region-filter');
  if (!tbody) return;

  const q = (searchInput?.value || '').trim().toLowerCase();
  const region = regionFilter?.value || 'ALL';

  const filtered = flatSymbols.filter((sym) => {
    if (region !== 'ALL' && sym.region !== region) return false;
    if (q && !sym.name.toLowerCase().includes(q) && !sym.section.toLowerCase().includes(q)) return false;
    return true;
  });

  if (countEl) countEl.textContent = String(flatSymbols.length);

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="px-4 py-8 text-center text-slate-500">No symbols match the current filter.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .slice(0, 500)
    .map((sym) => {
      const isUnattr = sym.name === '[unattributed]';
      const disasmBtn = !isUnattr && sym.type === 'FUNC' && appState.currentElfId
        ? `<button type="button" data-disasm-sym="${escapeHtml(sym.name)}" class="px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/35 text-sky-300 text-[11px] font-mono">Disasm</button>`
        : '<span class="text-slate-600">—</span>';
      return `
        <tr class="hover:bg-elevated/60 transition-colors">
          <td class="px-4 py-2 ${isUnattr ? 'text-slate-400 italic' : 'text-slate-100'}">${escapeHtml(sym.name)}</td>
          <td class="px-4 py-2 text-slate-300">${escapeHtml(sym.section)}</td>
          <td class="px-4 py-2">${renderRegionBadge(sym.region)}</td>
          <td class="px-4 py-2 text-slate-400">${escapeHtml(sym.type)}</td>
          <td class="px-4 py-2 text-sky-300/90">${escapeHtml(sym.addr)}</td>
          <td class="px-4 py-2 text-right text-slate-200">${formatHumanBytes(sym.value)}</td>
          <td class="px-4 py-2 text-right text-slate-400">${formatExactBytes(sym.value)}</td>
          <td class="px-4 py-2 text-right">${disasmBtn}</td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-disasm-sym]').forEach((btn) => {
    btn.addEventListener('click', () => openDisasmModal(btn.dataset.disasmSym));
  });
}

export async function openDisasmModal(symbolName, highlightAddrHex = null) {
  if (!appState.currentElfId || !symbolName) return;
  const modal = document.getElementById('disasm-modal');
  const titleEl = document.getElementById('disasm-title');
  const metaEl = document.getElementById('disasm-meta');
  const tbody = document.getElementById('disasm-tbody');
  if (!modal || !tbody) return;

  titleEl.textContent = `Disassembling ${symbolName}()…`;
  metaEl.textContent = '';
  tbody.innerHTML = '<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400">Decoding Thumb instructions…</td></tr>';
  modal.classList.remove('hidden');

  try {
    const res = await fetch(
      `/api/v1/elf/${encodeURIComponent(appState.currentElfId)}/disasm?symbol=${encodeURIComponent(symbolName)}`
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || `Disassembly failed (HTTP ${res.status})`);

    const targetAddrClean = highlightAddrHex
      ? '0x' + ((Number.parseInt(highlightAddrHex, 16) & ~1) >>> 0).toString(16).toUpperCase().padStart(8, '0')
      : null;

    titleEl.textContent = `${data.symbol}() · ${data.start_address}`;
    metaEl.textContent = `Section ${data.section} · ${formatExactBytes(data.size_bytes)} · Decoder: ${data.backend}${targetAddrClean ? ` · Crash PC: ${targetAddrClean}` : ''}`;

    tbody.innerHTML = (data.lines || [])
      .map((line) => {
        const isFlow = ['push', 'pop', 'bl', 'bx', 'b', 'sub', 'add'].includes(line.mnemonic);
        const isCrashLine = targetAddrClean && String(line.address).toUpperCase() === targetAddrClean;
        const rowCls = isCrashLine
          ? 'bg-rose-950/60 border-l-2 border-rose-400'
          : 'hover:bg-elevated/50';
        return `
          <tr class="${rowCls}" ${isCrashLine ? 'data-crash-pc-row="1"' : ''}>
            <td class="px-3.5 py-1.5 text-slate-500">${escapeHtml(line.address)}</td>
            <td class="px-3.5 py-1.5 text-slate-400">${escapeHtml(line.raw_bytes)}</td>
            <td class="px-3.5 py-1.5 font-semibold ${isFlow ? 'text-sky-300' : 'text-emerald-300'}">${escapeHtml(line.mnemonic)}</td>
            <td class="px-3.5 py-1.5 text-slate-200">${escapeHtml(line.operands)}</td>
            <td class="px-3.5 py-1.5 font-sans text-slate-400 text-[11px]">${escapeHtml(line.comment || '')}</td>
          </tr>
        `;
      })
      .join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-6 text-center text-rose-300">${escapeHtml(err.message)}</td></tr>`;
  }
}

function renderStackUsageResponse(data) {
  document.getElementById('stack-results')?.classList.remove('hidden');
  document.getElementById('su-stat-total').textContent = String(data.total_functions);
  document.getElementById('su-stat-max').textContent = `${formatExactBytes(data.max_single_frame_bytes)}`;
  document.getElementById('su-stat-pct').textContent = `${data.max_frame_percent.toFixed(1)}%`;
  document.getElementById('su-stat-dyn').textContent = String(data.dynamic_count);

  const warnBox = document.getElementById('stack-warnings-box');
  if (warnBox) {
    if (data.warnings && data.warnings.length > 0) {
      warnBox.innerHTML = data.warnings.map((w) => `<div>⚠ ${escapeHtml(w)}</div>`).join('');
      warnBox.classList.remove('hidden');
    } else {
      warnBox.classList.add('hidden');
    }
  }

  const tbody = document.getElementById('stack-table-body');
  if (tbody) {
    tbody.innerHTML = (data.functions || [])
      .map((f) => {
        const badge =
          f.risk === 'critical'
            ? '<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40">CRITICAL</span>'
            : f.risk === 'warning'
              ? '<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40">WARN</span>'
              : '<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">OK</span>';
        return `
          <tr class="hover:bg-elevated/60">
            <td class="px-3.5 py-2 text-slate-100 font-semibold">${escapeHtml(f.function)}</td>
            <td class="px-3.5 py-2 text-slate-400">${escapeHtml(f.file)}:${f.line}</td>
            <td class="px-3.5 py-2 ${f.qualifier.includes('dynamic') ? 'text-rose-300 font-semibold' : 'text-slate-300'}">${escapeHtml(f.qualifier)}</td>
            <td class="px-3.5 py-2 text-right text-sky-300">${formatExactBytes(f.stack_bytes)}</td>
            <td class="px-3.5 py-2">${badge} <span class="font-sans text-[11px] text-slate-400 ml-1">${escapeHtml(f.note || '')}</span></td>
          </tr>
        `;
      })
      .join('');
  }

  const chartEl = document.getElementById('stack-bar-chart');
  if (chartEl && typeof echarts !== 'undefined') {
    if (!stackChart) {
      stackChart = echarts.init(chartEl, null, { renderer: 'canvas' });
      window.addEventListener('resize', () => stackChart && stackChart.resize());
    }
    const top10 = (data.functions || []).slice(0, 10).reverse();
    stackChart.setOption({
      backgroundColor: '#0B0E14',
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, backgroundColor: '#11141C', borderColor: '#334155', textStyle: { color: '#F1F5F9', fontFamily: 'JetBrains Mono, monospace', fontSize: 11 } },
      grid: { left: 170, right: 30, top: 14, bottom: 26 },
      xAxis: { type: 'value', name: 'Bytes', nameTextStyle: { color: '#64748B' }, axisLabel: { color: '#94A3B8', fontSize: 10 }, splitLine: { lineStyle: { color: '#1E2433' } } },
      yAxis: { type: 'category', data: top10.map((f) => f.function), axisLabel: { color: '#CBD5E1', fontFamily: 'JetBrains Mono, monospace', fontSize: 10 } },
      series: [{
        type: 'bar',
        data: top10.map((f) => ({
          value: f.stack_bytes,
          itemStyle: { color: f.risk === 'critical' ? '#F43F5E' : f.risk === 'warning' ? '#F59E0B' : '#38BDF8' },
        })),
      }],
    });
  }
}

let bootSimRaf = null;

function _scaleDieHeight(bytes, limit, maxH) {
  if (bytes <= 0 || limit <= 0) return 0;
  return Math.max(4, Math.min(maxH, (bytes / limit) * maxH));
}

function _applyBootFrameInPlace(data, bootSim) {
  const s = data.memory_summary;
  const bd = s.breakdown;
  const chamberTop = 88;
  const chamberH = 240;
  const chamberBottom = chamberTop + chamberH;

  const dataRatio = bootSim ? bootSim.dataRatio : 1;
  const bssRatio = bootSim ? bootSim.bssRatio : 1;
  const isCopyingData = Boolean(bootSim && bootSim.stage === 'data');
  const isZeroingBss = Boolean(bootSim && bootSim.stage === 'bss');

  const stackReserveH = 44;
  const availH = chamberH - stackReserveH - 8;
  const hDataSram = _scaleDieHeight(bd.data * dataRatio, s.sram_limit_bytes, availH);
  const hBssSram = _scaleDieHeight(bd.bss * bssRatio, s.sram_limit_bytes, Math.max(0, availH - hDataSram));
  const yDataSram = chamberBottom - hDataSram;
  const yBssSram = yDataSram - hBssSram;

  const dataBar = document.getElementById('sim-sram-data-bar');
  const dataEdge = document.getElementById('sim-sram-data-edge');
  const bssBar = document.getElementById('sim-sram-bss-bar');
  const bssEdge = document.getElementById('sim-sram-bss-edge');

  if (dataBar) {
    dataBar.classList.toggle('sim-die-rect', !bootSim);
    dataBar.setAttribute('y', String(yDataSram));
    dataBar.setAttribute('height', String(hDataSram));
  }
  if (dataEdge) {
    dataEdge.setAttribute('y', String(yDataSram));
    dataEdge.setAttribute('height', String(hDataSram));
  }
  if (bssBar) {
    bssBar.classList.toggle('sim-die-rect', !bootSim);
    bssBar.setAttribute('y', String(yBssSram));
    bssBar.setAttribute('height', String(hBssSram));
  }
  if (bssEdge) {
    bssEdge.setAttribute('y', String(yBssSram));
    bssEdge.setAttribute('height', String(hBssSram));
  }

  const phaseEl = document.getElementById('sim-core-sub');
  if (phaseEl) {
    phaseEl.textContent = bootSim
      ? `${bootSim.phaseText} · ${bootSim.subText}`
      : `ENTRY ${data.entry_point} · ARMv7E-M`;
    phaseEl.setAttribute('fill', isCopyingData ? '#F59E0B' : isZeroingBss ? '#2DD4BF' : '#38BDF8');
  }

  const pktFlashData = document.getElementById('pkt-flash-data');
  const pktSramData = document.getElementById('pkt-sram-data');
  const pktSramRw = document.getElementById('pkt-sram-rw');
  if (pktFlashData) {
    pktFlashData.setAttribute('stroke-width', isCopyingData ? '4' : '2.5');
    pktFlashData.setAttribute('class', `sch-packet ${isCopyingData ? 'sch-flow-fast' : 'sch-flow-amber'}`);
  }
  if (pktSramData) {
    pktSramData.setAttribute('stroke-width', isCopyingData ? '4' : '2.5');
    pktSramData.setAttribute('class', `sch-packet ${isCopyingData ? 'sch-flow-fast' : 'sch-flow-amber'}`);
  }
  if (pktSramRw) {
    pktSramRw.setAttribute('stroke-width', isZeroingBss ? '4' : '2.5');
    pktSramRw.setAttribute('class', `sch-packet ${isZeroingBss ? 'sch-flow-fast' : 'sch-flow-rev'}`);
  }
}

function renderSiliconStage(data) {
  const stage = document.getElementById('elf-silicon-stage');
  if (!stage) return;
  if (bootSimRaf) {
    cancelAnimationFrame(bootSimRaf);
    bootSimRaf = null;
  }

  const s = data.memory_summary;
  const bd = s.breakdown;
  const flashActive = treemapRegionFilter === 'FLASH';
  const sramActive = treemapRegionFilter === 'SRAM';

  const chamberTop = 88;
  const chamberH = 240;
  const chamberBottom = chamberTop + chamberH;

  // Proportional Flash stacked bars (y grows upward from chamberBottom = 328)
  const hText = _scaleDieHeight(bd.text, s.flash_limit_bytes, chamberH);
  const hRodata = _scaleDieHeight(bd.rodata, s.flash_limit_bytes, Math.max(0, chamberH - hText));
  const hDataFlash = _scaleDieHeight(bd.data, s.flash_limit_bytes, Math.max(0, chamberH - hText - hRodata));
  const yText = chamberBottom - hText;
  const yRodata = yText - hRodata;
  const yDataFlash = yRodata - hDataFlash;
  const hFlashFree = Math.max(0, yDataFlash - chamberTop);

  // Proportional SRAM stacked bars (.data + .bss from bottom, MSP stack growing down from top)
  const stackH = Math.min(56, Math.max(36, chamberH * 0.2));
  const sramAvailH = chamberH - stackH;
  const hDataSram = _scaleDieHeight(bd.data, s.sram_limit_bytes, chamberH);
  const hBssSram = _scaleDieHeight(bd.bss, s.sram_limit_bytes, Math.max(0, chamberH - hDataSram));
  const yDataSram = chamberBottom - hDataSram;
  const yBssSram = yDataSram - hBssSram;
  const yStackBottom = chamberTop + stackH;
  const hSramFree = Math.max(0, yBssSram - yStackBottom);

  const isCritical = s.flash_percent >= 90 || s.sram_percent >= 90;
  const isSramOverlap = s.sram_percent >= 90 || hSramFree < 8;

  const flashBorder = s.flash_percent >= 90 ? '#FB7185' : s.flash_percent >= 70 ? '#F59E0B' : flashActive ? '#38BDF8' : '#334155';
  const sramBorder = s.sram_percent >= 90 ? '#FB7185' : s.sram_percent >= 70 ? '#F59E0B' : sramActive ? '#2DD4BF' : '#334155';

  const target = appState.activeTarget;
  const targetTitle = (target?.id || 'CORTEX-M4F').toUpperCase();
  const flashBase = target?.flash_base || '0x08000000';
  const sramBase = target?.sram_base || '0x20000000';

  const dataSec = (data.sections || []).find((sec) => sec.region === 'FLASH_AND_SRAM' || sec.name.startsWith('.data'));
  const lmaStr = dataSec ? dataSec.lma : flashBase;
  const vmaStr = dataSec ? dataSec.vma : sramBase;

  // Dynamic rail tick Y positions (clamped cleanly so labels never overlap)
  const railETextY = Math.min(314, Math.max(122, yText));
  const railERodataY = Math.min(railETextY - 14, Math.max(108, yRodata));
  const railSidataY = Math.min(railERodataY - 14, Math.max(96, yDataFlash));
  const railEdataY = Math.min(314, Math.max(182, yDataSram));
  const railEbssY = Math.min(railEdataY - 14, Math.max(166, yBssSram));

  stage.innerHTML = `
    <div class="svg-schematic-frame max-w-[1060px] mx-auto">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 420" role="img" aria-label="Live ARM Cortex-M Microarchitecture and Memory Bus Schematic">
        <defs>
          <pattern id="elf-hatch-unused" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="8" stroke="#334155" stroke-width="1" stroke-opacity="0.45" />
          </pattern>
          <pattern id="elf-hatch-fault" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
            <line x1="0" y1="0" x2="0" y2="8" stroke="#FB7185" stroke-width="1.5" stroke-opacity="0.6" />
          </pattern>
          <filter id="elf-glow-led" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
          <filter id="elf-glow-sig" x="-20%" y="-60%" width="140%" height="220%">
            <feGaussianBlur stdDeviation="2" result="blur" />
            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        <!-- Blueprint Corner Fiducials -->
        <g stroke="#334155" stroke-width="1" fill="none" opacity="0.55">
          <path d="M 8 16 V 8 H 16" /><path d="M 944 8 H 952 V 16" />
          <path d="M 8 404 V 412 H 16" /><path d="M 944 412 H 952 V 404" />
        </g>

        <!-- LEFT BUS: FLASH <-> CORE -->
        <g id="bus-flash-core">
          <g id="trace-flash-data" class="cursor-pointer" data-hl-group="data"
             data-tip-badge="BUS · BOOT COPY LMA" data-tip-accent="#F59E0B"
             data-tip-title=".DATA Load Memory Address (Flash → Core)"
             data-tip-body="Giá trị khởi tạo ban đầu của biến toàn cục (.data) được cất cố định trong Flash. Khi bật nguồn, Reset_Handler đọc qua bus này rồi ghi sang SRAM VMA."
             data-tip-metrics="Kích thước=${formatExactBytes(bd.data)} | LMA=${escapeHtml(lmaStr)}"
             data-tip-learn="lma_vma" data-tip-hint="Bấm 'Replay Boot Copy' để xem copy 60fps">
            <path d="M 232 156 H 336" stroke="transparent" stroke-width="14" />
            <path d="M 232 156 H 336" class="sch-trace" />
            <path d="M 232 156 H 336" class="sch-carrier" stroke="#F59E0B" />
            <path id="pkt-flash-data" d="M 232 156 H 336" class="sch-packet sch-flow-amber" stroke="#F59E0B" filter="url(#elf-glow-sig)" />
            <polygon points="324,152 330,156 324,160" fill="#F59E0B" />
            <circle cx="232" cy="156" r="3" fill="#090D16" stroke="#F59E0B" stroke-width="1.5" />
            <circle cx="336" cy="156" r="3" fill="#090D16" stroke="#F59E0B" stroke-width="1.5" />
            <text x="284" y="148" text-anchor="middle" class="sch-bus" fill="#F59E0B">.DATA LMA</text>
          </g>
          <g id="trace-flash-dcode" class="cursor-pointer" data-hl-group="rodata"
             data-tip-badge="AHB-LITE · D-CODE BUS" data-tip-accent="#38BDF8"
             data-tip-title="D-Code Bus (Constant Data Fetch)"
             data-tip-body="Bus dữ liệu tách riêng theo kiến trúc Harvard của Cortex-M: cho phép CPU đọc hằng số (.rodata, chuỗi, lookup table) song song với lệnh máy mà không bị nghẽn."
             data-tip-metrics=".rodata=${formatHumanBytes(bd.rodata)} (${formatExactBytes(bd.rodata)})">
            <path d="M 232 204 H 336" stroke="transparent" stroke-width="14" />
            <path d="M 232 204 H 336" class="sch-trace" />
            <path d="M 232 204 H 336" class="sch-carrier" stroke="#38BDF8" />
            <path id="pkt-flash-dcode" d="M 232 204 H 336" class="sch-packet sch-flow-slow" stroke="#38BDF8" filter="url(#elf-glow-sig)" />
            <polygon points="324,200 330,204 324,208" fill="#38BDF8" opacity="0.85" />
            <circle cx="232" cy="204" r="3" fill="#090D16" stroke="#38BDF8" stroke-width="1.5" />
            <circle cx="336" cy="204" r="3" fill="#090D16" stroke="#38BDF8" stroke-width="1.5" />
            <text x="284" y="196" text-anchor="middle" class="sch-bus" fill="#94A3B8">D-CODE</text>
          </g>
          <g id="trace-flash-icode" class="cursor-pointer" data-hl-group="text"
             data-tip-badge="AHB-LITE · I-CODE BUS" data-tip-accent="#38BDF8"
             data-tip-title="I-Code Bus (Instruction Fetch XIP)"
             data-tip-body="Bus nạp lệnh Thumb-16/32 trực tiếp từ vùng Flash .text (Execute-in-Place) vào tầng FETCH của 3-Stage Pipeline."
             data-tip-metrics=".text=${formatHumanBytes(bd.text)} | Entry=${escapeHtml(data.entry_point)}">
            <path d="M 232 276 H 280 V 252 H 336" stroke="transparent" stroke-width="14" />
            <path d="M 232 276 H 280 V 252 H 336" class="sch-trace" />
            <path d="M 232 276 H 280 V 252 H 336" class="sch-carrier" stroke="#38BDF8" />
            <path id="pkt-flash-icode" d="M 232 276 H 280 V 252 H 336" class="sch-packet sch-flow-fwd" stroke="#38BDF8" filter="url(#elf-glow-sig)" />
            <polygon points="324,248 330,252 324,256" fill="#38BDF8" />
            <circle cx="280" cy="276" r="2" fill="#38BDF8" /><circle cx="280" cy="252" r="2" fill="#38BDF8" />
            <circle cx="232" cy="276" r="3" fill="#090D16" stroke="#38BDF8" stroke-width="1.5" />
            <circle cx="336" cy="252" r="3" fill="#090D16" stroke="#38BDF8" stroke-width="1.5" />
            <text x="308" y="244" text-anchor="middle" class="sch-bus" fill="#38BDF8">I-CODE</text>
          </g>
        </g>

        <!-- RIGHT BUS: CORE <-> SRAM -->
        <g id="bus-core-sram">
          <g id="trace-sram-stack" class="cursor-pointer" data-hl-group="stack"
             data-tip-badge="SYSTEM BUS · STACK POINTER" data-tip-accent="#2DD4BF"
             data-tip-title="MSP / PSP Stack Traffic"
             data-tip-body="Mỗi lần gọi hàm (PUSH/POP) hoặc nhận ngắt (8-word Hardware Exception Frame = 32 B), CPU đẩy dữ liệu đi xuống từ đỉnh RAM (_estack)."
             data-tip-learn="stack_frame" data-tip-hint="Kéo thanh ↕ bên khối STACK (MSP) để mô phỏng tràn Stack!">
            <path d="M 624 156 H 672 V 120 H 728" stroke="transparent" stroke-width="14" />
            <path d="M 624 156 H 672 V 120 H 728" class="sch-trace" />
            <path d="M 624 156 H 672 V 120 H 728" class="sch-carrier" stroke="#2DD4BF" />
            <path id="pkt-sram-stack" d="M 624 156 H 672 V 120 H 728" class="sch-packet sch-flow-fwd" stroke="#2DD4BF" filter="url(#elf-glow-sig)" />
            <polygon points="716,116 722,120 716,124" fill="#2DD4BF" />
            <circle cx="672" cy="156" r="2" fill="#2DD4BF" /><circle cx="672" cy="120" r="2" fill="#2DD4BF" />
            <circle cx="624" cy="156" r="3" fill="#090D16" stroke="#2DD4BF" stroke-width="1.5" />
            <circle cx="728" cy="120" r="3" fill="#090D16" stroke="#2DD4BF" stroke-width="1.5" />
            <text x="676" y="110" text-anchor="middle" class="sch-bus" fill="#2DD4BF">SP / STACK</text>
          </g>
          <g id="trace-sram-rw" class="cursor-pointer" data-hl-group="bss"
             data-tip-badge="SYSTEM BUS · SRAM R/W" data-tip-accent="#2DD4BF"
             data-tip-title="AHB System Bus (SRAM Read / Write)"
             data-tip-body="Bus truy cập biến toàn cục (.bss, .data) và Heap trong SRAM với tốc độ 1 chu kỳ xung nhịp (zero wait-state)."
             data-tip-metrics=".bss=${formatHumanBytes(bd.bss)} | Tổng SRAM=${formatHumanBytes(s.sram_used_bytes)}"
             data-tip-learn="bss_nobits">
            <path d="M 624 204 H 728" stroke="transparent" stroke-width="14" />
            <path d="M 624 204 H 728" class="sch-trace" />
            <path d="M 624 204 H 728" class="sch-carrier" stroke="#2DD4BF" />
            <path id="pkt-sram-rw" d="M 624 204 H 728" class="sch-packet sch-flow-rev" stroke="#2DD4BF" filter="url(#elf-glow-sig)" />
            <polygon points="636,200 630,204 636,208" fill="#2DD4BF" opacity="0.85" />
            <polygon points="716,200 722,204 716,208" fill="#2DD4BF" opacity="0.85" />
            <circle cx="624" cy="204" r="3" fill="#090D16" stroke="#2DD4BF" stroke-width="1.5" />
            <circle cx="728" cy="204" r="3" fill="#090D16" stroke="#2DD4BF" stroke-width="1.5" />
            <text x="676" y="196" text-anchor="middle" class="sch-bus" fill="#94A3B8">AHB R/W</text>
          </g>
          <g id="trace-sram-data" class="cursor-pointer" data-hl-group="data"
             data-tip-badge="BUS · BOOT COPY VMA" data-tip-accent="#F59E0B"
             data-tip-title=".DATA Virtual Memory Address (Core → SRAM)"
             data-tip-body="Đích đến của quá trình copy .data lúc khởi động. Sau khi copy xong, mọi thao tác đọc/ghi biến toàn cục có giá trị khởi tạo sẽ diễn ra tại địa chỉ VMA trong SRAM này."
             data-tip-metrics="VMA=${escapeHtml(vmaStr)} | Size=${formatExactBytes(bd.data)}"
             data-tip-learn="lma_vma">
            <path d="M 624 252 H 672 V 312 H 728" stroke="transparent" stroke-width="14" />
            <path d="M 624 252 H 672 V 312 H 728" class="sch-trace" />
            <path d="M 624 252 H 672 V 312 H 728" class="sch-carrier" stroke="#F59E0B" />
            <path id="pkt-sram-data" d="M 624 252 H 672 V 312 H 728" class="sch-packet sch-flow-amber" stroke="#F59E0B" filter="url(#elf-glow-sig)" />
            <polygon points="716,308 722,312 716,316" fill="#F59E0B" />
            <circle cx="672" cy="252" r="2" fill="#F59E0B" /><circle cx="672" cy="312" r="2" fill="#F59E0B" />
            <circle cx="624" cy="252" r="3" fill="#090D16" stroke="#F59E0B" stroke-width="1.5" />
            <circle cx="728" cy="312" r="3" fill="#090D16" stroke="#F59E0B" stroke-width="1.5" />
            <text x="676" y="326" text-anchor="middle" class="sch-bus" fill="#F59E0B">.DATA VMA</text>
          </g>
        </g>

        <!-- LEFT: FLASH DIE (Clickable Treemap Filter) -->
        <g id="die-flash" data-die-filter="FLASH" class="cursor-pointer">
          <rect x="16" y="24" width="216" height="344" rx="8" fill="#0F172A" stroke="${flashBorder}" stroke-width="${flashActive ? 2.5 : 1.5}" />
          <rect x="28" y="38" width="8" height="8" rx="2" fill="#38BDF8" />
          <text x="44" y="46" class="sch-title" fill="#F8FAFC">FLASH DIE</text>
          <rect x="176" y="35" width="44" height="15" rx="3" fill="#090D16" stroke="#334155" stroke-width="1" />
          <text x="198" y="45" text-anchor="middle" class="sch-sub" fill="#38BDF8">${s.flash_percent.toFixed(1)}%</text>
          <text x="28" y="62" class="sch-mono" font-size="10.5" fill="#38BDF8">${escapeHtml(flashBase)}</text>
          <text x="220" y="62" text-anchor="end" class="sch-rail" fill="#94A3B8">${formatHumanBytes(s.flash_used_bytes)} / ${formatHumanBytes(s.flash_limit_bytes)}</text>
          <line x1="16" y1="72" x2="232" y2="72" stroke="#334155" stroke-width="1.5" />

          <rect x="24" y="80" width="144" height="256" rx="4" fill="#090D16" stroke="#334155" stroke-width="1.5" />

          ${hFlashFree > 4 ? `
          <g id="bar-flash-free"
             data-tip-badge="FLASH · FREE SPACE" data-tip-accent="#94A3B8"
             data-tip-title="Dung lượng Flash còn trống"
             data-tip-body="Vùng bộ nhớ không bay hơi còn lại cho tính năng mới, bảng hằng số, hoặc phân vùng OTA / NVM Config."
             data-tip-metrics="Còn trống=${formatHumanBytes(Math.max(0, s.flash_limit_bytes - s.flash_used_bytes))} | Đã dùng=${s.flash_percent.toFixed(2)}%">
            <rect x="32" y="${chamberTop}" width="128" height="${hFlashFree}" rx="2" fill="url(#elf-hatch-unused)" stroke="#334155" stroke-width="1" stroke-dasharray="3 3" />
            ${hFlashFree >= 22 ? `<text x="96" y="${chamberTop + hFlashFree / 2 + 3}" text-anchor="middle" class="sch-sub" fill="#94A3B8">FREE ${formatHumanBytes(Math.max(0, s.flash_limit_bytes - s.flash_used_bytes))}</text>` : ''}
          </g>` : ''}

          ${hDataFlash > 0 ? `
          <g id="bar-data-flash" data-hl-group="data" data-drill-section=".data"
             data-tip-badge="FLASH · LMA COPY" data-tip-accent="#F59E0B"
             data-tip-title=".data (Bản lưu gốc trong Flash)"
             data-tip-body="Biến toàn cục có khởi tạo khác 0 chiếm dụng CẢ Flash (LMA) lẫn SRAM (VMA). Click để lọc bảng Symbols theo .data."
             data-tip-metrics="Size=${formatExactBytes(bd.data)} | LMA=${escapeHtml(lmaStr)}"
             data-tip-learn="lma_vma" data-tip-hint="Click để lọc Symbols của .data">
            <rect x="32" y="${yDataFlash}" width="128" height="${hDataFlash}" rx="2" fill="#F59E0B" fill-opacity="0.22" stroke="#F59E0B" stroke-width="1.5" class="sim-die-rect" />
            <rect x="32" y="${yDataFlash}" width="4" height="${hDataFlash}" rx="1" fill="#F59E0B" />
            ${hDataFlash >= 16 ? `<text x="98" y="${yDataFlash + hDataFlash / 2 + 3}" text-anchor="middle" class="sch-sec" font-size="9.5" fill="#F8FAFC">.data ${formatHumanBytes(bd.data)}</text>` : ''}
          </g>` : ''}

          ${hRodata > 0 ? `
          <g id="bar-rodata" data-hl-group="rodata" data-drill-section=".rodata"
             data-tip-badge="FLASH · READ-ONLY" data-tip-accent="#38BDF8"
             data-tip-title=".rodata (Hằng số, chuỗi & bảng tra)"
             data-tip-body="Dữ liệu khai báo const nằm cố định trong Flash, không tốn một byte SRAM nào khi chạy."
             data-tip-metrics="Size=${formatHumanBytes(bd.rodata)} (${formatExactBytes(bd.rodata)})"
             data-tip-hint="Click để lọc Symbols của .rodata">
            <rect x="32" y="${yRodata}" width="128" height="${hRodata}" rx="2" fill="#38BDF8" fill-opacity="0.14" stroke="#38BDF8" stroke-width="1.5" stroke-opacity="0.85" class="sim-die-rect" />
            <rect x="32" y="${yRodata}" width="4" height="${hRodata}" rx="1" fill="#38BDF8" fill-opacity="0.7" />
            ${hRodata >= 18 ? `<text x="98" y="${yRodata + hRodata / 2 + 3}" text-anchor="middle" class="sch-sec" font-size="10" fill="#F8FAFC">.rodata ${formatHumanBytes(bd.rodata)}</text>` : ''}
          </g>` : ''}

          ${hText > 0 ? `
          <g id="bar-text" data-hl-group="text" data-drill-section=".text"
             data-tip-badge="FLASH · EXECUTABLE CODE" data-tip-accent="#38BDF8"
             data-tip-title=".text (Mã máy Thumb & Vector Table)"
             data-tip-body="Chứa toàn bộ mã lệnh máy của các hàm và bảng vector ngắt. CPU nạp trực tiếp qua bus I-CODE."
             data-tip-metrics="Size=${formatHumanBytes(bd.text)} (${formatExactBytes(bd.text)})"
             data-tip-hint="Click để lọc Symbols của .text">
            <rect x="32" y="${yText}" width="128" height="${hText}" rx="2" fill="#38BDF8" fill-opacity="0.25" stroke="#38BDF8" stroke-width="1.5" class="sim-die-rect" />
            <rect x="32" y="${yText}" width="4" height="${hText}" rx="1" fill="#38BDF8" />
            ${hText >= 18 ? `<text x="98" y="${yText + hText / 2 + 3}" text-anchor="middle" class="sch-sec" font-size="10.5" fill="#F8FAFC">.text ${formatHumanBytes(bd.text)}</text>` : ''}
          </g>` : ''}

          <g id="flash-symbol-rail">
            <line x1="168" y1="88" x2="173" y2="88" stroke="#334155" stroke-width="1.5" /><text x="176" y="91" class="sch-rail" fill="#94A3B8">_eflash</text>
            <line x1="168" y1="${railSidataY}" x2="173" y2="${railSidataY}" stroke="#F59E0B" stroke-width="1.5" /><text x="176" y="${railSidataY + 3}" class="sch-rail" fill="#F59E0B">_sidata</text>
            <line x1="168" y1="${railERodataY}" x2="173" y2="${railERodataY}" stroke="#38BDF8" stroke-width="1.5" /><text x="176" y="${railERodataY + 3}" class="sch-rail" fill="#94A3B8">_erodata</text>
            <line x1="168" y1="${railETextY}" x2="173" y2="${railETextY}" stroke="#38BDF8" stroke-width="1.5" /><text x="176" y="${railETextY + 3}" class="sch-rail" fill="#38BDF8">_etext</text>
            <line x1="168" y1="328" x2="173" y2="328" stroke="#38BDF8" stroke-width="1.5" /><text x="176" y="331" class="sch-rail" fill="#94A3B8">_stext</text>
          </g>

          <line x1="16" y1="344" x2="232" y2="344" stroke="#334155" stroke-width="1" />
          <text x="28" y="360" class="sch-rail" fill="#94A3B8">LMA ${escapeHtml(lmaStr)}</text>
          <text x="220" y="360" text-anchor="end" class="sch-rail" fill="#38BDF8">RO / XIP</text>
        </g>

        <!-- CENTER: ARM CORTEX-M CORE LQFP-48 -->
        <g id="mcu-core">
          <text x="480" y="36" text-anchor="middle" class="sch-sub" fill="#94A3B8" letter-spacing="0.12em">SWD / SYSCLK · CLICK DIE TO FILTER TREEMAP</text>
          <text x="480" y="354" text-anchor="middle" class="sch-sub" fill="#94A3B8" letter-spacing="0.12em">${escapeHtml(targetTitle)} · LQFP-48</text>

          <g fill="#0F172A" stroke="#334155" stroke-width="1.5">
            <rect x="392" y="48" width="8" height="16" rx="1" /><rect x="416" y="48" width="8" height="16" rx="1" />
            <rect x="440" y="48" width="8" height="16" rx="1" /><rect x="464" y="48" width="8" height="16" rx="1" />
            <rect x="488" y="48" width="8" height="16" rx="1" /><rect x="512" y="48" width="8" height="16" rx="1" />
            <rect x="536" y="48" width="8" height="16" rx="1" stroke="#94A3B8" /><rect x="560" y="48" width="8" height="16" rx="1" stroke="#94A3B8" />
            <rect x="392" y="320" width="8" height="16" rx="1" /><rect x="416" y="320" width="8" height="16" rx="1" />
            <rect x="440" y="320" width="8" height="16" rx="1" /><rect x="464" y="320" width="8" height="16" rx="1" />
            <rect x="488" y="320" width="8" height="16" rx="1" /><rect x="512" y="320" width="8" height="16" rx="1" />
            <rect x="536" y="320" width="8" height="16" rx="1" /><rect x="560" y="320" width="8" height="16" rx="1" />
            <rect x="336" y="104" width="16" height="8" rx="1" /><rect x="336" y="128" width="16" height="8" rx="1" />
            <rect x="336" y="152" width="16" height="8" rx="1" stroke="#F59E0B" /><rect x="336" y="176" width="16" height="8" rx="1" />
            <rect x="336" y="200" width="16" height="8" rx="1" stroke="#38BDF8" /><rect x="336" y="224" width="16" height="8" rx="1" />
            <rect x="336" y="248" width="16" height="8" rx="1" stroke="#38BDF8" /><rect x="336" y="272" width="16" height="8" rx="1" />
            <rect x="608" y="104" width="16" height="8" rx="1" /><rect x="608" y="128" width="16" height="8" rx="1" />
            <rect x="608" y="152" width="16" height="8" rx="1" stroke="#2DD4BF" /><rect x="608" y="176" width="16" height="8" rx="1" />
            <rect x="608" y="200" width="16" height="8" rx="1" stroke="#2DD4BF" /><rect x="608" y="224" width="16" height="8" rx="1" />
            <rect x="608" y="248" width="16" height="8" rx="1" stroke="#F59E0B" /><rect x="608" y="272" width="16" height="8" rx="1" />
          </g>

          <rect x="352" y="64" width="256" height="256" rx="8" fill="#0F172A" stroke="#334155" stroke-width="1.5" />
          <rect x="360" y="72" width="240" height="240" rx="4" fill="#090D16" stroke="#334155" stroke-width="1.5" />

          <g id="core-fault-ring" opacity="${isCritical ? 1 : 0}" class="${isCritical ? 'sch-fault-pulse' : ''}">
            <rect x="352" y="64" width="256" height="256" rx="8" fill="none" stroke="#FB7185" stroke-width="2.5" />
          </g>

          <circle cx="372" cy="84" r="3.5" fill="#0F172A" stroke="#334155" stroke-width="1.5" />
          <text x="382" y="87" class="sch-sub" fill="#94A3B8">LQFP-48</text>

          <g id="core-fault-led" opacity="${isCritical ? 1 : 0.28}" class="${isCritical ? 'sch-fault-pulse' : ''}">
            <text x="536" y="87" text-anchor="end" class="sch-sub" fill="${isCritical ? '#FB7185' : '#94A3B8'}">FLT</text>
            <circle cx="544" cy="84" r="3" fill="#FB7185" />
          </g>

          <g id="core-status-led">
            <text x="576" y="87" text-anchor="end" class="sch-sub" fill="#94A3B8">RUN</text>
            <circle cx="586" cy="84" r="7.5" fill="#2DD4BF" fill-opacity="0.28" class="sch-led-halo" filter="url(#elf-glow-led)" />
            <circle cx="586" cy="84" r="3.5" fill="#2DD4BF" stroke="#F8FAFC" stroke-width="0.75" stroke-opacity="0.6" />
          </g>

          <text x="480" y="101" text-anchor="middle" class="sch-mono" font-size="12" font-weight="700" fill="#F8FAFC" letter-spacing="0.06em">${escapeHtml(targetTitle)}</text>
          <text id="sim-core-sub" x="480" y="112" text-anchor="middle" class="sch-mono" font-size="7.5" fill="#38BDF8" letter-spacing="0.08em">ENTRY ${escapeHtml(data.entry_point)} · ARMv7E-M</text>

          <g stroke="#334155" stroke-width="1" fill="none">
            <line x1="436" y1="150" x2="436" y2="158" /><line x1="552" y1="150" x2="552" y2="158" />
            <line x1="422" y1="194" x2="422" y2="202" /><line x1="538" y1="194" x2="538" y2="202" />
            <line x1="422" y1="226" x2="422" y2="234" /><line x1="538" y1="226" x2="538" y2="234" />
            <line x1="398" y1="258" x2="398" y2="266" /><line x1="480" y1="258" x2="480" y2="266" /><line x1="548" y1="258" x2="548" y2="266" />
          </g>

          <g id="core-nvic" class="cursor-pointer"
             data-tip-badge="CORE · INTERRUPT CONTROLLER" data-tip-accent="#38BDF8"
             data-tip-title="NVIC & SCB (System Control Block)"
             data-tip-body="Bộ điều khiển ngắt lồng nhau hỗ trợ tới 240 IRQ, thanh ghi VTOR định vị bảng vector, và các thanh ghi chẩn đoán lỗi CFSR/HFSR."
             data-tip-learn="thumb_bit">
            <rect x="368" y="118" width="136" height="32" rx="3" fill="#0F172A" stroke="#334155" stroke-width="1" />
            <rect x="368" y="118" width="3" height="32" rx="1" fill="#38BDF8" />
            <text x="437" y="131" text-anchor="middle" class="sch-blk-title" fill="#F8FAFC">NVIC / SCB</text>
            <text x="437" y="143" text-anchor="middle" class="sch-blk-sub" fill="#94A3B8">240 IRQ · VTOR · SysTick</text>
          </g>
          <g id="core-debug" class="cursor-pointer"
             data-tip-badge="CORE · DEBUG PORT" data-tip-accent="#94A3B8"
             data-tip-title="SWD / DAP (Serial Wire Debug)"
             data-tip-body="Cổng nạp & gỡ lỗi 2 dây (SWDIO + SWCLK) kết nối ST-Link/J-Link/OpenOCD, cho phép đọc/ghi thanh ghi sống qua Live Hardware Bridge."
             data-tip-hint="Mở HW Bridge trên Header để kết nối">
            <rect x="512" y="118" width="80" height="32" rx="3" fill="#0F172A" stroke="#334155" stroke-width="1" />
            <rect x="589" y="118" width="3" height="32" rx="1" fill="#94A3B8" />
            <text x="551" y="131" text-anchor="middle" class="sch-blk-title" fill="#F8FAFC">SWD / DAP</text>
            <text x="551" y="143" text-anchor="middle" class="sch-blk-sub" fill="#94A3B8">ITM · DWT · FPB</text>
          </g>

          <g id="core-pipeline" class="cursor-pointer"
             data-tip-badge="CORE · EXECUTION PIPELINE" data-tip-accent="#F59E0B"
             data-tip-title="3-Stage Pipeline (Fetch → Decode → Execute)"
             data-tip-body="Cortex-M3/M4 thực thi song song 3 tầng: nạp lệnh tiếp theo từ Flash trong lúc giải mã lệnh trước và thực thi lệnh hiện tại (PC luôn đi trước 4 byte)."
             data-tip-hint="Click để chuyển từng nhịp FETCH → DECODE → EXECUTE">
            <rect x="368" y="158" width="224" height="36" rx="3" fill="#0F172A" stroke="#334155" stroke-width="1" />
            <text id="pipe-header-label" x="480" y="168" text-anchor="middle" class="sch-blk-sub" fill="#94A3B8" letter-spacing="0.12em">3-STAGE PIPELINE (CLICK TO STEP)</text>
            <rect id="pipe-box-1" x="374" y="173" width="64" height="16" rx="2" fill="#38BDF8" stroke="#38BDF8" stroke-width="1" class="sch-pipe-s1" />
            <text x="406" y="184" text-anchor="middle" class="sch-mono" font-size="8" font-weight="700" fill="#F8FAFC">FETCH</text>
            <path d="M 441 181 H 445 M 443 179 L 445 181 L 443 183" fill="none" stroke="#94A3B8" stroke-width="1" />
            <rect id="pipe-box-2" x="448" y="173" width="64" height="16" rx="2" fill="#F59E0B" stroke="#F59E0B" stroke-width="1" class="sch-pipe-s2" />
            <text x="480" y="184" text-anchor="middle" class="sch-mono" font-size="8" font-weight="700" fill="#F8FAFC">DECODE</text>
            <path d="M 515 181 H 519 M 517 179 L 519 181 L 517 183" fill="none" stroke="#94A3B8" stroke-width="1" />
            <rect id="pipe-box-3" x="522" y="173" width="64" height="16" rx="2" fill="#0F766E" stroke="#2DD4BF" stroke-width="1" class="sch-pipe-s3" />
            <text x="554" y="184" text-anchor="middle" class="sch-mono" font-size="8" font-weight="700" fill="#F8FAFC">EXECUTE</text>
          </g>

          <g class="cursor-pointer" data-tip-badge="CORE · ARITHMETIC" data-tip-accent="#2DD4BF"
             data-tip-title="ALU & DSP/SIMD Unit"
             data-tip-body="Khối tính toán 32-bit thực hiện phép cộng/trừ/dịch bit/nhân MAC trong 1 chu kỳ, tối ưu cho lọc số FIR/FFT và điều khiển động cơ.">
            <rect x="368" y="202" width="108" height="24" rx="3" fill="#2DD4BF" fill-opacity="0.10" stroke="#2DD4BF" stroke-width="1" />
            <text x="422" y="217" text-anchor="middle" class="sch-mono" font-size="8.5" font-weight="700" fill="#2DD4BF">ALU · DSP/SIMD</text>
          </g>
          <g class="cursor-pointer" data-tip-badge="CORE · FLOATING POINT" data-tip-accent="#F59E0B"
             data-tip-title="FPU · FPv4-SP (Cortex-M4F)"
             data-tip-body="Bộ đồng xử lý số thực dấu phẩy động 32-bit. Lưu ý: phải bật CP10/CP11 trong SCB->CPACR trước khi chạy lệnh float, nếu không sẽ dính lỗi UFSR.NOCP!">
            <rect x="484" y="202" width="108" height="24" rx="3" fill="#F59E0B" fill-opacity="0.10" stroke="#F59E0B" stroke-width="1" />
            <text x="538" y="217" text-anchor="middle" class="sch-mono" font-size="8.5" font-weight="700" fill="#F59E0B">FPU · FPv4-SP</text>
          </g>

          <g class="cursor-pointer" data-tip-badge="CORE · REGISTER BANK" data-tip-accent="#38BDF8"
             data-tip-title="Core Register Bank (R0–R15 + xPSR)"
             data-tip-body="13 thanh ghi đa dụng R0–R12, con trỏ ngăn xếp SP (MSP/PSP), Link Register (LR lưu địa chỉ trả về), Program Counter (PC) và thanh ghi cờ trạng thái xPSR."
             data-tip-learn="stack_frame">
            <rect x="368" y="234" width="224" height="24" rx="3" fill="#0F172A" stroke="#334155" stroke-width="1" />
            <text x="480" y="249" text-anchor="middle" class="sch-mono" font-size="8" font-weight="700">
              <tspan fill="#F8FAFC">R0–R12</tspan><tspan fill="#334155"> · </tspan>
              <tspan fill="#2DD4BF">MSP/PSP</tspan><tspan fill="#334155"> · </tspan>
              <tspan fill="#F59E0B">LR</tspan><tspan fill="#334155"> · </tspan>
              <tspan fill="#38BDF8">PC</tspan><tspan fill="#334155"> · </tspan>
              <tspan fill="#94A3B8">xPSR</tspan>
            </text>
          </g>

          <g class="cursor-pointer" data-tip-badge="CORE · MEMORY PROTECTION" data-tip-accent="#FB7185"
             data-tip-title="MPU (Memory Protection Unit · 8 Regions)"
             data-tip-body="Bảo vệ vùng nhớ bằng phần cứng (chống thực thi XN trên RAM, đặt vùng cấm dưới đáy Stack để bắt Stack Overflow bằng MemManage Fault).">
            <rect x="368" y="266" width="60" height="38" rx="3" fill="#0F172A" stroke="#FB7185" stroke-width="1" stroke-opacity="0.65" />
            <text x="398" y="281" text-anchor="middle" class="sch-blk-title" fill="#F8FAFC">MPU</text>
            <text x="398" y="294" text-anchor="middle" class="sch-mono" font-size="7" fill="#FB7185">8 REGIONS</text>
          </g>

          <g class="cursor-pointer" data-tip-badge="CORE · INTERCONNECT" data-tip-accent="#38BDF8"
             data-tip-title="AHB-Lite Bus Matrix"
             data-tip-body="Ma trận chuyển mạch cho phép CPU, DMA và ngoại vi truy cập Flash (I-Code/D-Code) và SRAM (System Bus) đồng thời.">
            <rect x="436" y="266" width="156" height="38" rx="3" fill="#0F172A" stroke="#38BDF8" stroke-width="1" stroke-opacity="0.7" />
            <text x="514" y="278" text-anchor="middle" class="sch-blk-title" font-size="8" fill="#F8FAFC">AHB-LITE BUS MATRIX</text>
            <rect x="442" y="284" width="44" height="14" rx="2" fill="#090D16" stroke="#38BDF8" stroke-width="0.9" /><text x="464" y="294" text-anchor="middle" class="sch-mono" font-size="7" fill="#38BDF8">I-CODE</text>
            <rect x="492" y="284" width="44" height="14" rx="2" fill="#090D16" stroke="#38BDF8" stroke-width="0.9" /><text x="514" y="294" text-anchor="middle" class="sch-mono" font-size="7" fill="#38BDF8">D-CODE</text>
            <rect x="542" y="284" width="44" height="14" rx="2" fill="#090D16" stroke="#2DD4BF" stroke-width="0.9" /><text x="564" y="294" text-anchor="middle" class="sch-mono" font-size="7" fill="#2DD4BF">SYSTEM</text>
          </g>
        </g>

        <!-- RIGHT: SRAM DIE (Clickable Treemap Filter + Interactive Stack Overflow Drag) -->
        <g id="die-sram" data-die-filter="SRAM" class="cursor-pointer">
          <rect x="728" y="24" width="216" height="344" rx="8" fill="#0F172A" stroke="${sramBorder}" stroke-width="${sramActive ? 2.5 : 1.5}" />
          <rect x="740" y="38" width="8" height="8" rx="2" fill="#2DD4BF" />
          <text x="756" y="46" class="sch-title" fill="#F8FAFC">SRAM DIE</text>
          <rect x="888" y="35" width="44" height="15" rx="3" fill="#090D16" stroke="#334155" stroke-width="1" />
          <text x="910" y="45" text-anchor="middle" class="sch-sub" fill="#2DD4BF">${s.sram_percent.toFixed(1)}%</text>
          <text x="740" y="62" class="sch-mono" font-size="10.5" fill="#2DD4BF">${escapeHtml(sramBase)}</text>
          <text x="932" y="62" text-anchor="end" class="sch-rail" fill="#94A3B8">${formatHumanBytes(s.sram_used_bytes)} / ${formatHumanBytes(s.sram_limit_bytes)}</text>
          <line x1="728" y1="72" x2="944" y2="72" stroke="#334155" stroke-width="1.5" />

          <rect x="792" y="80" width="144" height="256" rx="4" fill="#090D16" stroke="#334155" stroke-width="1.5" />

          <g id="bar-stack-down" data-hl-group="stack"
             data-tip-badge="SRAM · INTERACTIVE STACK" data-tip-accent="#2DD4BF"
             data-tip-title="MSP Stack (Mọc đi xuống từ đỉnh RAM)"
             data-tip-body="Stack chứa biến cục bộ và frame ngắt, mọc ngược từ địa chỉ cao (_estack) xuống thấp. Nếu tràn xuống chạm .bss sẽ ghi đè dữ liệu toàn cục và gây HardFault!"
             data-tip-learn="stack_frame" data-tip-hint="Kéo thanh ↕ mép dưới để mô phỏng Stack Overflow!">
            <rect id="sim-stack-rect" x="800" y="88" width="128" height="${stackH}" rx="2" fill="#2DD4BF" fill-opacity="0.22" stroke="#2DD4BF" stroke-width="1.5" />
            <rect id="sim-stack-edge" x="924" y="88" width="4" height="${stackH}" rx="1" fill="#2DD4BF" />
            <line x1="800" y1="88" x2="928" y2="88" stroke="#2DD4BF" stroke-width="2.5" />
            <text x="862" y="102" text-anchor="middle" class="sch-sec" font-size="9.5" fill="#F8FAFC">STACK (MSP)</text>
            <text id="sim-stack-label" x="862" y="114" text-anchor="middle" class="sch-sub" fill="#2DD4BF">GROWS DOWN</text>
            <!-- Draggable Stack Resize Handle (cleanly below text) -->
            <g id="drag-stack-handle" data-drag-handle="stack" class="cursor-ns-resize">
              <rect id="sim-stack-grip" x="800" y="${yStackBottom - 11}" width="128" height="11" rx="2" fill="#0F766E" fill-opacity="0.7" stroke="#2DD4BF" stroke-width="1" />
              <text id="sim-stack-grip-txt" x="864" y="${yStackBottom - 3}" text-anchor="middle" class="sch-mono" font-size="7" font-weight="700" fill="#F8FAFC">↕ DRAG STACK</text>
            </g>
          </g>

          <g id="bar-sram-free"
             data-tip-badge="SRAM · FREE / HEAP" data-tip-accent="#94A3B8"
             data-tip-title="Khoảng trống giữa Heap (.bss) và Stack"
             data-tip-body="Vùng đệm an toàn (Headroom) trong SRAM. Heap mọc đi lên từ _ebss, Stack mọc đi xuống từ _estack — tuyệt đối không được để 2 vùng này giao nhau.">
            <rect id="sim-sram-free-rect" x="800" y="${yStackBottom}" width="128" height="${Math.max(0, hSramFree)}" rx="2" fill="url(#elf-hatch-unused)" stroke="#334155" stroke-width="1" stroke-dasharray="3 3" />
            <text id="sim-sram-free-txt" x="864" y="${yStackBottom + Math.max(12, hSramFree / 2) + 3}" text-anchor="middle" class="sch-sub" fill="#94A3B8" opacity="${hSramFree >= 24 ? 1 : 0}">FREE / HEAP</text>
          </g>

          <g id="sram-overlap-alert" opacity="${isSramOverlap ? 1 : 0}" class="${isSramOverlap ? 'sch-fault-pulse' : ''}">
            <rect x="800" y="180" width="128" height="34" rx="3" fill="#2A0F1A" stroke="#FB7185" stroke-width="1.8" />
            <text id="sram-overlap-txt" x="864" y="200" text-anchor="middle" class="sch-sec" fill="#FB7185" font-size="9">RAM PRESSURE &gt;90%</text>
          </g>

          <g id="bar-bss" data-hl-group="bss" data-drill-section=".bss"
             data-tip-badge="SRAM · SHT_NOBITS" data-tip-accent="#2DD4BF"
             data-tip-title=".bss (Biến toàn cục chưa khởi tạo / = 0)"
             data-tip-body="Chiếm 0 byte trong Flash nhưng chiếm SRAM. Startup code tự ghi 0x00000000 toàn bộ vùng này trước khi gọi main()."
             data-tip-metrics="Size=${formatHumanBytes(bd.bss)} (${formatExactBytes(bd.bss)})"
             data-tip-learn="bss_nobits" data-tip-hint="Click để lọc Symbols của .bss">
            <rect id="sim-sram-bss-bar" x="800" y="${yBssSram}" width="128" height="${hBssSram}" rx="2" fill="#2DD4BF" fill-opacity="0.16" stroke="#2DD4BF" stroke-width="1.5" class="sim-die-rect" />
            <rect id="sim-sram-bss-edge" x="924" y="${yBssSram}" width="4" height="${hBssSram}" rx="1" fill="#2DD4BF" fill-opacity="0.75" />
            ${hBssSram >= 18 ? `<text x="862" y="${yBssSram + hBssSram / 2 + 3}" text-anchor="middle" class="sch-sec" font-size="10" fill="#F8FAFC">.bss ${formatHumanBytes(bd.bss)}</text>` : ''}
          </g>

          <g id="bar-data-sram" data-hl-group="data" data-drill-section=".data"
             data-tip-badge="SRAM · VMA RUNTIME" data-tip-accent="#F59E0B"
             data-tip-title=".data (Biến toàn cục có khởi tạo trong RAM)"
             data-tip-body="Được Reset_Handler sao chép từ Flash LMA sang địa chỉ SRAM VMA này lúc khởi động để CPU có thể thay đổi giá trị trong khi chạy."
             data-tip-metrics="Size=${formatExactBytes(bd.data)} | VMA=${escapeHtml(vmaStr)}"
             data-tip-learn="lma_vma" data-tip-hint="Click để lọc Symbols của .data">
            <rect id="sim-sram-data-bar" x="800" y="${yDataSram}" width="128" height="${hDataSram}" rx="2" fill="#F59E0B" fill-opacity="0.22" stroke="#F59E0B" stroke-width="1.5" class="sim-die-rect" />
            <rect id="sim-sram-data-edge" x="924" y="${yDataSram}" width="4" height="${hDataSram}" rx="1" fill="#F59E0B" />
            ${hDataSram >= 16 ? `<text x="862" y="${yDataSram + hDataSram / 2 + 3}" text-anchor="middle" class="sch-sec" font-size="9.5" fill="#F8FAFC">.data ${formatHumanBytes(bd.data)}</text>` : ''}
          </g>

          <g id="sram-symbol-rail">
            <line x1="787" y1="88" x2="792" y2="88" stroke="#2DD4BF" stroke-width="1.5" /><text x="784" y="91" text-anchor="end" class="sch-rail" fill="#2DD4BF" font-weight="700">_estack</text>
            <line id="sim-sp-tick" x1="787" y1="${yStackBottom}" x2="792" y2="${yStackBottom}" stroke="#2DD4BF" stroke-width="1.5" /><text id="sim-sp-rail-txt" x="784" y="${yStackBottom + 3}" text-anchor="end" class="sch-rail" fill="#94A3B8">SP</text>
            <line x1="787" y1="${railEbssY}" x2="792" y2="${railEbssY}" stroke="#2DD4BF" stroke-width="1.5" /><text x="784" y="${railEbssY + 3}" text-anchor="end" class="sch-rail" fill="#2DD4BF">_ebss</text>
            <line x1="787" y1="${railEdataY}" x2="792" y2="${railEdataY}" stroke="#F59E0B" stroke-width="1.5" /><text x="784" y="${railEdataY + 3}" text-anchor="end" class="sch-rail" fill="#F59E0B">_edata</text>
            <line x1="787" y1="328" x2="792" y2="328" stroke="#334155" stroke-width="1.5" /><text x="784" y="331" text-anchor="end" class="sch-rail" fill="#94A3B8">_sdata</text>
          </g>

          <line x1="728" y1="344" x2="944" y2="344" stroke="#334155" stroke-width="1" />
          <text x="740" y="360" class="sch-rail" fill="#94A3B8">VMA ${escapeHtml(vmaStr)}</text>
          <text x="932" y="360" text-anchor="end" class="sch-rail" fill="#2DD4BF">RW / RAM</text>
        </g>

        <!-- Bottom Signal Legend -->
        <g id="signal-legend">
          <rect x="210" y="376" width="540" height="28" rx="6" fill="#0F172A" stroke="#334155" stroke-width="1.5" />
          <rect x="226" y="386" width="8" height="8" rx="2" fill="#38BDF8" /><text x="240" y="393" class="sch-rail" fill="#F8FAFC">.text ${formatHumanBytes(bd.text)}</text>
          <rect x="348" y="386" width="8" height="8" rx="2" fill="#38BDF8" fill-opacity="0.55" /><text x="362" y="393" class="sch-rail" fill="#CBD5E1">.rodata ${formatHumanBytes(bd.rodata)}</text>
          <rect x="486" y="386" width="8" height="8" rx="2" fill="#F59E0B" /><text x="500" y="393" class="sch-rail" fill="#FBBF24">.data ${formatExactBytes(bd.data)}</text>
          <rect x="622" y="386" width="8" height="8" rx="2" fill="#2DD4BF" /><text x="636" y="393" class="sch-rail" fill="#2DD4BF">.bss ${formatHumanBytes(bd.bss)}</text>
        </g>
      </svg>
    </div>
  `;

  // Enhance with Fullscreen Lightbox (⛶ Phóng to), Zoom/Pan, Hover Popups & Cross-Highlight
  const enhanced = enhanceSchematicStage(stage, {
    title: `ARM Cortex-M Microarchitecture · ${data.filename}`,
  });

  // Click section block to drill down into Symbols table
  stage.querySelectorAll('[data-drill-section]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.altKey) return;
      e.stopPropagation();
      const secName = el.dataset.drillSection;
      const symTabBtn = document.getElementById('table-tab-symbols');
      const symInput = document.getElementById('symbol-search-input');
      if (symTabBtn) symTabBtn.click();
      if (symInput) {
        symInput.value = secName;
        renderSymbolsTable();
      }
      document.getElementById('symbols-table-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });

  // Click Flash/SRAM die background to filter Treemap
  stage.querySelectorAll('[data-die-filter]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.altKey || e.target.closest?.('[data-drag-handle],[data-drill-section]')) return;
      const targetRegion = el.dataset.dieFilter;
      treemapRegionFilter = treemapRegionFilter === targetRegion ? 'ALL' : targetRegion;
      document.querySelectorAll('.treemap-filter-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.treemapRegion === treemapRegionFilter);
      });
      renderSiliconStage(data);
      renderTreemap(data.treemap);
    });
  });

  // Interactive 3-Stage Pipeline Step-Through (Click pipeline box to step FETCH -> DECODE -> EXECUTE -> AUTO)
  let pipeStep = 0; // 0=auto, 1=FETCH, 2=DECODE, 3=EXECUTE
  const pipeGroup = stage.querySelector('#core-pipeline');
  pipeGroup?.addEventListener('click', (e) => {
    if (e.altKey) return;
    e.stopPropagation();
    pipeStep = (pipeStep + 1) % 4;
    const lbl = stage.querySelector('#pipe-header-label');
    const boxes = [stage.querySelector('#pipe-box-1'), stage.querySelector('#pipe-box-2'), stage.querySelector('#pipe-box-3')];
    const labels = ['3-STAGE PIPELINE (AUTO)', 'STEP 1/3 · FETCH FROM FLASH', 'STEP 2/3 · DECODE THUMB', 'STEP 3/3 · EXECUTE IN ALU'];
    if (lbl) lbl.textContent = labels[pipeStep];
    boxes.forEach((b, i) => {
      if (!b) return;
      if (pipeStep === 0) {
        b.setAttribute('class', `sch-pipe-s${i + 1}`);
        b.removeAttribute('fill-opacity');
      } else {
        b.setAttribute('class', '');
        b.setAttribute('fill-opacity', pipeStep === i + 1 ? '0.45' : '0.06');
      }
    });
  });

  // Interactive 60fps Drag-to-Simulate Stack Overflow on MSP Stack Handle
  const svg = enhanced?.svg;
  const dragHandle = stage.querySelector('#drag-stack-handle');
  if (svg && dragHandle) {
    let draggingStack = false;
    const updateSimulatedStack = (nextStackH) => {
      const clampedH = Math.max(26, Math.min(chamberH - 4, nextStackH));
      const newBottom = chamberTop + clampedH;
      const simBytes = Math.round((clampedH / chamberH) * s.sram_limit_bytes);
      const collided = newBottom >= yBssSram;
      const overflowBytes = collided ? Math.round(((newBottom - yBssSram) / chamberH) * s.sram_limit_bytes) : 0;
      const headroomBytes = Math.max(0, s.sram_limit_bytes - s.sram_used_bytes - simBytes);

      const stackRect = stage.querySelector('#sim-stack-rect');
      const stackEdge = stage.querySelector('#sim-stack-edge');
      const grip = stage.querySelector('#sim-stack-grip');
      const gripTxt = stage.querySelector('#sim-stack-grip-txt');
      const stackLbl = stage.querySelector('#sim-stack-label');
      const freeRect = stage.querySelector('#sim-sram-free-rect');
      const freeTxt = stage.querySelector('#sim-sram-free-txt');
      const spTick = stage.querySelector('#sim-sp-tick');
      const spTxt = stage.querySelector('#sim-sp-rail-txt');
      const alertBox = stage.querySelector('#sram-overlap-alert');
      const alertTxt = stage.querySelector('#sram-overlap-txt');
      const fltRing = stage.querySelector('#core-fault-ring');
      const fltLed = stage.querySelector('#core-fault-led');
      const statusEl = document.getElementById('elf-boot-status');

      const stkColor = collided ? '#FB7185' : '#2DD4BF';
      stackRect?.setAttribute('height', String(clampedH));
      stackRect?.setAttribute('stroke', stkColor);
      stackRect?.setAttribute('fill', stkColor);
      stackEdge?.setAttribute('height', String(clampedH));
      stackEdge?.setAttribute('fill', stkColor);
      grip?.setAttribute('y', String(newBottom - 6));
      grip?.setAttribute('stroke', stkColor);
      grip?.setAttribute('fill', stkColor);
      gripTxt?.setAttribute('y', String(newBottom + 2.5));
      if (stackLbl) {
        stackLbl.textContent = `${formatHumanBytes(simBytes)} SIM`;
        stackLbl.setAttribute('fill', stkColor);
      }

      const newFreeH = Math.max(0, yBssSram - newBottom);
      freeRect?.setAttribute('y', String(newBottom));
      freeRect?.setAttribute('height', String(newFreeH));
      freeTxt?.setAttribute('y', String(newBottom + newFreeH / 2 + 3));
      freeTxt?.setAttribute('opacity', newFreeH >= 22 ? '1' : '0');

      spTick?.setAttribute('y1', String(newBottom));
      spTick?.setAttribute('y2', String(newBottom));
      spTxt?.setAttribute('y', String(newBottom + 3));
      if (spTxt) spTxt.textContent = collided ? 'SP!' : 'SP';

      if (alertBox && alertTxt) {
        alertBox.setAttribute('opacity', collided || isSramOverlap ? '1' : '0');
        alertBox.setAttribute('class', collided || isSramOverlap ? 'sch-fault-pulse' : '');
        alertTxt.textContent = collided ? `STACK OVERFLOW (-${formatHumanBytes(overflowBytes)})` : 'RAM PRESSURE >90%';
      }
      if (fltRing) {
        fltRing.setAttribute('opacity', collided || isCritical ? '1' : '0');
        fltRing.setAttribute('class', collided || isCritical ? 'sch-fault-pulse' : '');
      }
      if (fltLed) {
        fltLed.setAttribute('opacity', collided || isCritical ? '1' : '0.28');
      }
      if (statusEl) {
        statusEl.textContent = collided
          ? `⚠ STACK OVERFLOW! Simulated Stack (${formatHumanBytes(simBytes)}) collided with .bss by ${formatHumanBytes(overflowBytes)}! (Double-click handle to reset)`
          : `Stack What-If Sim: ${formatHumanBytes(simBytes)} used · ${formatHumanBytes(headroomBytes)} SRAM headroom remaining (Double-click handle to reset)`;
      }
    };

    dragHandle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      draggingStack = true;
      dragHandle.setPointerCapture?.(e.pointerId);
    });
    dragHandle.addEventListener('pointermove', (e) => {
      if (!draggingStack) return;
      const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
      updateSimulatedStack(pt.y - chamberTop);
    });
    const endDrag = () => {
      draggingStack = false;
    };
    dragHandle.addEventListener('pointerup', endDrag);
    dragHandle.addEventListener('pointercancel', endDrag);
    dragHandle.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      updateSimulatedStack(stackH);
    });
  }
}

function replayBootCopySimulation() {
  const data = appState.currentElfData;
  if (!data) return;
  if (!document.getElementById('sim-sram-data-bar')) {
    renderSiliconStage(data);
  }
  if (bootSimRaf) cancelAnimationFrame(bootSimRaf);

  const bd = data.memory_summary.breakdown;
  const statusEl = document.getElementById('elf-boot-status');
  const start = performance.now();
  const dataDur = 1400;
  const bssDur = 1200;

  function tick(now) {
    const elapsed = now - start;
    if (elapsed < dataDur) {
      const p = elapsed / dataDur;
      const copied = Math.round(bd.data * p);
      _applyBootFrameInPlace(data, {
        stage: 'data',
        dataRatio: p,
        bssRatio: 0,
        phaseText: 'COPY .data',
        subText: `${copied.toLocaleString()} / ${bd.data.toLocaleString()} B`,
      });
      if (statusEl) statusEl.textContent = `Reset_Handler: Copying .data Flash LMA → SRAM VMA (${copied} / ${bd.data} B)`;
      bootSimRaf = requestAnimationFrame(tick);
    } else if (elapsed < dataDur + bssDur) {
      const p = (elapsed - dataDur) / bssDur;
      const zeroed = Math.round(bd.bss * p);
      _applyBootFrameInPlace(data, {
        stage: 'bss',
        dataRatio: 1,
        bssRatio: p,
        phaseText: 'ZERO .bss',
        subText: `${zeroed.toLocaleString()} / ${bd.bss.toLocaleString()} B`,
      });
      if (statusEl) statusEl.textContent = `Reset_Handler: Zero-filling .bss in SRAM (${zeroed.toLocaleString()} / ${bd.bss.toLocaleString()} B)`;
      bootSimRaf = requestAnimationFrame(tick);
    } else {
      _applyBootFrameInPlace(data, null);
      if (statusEl) statusEl.textContent = `Boot complete (${bd.data} B copied, ${bd.bss.toLocaleString()} B zeroed) → main()`;
      bootSimRaf = null;
    }
  }
  bootSimRaf = requestAnimationFrame(tick);
}

function renderAnalyzeResponse(data) {
  appState.currentElfId = data.elf_id;
  appState.currentElfData = data;
  syncArtifactBadges();

  document.getElementById('elf-meta-filename').textContent = data.filename;
  document.getElementById('elf-meta-entry').textContent = data.entry_point;
  document.getElementById('elf-meta-id').textContent = data.elf_id;
  document.getElementById('elf-active-toolbar').classList.remove('hidden');
  document.getElementById('elf-active-toolbar').classList.add('flex');

  // Enable quick "Use Current ELF as Base" button in Diff view
  if (appState.currentElfFile) {
    document.getElementById('btn-use-current-base')?.classList.remove('hidden');
  }

  document.getElementById('elf-dropzone').classList.add('hidden');
  document.getElementById('elf-results').classList.remove('hidden');

  renderSiliconStage(data);
  renderMemorySummary(data.memory_summary);
  renderSectionsTable(data.sections);
  flatSymbols = extractFlatSymbols(data.treemap);
  renderSymbolsTable();
  renderTreemap(data.treemap);
}

async function analyzeElfFile(file) {
  clearError();
  if (!file) return;

  const skeleton = document.getElementById('elf-loading-skeleton');
  const results = document.getElementById('elf-results');
  const dropzone = document.getElementById('elf-dropzone');

  dropzone.classList.add('hidden');
  results.classList.add('hidden');
  skeleton.classList.remove('hidden');

  const formData = new FormData();
  formData.append('file', file);
  if (appState.activeTarget?.id) {
    formData.append('target_id', appState.activeTarget.id);
  }

  try {
    const res = await fetch('/api/v1/elf/analyze', {
      method: 'POST',
      body: formData,
    });
    const payload = await res.json();
    if (!res.ok) {
      throw new Error(payload.detail || `Server returned HTTP ${res.status}`);
    }

    appState.currentElfFile = file;
    skeleton.classList.add('hidden');
    renderAnalyzeResponse(payload);
  } catch (err) {
    skeleton.classList.add('hidden');
    if (appState.currentElfData) {
      results.classList.remove('hidden');
    } else {
      dropzone.classList.remove('hidden');
    }
    showError(err.message || 'Failed to analyze ELF file.');
  }
}

/* ========================================================================== */
/* Binary Diff Rendering                                                      */
/* ========================================================================== */
function renderDeltaCard(valueElId, humanElId, deltaBytes) {
  const valEl = document.getElementById(valueElId);
  const humEl = document.getElementById(humanElId);
  if (!valEl || !humEl) return;

  valEl.textContent = formatSignedBytes(deltaBytes);
  if (deltaBytes > 0) {
    valEl.className = 'mt-1.5 text-xl font-mono font-semibold tabular-nums text-rose-400';
    humEl.textContent = `+${formatHumanBytes(deltaBytes)} increase`;
  } else if (deltaBytes < 0) {
    valEl.className = 'mt-1.5 text-xl font-mono font-semibold tabular-nums text-emerald-400';
    humEl.textContent = `${formatHumanBytes(deltaBytes)} saved`;
  } else {
    valEl.className = 'mt-1.5 text-xl font-mono font-semibold tabular-nums text-slate-300';
    humEl.textContent = 'No net change';
  }
}

function renderDiffStatusBadge(status) {
  if (status === 'added') {
    return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 whitespace-nowrap">+ ADDED</span>';
  }
  if (status === 'removed') {
    return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/35 whitespace-nowrap">- REMOVED</span>';
  }
  return '<span class="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/35 whitespace-nowrap">~ MODIFIED</span>';
}

function renderDiffTable() {
  const tbody = document.getElementById('diff-table-body');
  if (!tbody || !diffData) return;

  const q = (document.getElementById('diff-search-input')?.value || '').trim().toLowerCase();
  const rows = (diffData.symbols || []).filter((item) => {
    if (diffStatusFilter !== 'ALL' && item.status !== diffStatusFilter) return false;
    if (q && !item.name.toLowerCase().includes(q) && !item.section.toLowerCase().includes(q)) return false;
    return true;
  });

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="px-4 py-8 text-center text-slate-500">No symbol differences match the current filter.</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map((item) => {
      const deltaClass = item.delta > 0 ? 'text-rose-400' : item.delta < 0 ? 'text-emerald-400' : 'text-slate-400';
      return `
        <tr class="hover:bg-elevated/60 transition-colors">
          <td class="px-4 py-2">${renderDiffStatusBadge(item.status)}</td>
          <td class="px-4 py-2 text-slate-100 font-medium">${escapeHtml(item.name)}</td>
          <td class="px-4 py-2 text-slate-300">${escapeHtml(item.section)}</td>
          <td class="px-4 py-2">${renderRegionBadge(item.region)}</td>
          <td class="px-4 py-2 text-right text-slate-400" title="${formatHumanBytes(item.base_size)}">${formatExactBytes(item.base_size)}</td>
          <td class="px-4 py-2 text-right text-slate-200" title="${formatHumanBytes(item.new_size)}">${formatExactBytes(item.new_size)}</td>
          <td class="px-4 py-2 text-right font-semibold ${deltaClass}" title="${formatHumanBytes(item.delta)}">${formatSignedBytes(item.delta)}</td>
        </tr>
      `;
    })
    .join('');
}

function renderDiffResponse(data) {
  diffData = data;
  document.getElementById('diff-results').classList.remove('hidden');

  renderDeltaCard('diff-flash-delta', 'diff-flash-delta-human', data.summary_delta.flash_delta_bytes);
  renderDeltaCard('diff-sram-delta', 'diff-sram-delta-human', data.summary_delta.sram_delta_bytes);

  const syms = data.symbols || [];
  const added = syms.filter((s) => s.status === 'added').length;
  const removed = syms.filter((s) => s.status === 'removed').length;
  const modified = syms.filter((s) => s.status === 'modified').length;

  document.getElementById('diff-total-changed').textContent = String(syms.length);
  document.getElementById('diff-file-pair').textContent = `${data.base_file} → ${data.new_file}`;
  document.getElementById('diff-count-added').textContent = `+${added} added`;
  document.getElementById('diff-count-removed').textContent = `-${removed} removed`;
  document.getElementById('diff-count-modified').textContent = `~${modified} mod`;

  renderDiffTable();
}

async function runBinaryDiff() {
  clearError();
  if (!diffBaseFile || !diffNewFile) return;

  const btn = document.getElementById('btn-run-diff');
  const originalLabel = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Comparing…';

  const formData = new FormData();
  formData.append('base_file', diffBaseFile);
  formData.append('new_file', diffNewFile);
  if (appState.activeTarget?.id) {
    formData.append('target_id', appState.activeTarget.id);
  }

  try {
    const res = await fetch('/api/v1/elf/diff', {
      method: 'POST',
      body: formData,
    });
    const payload = await res.json();
    if (!res.ok) {
      throw new Error(payload.detail || `Diff failed with HTTP ${res.status}`);
    }
    renderDiffResponse(payload);
  } catch (err) {
    showError(err.message || 'Failed to compute binary diff.');
  } finally {
    btn.innerHTML = originalLabel;
    btn.disabled = !(diffBaseFile && diffNewFile);
  }
}

/* ========================================================================== */
/* Shared Dropzone & Keyboard Wiring                                          */
/* ========================================================================== */
function wireDropzone(zoneEl, inputEl, onFileSelected) {
  if (!zoneEl || !inputEl) return;

  zoneEl.addEventListener('click', () => inputEl.click());
  zoneEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      inputEl.click();
    }
  });

  ['dragenter', 'dragover'].forEach((evt) => {
    zoneEl.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      zoneEl.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    zoneEl.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      zoneEl.classList.remove('drag-over');
    });
  });

  zoneEl.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) onFileSelected(file);
  });

  inputEl.addEventListener('change', () => {
    const file = inputEl.files?.[0];
    if (file) onFileSelected(file);
    inputEl.value = '';
  });
}

function setDiffSlot(slot, file) {
  if (slot === 'base') {
    diffBaseFile = file;
    document.getElementById('diff-base-name').textContent = file.name;
    document.getElementById('diff-base-size').textContent = `${formatHumanBytes(file.size)} (${formatExactBytes(file.size)})`;
  } else {
    diffNewFile = file;
    document.getElementById('diff-new-name').textContent = file.name;
    document.getElementById('diff-new-size').textContent = `${formatHumanBytes(file.size)} (${formatExactBytes(file.size)})`;
  }
  const runBtn = document.getElementById('btn-run-diff');
  if (runBtn) runBtn.disabled = !(diffBaseFile && diffNewFile);
}

/* ========================================================================== */
/* Public Lifecycle Hooks                                                     */
/* ========================================================================== */
export function onTargetChanged(newTarget) {
  if (!newTarget || !appState.currentElfData) return;
  // Re-evaluate against new target limits cleanly by re-analyzing the active ELF file if available.
  if (appState.currentElfFile) {
    analyzeElfFile(appState.currentElfFile);
  }
}

export function hydrateElfFromDemo(data) {
  appState.currentElfFile = null;
  renderAnalyzeResponse(data);
}

async function loadBuildHistory() {
  const tbody = document.getElementById('history-table-body');
  const chartEl = document.getElementById('history-trend-chart');
  if (!tbody) return;

  try {
    const res = await fetch('/api/v1/history?limit=40');
    const data = await res.json();
    const entries = data.entries || [];

    if (entries.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="px-4 py-8 text-center text-slate-500">No builds recorded yet. Analyze an .elf file or click ⚡ Load Demo.</td></tr>';
      if (historyChart) historyChart.clear();
      return;
    }

    tbody.innerHTML = [...entries]
      .reverse()
      .map(
        (e) => `
          <tr class="hover:bg-elevated/60">
            <td class="px-4 py-2 text-slate-400">${escapeHtml(e.created_at.replace('T', ' ').replace('+00:00', ''))}</td>
            <td class="px-4 py-2 text-slate-100 font-medium">${escapeHtml(e.filename)}</td>
            <td class="px-4 py-2 text-slate-400">${escapeHtml(e.target_id)}</td>
            <td class="px-4 py-2 text-right text-sky-300">${formatHumanBytes(e.flash_used_bytes)} (${e.flash_percent.toFixed(1)}%)</td>
            <td class="px-4 py-2 text-right text-teal-300">${formatHumanBytes(e.sram_used_bytes)} (${e.sram_percent.toFixed(1)}%)</td>
            <td class="px-4 py-2 text-right">
              <button type="button" data-del-hist="${e.id}" class="text-rose-400 hover:text-rose-300 text-xs">Delete</button>
            </td>
          </tr>
        `
      )
      .join('');

    tbody.querySelectorAll('[data-del-hist]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await fetch(`/api/v1/history/${btn.dataset.delHist}`, { method: 'DELETE' });
        loadBuildHistory();
      });
    });

    if (chartEl && typeof echarts !== 'undefined') {
      if (!historyChart) {
        historyChart = echarts.init(chartEl, null, { renderer: 'canvas' });
        window.addEventListener('resize', () => historyChart && historyChart.resize());
      }
      historyChart.setOption({
        backgroundColor: '#0B0E14',
        tooltip: { trigger: 'axis', backgroundColor: '#11141C', borderColor: '#334155', textStyle: { color: '#F1F5F9', fontFamily: 'JetBrains Mono, monospace', fontSize: 11 } },
        legend: { data: ['FLASH (KB)', 'SRAM (KB)'], textStyle: { color: '#94A3B8', fontFamily: 'JetBrains Mono, monospace', fontSize: 11 }, top: 4 },
        grid: { left: 52, right: 24, top: 36, bottom: 32 },
        xAxis: { type: 'category', data: entries.map((e, i) => `#${i + 1} ${e.filename.slice(0, 14)}`), axisLabel: { color: '#64748B', fontSize: 10 }, axisLine: { lineStyle: { color: '#22283A' } } },
        yAxis: { type: 'value', name: 'KB', nameTextStyle: { color: '#64748B' }, axisLabel: { color: '#94A3B8', fontSize: 10 }, splitLine: { lineStyle: { color: '#1E2433' } } },
        series: [
          { name: 'FLASH (KB)', type: 'line', smooth: true, data: entries.map((e) => Number((e.flash_used_bytes / 1024).toFixed(2))), itemStyle: { color: '#38BDF8' }, areaStyle: { color: 'rgba(56,189,248,0.12)' } },
          { name: 'SRAM (KB)', type: 'line', smooth: true, data: entries.map((e) => Number((e.sram_used_bytes / 1024).toFixed(2))), itemStyle: { color: '#2DD4BF' }, areaStyle: { color: 'rgba(45,212,191,0.12)' } },
        ],
      });
    }
  } catch (err) {
    console.error('History load error:', err);
  }
}

/* ========================================================================== */
/* Linker Script (.ld) Visual Memory Mapper (Phase 3B)                        */
/* ========================================================================== */
let activeLinkerFilename = 'custom.ld';
let activeLinkerData = null;

function formatLdLength(bytes) {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)}M`;
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024}K`;
  return `0x${bytes.toString(16).toUpperCase()}`;
}

function updateRegionInLinkerText(text, regionName, newOriginInt, newLengthBytes) {
  const escaped = regionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `(^\\s*${escaped}\\s*(?:\\([^)]*\\))?\\s*:\\s*ORIGIN\\s*=\\s*)([^,\\s]+)(\\s*,\\s*LENGTH\\s*=\\s*)([^\\s\\n/]+)`,
    'm'
  );
  const originHex = `0x${(newOriginInt >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
  const lenToken = formatLdLength(newLengthBytes);
  return text.replace(re, `$1${originHex}$3${lenToken}`);
}

async function analyzeLinkerLiveText(content) {
  clearError();
  try {
    const res = await fetch('/api/v1/linker/analyze-text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: activeLinkerFilename, content }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Failed to analyze linker script text');
    renderLinkerResponse(data);
  } catch (err) {
    showError(err.message);
  }
}

function autoFixLinkerOverlaps() {
  const editor = document.getElementById('linker-editor');
  if (!editor || !activeLinkerData) return;
  let text = editor.value;
  for (const kind of ['FLASH', 'SRAM']) {
    const regs = activeLinkerData.regions
      .filter((r) => r.kind === kind)
      .sort((a, b) => a.origin_int - b.origin_int);
    if (regs.length < 2) continue;
    const totalEnd = Math.max(...regs.map((r) => r.end_int));
    let cursor = regs[0].origin_int;
    for (let i = 0; i < regs.length; i += 1) {
      const r = regs[i];
      let nextOrig = Math.max(r.origin_int, cursor);
      let nextLen = r.length_bytes;
      const nextReg = regs[i + 1];
      if (nextReg && nextOrig + nextLen > nextReg.origin_int && nextReg.origin_int > nextOrig) {
        // Keep subsequent fixed region (like NVM_CONFIG at end of Flash) intact by shrinking current region
        nextLen = nextReg.origin_int - nextOrig;
      } else if (nextOrig + nextLen > totalEnd && totalEnd > nextOrig) {
        nextLen = totalEnd - nextOrig;
      }
      if (nextOrig !== r.origin_int || nextLen !== r.length_bytes) {
        text = updateRegionInLinkerText(text, r.name, nextOrig, Math.max(1024, nextLen));
      }
      cursor = nextOrig + Math.max(1024, nextLen);
    }
  }
  editor.value = text;
  analyzeLinkerLiveText(text);
}

function renderLinkerVisualLane(title, regions, colorScheme, extraSramInfo, sectionPlacements = []) {
  if (!regions.length) return '';
  const sorted = [...regions].sort((a, b) => a.origin_int - b.origin_int);
  const minAddr = sorted[0].origin_int;
  const maxAddr = Math.max(...sorted.map((r) => r.end_int));
  const span = Math.max(1, maxAddr - minAddr);

  const overlaps = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i];
      const b = sorted[j];
      const ovStart = Math.max(a.origin_int, b.origin_int);
      const ovEnd = Math.min(a.end_int, b.end_int);
      if (ovStart < ovEnd) {
        overlaps.push({ start: ovStart, end: ovEnd, names: `${a.name} ∩ ${b.name}`, bytes: ovEnd - ovStart });
      }
    }
  }

  const palette = colorScheme === 'FLASH'
    ? ['bg-sky-600/80 border-sky-400/70', 'bg-indigo-600/80 border-indigo-400/70', 'bg-cyan-600/80 border-cyan-400/70', 'bg-blue-700/80 border-blue-400/70']
    : ['bg-teal-600/80 border-teal-400/70', 'bg-emerald-600/80 border-emerald-400/70', 'bg-cyan-700/80 border-cyan-400/70'];

  const blocksHtml = sorted.map((r, idx) => {
    const leftPct = ((r.origin_int - minAddr) / span) * 100;
    const widthPct = Math.max(4, (r.length_bytes / span) * 100);
    const cls = palette[idx % palette.length];
    const mappedSecs = sectionPlacements
      .filter((s) => s.vma_region === r.name || s.lma_region === r.name)
      .map((s) => s.section)
      .join(', ') || 'Chưa gán section';
    return `
      <div
        class="ld-block-draggable absolute top-1 bottom-1 rounded border ${cls} px-2.5 flex flex-col justify-center overflow-hidden"
        data-ld-region="${escapeHtml(r.name)}"
        data-ld-origin="${r.origin_int}"
        data-ld-length="${r.length_bytes}"
        data-tip-badge="MEMORY · ${escapeHtml(r.kind)} (${escapeHtml(r.attributes || '-')})"
        data-tip-accent="${colorScheme === 'FLASH' ? '#38BDF8' : '#2DD4BF'}"
        data-tip-title="${escapeHtml(r.name)} · ${formatHumanBytes(r.length_bytes)}"
        data-tip-body="Kéo phần giữa để dời địa chỉ ORIGIN, hoặc kéo 2 mép trái/phải để co giãn LENGTH trực tiếp (tự động đồng bộ vào Linker Script Editor)."
        data-tip-metrics="ORIGIN=${escapeHtml(r.origin)} | END=${escapeHtml(r.end_address)} | Sections=${escapeHtml(mappedSecs)}"
        data-tip-hint="Kéo khối để dịch 4KB (giữ Shift = 1KB)"
        style="left:${leftPct.toFixed(2)}%; width:${Math.min(100 - leftPct, widthPct).toFixed(2)}%;"
      >
        <div class="ld-resize-handle left-0" data-ld-resize="left" title="Kéo mép trái đổi ORIGIN & LENGTH"></div>
        <div class="text-[11px] font-mono font-bold text-white truncate pointer-events-none">${escapeHtml(r.name)}</div>
        <div class="ld-block-sub text-[10px] font-mono text-slate-100/85 truncate pointer-events-none">${formatHumanBytes(r.length_bytes)} · ${escapeHtml(r.origin)}</div>
        <div class="ld-resize-handle right-0" data-ld-resize="right" title="Kéo mép phải đổi LENGTH"></div>
      </div>
    `;
  }).join('');

  const overlapHtml = overlaps.map((ov) => {
    const leftPct = ((ov.start - minAddr) / span) * 100;
    const widthPct = Math.max(3, ((ov.end - ov.start) / span) * 100);
    const ovStartHex = `0x${(ov.start >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
    const ovEndHex = `0x${(ov.end >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
    return `
      <div
        class="absolute top-0 bottom-0 rounded border-2 border-rose-400 bg-rose-600/85 flex items-center justify-center z-20 px-1 pointer-events-auto"
        data-tip-badge="CRITICAL · REGION_OVERLAP"
        data-tip-accent="#FB7185"
        data-tip-title="Chồng lấn vùng nhớ: ${escapeHtml(ov.names)}"
        data-tip-body="Hai phân vùng đang dùng chung cùng một dải địa chỉ vật lý — nạp firmware sẽ ghi đè lẫn nhau! Kéo khối lệch ra hoặc bấm Auto-Fix Overlaps."
        data-tip-metrics="Dải trùng=${ovStartHex}..${ovEndHex} | Trùng=${formatHumanBytes(ov.bytes)}"
        style="left:${leftPct.toFixed(2)}%; width:${Math.min(100 - leftPct, widthPct).toFixed(2)}%; background-image: repeating-linear-gradient(45deg, rgba(244,63,94,0.75) 0 6px, rgba(136,19,55,0.85) 6px 12px);"
      >
        <span class="text-[10px] font-mono font-bold text-white bg-rose-950/90 px-1.5 py-0.5 rounded truncate">OVERLAP ${formatHumanBytes(ov.bytes)}</span>
      </div>
    `;
  }).join('');

  let heapStackHtml = '';
  if (extraSramInfo && (extraSramInfo.heap || extraSramInfo.stack)) {
    const totalRam = sorted.reduce((acc, r) => acc + r.length_bytes, 0) || 1;
    const heapBytes = extraSramInfo.heap || 0;
    const stackBytes = extraSramInfo.stack || 0;
    const heapPct = Math.min(100, (heapBytes / totalRam) * 100);
    const stackPct = Math.min(100 - heapPct, (stackBytes / totalRam) * 100);
    const freeBytes = Math.max(0, totalRam - heapBytes - stackBytes);
    heapStackHtml = `
      <div class="mt-2 flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-400">
        <span>Reserved Heap: <strong class="text-sky-300">${formatHumanBytes(heapBytes)}</strong> (${heapPct.toFixed(1)}%)</span>
        <span>Reserved Stack: <strong class="text-amber-300">${formatHumanBytes(stackBytes)}</strong> (${stackPct.toFixed(1)}%)</span>
        <span>Remaining for .data/.bss: <strong class="text-teal-300">${formatHumanBytes(freeBytes)}</strong></span>
        ${extraSramInfo.estack ? `<span>_estack: <strong class="text-emerald-300">${escapeHtml(extraSramInfo.estack)}</strong></span>` : ''}
      </div>
    `;
  }

  return `
    <div class="space-y-1.5">
      <div class="flex items-center justify-between text-xs font-mono">
        <span class="font-semibold ${colorScheme === 'FLASH' ? 'text-sky-300' : 'text-teal-300'}">${escapeHtml(title)}</span>
        <span class="text-slate-400">0x${minAddr.toString(16).toUpperCase().padStart(8, '0')} → 0x${maxAddr.toString(16).toUpperCase().padStart(8, '0')} (${formatHumanBytes(span)} span)</span>
      </div>
      <div class="ld-lane-track relative h-16 rounded-md bg-slate-900/90 border border-slate-800 overflow-hidden" data-lane-min="${minAddr}" data-lane-span="${span}">
        ${blocksHtml}
        ${overlapHtml}
      </div>
      ${heapStackHtml}
    </div>
  `;
}

function wireLinkerDragInteractions(visualEl) {
  visualEl.querySelectorAll('.ld-block-draggable').forEach((block) => {
    const track = block.closest('.ld-lane-track');
    if (!track) return;
    const laneMin = Number(track.dataset.laneMin || 0);
    const laneSpan = Math.max(1, Number(track.dataset.laneSpan || 1));
    const regionName = block.dataset.ldRegion;
    const origStart = Number(block.dataset.ldOrigin || 0);
    const origLen = Number(block.dataset.ldLength || 4096);
    const subEl = block.querySelector('.ld-block-sub');

    let dragMode = null; // 'move' | 'left' | 'right'
    let startX = 0;
    let curOrigin = origStart;
    let curLen = origLen;

    block.addEventListener('pointerdown', (e) => {
      if (e.altKey) return;
      const resizeHandle = e.target.closest?.('[data-ld-resize]');
      dragMode = resizeHandle ? resizeHandle.dataset.ldResize : 'move';
      startX = e.clientX;
      curOrigin = origStart;
      curLen = origLen;
      block.setPointerCapture?.(e.pointerId);
      block.classList.add('ring-2', 'ring-amber-400', 'z-30');
      e.preventDefault();
    });

    block.addEventListener('pointermove', (e) => {
      if (!dragMode) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const stepBytes = e.shiftKey ? 1024 : 4096;
      const dxBytesRaw = ((e.clientX - startX) / rect.width) * laneSpan;
      const dxBytes = Math.round(dxBytesRaw / stepBytes) * stepBytes;

      if (dragMode === 'move') {
        curOrigin = Math.max(laneMin, origStart + dxBytes);
        curLen = origLen;
      } else if (dragMode === 'right') {
        curOrigin = origStart;
        curLen = Math.max(stepBytes, origLen + dxBytes);
      } else if (dragMode === 'left') {
        const clampedDx = Math.min(origLen - stepBytes, Math.max(laneMin - origStart, dxBytes));
        curOrigin = origStart + clampedDx;
        curLen = Math.max(stepBytes, origLen - clampedDx);
      }

      const leftPct = Math.max(0, ((curOrigin - laneMin) / laneSpan) * 100);
      const widthPct = Math.max(3, (curLen / laneSpan) * 100);
      block.style.left = `${leftPct.toFixed(2)}%`;
      block.style.width = `${Math.min(100 - leftPct, widthPct).toFixed(2)}%`;
      if (subEl) {
        subEl.textContent = `${formatHumanBytes(curLen)} · 0x${(curOrigin >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
      }
    });

    const commitDrag = () => {
      if (!dragMode) return;
      dragMode = null;
      block.classList.remove('ring-2', 'ring-amber-400', 'z-30');
      if (curOrigin === origStart && curLen === origLen) return;
      const editor = document.getElementById('linker-editor');
      if (!editor) return;
      const updated = updateRegionInLinkerText(editor.value, regionName, curOrigin, curLen);
      editor.value = updated;
      analyzeLinkerLiveText(updated);
    };

    block.addEventListener('pointerup', commitDrag);
    block.addEventListener('pointercancel', commitDrag);
  });
}

function renderLinkerResponse(data) {
  activeLinkerData = data;
  activeLinkerFilename = data.filename || 'custom.ld';
  document.getElementById('linker-results')?.classList.remove('hidden');
  document.getElementById('ld-filename-label').textContent = activeLinkerFilename;
  document.getElementById('ld-stat-entry').textContent = data.entry_symbol || '—';
  document.getElementById('ld-stat-estack').textContent = data.estack || '—';
  document.getElementById('ld-stat-heap').textContent = data.min_heap_bytes != null ? `${formatHumanBytes(data.min_heap_bytes)} (${formatExactBytes(data.min_heap_bytes)})` : '—';
  document.getElementById('ld-stat-stack').textContent = data.min_stack_bytes != null ? `${formatHumanBytes(data.min_stack_bytes)} (${formatExactBytes(data.min_stack_bytes)})` : '—';

  const statusEl = document.getElementById('ld-stat-status');
  if (data.error_count > 0) {
    statusEl.textContent = `FAIL (${data.error_count} ERR)`;
    statusEl.className = 'text-sm font-bold text-rose-400 mt-1';
  } else if (data.warning_count > 0) {
    statusEl.textContent = `WARN (${data.warning_count})`;
    statusEl.className = 'text-sm font-bold text-amber-300 mt-1';
  } else {
    statusEl.textContent = 'PASS (Clean)';
    statusEl.className = 'text-sm font-bold text-emerald-300 mt-1';
  }

  const hasOverlap = (data.issues || []).some((i) => i.code === 'REGION_OVERLAP');

  // Issues list + 1-click Auto-Fix Overlaps button
  const issuesBox = document.getElementById('linker-issues-box');
  if (issuesBox) {
    if (!data.issues.length) {
      issuesBox.innerHTML = `
        <div class="rounded-md bg-emerald-950/30 border border-emerald-500/40 px-3.5 py-2.5 text-xs text-emerald-200 font-mono">
          ✓ No memory overlaps, stack alignment errors, or budget violations detected.
        </div>
      `;
    } else {
      issuesBox.innerHTML = data.issues.map((iss) => {
        const cls = iss.severity === 'error'
          ? 'bg-rose-950/50 border-rose-500/45 text-rose-200'
          : iss.severity === 'warning'
            ? 'bg-amber-950/40 border-amber-500/45 text-amber-200'
            : 'bg-sky-950/40 border-sky-500/35 text-sky-200';
        const tag = iss.severity.toUpperCase();
        const fixBtn = iss.code === 'REGION_OVERLAP'
          ? '<button type="button" data-autofix-ld class="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-mono text-[11px] font-bold shrink-0">✨ Auto-Fix Overlaps</button>'
          : '';
        return `
          <div class="rounded-md border px-3.5 py-2.5 text-xs ${cls} flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="flex items-center gap-2 font-mono font-semibold">
                <span>[${tag}]</span>
                <span>${escapeHtml(iss.code)}</span>
                ${iss.regions?.length ? `<span class="text-[11px] opacity-80">(${escapeHtml(iss.regions.join(', '))})</span>` : ''}
              </div>
              <p class="mt-1 opacity-95">${escapeHtml(iss.message)}</p>
            </div>
            ${fixBtn}
          </div>
        `;
      }).join('');
      issuesBox.querySelectorAll('[data-autofix-ld]').forEach((b) => {
        b.addEventListener('click', autoFixLinkerOverlaps);
      });
    }
  }

  // Visual Flash / SRAM / Other partition bars (wrapped in interactive frame with Fullscreen + Drag/Resize)
  const visualEl = document.getElementById('linker-visual-map');
  if (visualEl) {
    const flashRegs = data.regions.filter((r) => r.kind === 'FLASH');
    const sramRegs = data.regions.filter((r) => r.kind === 'SRAM');
    const otherRegs = data.regions.filter((r) => r.kind === 'OTHER');
    visualEl.innerHTML = `
      <div class="svg-schematic-frame rounded-lg bg-[#090C12] border border-hairline/70 overflow-hidden">
        <div class="p-3 space-y-4">
          <div class="text-[11px] font-mono text-slate-400">
            💡 <strong>Kéo khối</strong> để đổi ORIGIN (snap 4KB, giữ Shift = 1KB) · <strong>Kéo mép trái/phải</strong> để đổi LENGTH · Trỏ chuột xem chi tiết
          </div>
          ${[
            renderLinkerVisualLane('FLASH / Non-Volatile Address Space', flashRegs, 'FLASH', null, data.section_placements),
            renderLinkerVisualLane('SRAM / Volatile Address Space', sramRegs, 'SRAM', {
              heap: data.min_heap_bytes,
              stack: data.min_stack_bytes,
              estack: data.estack,
            }, data.section_placements),
            renderLinkerVisualLane('Other / Peripheral Regions', otherRegs, 'FLASH', null, data.section_placements),
          ].filter(Boolean).join('')}
        </div>
      </div>
    `;
    wireLinkerDragInteractions(visualEl);
    enhanceSchematicStage(visualEl, {
      title: `Linker Script Memory Partitions · ${activeLinkerFilename}`,
      enableZoom: false,
    });
  }

  // Editor text
  const editorEl = document.getElementById('linker-editor');
  if (editorEl && data.raw_content != null) {
    editorEl.value = data.raw_content;
  }

  // Regions table
  const regBody = document.getElementById('linker-regions-body');
  if (regBody) {
    regBody.innerHTML = data.regions.map((r) => `
      <tr class="hover:bg-elevated/40">
        <td class="px-3 py-2 text-slate-100 font-semibold">${escapeHtml(r.name)} <span class="text-[10px] text-slate-500">(${escapeHtml(r.attributes || '-')})</span></td>
        <td class="px-3 py-2">${renderRegionBadge(r.kind)}</td>
        <td class="px-3 py-2 text-sky-300">${escapeHtml(r.origin)}</td>
        <td class="px-3 py-2 text-slate-300">${escapeHtml(r.end_address)}</td>
        <td class="px-3 py-2 text-right text-slate-100">${formatHumanBytes(r.length_bytes)}</td>
      </tr>
    `).join('');
  }

  // Sections placement table
  const secBody = document.getElementById('linker-sections-body');
  if (secBody) {
    secBody.innerHTML = data.section_placements.length
      ? data.section_placements.map((sp) => `
          <tr class="hover:bg-elevated/40">
            <td class="px-3 py-2 text-slate-100 font-semibold">${escapeHtml(sp.section)}</td>
            <td class="px-3 py-2 text-teal-300">${escapeHtml(sp.vma_region)}</td>
            <td class="px-3 py-2 ${sp.lma_region ? 'text-amber-300 font-semibold' : 'text-slate-500'}">${escapeHtml(sp.lma_region || 'same as VMA')}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="3" class="px-3 py-4 text-center text-slate-500">No SECTIONS placements detected.</td></tr>';
  }
}

export function initElfTab() {
  // Error dismiss
  document.getElementById('btn-dismiss-elf-error')?.addEventListener('click', clearError);

  // Sub-mode switching (Memory Map vs Binary Diff vs Build History vs Stack Usage vs Linker)
  const mapBtn = document.getElementById('submode-btn-map');
  const diffBtn = document.getElementById('submode-btn-diff');
  const histBtn = document.getElementById('submode-btn-history');
  const stackBtn = document.getElementById('submode-btn-stack');
  const linkerBtn = document.getElementById('submode-btn-linker');
  const mapView = document.getElementById('subview-map');
  const diffView = document.getElementById('subview-diff');
  const histView = document.getElementById('subview-history');
  const stackView = document.getElementById('subview-stack');
  const linkerView = document.getElementById('subview-linker');

  function switchSubmode(mode) {
    const modes = [
      ['map', mapBtn, mapView],
      ['diff', diffBtn, diffView],
      ['history', histBtn, histView],
      ['stack', stackBtn, stackView],
      ['linker', linkerBtn, linkerView],
    ];
    modes.forEach(([key, btn, view]) => {
      const act = key === mode;
      btn?.classList.toggle('active', act);
      btn?.setAttribute('aria-pressed', String(act));
      view?.classList.toggle('hidden', !act);
    });
    if (mode === 'map' && treemapChart) setTimeout(() => treemapChart.resize(), 30);
    if (mode === 'history') {
      loadBuildHistory();
      setTimeout(() => historyChart && historyChart.resize(), 50);
    }
    if (mode === 'stack' && stackChart) setTimeout(() => stackChart.resize(), 50);
  }

  mapBtn?.addEventListener('click', () => switchSubmode('map'));
  diffBtn?.addEventListener('click', () => switchSubmode('diff'));
  histBtn?.addEventListener('click', () => switchSubmode('history'));
  stackBtn?.addEventListener('click', () => switchSubmode('stack'));
  linkerBtn?.addEventListener('click', () => switchSubmode('linker'));

  // Linker (.ld) upload, demos, and live editor re-analyze
  const ldInput = document.getElementById('ld-file-input');
  document.getElementById('btn-upload-ld')?.addEventListener('click', () => ldInput?.click());
  ldInput?.addEventListener('change', async () => {
    const file = ldInput.files?.[0];
    if (!file) return;
    clearError();
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await fetch('/api/v1/linker/analyze', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to parse .ld file');
      renderLinkerResponse(data);
    } catch (err) {
      showError(err.message);
    }
    ldInput.value = '';
  });

  async function loadDemoLinker(variant) {
    clearError();
    try {
      const res = await fetch(`/api/v1/linker/demo?variant=${encodeURIComponent(variant)}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to load demo .ld');
      renderLinkerResponse(data);
    } catch (err) {
      showError(err.message);
    }
  }
  document.getElementById('btn-demo-ld-valid')?.addEventListener('click', () => loadDemoLinker('valid'));
  document.getElementById('btn-demo-ld-overlap')?.addEventListener('click', () => loadDemoLinker('overlap'));

  document.getElementById('btn-reanalyze-ld')?.addEventListener('click', async () => {
    const content = document.getElementById('linker-editor')?.value || '';
    if (!content.trim()) return;
    clearError();
    try {
      const res = await fetch('/api/v1/linker/analyze-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: activeLinkerFilename, content }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to analyze linker script text');
      renderLinkerResponse(data);
    } catch (err) {
      showError(err.message);
    }
  });

  // Disasm modal close (button, backdrop, and ESC key)
  const closeDisasm = () => document.getElementById('disasm-modal')?.classList.add('hidden');
  document.getElementById('btn-close-disasm')?.addEventListener('click', closeDisasm);
  document.getElementById('disasm-backdrop')?.addEventListener('click', closeDisasm);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDisasm();
  });

  // Stack usage (.su) upload & sample button
  const suInput = document.getElementById('su-file-input');
  document.getElementById('btn-upload-su')?.addEventListener('click', () => suInput?.click());
  suInput?.addEventListener('change', async () => {
    const file = suInput.files?.[0];
    if (!file) return;
    clearError();
    const fd = new FormData();
    fd.append('file', file);
    fd.append('stack_limit_bytes', document.getElementById('stack-limit-input')?.value || '2048');
    try {
      const res = await fetch('/api/v1/elf/stack-usage', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to parse .su file');
      renderStackUsageResponse(data);
    } catch (err) {
      showError(err.message);
    }
    suInput.value = '';
  });

  document.getElementById('btn-demo-su')?.addEventListener('click', async () => {
    clearError();
    const lim = document.getElementById('stack-limit-input')?.value || '2048';
    try {
      const res = await fetch(`/api/v1/elf/stack-usage/demo?stack_limit_bytes=${encodeURIComponent(lim)}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to load sample .su');
      renderStackUsageResponse(data);
    } catch (err) {
      showError(err.message);
    }
  });
  document.getElementById('btn-refresh-history')?.addEventListener('click', loadBuildHistory);
  document.getElementById('btn-clear-history')?.addEventListener('click', async () => {
    await fetch('/api/v1/history', { method: 'DELETE' });
    loadBuildHistory();
  });

  // Main ELF upload dropzone & Replace button
  const fileInput = document.getElementById('elf-file-input');
  wireDropzone(document.getElementById('elf-dropzone'), fileInput, analyzeElfFile);
  document.getElementById('btn-replace-elf')?.addEventListener('click', () => fileInput.click());
  document.getElementById('btn-replay-boot')?.addEventListener('click', replayBootCopySimulation);

  // Treemap region filters & reset
  document.querySelectorAll('.treemap-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      treemapRegionFilter = btn.dataset.treemapRegion || 'ALL';
      document.querySelectorAll('.treemap-filter-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      if (appState.currentElfData) {
        renderTreemap(appState.currentElfData.treemap);
      }
    });
  });

  document.getElementById('btn-treemap-reset')?.addEventListener('click', () => {
    if (appState.currentElfData) {
      renderTreemap(appState.currentElfData.treemap);
    }
  });

  // Inspector sub-tabs (Sections vs Symbols)
  const secTab = document.getElementById('table-tab-sections');
  const symTab = document.getElementById('table-tab-symbols');
  const secWrap = document.getElementById('sections-table-wrap');
  const symWrap = document.getElementById('symbols-table-wrap');
  const symControls = document.getElementById('symbols-filter-controls');

  function switchInspector(which) {
    const isSec = which === 'sections';
    secTab.classList.toggle('active', isSec);
    secTab.setAttribute('aria-selected', String(isSec));
    symTab.classList.toggle('active', !isSec);
    symTab.setAttribute('aria-selected', String(!isSec));
    secWrap.classList.toggle('hidden', !isSec);
    symWrap.classList.toggle('hidden', isSec);
    symControls.classList.toggle('hidden', isSec);
    symControls.classList.toggle('flex', !isSec);
  }

  secTab?.addEventListener('click', () => switchInspector('sections'));
  symTab?.addEventListener('click', () => switchInspector('symbols'));

  document.getElementById('symbol-search-input')?.addEventListener('input', renderSymbolsTable);
  document.getElementById('symbol-region-filter')?.addEventListener('change', renderSymbolsTable);

  // Binary Diff dropzones & controls
  wireDropzone(
    document.getElementById('diff-base-dropzone'),
    document.getElementById('diff-base-input'),
    (file) => setDiffSlot('base', file)
  );
  wireDropzone(
    document.getElementById('diff-new-dropzone'),
    document.getElementById('diff-new-input'),
    (file) => setDiffSlot('new', file)
  );

  document.getElementById('btn-use-current-base')?.addEventListener('click', () => {
    if (appState.currentElfFile) {
      setDiffSlot('base', appState.currentElfFile);
    }
  });

  document.getElementById('btn-run-diff')?.addEventListener('click', runBinaryDiff);

  document.querySelectorAll('.diff-status-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      diffStatusFilter = btn.dataset.diffStatus || 'ALL';
      document.querySelectorAll('.diff-status-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderDiffTable();
    });
  });

  document.getElementById('diff-search-input')?.addEventListener('input', renderDiffTable);

  // Realtime Hardware Bridge WebSocket Telemetry Listener (Zero-Flicker In-Place SVG Update)
  window.addEventListener('workbench:hw-live-tick', (e) => {
    const pkt = e.detail;
    if (!pkt || !appState.currentElfData) return;
    const coreSub = document.getElementById('sim-core-sub');
    if (coreSub) {
      const pcText = pkt.running_symbol || pkt.pcsr || 'RUNNING';
      coreSub.textContent = pkt.fault_detected
        ? `⚡ FAULT CFSR=${pkt.cfsr}`
        : `LIVE PC: ${String(pcText).slice(0, 26)}`;
      coreSub.setAttribute('fill', pkt.fault_detected ? '#FB7185' : '#2DD4BF');
    }

    const fltRing = document.getElementById('core-fault-ring');
    const fltLed = document.getElementById('core-fault-led');
    if (pkt.fault_detected) {
      fltRing?.setAttribute('opacity', '1');
      fltRing?.setAttribute('class', 'sch-fault-pulse');
      fltLed?.setAttribute('opacity', '1');
    }

    // Update live MSP Stack depth bar smoothly without rebuilding SVG
    if (pkt.stack_used_bytes_est != null && pkt.stack_limit_bytes) {
      const chamberTop = 88;
      const chamberH = 240;
      const s = appState.currentElfData.memory_summary;
      const limit = s.sram_limit_bytes || pkt.stack_limit_bytes;
      const nextH = Math.max(26, Math.min(chamberH - 40, (pkt.stack_used_bytes_est / limit) * chamberH * 4));
      const newBottom = chamberTop + nextH;
      document.getElementById('sim-stack-rect')?.setAttribute('height', nextH.toFixed(1));
      document.getElementById('sim-stack-edge')?.setAttribute('height', nextH.toFixed(1));
      document.getElementById('sim-stack-grip')?.setAttribute('y', (newBottom - 6).toFixed(1));
      document.getElementById('sim-stack-grip-txt')?.setAttribute('y', (newBottom + 2.5).toFixed(1));
      const lbl = document.getElementById('sim-stack-label');
      if (lbl) lbl.textContent = `${formatHumanBytes(pkt.stack_used_bytes_est)} LIVE`;
    }

    const statusEl = document.getElementById('elf-boot-status');
    if (statusEl) {
      const tag = pkt.simulated ? 'LIVE MOCK' : 'LIVE STM32';
      const irqTxt = pkt.vect_active > 0 ? `VECT#${pkt.vect_active}` : 'Thread main()';
      statusEl.textContent = `[${tag}] PC=${pkt.running_symbol || pkt.pcsr || '—'} · ${irqTxt}${pkt.stack_used_bytes_est ? ` · Stack≈${formatHumanBytes(pkt.stack_used_bytes_est)}` : ''}`;
    }
  });
}
