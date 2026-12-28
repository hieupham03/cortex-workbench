/**
 * Tab 4 Controller: ARM Cortex-M HardFault / CFSR / HFSR / EXC_RETURN Crash Decoder.
 * Automatically uses cached currentElfId to resolve PC/LR addresses into function + offset.
 */

import { appState, escapeHtml } from './app.js';
import { hwPullCrashDump } from './hw_bridge.js';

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

function renderFaultResponse(data) {
  const resWrap = document.getElementById('fault-results');
  if (!resWrap) return;
  resWrap.classList.remove('hidden');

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
}
