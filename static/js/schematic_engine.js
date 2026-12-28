/**
 * Shared Interactive Schematic Engine (Zero-Build Vanilla ES Module).
 * Provides:
 *  1. Smart Floating Hover Popovers with Pinning & Learning Mode links
 *  2. Crisp SVG viewBox Zoom (+ / - / Ctrl+Wheel / Double-click) & Pan
 *  3. Dedicated Fullscreen Lightbox (⛶ Phóng to) preserving 100% live interactivity
 *  4. Cross-Highlighting across SVG blocks, bus traces, and data tables
 *  5. Helper for exact screen -> SVG coordinate conversion (works at any zoom/fullscreen)
 */

import { escapeHtml } from './app.js?v=31';

let popoverEl = null;
let popoverPinned = false;
let hideTimer = null;
let currentTipTarget = null;

// Track fullscreen lightbox state so re-renders inside a stage preserve expanded view
let lightboxEl = null;
let lightboxHost = null;
let lightboxTitleEl = null;
let activeLightboxPlaceholder = null;
let activeLightboxNode = null;
let activeLightboxStageId = null;

/* ========================================================================== */
/* SVG Coordinate Helper (Zoom & Fullscreen safe)                             */
/* ========================================================================== */
export function clientToSvgPoint(svg, clientX, clientY) {
  const pt = svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const svgPt = pt.matrixTransform(ctm.inverse());
  return { x: svgPt.x, y: svgPt.y };
}

/* ========================================================================== */
/* Floating Popover (Hover + Pin + Learning Mode Bridge)                      */
/* ========================================================================== */
function ensurePopover() {
  if (popoverEl) return popoverEl;
  popoverEl = document.createElement('div');
  popoverEl.id = 'sch-floating-popover';
  popoverEl.className = 'sch-popover hidden';
  popoverEl.setAttribute('role', 'tooltip');
  document.body.appendChild(popoverEl);

  popoverEl.addEventListener('mouseenter', () => {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  });
  popoverEl.addEventListener('mouseleave', () => {
    if (!popoverPinned) scheduleHidePopover(120);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (popoverEl && !popoverEl.classList.contains('hidden')) {
        popoverPinned = false;
        hidePopoverNow();
      }
      if (activeLightboxNode) {
        closeSchematicLightbox();
      }
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (popoverEl && !popoverEl.classList.contains('hidden') && !popoverEl.contains(e.target)) {
      popoverPinned = false;
      hidePopoverNow();
    }
  });

  window.addEventListener('scroll', () => {
    if (!popoverPinned) hidePopoverNow();
  }, true);

  return popoverEl;
}

