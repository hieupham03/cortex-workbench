/**
 * Live Hardware Bridge & Realtime WebSocket Telemetry Controller (Phase 3D + Live Stream).
 * Supports OpenOCD Live Tcl (:6666 non-halting for STM32F411RE), GDB RSP (:3333/:4242/:1234),
 * and built-in Mock STM32F411RE live simulator.
 */

import { appState, escapeHtml } from './app.js?v=31';

const HW_PRESETS = {
  openocd_live: { mode: 'openocd_tcl', host: '127.0.0.1', port: 6666, label: 'OpenOCD Live (:6666)' },
  mock: { mode: 'mock', host: '127.0.0.1', port: 6666, label: 'Mock STM32F411' },
  openocd: { mode: 'gdb_rsp', host: '127.0.0.1', port: 3333, label: 'OpenOCD GDB (:3333)' },
  stlink: { mode: 'gdb_rsp', host: '127.0.0.1', port: 4242, label: 'ST-Link st-util (:4242)' },
  jlink: { mode: 'gdb_rsp', host: '127.0.0.1', port: 2331, label: 'J-Link GDB (:2331)' },
  qemu: { mode: 'gdb_rsp', host: '127.0.0.1', port: 1234, label: 'QEMU Cortex-M (:1234)' },
};

let liveWs = null;
let liveActive = false;
let liveHz = 10;
let liveWatchAddr = '0x40020014'; // Default STM32F411RE GPIOA->ODR (Nucleo LD2 PA5)

function renderLivePill(faultDetected = false) {
  const pill = document.getElementById('btn-hw-live');
  const dot = document.getElementById('hw-live-dot');
  const label = document.getElementById('hw-live-label');
  const modalBtn = document.getElementById('btn-hw-modal-live');

  if (pill && dot && label) {
    pill.setAttribute('aria-pressed', String(liveActive));
    if (liveActive) {
      if (faultDetected) {
        pill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-rose-500/20 border border-rose-400/60 text-rose-200 text-xs font-mono font-semibold transition-colors';
        dot.className = 'w-2 h-2 rounded-full bg-rose-400 animate-ping';
        label.textContent = 'LIVE: ⚡ FAULT!';
      } else {
        pill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-emerald-200 text-xs font-mono font-semibold transition-colors';
        dot.className = 'w-2 h-2 rounded-full bg-emerald-400 animate-pulse';
        label.textContent = `LIVE: ${liveHz} Hz`;
      }
    } else {
      pill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-elevated hover:bg-slate-800 border border-hairline text-slate-400 text-xs font-mono font-semibold transition-colors';
      dot.className = 'w-2 h-2 rounded-full bg-slate-600';
      label.textContent = 'LIVE: OFF';
    }
  }
  if (modalBtn) {
    modalBtn.textContent = liveActive ? '■ Stop Live' : '● Start Live';
    modalBtn.className = liveActive
      ? 'px-3 py-1 rounded bg-rose-500 hover:bg-rose-400 text-slate-950 font-semibold'
      : 'px-3 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold';
  }
}

function sendWsConfig() {
  if (!liveWs || liveWs.readyState !== WebSocket.OPEN) return;
  liveWs.send(
    JSON.stringify({
      action: 'configure',
      hz: liveHz,
      watch_addr: liveWatchAddr,
      elf_id: appState.currentElfId || null,
    })
  );
}

export function syncLiveConfig() {
  sendWsConfig();
}

export function setLiveWatchAddress(addrHex) {
  if (!addrHex) return;
  liveWatchAddr = addrHex;
  sendWsConfig();
}

export function startLiveStream() {
  if (!appState.hwStatus?.connected) {
    openHwModal();
    setHwModalError('Hãy kết nối OpenOCD Live (:6666) hoặc Mock STM32F411 trước khi bật Realtime Stream.');
    return;
  }
  if (liveWs && liveWs.readyState <= WebSocket.OPEN) return;

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  liveWs = new WebSocket(`${proto}//${window.location.host}/api/v1/hw/live-ws`);
  liveActive = true;
  renderLivePill(false);

  liveWs.addEventListener('open', () => {
    sendWsConfig();
  });

  liveWs.addEventListener('message', (event) => {
    try {
      const pkt = JSON.parse(event.data);
      if (pkt.error && !pkt.connected) {
        setHwModalError(pkt.error);
        return;
      }
      renderLivePill(Boolean(pkt.fault_detected));
      window.dispatchEvent(new CustomEvent('workbench:hw-live-tick', { detail: pkt }));
    } catch {
      // Ignore malformed frame
    }
  });

  liveWs.addEventListener('close', () => {
    liveWs = null;
    if (liveActive) {
      liveActive = false;
      renderLivePill(false);
    }
  });
}

