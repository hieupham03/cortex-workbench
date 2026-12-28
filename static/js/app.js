/**
 * Global application state, tab controller, target MCU selector, and shared formatters.
 * Synchronizes activeTarget, currentElfId, and currentSvdId across all 3 Workbench tabs.
 */

import { initElfTab, hydrateElfFromDemo, onTargetChanged } from './tab_elf.js?v=31';
import { initSvdTab, hydrateSvdFromDemo } from './tab_svd.js?v=31';
import { initVectorTab, onVectorArtifactsChanged } from './tab_vector.js?v=31';
import { initFaultTab } from './tab_fault.js?v=31';
import { initCommandPalette } from './palette.js?v=31';
import { initLearningMode, updateCliBars } from './learn.js?v=31';
import { initHwBridge, startLiveStream, syncLiveConfig } from './hw_bridge.js?v=31';
import { hidePopoverNow } from './schematic_engine.js?v=31';

export const appState = {
  targets: [],
  activeTarget: null,
  currentElfId: null,
  currentElfFile: null,
  currentElfData: null,
  currentSvdId: null,
  activeTab: 'elf',
  hwStatus: null,
};

/**
 * Format byte count into human-readable unit (e.g. "18.0 KB", "408 B").
 */
export function formatHumanBytes(bytes) {
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? '-' : '';
  if (abs < 1024) {
    return `${sign}${abs} B`;
  }
  if (abs < 1024 * 1024) {
    const kb = abs / 1024;
    return `${sign}${kb >= 100 ? kb.toFixed(1) : kb.toFixed(2)} KB`;
  }
  return `${sign}${(abs / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Format exact byte count with thousands separators (e.g. "18,432 B").
 */
export function formatExactBytes(bytes) {
  return `${Number(bytes).toLocaleString('en-US')} B`;
}

/**
 * Format signed exact byte delta (e.g. "+640 B", "-128 B", "0 B").
 */
export function formatSignedBytes(delta) {
  if (delta > 0) return `+${Number(delta).toLocaleString('en-US')} B`;
  if (delta < 0) return `-${Math.abs(Number(delta)).toLocaleString('en-US')} B`;
  return '0 B';
}

/**
 * Escape HTML special chars before interpolating untrusted ELF/symbol strings.
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Programmatically switch active Workbench tab (used by cross-tab quick links).
 */
export function switchWorkbenchTab(tabKey) {
  const btn = document.querySelector(`[role="tab"][data-tab="${tabKey}"]`);
  if (btn) btn.click();
}

/**
 * Update top-bar and Tab 3 artifact readiness badges whenever ELF or SVD state changes.
 */
export function syncArtifactBadges() {
  const elfBadge = document.getElementById('badge-elf-state');
  const svdBadge = document.getElementById('badge-svd-state');

  if (elfBadge) {
    if (appState.currentElfId) {
      elfBadge.className = 'inline-flex items-center gap-1.5 px-2 py-1 rounded bg-sky-500/10 border border-sky-500/30 text-sky-300 whitespace-nowrap';
      elfBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-sky-400" aria-hidden="true"></span>ELF: ${escapeHtml(appState.currentElfId)}`;
    } else {
      elfBadge.className = 'inline-flex items-center gap-1.5 px-2 py-1 rounded bg-elevated border border-hairline text-slate-400 whitespace-nowrap';
      elfBadge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-slate-600" aria-hidden="true"></span>ELF: none';
    }
  }

  if (svdBadge) {
    if (appState.currentSvdId) {
      svdBadge.className = 'inline-flex items-center gap-1.5 px-2 py-1 rounded bg-teal-500/10 border border-teal-500/30 text-teal-300 whitespace-nowrap';
      svdBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-teal-400" aria-hidden="true"></span>SVD: ${escapeHtml(appState.currentSvdId)}`;
    } else {
      svdBadge.className = 'inline-flex items-center gap-1.5 px-2 py-1 rounded bg-elevated border border-hairline text-slate-500 whitespace-nowrap';
      svdBadge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-slate-700" aria-hidden="true"></span>SVD: none';
    }
  }

  onVectorArtifactsChanged();
  updateCliBars(appState.currentElfData?.filename);
  syncLiveConfig();
}

function updateTargetSpecBar(target) {
  if (!target) return;
  const nameEl = document.getElementById('target-spec-name');
  const flashEl = document.getElementById('target-spec-flash');
  const sramEl = document.getElementById('target-spec-sram');

  if (nameEl) nameEl.textContent = target.name;
  if (flashEl) {
    flashEl.textContent = `${target.flash_base} · ${formatHumanBytes(target.flash_size_bytes)} (${formatExactBytes(target.flash_size_bytes)})`;
  }
  if (sramEl) {
    sramEl.textContent = `${target.sram_base} · ${formatHumanBytes(target.sram_size_bytes)} (${formatExactBytes(target.sram_size_bytes)})`;
  }
}