function positionPopover(clientX, clientY) {
  const el = ensurePopover();
  const pad = 14;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rect = el.getBoundingClientRect();

  let left = clientX + 16;
  let top = clientY + 16;

  if (left + rect.width + pad > vw) {
    left = Math.max(pad, clientX - rect.width - 16);
  }
  if (top + rect.height + pad > vh) {
    top = Math.max(pad, clientY - rect.height - 16);
  }
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

export function showPopoverForElement(targetEl, clientX, clientY, pin = false) {
  const title = targetEl?.dataset?.tipTitle;
  if (!title) return;
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }

  const el = ensurePopover();
  currentTipTarget = targetEl;
  if (pin) popoverPinned = true;

  const badge = targetEl.dataset.tipBadge || '';
  const body = targetEl.dataset.tipBody || '';
  const metricsRaw = targetEl.dataset.tipMetrics || '';
  const hint = targetEl.dataset.tipHint || '';
  const learnTopic = targetEl.dataset.tipLearn || '';
  const accent = targetEl.dataset.tipAccent || '#38BDF8';

  const metricsRows = metricsRaw
    ? metricsRaw
        .split('|')
        .map((pair) => pair.trim())
        .filter(Boolean)
        .map((pair) => {
          const [k, ...rest] = pair.split('=');
          const v = rest.join('=');
          return `<div class="flex items-center justify-between gap-3 text-[11px] font-mono"><span class="text-slate-400">${escapeHtml(k?.trim())}</span><span class="text-slate-100 font-semibold">${escapeHtml(v?.trim())}</span></div>`;
        })
        .join('')
    : '';

  el.style.borderTopColor = accent;
  el.innerHTML = `
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0">
        ${badge ? `<div class="text-[10px] font-mono font-bold uppercase tracking-wider mb-0.5" style="color:${escapeHtml(accent)}">${escapeHtml(badge)}</div>` : ''}
        <div class="text-xs font-mono font-bold text-slate-100 leading-snug">${escapeHtml(title)}</div>
      </div>
      <button type="button" data-pop-pin class="px-1.5 py-0.5 rounded text-[10px] font-mono border ${popoverPinned ? 'bg-sky-500/20 text-sky-300 border-sky-400/50' : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-slate-200'}" title="Ghim popup (hoặc Alt+Click)">
        ${popoverPinned ? '📌 Pinned' : 'Pin'}
      </button>
    </div>
    ${body ? `<p class="mt-1.5 text-[11.5px] text-slate-300 leading-relaxed font-sans">${escapeHtml(body)}</p>` : ''}
    ${metricsRows ? `<div class="mt-2 pt-2 border-t border-slate-800 space-y-1">${metricsRows}</div>` : ''}
    <div class="mt-2 pt-1.5 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
      ${hint ? `<span class="text-[10px] font-mono text-amber-300/90">${escapeHtml(hint)}</span>` : '<span class="text-[10px] font-mono text-slate-500">Alt+Click để ghim popup</span>'}
      ${learnTopic ? `<button type="button" data-learn="${escapeHtml(learnTopic)}" class="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/45 text-[10px] font-mono font-semibold text-emerald-300">🎓 Giải thích sâu</button>` : ''}
    </div>
  `;

  el.querySelector('[data-pop-pin]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    popoverPinned = !popoverPinned;
    if (!popoverPinned) {
      hidePopoverNow();
    } else {
      showPopoverForElement(targetEl, clientX, clientY, true);
    }
  });

  el.classList.toggle('is-pinned', popoverPinned);
  el.classList.remove('hidden');
  positionPopover(clientX, clientY);
}

export function hidePopoverNow() {
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  popoverPinned = false;
  if (popoverEl) {
    popoverEl.classList.remove('is-pinned');
    popoverEl.classList.add('hidden');
  }
  currentTipTarget = null;
}

function scheduleHidePopover(delayMs = 130) {
  if (popoverPinned) return;
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    hidePopoverNow();
  }, delayMs);
}

/* ========================================================================== */
/* Cross-Highlighting                                                         */
/* ========================================================================== */
function applyCrossHighlight(rootEl, groupName) {
  if (!rootEl) return;
  const all = rootEl.querySelectorAll('[data-hl-group]');
  if (!groupName) {
    all.forEach((n) => {
      n.classList.remove('sch-hl-active', 'sch-hl-dim');
    });
    document.querySelectorAll('tr[data-hl-group]').forEach((r) => r.classList.remove('sch-row-hl'));
    return;
  }
  all.forEach((n) => {
    const groups = (n.dataset.hlGroup || '').split(/\s+/);
    const match = groups.includes(groupName);
    n.classList.toggle('sch-hl-active', match);
    n.classList.toggle('sch-hl-dim', !match);
  });
  document.querySelectorAll('tr[data-hl-group]').forEach((r) => {
    const groups = (r.dataset.hlGroup || '').split(/\s+/);
    r.classList.toggle('sch-row-hl', groups.includes(groupName));
  });
}

