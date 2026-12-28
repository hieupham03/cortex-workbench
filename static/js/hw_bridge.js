/**
 * Live Hardware Bridge Frontend Controller (Phase 3D).
 * Connects via FastAPI /api/v1/hw/* to OpenOCD (:3333), ST-Link (:4242),
 * J-Link (:2331), QEMU (:1234), or built-in Mock STM32F411 target.
 */

import { appState, escapeHtml } from './app.js';

const HW_PRESETS = {
  mock: { mode: 'mock', host: '127.0.0.1', port: 3333, label: 'Mock STM32F411' },
  openocd: { mode: 'gdb_rsp', host: '127.0.0.1', port: 3333, label: 'OpenOCD (:3333)' },
  stlink: { mode: 'gdb_rsp', host: '127.0.0.1', port: 4242, label: 'ST-Link st-util (:4242)' },
  jlink: { mode: 'gdb_rsp', host: '127.0.0.1', port: 2331, label: 'J-Link GDB (:2331)' },
  qemu: { mode: 'gdb_rsp', host: '127.0.0.1', port: 1234, label: 'QEMU Cortex-M (:1234)' },
};

function renderHwStatus(status) {
  appState.hwStatus = status;

  const pill = document.getElementById('btn-hw-bridge');
  const dot = document.getElementById('hw-pill-dot');
  const label = document.getElementById('hw-pill-label');

  if (pill && dot && label) {
    if (status?.connected) {
      const isMock = Boolean(status.simulated);
      pill.className = isMock
        ? 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-teal-500/15 hover:bg-teal-500/25 border border-teal-400/50 text-teal-200 text-xs font-mono font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-400'
        : 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-emerald-200 text-xs font-mono font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400';
      dot.className = isMock
        ? 'w-2 h-2 rounded-full bg-teal-400 animate-pulse'
        : 'w-2 h-2 rounded-full bg-emerald-400 animate-pulse';
      label.textContent = isMock ? 'HW: Mock MCU' : `HW: ${status.endpoint || 'GDB'}`;
    } else {
      pill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-elevated hover:bg-slate-800 border border-hairline text-slate-300 text-xs font-mono font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400';
      dot.className = 'w-2 h-2 rounded-full bg-slate-500';
      label.textContent = 'HW: Disconnected';
    }
  }

  // Update Modal live status banner & button states
  const banner = document.getElementById('hw-modal-status-banner');
  const disconnectBtn = document.getElementById('btn-hw-disconnect');
  if (banner) {
    if (status?.connected) {
      banner.className = 'rounded-lg bg-emerald-950/35 border border-emerald-500/40 px-3.5 py-2.5 text-xs font-mono text-emerald-200';
      banner.innerHTML = `<strong>CONNECTED</strong> · ${escapeHtml(status.target_info || status.endpoint || '')}`;
    } else {
      banner.className = 'rounded-lg bg-elevated border border-hairline px-3.5 py-2.5 text-xs font-mono text-slate-400';
      banner.textContent = 'Disconnected — Select OpenOCD/ST-Link/J-Link/QEMU or Mock STM32 below to connect.';
    }
  }
  if (disconnectBtn) {
    disconnectBtn.disabled = !status?.connected;
  }
}

function setHwModalError(msg) {
  const el = document.getElementById('hw-modal-error');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
  } else {
    el.textContent = msg;
    el.classList.remove('hidden');
  }
}

export function openHwModal() {
  setHwModalError('');
  document.getElementById('hw-modal')?.classList.remove('hidden');
}

export function closeHwModal() {
  document.getElementById('hw-modal')?.classList.add('hidden');
}

export async function refreshHwStatus() {
  try {
    const res = await fetch('/api/v1/hw/status');
    if (res.ok) {
      const data = await res.json();
      renderHwStatus(data);
    }
  } catch (err) {
    console.error('HW status fetch failed:', err);
  }
}

export async function connectHw({ mode, host, port }) {
  setHwModalError('');
  const res = await fetch('/api/v1/hw/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, host, port: Number(port) || 3333, timeout_sec: 2.0 }),
  });
  const data = await res.json();
  if (!res.ok) {
    setHwModalError(data.detail || `Connection failed (HTTP ${res.status})`);
    throw new Error(data.detail || 'Hardware Bridge connection failed');
  }
  renderHwStatus(data);
  return data;
}

