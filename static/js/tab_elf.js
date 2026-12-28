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
} from './app.js';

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
      return `
        <tr class="hover:bg-elevated/60 transition-colors">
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

async function openDisasmModal(symbolName) {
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

    titleEl.textContent = `${data.symbol}() · ${data.start_address}`;
    metaEl.textContent = `Section ${data.section} · ${formatExactBytes(data.size_bytes)} · Decoder: ${data.backend}`;

    tbody.innerHTML = (data.lines || [])
      .map((line) => {
        const isFlow = ['push', 'pop', 'bl', 'bx', 'b', 'sub', 'add'].includes(line.mnemonic);
        return `
          <tr class="hover:bg-elevated/50">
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
  const dieYTop = 264;
  const dieH = 372;
  const dieBottom = dieYTop + dieH;

  const dataRatio = bootSim ? bootSim.dataRatio : 1;
  const bssRatio = bootSim ? bootSim.bssRatio : 1;
  const isCopyingData = Boolean(bootSim && bootSim.stage === 'data');
  const isZeroingBss = Boolean(bootSim && bootSim.stage === 'bss');

  const hDataSram = _scaleDieHeight(bd.data * dataRatio, s.sram_limit_bytes, dieH);
  const hBssSram = _scaleDieHeight(bd.bss * bssRatio, s.sram_limit_bytes, dieH);
  const yDataSram = dieBottom - hDataSram;
  const yBssSram = yDataSram - hBssSram;

  const dataBar = document.getElementById('sim-sram-data-bar');
  const bssBar = document.getElementById('sim-sram-bss-bar');
  if (dataBar) {
    dataBar.classList.toggle('sim-die-rect', !bootSim);
    dataBar.setAttribute('y', String(yDataSram));
    dataBar.setAttribute('height', String(hDataSram));
  }
  if (bssBar) {
    bssBar.classList.toggle('sim-die-rect', !bootSim);
    bssBar.setAttribute('y', String(yBssSram));
    bssBar.setAttribute('height', String(hBssSram));
  }

  const coreStroke = isCopyingData ? '#f59e0b' : isZeroingBss ? '#2dd4bf' : '#38bdf8';
  document.getElementById('sim-core-rect')?.setAttribute('stroke', coreStroke);
  document.getElementById('sim-core-dot')?.setAttribute('fill', isCopyingData ? '#f59e0b' : '#38bdf8');

  const titleEl = document.getElementById('sim-core-title');
  const subEl = document.getElementById('sim-core-sub');
  if (titleEl) titleEl.textContent = bootSim ? bootSim.phaseText : 'RUN: main()';
  if (subEl) {
    subEl.textContent = bootSim ? bootSim.subText : `ENTRY ${data.entry_point}`;
    subEl.setAttribute('fill', isCopyingData ? '#fbbf24' : '#38bdf8');
  }

  document.querySelectorAll('.sim-flash-bus-line').forEach((line) => {
    line.setAttribute('stroke', isCopyingData ? '#f59e0b' : '#38bdf8');
    line.setAttribute('stroke-width', isCopyingData ? '5' : '3');
    line.setAttribute('class', `sim-flash-bus-line ${isCopyingData ? 'anim-bus-amber' : 'anim-bus-flow'}`);
  });
  document.querySelectorAll('.sim-sram-bus-line').forEach((line) => {
    line.setAttribute('stroke', isCopyingData ? '#f59e0b' : '#2dd4bf');
    line.setAttribute('stroke-width', isCopyingData || isZeroingBss ? '5' : '3');
    line.setAttribute('class', `sim-sram-bus-line ${isCopyingData ? 'anim-bus-amber' : 'anim-bus-flow'}`);
  });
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

  const dieYTop = 264;
  const dieH = 372;
  const dieBottom = dieYTop + dieH;

  const hText = _scaleDieHeight(bd.text, s.flash_limit_bytes, dieH);
  const hRodata = _scaleDieHeight(bd.rodata, s.flash_limit_bytes, dieH);
  const hDataFlash = _scaleDieHeight(bd.data, s.flash_limit_bytes, dieH);
  const yText = dieBottom - hText;
  const yRodata = yText - hRodata;
  const yDataFlash = yRodata - hDataFlash;

  const hDataSram = _scaleDieHeight(bd.data, s.sram_limit_bytes, dieH);
  const hBssSram = _scaleDieHeight(bd.bss, s.sram_limit_bytes, dieH);
  const yDataSram = dieBottom - hDataSram;
  const yBssSram = yDataSram - hBssSram;

  const flashBorder = s.flash_percent >= 90 ? '#f43f5e' : s.flash_percent >= 70 ? '#f59e0b' : flashActive ? '#38bdf8' : 'rgba(56,189,248,0.5)';
  const sramBorder = s.sram_percent >= 90 ? '#f43f5e' : s.sram_percent >= 70 ? '#f59e0b' : sramActive ? '#2dd4bf' : 'rgba(45,212,191,0.5)';

  const dataSec = (data.sections || []).find((sec) => sec.region === 'FLASH_AND_SRAM' || sec.name.startsWith('.data'));
  const lmaStr = dataSec ? dataSec.lma : '0x08004704';
  const vmaStr = dataSec ? dataSec.vma : '0x20000000';

  stage.innerHTML = `
    <div class="pcb-sim-frame max-w-[1060px] mx-auto">
      <img src="/static/img/mcu_pcb_board.jpg" alt="ARM Cortex-M MCU PCB with Flash and SRAM modules" class="pcb-sim-photo" />
      <svg viewBox="0 0 1600 900" class="pcb-sim-svg" role="img" aria-label="Live data-driven Flash and SRAM die fill simulation overlaid on Cortex-M PCB">
        <defs>
          <linearGradient id="flashGlow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.92" />
            <stop offset="100%" stop-color="#0284c7" stop-opacity="0.88" />
          </linearGradient>
          <linearGradient id="sramGlow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.92" />
            <stop offset="100%" stop-color="#0f766e" stop-opacity="0.88" />
          </linearGradient>
        </defs>

        <!-- LEFT FLASH BUS TRACES -->
        <g opacity="0.85">
          <line x1="394" y1="395" x2="628" y2="395" stroke="#38bdf8" stroke-width="3" class="sim-flash-bus-line anim-bus-flow" />
          <line x1="394" y1="450" x2="628" y2="450" stroke="#38bdf8" stroke-width="3" class="sim-flash-bus-line anim-bus-flow" />
          <line x1="394" y1="505" x2="628" y2="505" stroke="#38bdf8" stroke-width="3" class="sim-flash-bus-line anim-bus-flow" />
        </g>

        <!-- RIGHT SRAM BUS TRACES -->
        <g opacity="0.85">
          <line x1="972" y1="395" x2="1206" y2="395" stroke="#2dd4bf" stroke-width="3" class="sim-sram-bus-line anim-bus-flow" />
          <line x1="972" y1="450" x2="1206" y2="450" stroke="#2dd4bf" stroke-width="3" class="sim-sram-bus-line anim-bus-flow" />
          <line x1="972" y1="505" x2="1206" y2="505" stroke="#2dd4bf" stroke-width="3" class="sim-sram-bus-line anim-bus-flow" />
        </g>

        <!-- LEFT FLASH DIE SILICON CHAMBER -->
        <g data-die-filter="FLASH" class="cursor-pointer">
          <rect x="196" y="${dieYTop}" width="190" height="${dieH}" rx="8" fill="#090d16" fill-opacity="0.72" stroke="${flashBorder}" stroke-width="${flashActive ? 4 : 2.5}" />
          <rect x="200" y="${yText}" width="182" height="${hText}" fill="url(#flashGlow)" class="sim-die-rect" />
          <rect x="200" y="${yRodata}" width="182" height="${hRodata}" fill="#67e8f9" fill-opacity="0.9" class="sim-die-rect" />
          <rect x="200" y="${yDataFlash}" width="182" height="${hDataFlash}" fill="#f59e0b" class="sim-die-rect" />
          <text x="291" y="246" text-anchor="middle" fill="#38bdf8" font-family="JetBrains Mono, monospace" font-size="22" font-weight="700">FLASH DIE</text>
          <text x="291" y="308" text-anchor="middle" fill="#f8fafc" font-family="JetBrains Mono, monospace" font-size="30" font-weight="700">${s.flash_percent.toFixed(1)}%</text>
          <text x="291" y="338" text-anchor="middle" fill="#cbd5e1" font-family="JetBrains Mono, monospace" font-size="17">${formatHumanBytes(s.flash_used_bytes)}</text>
          <text x="291" y="362" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="14">/ ${formatHumanBytes(s.flash_limit_bytes)}</text>
          <text x="291" y="672" text-anchor="middle" fill="#94a3b8" font-family="JetBrains Mono, monospace" font-size="15">LMA ${escapeHtml(lmaStr)}</text>
        </g>

        <!-- CENTER CORTEX-M CORE DIE TELEMETRY -->
        <g>
          <rect id="sim-core-rect" x="642" y="292" width="316" height="316" rx="14" fill="#090d16" fill-opacity="0.62" stroke="#38bdf8" stroke-opacity="0.7" stroke-width="2.5" />
          <circle id="sim-core-dot" cx="672" cy="322" r="7" fill="#38bdf8" class="anim-core-pulse" />
          <text x="800" y="395" text-anchor="middle" fill="#94a3b8" font-family="JetBrains Mono, monospace" font-size="18" font-weight="600">${escapeHtml(appState.activeTarget?.id?.toUpperCase() || 'CORTEX-M4')}</text>
          <text id="sim-core-title" x="800" y="446" text-anchor="middle" fill="#f8fafc" font-family="JetBrains Mono, monospace" font-size="28" font-weight="700">RUN: main()</text>
          <text id="sim-core-sub" x="800" y="484" text-anchor="middle" fill="#38bdf8" font-family="JetBrains Mono, monospace" font-size="18">ENTRY ${escapeHtml(data.entry_point)}</text>
          <text x="800" y="544" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="15">.data: ${formatExactBytes(bd.data)} · .bss: ${formatExactBytes(bd.bss)}</text>
        </g>

        <!-- RIGHT SRAM DIE SILICON CHAMBER -->
        <g data-die-filter="SRAM" class="cursor-pointer">
          <rect x="1214" y="${dieYTop}" width="190" height="${dieH}" rx="8" fill="#090d16" fill-opacity="0.72" stroke="${sramBorder}" stroke-width="${sramActive ? 4 : 2.5}" />
          <rect id="sim-sram-data-bar" x="1218" y="${yDataSram}" width="182" height="${hDataSram}" fill="#f59e0b" class="sim-die-rect" />
          <rect id="sim-sram-bss-bar" x="1218" y="${yBssSram}" width="182" height="${hBssSram}" fill="url(#sramGlow)" class="sim-die-rect" />
          <text x="1309" y="246" text-anchor="middle" fill="#2dd4bf" font-family="JetBrains Mono, monospace" font-size="22" font-weight="700">SRAM DIE</text>
          <text x="1309" y="308" text-anchor="middle" fill="#f8fafc" font-family="JetBrains Mono, monospace" font-size="30" font-weight="700">${s.sram_percent.toFixed(1)}%</text>
          <text x="1309" y="338" text-anchor="middle" fill="#cbd5e1" font-family="JetBrains Mono, monospace" font-size="17">${formatHumanBytes(s.sram_used_bytes)}</text>
          <text x="1309" y="362" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="14">/ ${formatHumanBytes(s.sram_limit_bytes)}</text>
          <text x="1309" y="672" text-anchor="middle" fill="#94a3b8" font-family="JetBrains Mono, monospace" font-size="15">VMA ${escapeHtml(vmaStr)}</text>
        </g>

        <!-- Bottom Legend Bar -->
        <g font-family="JetBrains Mono, monospace" font-size="15">
          <rect x="380" y="814" width="840" height="44" rx="10" fill="#0b0f18" fill-opacity="0.88" stroke="#1e293b" />
          <circle cx="420" cy="836" r="6" fill="#38bdf8" /><text x="434" y="841" fill="#e2e8f0">.text ${formatHumanBytes(bd.text)}</text>
          <circle cx="595" cy="836" r="6" fill="#67e8f9" /><text x="609" y="841" fill="#e2e8f0">.rodata ${formatHumanBytes(bd.rodata)}</text>
          <circle cx="795" cy="836" r="6" fill="#f59e0b" /><text x="809" y="841" fill="#fbbf24">.data ${formatExactBytes(bd.data)}</text>
          <circle cx="990" cy="836" r="6" fill="#2dd4bf" /><text x="1004" y="841" fill="#e2e8f0">.bss ${formatHumanBytes(bd.bss)}</text>
        </g>
      </svg>
    </div>
  `;

  stage.querySelectorAll('[data-die-filter]').forEach((el) => {
    el.addEventListener('click', () => {
      const target = el.dataset.dieFilter;
      treemapRegionFilter = treemapRegionFilter === target ? 'ALL' : target;
      document.querySelectorAll('.treemap-filter-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.treemapRegion === treemapRegionFilter);
      });
      renderSiliconStage(data);
      renderTreemap(data.treemap);
    });
  });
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