function renderTargetOptions(targets, selectedId = null) {
  const select = document.getElementById('target-select');
  appState.targets = targets || [];
  if (!select) return;
  select.innerHTML = '';
  for (const t of appState.targets) {
    const opt = document.createElement('option');
    opt.value = t.id;
    opt.className = 'bg-slate-900 text-slate-100';
    opt.textContent = `${t.name} [${formatHumanBytes(t.flash_size_bytes)} / ${formatHumanBytes(t.sram_size_bytes)}]`;
    select.appendChild(opt);
  }
  const chosen = (selectedId && appState.targets.find((t) => t.id === selectedId)) || appState.targets[0];
  if (chosen) {
    appState.activeTarget = chosen;
    select.value = chosen.id;
    updateTargetSpecBar(chosen);
  }
}

async function loadTargets() {
  const select = document.getElementById('target-select');
  try {
    const res = await fetch('/api/v1/targets');
    if (!res.ok) throw new Error(`Failed to load targets (${res.status})`);
    const data = await res.json();
    renderTargetOptions(data.targets || []);

    select?.addEventListener('change', () => {
      const selected = appState.targets.find((t) => t.id === select.value);
      if (selected) {
        appState.activeTarget = selected;
        updateTargetSpecBar(selected);
        onTargetChanged(selected);
      }
    });
  } catch (err) {
    console.error('Error loading targets:', err);
    if (select) {
      select.innerHTML = '<option value="stm32f411re" class="bg-slate-900">STM32F411RE (fallback)</option>';
    }
  }
}

function initTabNavigation() {
  const tabs = Array.from(document.querySelectorAll('[role="tab"][data-tab]'));
  const panels = {
    elf: document.getElementById('panel-elf'),
    svd: document.getElementById('panel-svd'),
    vector: document.getElementById('panel-vector'),
    fault: document.getElementById('panel-fault'),
  };

  function activateTab(tabKey, moveFocus = false) {
    hidePopoverNow();
    appState.activeTab = tabKey;
    tabs.forEach((btn) => {
      const isActive = btn.dataset.tab === tabKey;
      btn.setAttribute('aria-selected', String(isActive));
      btn.setAttribute('tabindex', isActive ? '0' : '-1');
      btn.classList.toggle('active', isActive);
      if (isActive && moveFocus) {
        btn.focus();
      }
    });

    Object.entries(panels).forEach(([key, panel]) => {
      if (panel) panel.classList.toggle('hidden', key !== tabKey);
    });

    if (tabKey === 'elf') {
      window.dispatchEvent(new Event('resize'));
    } else if (tabKey === 'vector') {
      onVectorArtifactsChanged(true);
    }
  }

  tabs.forEach((btn, idx) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = tabs[(idx + 1) % tabs.length];
        activateTab(next.dataset.tab, true);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
        activateTab(prev.dataset.tab, true);
      } else if (e.key === 'Home') {
        e.preventDefault();
        activateTab(tabs[0].dataset.tab, true);
      } else if (e.key === 'End') {
        e.preventDefault();
        activateTab(tabs[tabs.length - 1].dataset.tab, true);
      }
    });
  });
}

function triggerDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function initV2ModalsAndDemo() {
  // 1-Click Demo Mode + Real Compiled STM32F411RE Firmware Loader
  async function loadVariantWorkspace(variant, btn) {
    const prev = btn?.textContent;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Loading…';
    }
    try {
      const tid = appState.activeTarget?.id || 'stm32f411re';
      const res = await fetch(`/api/v1/demo/load?variant=${encodeURIComponent(variant)}&target_id=${encodeURIComponent(tid)}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Workspace load failed');
      hydrateElfFromDemo(data.elf);
      await hydrateSvdFromDemo(data.svd);
      onVectorArtifactsChanged(false);
      syncLiveConfig();
    } catch (err) {
      console.error('Workspace load error:', err);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = prev;
      }
    }
  }

  const demoBtn = document.getElementById('btn-load-demo');
  demoBtn?.addEventListener('click', () => loadVariantWorkspace('v2', demoBtn));
  const f411Btn = document.getElementById('btn-load-f411-fw');
  f411Btn?.addEventListener('click', () => loadVariantWorkspace('live_f411', f411Btn));
  const dropF411Btn = document.getElementById('btn-dropzone-load-f411');
  dropF411Btn?.addEventListener('click', (e) => {
    e.stopPropagation();
    loadVariantWorkspace('live_f411', dropF411Btn);
  });

  // If a real STM32F411RE hardware bridge is already connected on page load, auto-hydrate the flashed firmware & live stream!
  window.addEventListener('workbench:hw-ready-connected', () => {
    if (!appState.currentElfId) {
      loadVariantWorkspace('live_f411', null).then(() => startLiveStream());
    }
  });

  // Custom MCU Modal
  const mcuModal = document.getElementById('custom-mcu-modal');
  const mcuErr = document.getElementById('cmcu-error');
  const closeMcu = () => mcuModal?.classList.add('hidden');
  document.getElementById('btn-open-custom-mcu')?.addEventListener('click', () => {
    mcuErr?.classList.add('hidden');
    mcuModal?.classList.remove('hidden');
  });
  document.getElementById('btn-close-custom-mcu')?.addEventListener('click', closeMcu);
  document.getElementById('custom-mcu-backdrop')?.addEventListener('click', closeMcu);

  document.getElementById('custom-mcu-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    mcuErr?.classList.add('hidden');
    const payload = {
      id: document.getElementById('cmcu-id').value.trim().toLowerCase(),
      name: document.getElementById('cmcu-name').value.trim(),
      flash_base: document.getElementById('cmcu-fbase').value.trim(),
      flash_size_bytes: Number(document.getElementById('cmcu-fkb').value) * 1024,
      sram_base: document.getElementById('cmcu-sbase').value.trim(),
      sram_size_bytes: Number(document.getElementById('cmcu-skb').value) * 1024,
    };
    try {
      const res = await fetch('/api/v1/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to save custom target');
      renderTargetOptions(data.targets, payload.id);
      if (appState.activeTarget) onTargetChanged(appState.activeTarget);
      closeMcu();
    } catch (err) {
      if (mcuErr) {
        mcuErr.textContent = err.message;
        mcuErr.classList.remove('hidden');
      }
    }
  });

  // Export Report Modal
  const expModal = document.getElementById('export-modal');
  const expStatus = document.getElementById('export-modal-status');
  const closeExp = () => expModal?.classList.add('hidden');
  document.getElementById('btn-open-export')?.addEventListener('click', () => {
    if (expStatus) {
      expStatus.textContent = appState.currentElfId
        ? `Ready to export report for ${appState.currentElfData?.filename || appState.currentElfId}${appState.currentSvdId ? ' + Vector Audit' : ''}.`
        : 'Upload an .elf (or click ⚡ Load Demo) first before exporting.';
    }
    expModal?.classList.remove('hidden');
  });
  document.getElementById('btn-close-export')?.addEventListener('click', closeExp);
  document.getElementById('export-backdrop')?.addEventListener('click', closeExp);

  async function doExport(format, copyOnly = false) {
    if (!appState.currentElfId) {
      if (expStatus) expStatus.textContent = 'No ELF analyzed yet. Load a file or click ⚡ Load Demo first.';
      return;
    }
    const res = await fetch('/api/v1/report/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        elf_id: appState.currentElfId,
        svd_id: appState.currentSvdId || null,
        target_id: appState.activeTarget?.id || null,
        format,
      }),
    });
    if (!res.ok) {
      if (expStatus) expStatus.textContent = `Export failed (HTTP ${res.status})`;
      return;
    }
    const text = await res.text();
    const baseName = (appState.currentElfData?.filename || 'firmware').replace(/\.[^.]+$/, '');
    if (copyOnly) {
      await navigator.clipboard.writeText(text);
      if (expStatus) expStatus.textContent = 'Copied GitHub PR Markdown report to clipboard!';
    } else if (format === 'markdown') {
      triggerDownload(`${baseName}_audit.md`, text, 'text/markdown');
    } else if (format === 'html') {
      triggerDownload(`${baseName}_audit.html`, text, 'text/html');
    } else {
      triggerDownload(`${baseName}_audit.json`, text, 'application/json');
    }
  }

  document.getElementById('btn-exp-copy-md')?.addEventListener('click', () => doExport('markdown', true));
  document.getElementById('btn-exp-dl-md')?.addEventListener('click', () => doExport('markdown', false));
  document.getElementById('btn-exp-dl-html')?.addEventListener('click', () => doExport('html', false));
  document.getElementById('btn-exp-dl-json')?.addEventListener('click', () => doExport('json', false));
}

document.addEventListener('DOMContentLoaded', async () => {
  initTabNavigation();
  await loadTargets();
  initElfTab();
  initSvdTab();
  initVectorTab();
  initFaultTab();
  initCommandPalette();
  initLearningMode();
  initV2ModalsAndDemo();
  initHwBridge();
  syncArtifactBadges();
});