export function stopLiveStream() {
  liveActive = false;
  if (liveWs) {
    try {
      liveWs.close();
    } catch {
      // ignore
    }
    liveWs = null;
  }
  renderLivePill(false);
}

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
      label.textContent = isMock
        ? 'HW: Mock F411'
        : status.non_halting
          ? `HW: Live ${status.endpoint || ':6666'}`
          : `HW: ${status.endpoint || 'GDB'}`;
    } else {
      pill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-elevated hover:bg-slate-800 border border-hairline text-slate-300 text-xs font-mono font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400';
      dot.className = 'w-2 h-2 rounded-full bg-slate-500';
      label.textContent = 'HW: Disconnected';
      if (liveActive) stopLiveStream();
    }
  }

  const banner = document.getElementById('hw-modal-status-banner');
  const disconnectBtn = document.getElementById('btn-hw-disconnect');
  if (banner) {
    if (status?.connected) {
      banner.className = 'rounded-lg bg-emerald-950/35 border border-emerald-500/40 px-3.5 py-2.5 text-xs font-mono text-emerald-200';
      banner.innerHTML = `<strong>CONNECTED${status.non_halting ? ' · NON-HALTING LIVE' : ''}</strong> · ${escapeHtml(status.target_info || status.endpoint || '')}`;
    } else {
      banner.className = 'rounded-lg bg-elevated border border-hairline px-3.5 py-2.5 text-xs font-mono text-slate-400';
      banner.textContent = 'Disconnected — Chọn OpenOCD Live :6666 (STM32F411RE đang chạy) hoặc Mock STM32F411.';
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
  scanHwProbes();
}

export function closeHwModal() {
  document.getElementById('hw-modal')?.classList.add('hidden');
}

function renderManagedDaemonInfo(managed) {
  const stopBtn = document.getElementById('btn-hw-stop-managed');
  const logWrap = document.getElementById('hw-managed-log-wrap');
  const logPre = document.getElementById('hw-managed-log');
  if (stopBtn) {
    stopBtn.disabled = !managed?.running;
    stopBtn.textContent = managed?.running ? `■ Stop OpenOCD (PID ${managed.pid})` : '■ Stop Daemon';
  }
  if (logWrap && logPre) {
    const lines = managed?.recent_logs || [];
    if (lines.length > 0) {
      logWrap.classList.remove('hidden');
      logPre.textContent = lines.join('\n');
    } else {
      logWrap.classList.add('hidden');
      logPre.textContent = '';
    }
  }
}

export async function scanHwProbes() {
  const listEl = document.getElementById('hw-probe-list');
  const pathInput = document.getElementById('hw-openocd-path');
  if (listEl) {
    listEl.innerHTML = '<div class="text-cyan-300 text-[11px] animate-pulse">Đang quét USB probes (ST-Link / J-Link / CMSIS-DAP) &amp; OpenOCD...</div>';
  }
  const params = new URLSearchParams();
  if (appState.currentTargetId) params.set('target_id', appState.currentTargetId);
  const customBin = pathInput?.value?.trim();
  if (customBin) params.set('openocd_path', customBin);

  try {
    const res = await fetch(`/api/v1/hw/probes?${params.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (pathInput && !pathInput.value.trim() && data.openocd_path) {
      pathInput.value = data.openocd_path;
    }
    renderManagedDaemonInfo(data.managed);

    if (!listEl) return data;
    const rows = [];
    if (data.probes && data.probes.length > 0) {
      for (const p of data.probes) {
        const badge = p.already_running
          ? '<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px]">RUNNING</span>'
          : '<span class="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 text-[10px]">USB DETECTED</span>';
        rows.push(`
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0B0E14] border border-hairline px-3 py-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                ${badge}
                <span class="text-slate-100 font-semibold">${escapeHtml(p.label)}</span>
                ${p.vid_pid ? `<span class="text-slate-500 text-[10px]">[${escapeHtml(p.vid_pid)}]</span>` : ''}
              </div>
              <div class="text-[10px] text-slate-400 mt-0.5">${escapeHtml(p.detail || `${p.interface_cfg || ''} · ${p.target_cfg}`)}</div>
            </div>
            <button type="button" data-hw-auto-probe="${escapeHtml(p.id)}" class="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] shrink-0">
              Connect
            </button>
          </div>
        `);
      }
    } else {
      rows.push('<div class="rounded-lg bg-[#0B0E14] border border-hairline px-3 py-2 text-[11px] text-amber-300">Chưa phát hiện mạch nạp USB (ST-Link / J-Link / CMSIS-DAP) hoặc OpenOCD nào đang chạy.</div>');
    }

    if (data.notes && data.notes.length > 0) {
      rows.push(`<div class="text-[10px] text-slate-400 space-y-0.5">${data.notes.map((n) => `<div>• ${escapeHtml(n)}</div>`).join('')}</div>`);
    }
    listEl.innerHTML = rows.join('');

    listEl.querySelectorAll('[data-hw-auto-probe]').forEach((btn) => {
      btn.addEventListener('click', () => {
        autoConnectHw({ probeId: btn.dataset.hwAutoProbe });
      });
    });
    return data;
  } catch (err) {
    if (listEl) {
      listEl.innerHTML = `<div class="text-rose-300 text-[11px]">Lỗi quét probe: ${escapeHtml(err.message)}</div>`;
    }
    return null;
  }
}

export async function autoConnectHw({ probeId = null, forceRestart = false } = {}) {
  setHwModalError('');
  const headerBtn = document.getElementById('btn-hw-auto-connect');
  const modalBtn = document.getElementById('btn-hw-modal-auto');
  const pathInput = document.getElementById('hw-openocd-path');

  const prevHeader = headerBtn?.textContent;
  const prevModal = modalBtn?.textContent;
  if (headerBtn) {
    headerBtn.disabled = true;
    headerBtn.textContent = '⏳ Connecting...';
  }
  if (modalBtn) {
    modalBtn.disabled = true;
    modalBtn.textContent = '⏳ Starting OpenOCD...';
  }

  try {
    const res = await fetch('/api/v1/hw/auto-connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target_id: appState.currentTargetId || 'stm32f411re',
        probe_id: probeId,
        openocd_path: pathInput?.value?.trim() || null,
        prefer_existing: !forceRestart,
        force_restart: forceRestart,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      openHwModal();
      setHwModalError(data.detail || `Auto-Connect thất bại (HTTP ${res.status})`);
      throw new Error(data.detail || 'Auto-Connect failed');
    }

    renderHwStatus(data.status);
    renderManagedDaemonInfo(data.managed);
    if (pathInput && data.openocd_path) pathInput.value = data.openocd_path;

    const banner = document.getElementById('hw-modal-status-banner');
    if (banner && data.message) {
      banner.innerHTML = `<strong>CONNECTED · NON-HALTING LIVE</strong> · ${escapeHtml(data.message)}`;
    }

    // Automatically kick off Realtime 10 Hz stream & hydrate firmware if workspace is empty
    if (data.status?.non_halting && !liveActive) {
      startLiveStream();
    }
    window.dispatchEvent(new CustomEvent('workbench:hw-ready-connected', { detail: data.status }));
    return data;
  } catch (err) {
    console.warn('Auto-connect failed:', err);
    return null;
  } finally {
    if (headerBtn) {
      headerBtn.disabled = false;
      headerBtn.textContent = prevHeader || '🔌 Auto-Connect';
    }
    if (modalBtn) {
      modalBtn.disabled = false;
      modalBtn.textContent = prevModal || '⚡ Auto-Detect & Connect';
    }
  }
}

export async function stopManagedOpenOcd() {
  stopLiveStream();
  setHwModalError('');
  try {
    const res = await fetch('/api/v1/hw/stop-managed', { method: 'POST' });
    const managed = await res.json();
    renderManagedDaemonInfo(managed);
    await refreshHwStatus();
    await scanHwProbes();
  } catch (err) {
    setHwModalError(`Không thể dừng OpenOCD ngầm: ${err.message}`);
  }
}

export async function refreshHwStatus() {
  try {
    const res = await fetch('/api/v1/hw/status');
    if (res.ok) {
      const data = await res.json();
      renderHwStatus(data);
      if (data.connected && data.non_halting) {
        window.dispatchEvent(new CustomEvent('workbench:hw-ready-connected', { detail: data }));
      }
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
    body: JSON.stringify({ mode, host, port: Number(port) || 6666, timeout_sec: 2.0 }),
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
  stopLiveStream();
  setHwModalError('');
  const res = await fetch('/api/v1/hw/disconnect', { method: 'POST' });
  const data = await res.json();
  renderHwStatus(data);
  return data;
}

export async function hwReadRegister32(addressHex) {
  if (!appState.hwStatus?.connected) {
    openHwModal();
    throw new Error('Connect Hardware Bridge first (OpenOCD Live :6666 or Mock STM32F411).');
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
    throw new Error('Connect Hardware Bridge first (OpenOCD Live :6666 or Mock STM32F411).');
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
    throw new Error('Connect Hardware Bridge first (OpenOCD or Mock STM32F411).');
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
  document.getElementById('btn-hw-auto-connect')?.addEventListener('click', () => autoConnectHw());
  document.getElementById('btn-hw-modal-auto')?.addEventListener('click', () => autoConnectHw());
  document.getElementById('btn-hw-scan-probes')?.addEventListener('click', () => scanHwProbes());
  document.getElementById('btn-hw-stop-managed')?.addEventListener('click', () => stopManagedOpenOcd());
  document.getElementById('btn-close-hw-modal')?.addEventListener('click', closeHwModal);
  document.getElementById('hw-modal-backdrop')?.addEventListener('click', closeHwModal);

  const modeSel = document.getElementById('hw-input-mode');
  const hostInput = document.getElementById('hw-input-host');
  const portInput = document.getElementById('hw-input-port');
  const hzSel = document.getElementById('hw-live-hz');

  // Header LIVE toggle pill
  document.getElementById('btn-hw-live')?.addEventListener('click', () => {
    if (liveActive) stopLiveStream();
    else startLiveStream();
  });

  // Modal Start/Stop Live button
  document.getElementById('btn-hw-modal-live')?.addEventListener('click', () => {
    if (liveActive) stopLiveStream();
    else startLiveStream();
  });

  hzSel?.addEventListener('change', () => {
    liveHz = Number(hzSel.value) || 10;
    renderLivePill(false);
    sendWsConfig();
  });

  document.getElementById('btn-hw-mock-fault')?.addEventListener('click', () => {
    if (!liveWs || liveWs.readyState !== WebSocket.OPEN) {
      setHwModalError('Hãy kết nối Mock STM32F411 và bấm Start Live trước khi thử Mock Crash.');
      return;
    }
    liveWs.send(JSON.stringify({ action: 'inject_mock_fault' }));
  });

  // Quick preset buttons (auto-starts Live Stream for non-halting presets!)
  document.querySelectorAll('[data-hw-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const p = HW_PRESETS[btn.dataset.hwPreset];
      if (!p) return;
      if (modeSel) modeSel.value = p.mode;
      if (hostInput) hostInput.value = p.host;
      if (portInput) portInput.value = String(p.port);
      try {
        const status = await connectHw(p);
        if (status.non_halting && !liveActive) {
          startLiveStream();
        }
      } catch {
        // Error shown in modal banner
      }
    });
  });

  document.getElementById('btn-hw-connect')?.addEventListener('click', async () => {
    try {
      await connectHw({
        mode: modeSel?.value || 'openocd_tcl',
        host: hostInput?.value?.trim() || '127.0.0.1',
        port: Number(portInput?.value) || 6666,
      });
    } catch {
      // Error already displayed
    }
  });

  document.getElementById('btn-hw-disconnect')?.addEventListener('click', () => {
    disconnectHw();
  });

  // Live Memory Peek / Poke mini-console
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
    if (e.key === 'Escape') closeHwModal();
  });

  refreshHwStatus();
}