export async function disconnectHw() {
  setHwModalError('');
  const res = await fetch('/api/v1/hw/disconnect', { method: 'POST' });
  const data = await res.json();
  renderHwStatus(data);
  return data;
}

export async function hwReadRegister32(addressHex) {
  if (!appState.hwStatus?.connected) {
    openHwModal();
    throw new Error('Connect Hardware Bridge first (Mock STM32 or OpenOCD/ST-Link).');
  }
  const res = await fetch('/api/v1/hw/read-mem', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address: addressHex, size_bytes: 4 }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || `Read failed (HTTP ${res.status})`);
  return data;
}

export async function hwWriteRegister32(addressHex, valueHex) {
  if (!appState.hwStatus?.connected) {
    openHwModal();
    throw new Error('Connect Hardware Bridge first (Mock STM32 or OpenOCD/ST-Link).');
  }
  const res = await fetch('/api/v1/hw/write-word', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address: addressHex, value: valueHex }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || `Write failed (HTTP ${res.status})`);
  return data;
}

export async function hwPullCrashDump(elfId = null) {
  if (!appState.hwStatus?.connected) {
    openHwModal();
    throw new Error('Connect Hardware Bridge first (Mock STM32 or OpenOCD/ST-Link).');
  }
  const res = await fetch('/api/v1/hw/pull-crash', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ elf_id: elfId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || `Crash pull failed (HTTP ${res.status})`);
  return data;
}

export function initHwBridge() {
  document.getElementById('btn-hw-bridge')?.addEventListener('click', openHwModal);
  document.getElementById('btn-close-hw-modal')?.addEventListener('click', closeHwModal);
  document.getElementById('hw-modal-backdrop')?.addEventListener('click', closeHwModal);

  const modeSel = document.getElementById('hw-input-mode');
  const hostInput = document.getElementById('hw-input-host');
  const portInput = document.getElementById('hw-input-port');

  // Quick preset buttons (Mock, OpenOCD, ST-Link, J-Link, QEMU)
  document.querySelectorAll('[data-hw-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const p = HW_PRESETS[btn.dataset.hwPreset];
      if (!p) return;
      if (modeSel) modeSel.value = p.mode;
      if (hostInput) hostInput.value = p.host;
      if (portInput) portInput.value = String(p.port);
      try {
        await connectHw(p);
      } catch {
        // Error shown in modal banner
      }
    });
  });

  document.getElementById('btn-hw-connect')?.addEventListener('click', async () => {
    try {
      await connectHw({
        mode: modeSel?.value || 'gdb_rsp',
        host: hostInput?.value?.trim() || '127.0.0.1',
        port: Number(portInput?.value) || 3333,
      });
    } catch {
      // Error already displayed
    }
  });

  document.getElementById('btn-hw-disconnect')?.addEventListener('click', () => {
    disconnectHw();
  });

  // Live Memory Peek / Poke mini-console inside Hardware Bridge modal
  const peekOut = document.getElementById('hw-peek-output');
  document.getElementById('btn-hw-peek')?.addEventListener('click', async () => {
    setHwModalError('');
    const addr = document.getElementById('hw-peek-addr')?.value?.trim() || '0x40020014';
    try {
      const data = await hwReadRegister32(addr);
      if (peekOut) {
        peekOut.textContent = `READ ${data.address} => ${data.word32} (raw LE: ${data.hex_bytes})${data.simulated ? ' [MOCK]' : ' [LIVE]'}`;
      }
    } catch (err) {
      setHwModalError(err.message);
    }
  });

  document.getElementById('btn-hw-poke')?.addEventListener('click', async () => {
    setHwModalError('');
    const addr = document.getElementById('hw-peek-addr')?.value?.trim() || '0x40020014';
    const val = document.getElementById('hw-poke-val')?.value?.trim() || '0x00000020';
    try {
      const data = await hwWriteRegister32(addr, val);
      if (peekOut) {
        peekOut.textContent = `WRITE ${data.address} <= ${data.written_value} | Readback: ${data.readback_value} (${data.verified ? 'VERIFIED' : 'MISMATCH'})`;
      }
    } catch (err) {
      setHwModalError(err.message);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeHwModal();
    }
  });

  refreshHwStatus();
}