/* ========================================================================== */
/* Fullscreen Lightbox Modal (⛶ Phóng to toàn màn hình)                       */
/* ========================================================================== */
function ensureLightbox() {
  if (lightboxEl) return lightboxEl;
  lightboxEl = document.createElement('div');
  lightboxEl.id = 'sch-fullscreen-lightbox';
  lightboxEl.className = 'sch-lightbox hidden';
  lightboxEl.setAttribute('role', 'dialog');
  lightboxEl.setAttribute('aria-modal', 'true');
  lightboxEl.innerHTML = `
    <div class="sch-lightbox-backdrop"></div>
    <div class="sch-lightbox-panel">
      <div class="sch-lightbox-header">
        <div class="flex items-center gap-2 min-w-0">
          <span class="w-2 h-2 rounded-full bg-sky-400 animate-pulse"></span>
          <span id="sch-lightbox-title" class="text-xs sm:text-sm font-mono font-bold text-slate-100 truncate">Schematic Fullscreen View</span>
          <span class="hidden sm:inline text-[11px] font-mono text-slate-400">· Scroll để zoom · Kéo để di chuyển · Trỏ chuột xem giải thích</span>
        </div>
        <button type="button" id="btn-close-sch-lightbox" class="px-3 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-mono font-semibold text-slate-100">
          ✕ Thu nhỏ (ESC)
        </button>
      </div>
      <div id="sch-lightbox-host" class="sch-lightbox-host"></div>
    </div>
  `;
  document.body.appendChild(lightboxEl);
  lightboxHost = lightboxEl.querySelector('#sch-lightbox-host');
  lightboxTitleEl = lightboxEl.querySelector('#sch-lightbox-title');

  lightboxEl.querySelector('.sch-lightbox-backdrop')?.addEventListener('click', closeSchematicLightbox);
  lightboxEl.querySelector('#btn-close-sch-lightbox')?.addEventListener('click', closeSchematicLightbox);
  return lightboxEl;
}

export function openSchematicLightbox(frameEl, title = 'Interactive Schematic', stageId = null) {
  ensureLightbox();
  if (activeLightboxNode === frameEl) return;
  if (activeLightboxNode) closeSchematicLightbox();

  const placeholder = document.createComment('sch-lightbox-placeholder');
  frameEl.parentNode?.insertBefore(placeholder, frameEl);
  activeLightboxPlaceholder = placeholder;
  activeLightboxNode = frameEl;
  activeLightboxStageId = stageId;

  frameEl.classList.add('is-fullscreen');
  lightboxHost.innerHTML = '';
  lightboxHost.appendChild(frameEl);
  if (lightboxTitleEl) lightboxTitleEl.textContent = title;
  lightboxEl.classList.remove('hidden');
  document.body.style.overflow = 'hidden';

  const btn = frameEl.querySelector('[data-sch-expand]');
  if (btn) btn.textContent = '✕ Thu nhỏ';
}

export function closeSchematicLightbox() {
  hidePopoverNow();
  if (!activeLightboxNode) return;
  const frameEl = activeLightboxNode;
  frameEl.classList.remove('is-fullscreen');
  const btn = frameEl.querySelector('[data-sch-expand]');
  if (btn) btn.textContent = '⛶ Phóng to';

  if (activeLightboxPlaceholder?.parentNode) {
    activeLightboxPlaceholder.parentNode.insertBefore(frameEl, activeLightboxPlaceholder);
    activeLightboxPlaceholder.remove();
  }
  activeLightboxNode = null;
  activeLightboxPlaceholder = null;
  activeLightboxStageId = null;
  if (lightboxEl) lightboxEl.classList.add('hidden');
  document.body.style.overflow = '';
}

export function isStageFullscreen(stageId) {
  return Boolean(stageId && activeLightboxStageId === stageId);
}