function renderLinkerVisualLane(title, regions, colorScheme, extraSramInfo) {
  if (!regions.length) return '';
  const sorted = [...regions].sort((a, b) => a.origin_int - b.origin_int);
  const minAddr = sorted[0].origin_int;
  const maxAddr = Math.max(...sorted.map((r) => r.end_int));
  const span = Math.max(1, maxAddr - minAddr);

  // Detect pairwise overlaps within this lane for visual red-stripe callout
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
    const widthPct = Math.max(3, (r.length_bytes / span) * 100);
    const cls = palette[idx % palette.length];
    return `
      <div
        class="absolute top-1 bottom-1 rounded border ${cls} px-2 flex flex-col justify-center overflow-hidden"
        style="left:${leftPct.toFixed(2)}%; width:${Math.min(100 - leftPct, widthPct).toFixed(2)}%;"
        title="${escapeHtml(r.name)}: ${escapeHtml(r.origin)} .. ${escapeHtml(r.end_address)} (${formatHumanBytes(r.length_bytes)})"
      >
        <div class="text-[11px] font-mono font-bold text-white truncate">${escapeHtml(r.name)}</div>
        <div class="text-[10px] font-mono text-slate-100/85 truncate">${formatHumanBytes(r.length_bytes)} · ${escapeHtml(r.origin)}</div>
      </div>
    `;
  }).join('');

  const overlapHtml = overlaps.map((ov) => {
    const leftPct = ((ov.start - minAddr) / span) * 100;
    const widthPct = Math.max(2, ((ov.end - ov.start) / span) * 100);
    return `
      <div
        class="absolute top-0 bottom-0 rounded border-2 border-rose-400 bg-rose-600/85 flex items-center justify-center z-10 px-1"
        style="left:${leftPct.toFixed(2)}%; width:${Math.min(100 - leftPct, widthPct).toFixed(2)}%; background-image: repeating-linear-gradient(45deg, rgba(244,63,94,0.75) 0 6px, rgba(136,19,55,0.85) 6px 12px);"
        title="OVERLAP: ${escapeHtml(ov.names)} (${formatHumanBytes(ov.bytes)})"
      >
        <span class="text-[10px] font-mono font-bold text-white bg-rose-950/90 px-1.5 py-0.5 rounded truncate">OVERLAP ${formatHumanBytes(ov.bytes)}</span>
      </div>
    `;
  }).join('');

  // Optional Heap + Stack budget sub-strip for SRAM lane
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
      <div class="relative h-14 rounded-md bg-slate-900/90 border border-slate-800 overflow-hidden">
        ${blocksHtml}
        ${overlapHtml}
      </div>
      ${heapStackHtml}
    </div>
  `;
}

function renderLinkerResponse(data) {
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

  // Issues list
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
        return `
          <div class="rounded-md border px-3.5 py-2.5 text-xs ${cls}">
            <div class="flex items-center gap-2 font-mono font-semibold">
              <span>[${tag}]</span>
              <span>${escapeHtml(iss.code)}</span>
              ${iss.regions?.length ? `<span class="text-[11px] opacity-80">(${escapeHtml(iss.regions.join(', '))})</span>` : ''}
            </div>
            <p class="mt-1 opacity-95">${escapeHtml(iss.message)}</p>
          </div>
        `;
      }).join('');
    }
  }

  // Visual Flash / SRAM / Other partition bars
  const visualEl = document.getElementById('linker-visual-map');
  if (visualEl) {
    const flashRegs = data.regions.filter((r) => r.kind === 'FLASH');
    const sramRegs = data.regions.filter((r) => r.kind === 'SRAM');
    const otherRegs = data.regions.filter((r) => r.kind === 'OTHER');
    visualEl.innerHTML = [
      renderLinkerVisualLane('FLASH / Non-Volatile Address Space', flashRegs, 'FLASH', null),
      renderLinkerVisualLane('SRAM / Volatile Address Space', sramRegs, 'SRAM', {
        heap: data.min_heap_bytes,
        stack: data.min_stack_bytes,
        estack: data.estack,
      }),
      renderLinkerVisualLane('Other / Peripheral Regions', otherRegs, 'FLASH', null),
    ].filter(Boolean).join('');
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

  // Disasm modal close
  const closeDisasm = () => document.getElementById('disasm-modal')?.classList.add('hidden');
  document.getElementById('btn-close-disasm')?.addEventListener('click', closeDisasm);
  document.getElementById('disasm-backdrop')?.addEventListener('click', closeDisasm);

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
}