/* ========================================================================== */
/* Attach Full Interactive Engine to Any Schematic Stage                      */
/* ========================================================================== */
export function enhanceSchematicStage(stageEl, options = {}) {
  if (!stageEl) return null;
  const frame = stageEl.querySelector('.svg-schematic-frame') || stageEl.firstElementChild;
  if (!frame) return null;

  const title = options.title || 'Interactive Schematic';
  const stageId = stageEl.id || null;
  const svg = frame.querySelector('svg');
  const enableZoom = options.enableZoom !== false && Boolean(svg);

  // If this stage was fullscreen before a re-render, re-attach it cleanly into the lightbox
  const shouldRestoreFullscreen = Boolean(stageId && activeLightboxStageId === stageId);
  if (shouldRestoreFullscreen) {
    activeLightboxNode = null;
    if (activeLightboxPlaceholder?.parentNode) activeLightboxPlaceholder.remove();
    activeLightboxPlaceholder = null;
  }

  // Prepend clean non-overlapping control strip above the SVG
  frame.querySelector('.sch-toolbar')?.remove();
  const toolbar = document.createElement('div');
  toolbar.className = 'sch-toolbar';
  toolbar.innerHTML = `
    <span class="mr-auto hidden sm:inline text-[10.5px] font-mono text-slate-400 truncate">${escapeHtml(title)}</span>
    ${enableZoom ? `
      <button type="button" data-sch-zoom="out" class="sch-tb-btn" title="Thu nhỏ (-)">−</button>
      <button type="button" data-sch-zoom="reset" class="sch-tb-btn sch-tb-pct" title="Khôi phục 100%">100%</button>
      <button type="button" data-sch-zoom="in" class="sch-tb-btn" title="Phóng to (+)">+</button>
      <button type="button" data-sch-pan class="sch-tb-btn" title="Kéo di chuyển sơ đồ (hoặc giữ Space + kéo)">✋ Pan</button>
    ` : ''}
    <button type="button" data-sch-expand class="sch-tb-btn sch-tb-expand" title="Phóng to sơ đồ toàn màn hình">⛶ Phóng to</button>
  `;
  frame.insertBefore(toolbar, frame.firstChild);

  // Viewport Zoom / Pan via crisp SVG viewBox
  let baseVB = { x: 0, y: 0, w: 960, h: 420 };
  let curVB = { ...baseVB };
  let panMode = false;
  let isPanning = false;
  let panStart = null;
  let spaceDown = false;

  if (enableZoom && svg) {
    const rawVb = (svg.getAttribute('viewBox') || '0 0 960 420').trim().split(/\s+/).map(Number);
    if (rawVb.length === 4 && rawVb.every((n) => Number.isFinite(n))) {
      baseVB = { x: rawVb[0], y: rawVb[1], w: rawVb[2], h: rawVb[3] };
      curVB = { ...baseVB };
    }

    const pctBtn = toolbar.querySelector('.sch-tb-pct');
    const panBtn = toolbar.querySelector('[data-sch-pan]');

    const applyVB = () => {
      svg.setAttribute('viewBox', `${curVB.x.toFixed(2)} ${curVB.y.toFixed(2)} ${curVB.w.toFixed(2)} ${curVB.h.toFixed(2)}`);
      const zoomPct = Math.round((baseVB.w / curVB.w) * 100);
      if (pctBtn) pctBtn.textContent = `${zoomPct}%`;
    };

    const zoomAt = (factor, anchorSvgX, anchorSvgY) => {
      const nextW = Math.min(baseVB.w * 1.25, Math.max(baseVB.w / 3.5, curVB.w / factor));
      const nextH = (nextW / baseVB.w) * baseVB.h;
      const rx = (anchorSvgX - curVB.x) / curVB.w;
      const ry = (anchorSvgY - curVB.y) / curVB.h;
      curVB.x = anchorSvgX - rx * nextW;
      curVB.y = anchorSvgY - ry * nextH;
      curVB.w = nextW;
      curVB.h = nextH;
      applyVB();
    };

    const resetVB = () => {
      curVB = { ...baseVB };
      applyVB();
    };

    toolbar.querySelector('[data-sch-zoom="in"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      zoomAt(1.3, curVB.x + curVB.w / 2, curVB.y + curVB.h / 2);
    });
    toolbar.querySelector('[data-sch-zoom="out"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      zoomAt(1 / 1.3, curVB.x + curVB.w / 2, curVB.y + curVB.h / 2);
    });
    pctBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      resetVB();
    });
    panBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      panMode = !panMode;
      panBtn.classList.toggle('active', panMode);
      frame.classList.toggle('sch-pan-cursor', panMode);
    });

    // Ctrl+Wheel (or normal wheel when fullscreen) zooms cleanly toward pointer
    svg.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !frame.classList.contains('is-fullscreen')) return;
        e.preventDefault();
        const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        zoomAt(factor, pt.x, pt.y);
      },
      { passive: false }
    );

    // Double-click to zoom into a block or reset
    svg.addEventListener('dblclick', (e) => {
      if (e.target.closest?.('[data-drag-handle],[data-pcb-field],[data-wave-bit],[data-scb-bit],[data-thumb-toggle]')) return;
      const currentZoom = baseVB.w / curVB.w;
      if (currentZoom > 1.35) {
        resetVB();
      } else {
        const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
        zoomAt(1.85, pt.x, pt.y);
      }
    });

    // Pan with Pan toggle, Middle Mouse button, or Space + drag
    svg.addEventListener('pointerdown', (e) => {
      if (e.target.closest?.('[data-drag-handle],[data-wave-bit]')) return;
      const wantsPan = panMode || e.button === 1 || spaceDown;
      if (!wantsPan) return;
      e.preventDefault();
      isPanning = true;
      panStart = { clientX: e.clientX, clientY: e.clientY, vbX: curVB.x, vbY: curVB.y };
      svg.setPointerCapture?.(e.pointerId);
      frame.classList.add('sch-panning');
    });

    svg.addEventListener('pointermove', (e) => {
      if (!isPanning || !panStart) return;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dxSvg = ((e.clientX - panStart.clientX) / rect.width) * curVB.w;
      const dySvg = ((e.clientY - panStart.clientY) / rect.height) * curVB.h;
      curVB.x = panStart.vbX - dxSvg;
      curVB.y = panStart.vbY - dySvg;
      applyVB();
    });

    const endPan = () => {
      if (!isPanning) return;
      isPanning = false;
      panStart = null;
      frame.classList.remove('sch-panning');
    };
    svg.addEventListener('pointerup', endPan);
    svg.addEventListener('pointercancel', endPan);

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && frame.matches(':hover') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        spaceDown = true;
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') spaceDown = false;
    });
  }

  // Fullscreen Lightbox button
  toolbar.querySelector('[data-sch-expand]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (frame.classList.contains('is-fullscreen')) {
      closeSchematicLightbox();
    } else {
      openSchematicLightbox(frame, title, stageId);
    }
  });

  // Delegated Hover Popups + Cross-Highlighting for all [data-tip-title] / [data-hl-group]
  const tipRoot = frame;
  tipRoot.addEventListener('pointerover', (e) => {
    if (isPanning) return;
    const tipEl = e.target.closest?.('[data-tip-title]');
    if (tipEl && tipRoot.contains(tipEl)) {
      if (!popoverPinned) {
        showPopoverForElement(tipEl, e.clientX, e.clientY, false);
      }
    }
    const hlEl = e.target.closest?.('[data-hl-group]');
    if (hlEl && tipRoot.contains(hlEl)) {
      const firstGroup = (hlEl.dataset.hlGroup || '').split(/\s+/)[0];
      applyCrossHighlight(tipRoot, firstGroup);
    }
  });

  tipRoot.addEventListener('pointermove', (e) => {
    if (isPanning || popoverPinned) return;
    const tipEl = e.target.closest?.('[data-tip-title]');
    if (tipEl && tipEl === currentTipTarget) {
      positionPopover(e.clientX, e.clientY);
    }
  });

  tipRoot.addEventListener('pointerout', (e) => {
    const leavingTip = e.target.closest?.('[data-tip-title]');
    const enteringTip = e.relatedTarget?.closest?.('[data-tip-title]');
    if (leavingTip && leavingTip !== enteringTip) {
      scheduleHidePopover(120);
    }
    const leavingHl = e.target.closest?.('[data-hl-group]');
    const enteringHl = e.relatedTarget?.closest?.('[data-hl-group]');
    if (leavingHl && !enteringHl) {
      applyCrossHighlight(tipRoot, null);
    }
  });

  // Alt+Click pins any interactive block's tooltip for easy reading/copying
  tipRoot.addEventListener('click', (e) => {
    if (!e.altKey) return;
    const tipEl = e.target.closest?.('[data-tip-title]');
    if (tipEl && tipRoot.contains(tipEl)) {
      e.preventDefault();
      e.stopPropagation();
      showPopoverForElement(tipEl, e.clientX, e.clientY, true);
    }
  });

  if (shouldRestoreFullscreen) {
    openSchematicLightbox(frame, title, stageId);
  }

  return { frame, svg };
}
