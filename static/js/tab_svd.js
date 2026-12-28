/**
 * Tab 2 Controller: CMSIS-SVD Register & Bitfield Visual Builder.
 * Supports derivedFrom peripherals, live cross-chip search, interactive 32-bit nibble grid,
 * enum dropdowns, editable hex decoder, and real-time bare-metal C bitmask codegen.
 */

import { appState, escapeHtml, syncArtifactBadges } from './app.js?v=31';
import { hwReadRegister32, hwWriteRegister32, setLiveWatchAddress } from './hw_bridge.js?v=31';
import { enhanceSchematicStage } from './schematic_engine.js?v=31';

const FIELD_ACCENT_COLORS = [
  '#38BDF8', // sky
  '#2DD4BF', // teal
  '#34D399', // emerald
  '#FBBF24', // amber
  '#22D3EE', // cyan
  '#FB923C', // orange
  '#60A5FA', // blue
  '#A3E635', // lime
];

const svdState = {
  svdId: null,
  deviceName: '',
  peripherals: [],
  peripheralCache: new Map(), // name -> SvdPeripheralDetailResponse
  activePeripheral: null,
  activeRegister: null,
  currentValue: 0,
  resetValue: 0,
  cMode: 'rmw', // 'rmw' | 'direct'
  lastCodegen: null,
  highlightedFieldName: null,
  pinnedSteps: [],
  lastSequence: null,
};

let searchTimer = null;
let codegenSeq = 0;

/* ========================================================================== */
/* Unsigned 32-bit Bitwise Utilities                                          */
/* ========================================================================== */
function toU32(val) {
  return val >>> 0;
}

function fieldMask(bitWidth) {
  if (bitWidth >= 32) return 0xFFFFFFFF >>> 0;
  return ((1 << bitWidth) - 1) >>> 0;
}

function extractFieldValue(regVal, bitOffset, bitWidth) {
  return ((regVal >>> bitOffset) & fieldMask(bitWidth)) >>> 0;
}

function insertFieldValue(regVal, bitOffset, bitWidth, newFieldVal) {
  const mask = fieldMask(bitWidth);
  const shiftedMask = (mask << bitOffset) >>> 0;
  const cleared = (regVal & (~shiftedMask >>> 0)) >>> 0;
  const inserted = ((newFieldVal & mask) << bitOffset) >>> 0;
  return (cleared | inserted) >>> 0;
}

function formatU32Hex(val) {
  return '0x' + toU32(val).toString(16).toUpperCase().padStart(8, '0');
}

function formatU32BinaryNibbles(val) {
  const bin = toU32(val).toString(2).padStart(32, '0');
  return bin.match(/.{1,4}/g).join(' ');
}

function isReadOnlyAccess(access) {
  return String(access || '').toLowerCase() === 'read-only';
}

/* ========================================================================== */
/* Error Banner Helpers                                                       */
/* ========================================================================== */
function showSvdError(message) {
  const banner = document.getElementById('svd-error-banner');
  const msgEl = document.getElementById('svd-error-message');
  if (banner && msgEl) {
    msgEl.textContent = message;
    banner.classList.remove('hidden');
    banner.focus();
  }
}

function clearSvdError() {
  document.getElementById('svd-error-banner')?.classList.add('hidden');
}

/* ========================================================================== */
/* Peripheral & Register Navigation                                           */
/* ========================================================================== */
function renderPeripheralList() {
  const container = document.getElementById('svd-periph-list');
  const countEl = document.getElementById('svd-periph-count');
  const q = (document.getElementById('svd-periph-filter')?.value || '').trim().toLowerCase();
  if (!container) return;

  const filtered = svdState.peripherals.filter((p) => {
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      (p.group_name || '').toLowerCase().includes(q) ||
      (p.derived_from || '').toLowerCase().includes(q)
    );
  });

  if (countEl) countEl.textContent = `${filtered.length}/${svdState.peripherals.length}`;

  if (filtered.length === 0) {
    container.innerHTML = '<div class="p-4 text-xs text-slate-500 font-mono">No matching peripherals.</div>';
    return;
  }

  container.innerHTML = filtered
    .map((p) => {
      const isActive = svdState.activePeripheral?.peripheral === p.name;
      const derivedBadge = p.derived_from
        ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30 whitespace-nowrap">← ${escapeHtml(p.derived_from)}</span>`
        : '';
      const irqBadge = p.interrupt_count > 0
        ? `<span class="text-[10px] text-sky-400 whitespace-nowrap">${p.interrupt_count} IRQ</span>`
        : '';

      return `
        <button
          type="button"
          data-periph="${escapeHtml(p.name)}"
          class="svd-nav-item ${isActive ? 'active' : ''} w-full text-left px-3 py-2 hover:bg-elevated/70 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-400"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="font-mono text-xs font-semibold text-slate-100 truncate">${escapeHtml(p.name)}</span>
            ${derivedBadge}
          </div>
          <div class="mt-0.5 flex items-center justify-between gap-2 font-mono text-[11px] text-slate-500">
            <span>${escapeHtml(p.base_address)}</span>
            <span class="flex items-center gap-2">
              ${irqBadge}
              <span>${p.register_count} reg</span>
            </span>
          </div>
        </button>
      `;
    })
    .join('');

  container.querySelectorAll('[data-periph]').forEach((btn) => {
    btn.addEventListener('click', () => selectPeripheral(btn.dataset.periph));
  });
}

function renderRegisterList() {
  const container = document.getElementById('svd-reg-list');
  const titleEl = document.getElementById('svd-reg-list-title');
  const countEl = document.getElementById('svd-reg-count');
  const periph = svdState.activePeripheral;
  if (!container) return;

  if (!periph) {
    container.innerHTML = '<div class="p-4 text-xs text-slate-500 font-mono">Select a peripheral above.</div>';
    return;
  }

  if (titleEl) titleEl.textContent = `${periph.peripheral} Registers`;
  if (countEl) countEl.textContent = String(periph.registers.length);

  if (periph.registers.length === 0) {
    container.innerHTML = '<div class="p-4 text-xs text-slate-500 font-mono">No registers declared.</div>';
    return;
  }

  container.innerHTML = periph.registers
    .map((reg) => {
      const isActive = svdState.activeRegister?.name === reg.name;
      return `
        <button
          type="button"
          data-reg="${escapeHtml(reg.name)}"
          class="svd-nav-item ${isActive ? 'active' : ''} w-full text-left px-3 py-2 hover:bg-elevated/70 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-400"
        >
          <div class="flex items-center justify-between gap-2 font-mono">
            <span class="text-xs font-medium text-slate-100 truncate">${escapeHtml(reg.name)}</span>
            <span class="text-[11px] text-slate-500 shrink-0">+${escapeHtml(reg.address_offset)}</span>
          </div>
          <p class="text-[11px] text-slate-400 truncate mt-0.5">${escapeHtml(reg.description || '—')}</p>
        </button>
      `;
    })
    .join('');

  container.querySelectorAll('[data-reg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const reg = periph.registers.find((r) => r.name === btn.dataset.reg);
      if (reg) selectRegister(reg, null);
    });
  });
}

async function selectPeripheral(name, targetRegName = null, highlightFieldName = null) {
  clearSvdError();
  if (!svdState.svdId || !name) return;

  let detail = svdState.peripheralCache.get(name);
  if (!detail) {
    try {
      const res = await fetch(`/api/v1/svd/${encodeURIComponent(svdState.svdId)}/peripherals/${encodeURIComponent(name)}`);
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.detail || `Failed to load peripheral ${name}`);
      detail = payload;
      svdState.peripheralCache.set(name, detail);
    } catch (err) {
      showSvdError(err.message || `Could not load peripheral ${name}.`);
      return;
    }
  }

  svdState.activePeripheral = detail;
  renderPeripheralList();
  renderRegisterList();

  if (detail.registers.length > 0) {
    const targetReg = targetRegName
      ? detail.registers.find((r) => r.name === targetRegName) || detail.registers[0]
      : detail.registers[0];
    selectRegister(targetReg, highlightFieldName);
  }
}

/* ========================================================================== */
/* Active Register State, 32-Bit Visual Grid, Fields & Live Codegen           */
/* ========================================================================== */
function buildBitOwnerMap(fields) {
  const map = new Array(32).fill(null);
  fields.forEach((field, idx) => {
    const color = FIELD_ACCENT_COLORS[idx % FIELD_ACCENT_COLORS.length];
    for (let b = field.bit_offset; b < field.bit_offset + field.bit_width && b < 32; b += 1) {
      map[b] = { field, color };
    }
  });
  return map;
}

function computeModifiedFields() {
  const reg = svdState.activeRegister;
  if (!reg) return [];

  const modified = [];
  for (const f of reg.fields) {
    if (isReadOnlyAccess(f.access)) continue;
    const cur = extractFieldValue(svdState.currentValue, f.bit_offset, f.bit_width);
    const rst = extractFieldValue(svdState.resetValue, f.bit_offset, f.bit_width);
    if (cur !== rst) {
      const enumMatch = (f.enums || []).find((e) => e.value === cur);
      modified.push({
        name: f.name,
        bit_offset: f.bit_offset,
        bit_width: f.bit_width,
        value: cur,
        enum_name: enumMatch ? enumMatch.name : null,
      });
    }
  }
  return modified;
}

function updateValueReadouts() {
  const hexInput = document.getElementById('svd-hex-input');
  const binEl = document.getElementById('svd-bin-readout');
  const decEl = document.getElementById('svd-dec-readout');
  const hexErr = document.getElementById('svd-hex-error');

  if (hexInput && document.activeElement !== hexInput) {
    hexInput.value = formatU32Hex(svdState.currentValue);
  }
  if (hexErr) hexErr.classList.add('hidden');
  if (binEl) binEl.textContent = formatU32BinaryNibbles(svdState.currentValue);
  if (decEl) decEl.textContent = toU32(svdState.currentValue).toLocaleString('en-US');

  const modFields = computeModifiedFields();
  const modBadge = document.getElementById('svd-modified-count');
  if (modBadge) {
    if (modFields.length > 0) {
      modBadge.className = 'px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300';
      modBadge.textContent = `${modFields.length} field${modFields.length > 1 ? 's' : ''} modified`;
    } else if (svdState.currentValue !== svdState.resetValue) {
      modBadge.className = 'px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300';
      modBadge.textContent = 'Modified (raw bits)';
    } else {
      modBadge.className = 'px-2 py-0.5 rounded bg-elevated border border-hairline text-slate-400';
      modBadge.textContent = 'At reset value';
    }
  }
}

function setFieldHoverHighlight(fieldName) {
  document.querySelectorAll('.bit-cell').forEach((cell) => {
    cell.classList.toggle('bit-field-hover', Boolean(fieldName && cell.dataset.fieldName === fieldName));
  });
  document.querySelectorAll('#svd-fields-tbody tr[data-field-row]').forEach((row) => {
    row.classList.toggle('field-row-highlight', Boolean(fieldName && row.dataset.fieldRow === fieldName));
  });
}

function renderBitGrid() {
  const container = document.getElementById('svd-bit-grid');
  const reg = svdState.activeRegister;
  if (!container || !reg) return;

  const owners = buildBitOwnerMap(reg.fields);
  const regRO = isReadOnlyAccess(reg.access);

  const rows = [
    { label: 'HIGH WORD · BITS 31–16', startBit: 31, endBit: 16 },
    { label: 'LOW WORD · BITS 15–0', startBit: 15, endBit: 0 },
  ];

  container.innerHTML = rows
    .map((row) => {
      const nibbles = [];
      for (let nibStart = row.startBit; nibStart >= row.endBit; nibStart -= 4) {
        const nibShift = nibStart - 3;
        const nibHex = ((svdState.currentValue >>> nibShift) & 0xF).toString(16).toUpperCase();
        const cellsHtml = [];

        for (let bit = nibStart; bit >= nibShift; bit -= 1) {
          const bitVal = (svdState.currentValue >>> bit) & 1;
          const rstBit = (svdState.resetValue >>> bit) & 1;
          const isModified = bitVal !== rstBit;
          const owner = owners[bit];
          const fieldName = owner ? owner.field.name : '';
          const fieldRO = regRO || (owner ? isReadOnlyAccess(owner.field.access) : false);
          const accentBar = owner
            ? `<span class="w-full h-1 rounded-full shrink-0" style="background-color:${owner.color}"></span>`
            : '<span class="w-full h-1 rounded-full bg-slate-800 shrink-0"></span>';
          const shortTag = owner ? escapeHtml(owner.field.name.slice(0, 5)) : 'RSV';

          const classes = [
            'bit-cell',
            owner ? '' : 'bit-reserved',
            bitVal === 1 ? 'bit-is-one' : '',
            isModified ? 'bit-modified' : '',
          ]
            .filter(Boolean)
            .join(' ');

          const ariaLabel = owner
            ? `Bit ${bit}, field ${owner.field.name}, value ${bitVal}${fieldRO ? ', read-only' : ''}`
            : `Bit ${bit}, reserved, value ${bitVal}`;

          cellsHtml.push(`
            <button
              type="button"
              data-bit="${bit}"
              data-field-name="${escapeHtml(fieldName)}"
              ${fieldRO ? 'disabled' : ''}
              aria-pressed="${bitVal === 1 ? 'true' : 'false'}"
              aria-label="${escapeHtml(ariaLabel)}"
              title="${escapeHtml(owner ? `${owner.field.name} (bit ${bit}) · ${owner.field.access}` : `Reserved bit ${bit}`)}"
              class="${classes} focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              ${accentBar}
              <span class="text-[10px] font-mono text-slate-500 leading-none">${bit}</span>
              <span class="text-sm font-mono font-bold leading-none ${bitVal === 1 ? 'text-sky-300' : 'text-slate-400'}">${bitVal}</span>
              <span class="text-[9px] font-mono ${owner ? 'text-slate-300' : 'text-slate-600'} leading-none truncate max-w-[34px]">${shortTag}</span>
            </button>
          `);
        }

        nibbles.push(`
          <div class="rounded-md bg-[#0B0E14] border border-hairline/80 p-1.5 space-y-1">
            <div class="flex items-center justify-between px-1 font-mono text-[10px]">
              <span class="text-slate-500">${nibStart}:${nibShift}</span>
              <span class="text-teal-300 font-semibold">0x${nibHex}</span>
            </div>
            <div class="grid grid-cols-4 gap-1">
              ${cellsHtml.join('')}
            </div>
          </div>
        `);
      }

      return `
        <div class="space-y-1.5 min-w-[680px]">
          <div class="text-[10px] font-mono uppercase tracking-wider text-slate-500 px-0.5">${row.label}</div>
          <div class="grid grid-cols-4 gap-2">
            ${nibbles.join('')}
          </div>
        </div>
      `;
    })
    .join('');

  // Wire bit clicks & synchronized hover
  container.querySelectorAll('.bit-cell').forEach((btn) => {
    const bit = Number(btn.dataset.bit);
    const fname = btn.dataset.fieldName || '';

    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const toggled = (svdState.currentValue ^ (1 << bit)) >>> 0;
      applyRegisterValue(toggled);
    });
    btn.addEventListener('mouseenter', () => setFieldHoverHighlight(fname));
    btn.addEventListener('mouseleave', () => setFieldHoverHighlight(null));
    btn.addEventListener('focus', () => setFieldHoverHighlight(fname));
    btn.addEventListener('blur', () => setFieldHoverHighlight(null));
  });
}

function renderFieldsTable() {
  const tbody = document.getElementById('svd-fields-tbody');
  const countEl = document.getElementById('svd-fields-count');
  const reg = svdState.activeRegister;
  if (!tbody || !reg) return;

  if (countEl) countEl.textContent = `${reg.fields.length} field${reg.fields.length === 1 ? '' : 's'}`;

  if (reg.fields.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="px-4 py-6 text-center text-slate-500">No named bitfields defined for this register. Toggle raw bits directly above.</td></tr>';
    return;
  }

  const regRO = isReadOnlyAccess(reg.access);

  tbody.innerHTML = reg.fields
    .map((f, idx) => {
      const color = FIELD_ACCENT_COLORS[idx % FIELD_ACCENT_COLORS.length];
      const curVal = extractFieldValue(svdState.currentValue, f.bit_offset, f.bit_width);
      const rstVal = extractFieldValue(svdState.resetValue, f.bit_offset, f.bit_width);
      const isModified = curVal !== rstVal;
      const isRO = regRO || isReadOnlyAccess(f.access);
      const msb = f.bit_offset + f.bit_width - 1;
      const bitsLabel = f.bit_width > 1 ? `[${msb}:${f.bit_offset}]` : `[${f.bit_offset}]`;
      const maxVal = fieldMask(f.bit_width);

      let controlHtml = '';
      if (f.enums && f.enums.length > 0) {
        const hasMatch = f.enums.some((e) => e.value === curVal);
        const options = f.enums
          .map(
            (e) =>
              `<option value="${e.value}" class="bg-slate-900" ${e.value === curVal ? 'selected' : ''}>0x${e.value.toString(16).toUpperCase()} — ${escapeHtml(e.name)}</option>`
          )
          .join('');
        const customOpt = hasMatch
          ? ''
          : `<option value="${curVal}" class="bg-slate-900" selected>0x${curVal.toString(16).toUpperCase()} — (Custom)</option>`;

        controlHtml = `
          <select
            data-field-select="${escapeHtml(f.name)}"
            aria-label="Select value for ${escapeHtml(f.name)}"
            ${isRO ? 'disabled' : ''}
            class="w-full px-2 py-1 rounded bg-[#0B0E14] border ${isModified ? 'border-amber-500/60 text-amber-200' : 'border-hairline text-slate-200'} text-xs font-mono focus:outline-none focus:border-teal-400 focus-visible:ring-2 focus-visible:ring-teal-400 disabled:opacity-50"
          >
            ${customOpt}${options}
          </select>
        `;
      } else if (f.bit_width === 1) {
        controlHtml = `
          <button
            type="button"
            data-field-toggle="${escapeHtml(f.name)}"
            aria-pressed="${curVal === 1 ? 'true' : 'false'}"
            ${isRO ? 'disabled' : ''}
            class="inline-flex items-center gap-2 px-2.5 py-1 rounded border text-xs font-mono transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-400 disabled:opacity-50 ${
              curVal === 1
                ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                : 'bg-[#0B0E14] border-hairline text-slate-400 hover:text-slate-200'
            }"
          >
            <span class="w-2 h-2 rounded-full ${curVal === 1 ? 'bg-sky-400' : 'bg-slate-600'}"></span>
            ${curVal === 1 ? '1 (Enabled / Set)' : '0 (Disabled / Clear)'}
          </button>
        `;
      } else {
        controlHtml = `
          <div class="flex items-center gap-1.5">
            <input
              type="number"
              min="0"
              max="${maxVal}"
              value="${curVal}"
              data-field-number="${escapeHtml(f.name)}"
              aria-label="Numeric value for ${escapeHtml(f.name)}"
              ${isRO ? 'disabled' : ''}
              class="w-24 px-2 py-1 rounded bg-[#0B0E14] border ${isModified ? 'border-amber-500/60 text-amber-200' : 'border-hairline text-slate-200'} text-xs font-mono focus:outline-none focus:border-teal-400 focus-visible:ring-2 focus-visible:ring-teal-400 disabled:opacity-50"
            />
            <span class="text-[11px] text-slate-500">0x${curVal.toString(16).toUpperCase()}</span>
          </div>
        `;
      }

      const highlightCls = svdState.highlightedFieldName === f.name ? 'field-row-highlight' : '';

      return `
        <tr data-field-row="${escapeHtml(f.name)}" class="hover:bg-elevated/60 transition-colors ${highlightCls}">
          <td class="px-3.5 py-2.5 whitespace-nowrap text-slate-400">
            <span class="inline-block w-2 h-2 rounded-sm mr-1.5 align-middle" style="background-color:${color}" aria-hidden="true"></span>
            ${bitsLabel}
          </td>
          <td class="px-3.5 py-2.5 whitespace-nowrap">
            <span class="font-semibold ${isModified ? 'text-amber-300' : 'text-slate-100'}">${escapeHtml(f.name)}</span>
          </td>
          <td class="px-3.5 py-2.5 whitespace-nowrap">
            <span class="px-1.5 py-0.5 rounded text-[10px] border ${
              isRO
                ? 'bg-slate-800 text-slate-400 border-slate-700'
                : 'bg-elevated text-slate-300 border-hairline'
            }">${escapeHtml(f.access)}</span>
          </td>
          <td class="px-3.5 py-2.5">${controlHtml}</td>
          <td class="px-3.5 py-2.5 text-right whitespace-nowrap text-slate-500">0x${rstVal.toString(16).toUpperCase()}</td>
          <td class="px-3.5 py-2.5 font-sans text-slate-400 text-xs">${escapeHtml(f.description || '—')}</td>
        </tr>
      `;
    })
    .join('');

  // Wire table controls & hover sync
  tbody.querySelectorAll('tr[data-field-row]').forEach((row) => {
    const fname = row.dataset.fieldRow;
    row.addEventListener('mouseenter', () => setFieldHoverHighlight(fname));
    row.addEventListener('mouseleave', () => setFieldHoverHighlight(null));
  });

  tbody.querySelectorAll('[data-field-select]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const f = reg.fields.find((item) => item.name === sel.dataset.fieldSelect);
      if (!f) return;
      const next = insertFieldValue(svdState.currentValue, f.bit_offset, f.bit_width, Number(sel.value));
      applyRegisterValue(next);
    });
  });

  tbody.querySelectorAll('[data-field-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const f = reg.fields.find((item) => item.name === btn.dataset.fieldToggle);
      if (!f) return;
      const cur = extractFieldValue(svdState.currentValue, f.bit_offset, f.bit_width);
      const next = insertFieldValue(svdState.currentValue, f.bit_offset, f.bit_width, cur === 1 ? 0 : 1);
      applyRegisterValue(next);
    });
  });

  tbody.querySelectorAll('[data-field-number]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const f = reg.fields.find((item) => item.name === inp.dataset.fieldNumber);
      if (!f) return;
      const maxVal = fieldMask(f.bit_width);
      let num = Number.parseInt(inp.value, 10);
      if (Number.isNaN(num) || num < 0) num = 0;
      if (num > maxVal) num = maxVal;
      const next = insertFieldValue(svdState.currentValue, f.bit_offset, f.bit_width, num);
      applyRegisterValue(next);
    });
  });
}

function buildAnnotatedCCode(cg) {
  const periph = svdState.activePeripheral;
  const reg = svdState.activeRegister;
  if (!periph || !reg || !cg) return '';

  const curBin = formatU32BinaryNibbles(svdState.currentValue);
  const rstBin = formatU32BinaryNibbles(svdState.resetValue);
  const modFields = computeModifiedFields();

  const fieldNotes = modFields.length
    ? modFields
        .map((f) => {
          const msb = f.bit_offset + f.bit_width - 1;
          const range = f.bit_width > 1 ? `[${msb}:${f.bit_offset}]` : `[${f.bit_offset}]`;
          const fMaskHex = '0x' + fieldMask(f.bit_width).toString(16).toUpperCase();
          return ` *   • ${f.name} ${range}: mask (${fMaskHex}UL << ${f.bit_offset}U), val (0x${f.value.toString(16).toUpperCase()}UL << ${f.bit_offset}U)${f.enum_name ? ' -> ' + f.enum_name : ''}`;
        })
        .join('\n')
    : ' *   • Chưa đổi bitfield nào so với giá trị Reset — đang ghi trực tiếp toàn thanh ghi.';

  return [
    `/* ══════════════════════════════════════════════════════════════════════`,
    ` * 🎓 GIẢI THÍCH TỪNG BƯỚC — ${periph.peripheral}->${reg.name} @ ${reg.absolute_address}`,
    ` * 1) Bản chất thanh ghi là con trỏ volatile tại địa chỉ vật lý:`,
    ` *    #define ${periph.peripheral}_${reg.name}  (*(volatile uint32_t *)${reg.absolute_address}UL)`,
    ` * 2) Giá trị Reset (${reg.reset_value}): ${rstBin}`,
    ` * 3) Giá trị Mới   (${cg.value_hex}): ${curBin}`,
    ` * 4) Chi tiết bitfield đã chỉnh:`,
    fieldNotes,
    ` * 5) Clear Mask (~${cg.clear_mask_hex}UL): xóa sạch các bit cũ về 0, giữ nguyên bit khác.`,
    ` *    OR Value   (| ${cg.set_value_hex}UL): nạp giá trị mới (tránh lỗi |= làm sai bitfield >1 bit!).`,
    ` * ══════════════════════════════════════════════════════════════════════ */`,
    cg.c_code.split('\n').slice(-1)[0],
  ].join('\n');
}

function renderCodegenOutput() {
  const codeEl = document.getElementById('svd-c-code-output');
  const masksEl = document.getElementById('svd-codegen-masks');
  const cg = svdState.lastCodegen;
  if (!codeEl || !cg) return;

  if (svdState.cMode === 'direct') {
    codeEl.textContent = cg.direct_write_code;
  } else if (svdState.cMode === 'annotated') {
    codeEl.textContent = buildAnnotatedCCode(cg);
  } else {
    codeEl.textContent = cg.c_code;
  }
  if (masksEl) {
    masksEl.textContent = `MASK: ${cg.clear_mask_hex} · VAL: ${cg.set_value_hex}`;
  }
}

async function refreshCodegen() {
  const periph = svdState.activePeripheral;
  const reg = svdState.activeRegister;
  if (!periph || !reg) return;

  const seq = ++codegenSeq;
  const payload = {
    peripheral: periph.peripheral,
    register: reg.name,
    value_hex: formatU32Hex(svdState.currentValue),
    reset_value_hex: reg.reset_value,
    modified_fields: computeModifiedFields(),
  };

  try {
    const res = await fetch('/api/v1/svd/codegen', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (seq !== codegenSeq) return; // Discard stale responses
    svdState.lastCodegen = data;
    renderCodegenOutput();
  } catch (err) {
    console.error('Codegen error:', err);
  }
}

function renderWaveformStage() {
  const stage = document.getElementById('svd-waveform-stage');
  if (!stage) return;

  const width = 768;
  const step = width / 32;
  const yHigh = 14;
  const yLow = 38;
  let pathParts = [];
  let ledDots = [];

  for (let i = 0; i < 32; i += 1) {
    const bit = 31 - i;
    const x0 = i * step;
    const x1 = (i + 1) * step;
    const val = (svdState.currentValue >>> bit) & 1;
    const rst = (svdState.resetValue >>> bit) & 1;
    const y = val === 1 ? yHigh : yLow;
    const mod = val !== rst;

    if (i === 0) {
      pathParts.push(`M ${x0.toFixed(1)} ${y}`);
    } else {
      const prevBit = 32 - i;
      const prevY = ((svdState.currentValue >>> prevBit) & 1) === 1 ? yHigh : yLow;
      if (prevY !== y) {
        pathParts.push(`L ${x0.toFixed(1)} ${y}`);
      }
    }
    pathParts.push(`L ${x1.toFixed(1)} ${y}`);

    const cx = x0 + step / 2;
    const fill = mod ? '#f59e0b' : val === 1 ? '#38bdf8' : '#1e293b';
    ledDots.push(
      `<circle cx="${cx.toFixed(1)}" cy="48" r="${val === 1 || mod ? 3.2 : 2.2}" fill="${fill}" />`
    );
  }

  stage.innerHTML = `
    <div class="min-w-[680px]">
      <div class="flex items-center justify-between text-[10px] font-mono text-slate-500 px-1 mb-1">
        <span>LOGIC WAVEFORM (BIT 31 → BIT 0)</span>
        <span class="flex items-center gap-3">
          <span class="text-sky-400">● HIGH (1)</span>
          <span class="text-amber-400">● MODIFIED</span>
          <span class="text-slate-500">● LOW (0)</span>
        </span>
      </div>
      <svg viewBox="0 0 ${width} 56" class="w-full h-14">
        <line x1="0" y1="${yHigh}" x2="${width}" y2="${yHigh}" stroke="#1e293b" stroke-dasharray="3 4" />
        <line x1="0" y1="${yLow}" x2="${width}" y2="${yLow}" stroke="#1e293b" stroke-dasharray="3 4" />
        <path d="${pathParts.join(' ')}" fill="none" stroke="#2dd4bf" stroke-width="2" stroke-linejoin="round" />
        ${ledDots.join('')}
      </svg>
    </div>
  `;
}

function renderPcbLedSimulator() {
  const stage = document.getElementById('svd-pcb-sim-stage');
  const periph = svdState.activePeripheral;
  const reg = svdState.activeRegister;
  if (!stage || !periph || !reg) return;

  const regRO = isReadOnlyAccess(reg.access);
  const fields = (reg.fields || []).slice(0, 16);
  const activeBitsCount = toU32(svdState.currentValue).toString(2).replace(/0/g, '').length;
  const modFieldsCount = (reg.fields || []).filter(
    (f) => extractFieldValue(svdState.currentValue, f.bit_offset, f.bit_width) !== extractFieldValue(svdState.resetValue, f.bit_offset, f.bit_width)
  ).length;

  // Render up to 16 clickable SMD LED circuits (8 left bank + 8 right bank) on 8px blueprint grid
  const ledCircuitsSvg = fields
    .map((f, idx) => {
      const isLeft = idx % 2 === 0;
      const row = Math.floor(idx / 2); // 0..7
      const cy = 56 + row * 30;

      const val = extractFieldValue(svdState.currentValue, f.bit_offset, f.bit_width);
      const rst = extractFieldValue(svdState.resetValue, f.bit_offset, f.bit_width);
      const isMod = val !== rst;
      const isRO = regRO || isReadOnlyAccess(f.access);

      const enumObj = (f.enums || []).find((e) => e.value === val);
      const stateTag = enumObj ? enumObj.name.slice(0, 8) : val === 0 ? 'OFF (0)' : `0x${val.toString(16).toUpperCase()}`;

      let ledColor = null;
      let animCls = '';
      if (val === 1) {
        ledColor = '#2DD4BF'; // Teal/Emerald (Output / Enabled)
        animCls = 'sch-flow-slow';
      } else if (val === 2) {
        ledColor = '#38BDF8'; // Sky Blue (Alternate / Clock / PWM)
        animCls = 'sch-flow-fwd';
      } else if (val >= 3) {
        ledColor = '#F59E0B'; // Amber (Analog / High Multi-bit)
        animCls = 'sch-flow-fast';
      }

      const pinX = isLeft ? 360 : 600;
      const resStartX = isLeft ? 276 : 684;
      const resX = isLeft ? 248 : 684;
      const ledX = isLeft ? 214 : 746;
      const boxX = isLeft ? 16 : 770;
      const tracePath = isLeft
        ? `M 360 ${cy} H 276 M 248 ${cy} H 224`
        : `M 600 ${cy} H 684 M 712 ${cy} H 736`;
      const pktPath = isLeft ? `M 360 ${cy} H 224` : `M 600 ${cy} H 736`;

      const ledSvg = ledColor
        ? `
          <circle cx="${ledX}" cy="${cy}" r="12" fill="${ledColor}" fill-opacity="0.24" class="sch-led-halo" filter="url(#svd-glow-led)" />
          <circle cx="${ledX}" cy="${cy}" r="6.5" fill="#090D16" stroke="${ledColor}" stroke-width="1.5" />
          <circle cx="${ledX}" cy="${cy}" r="3.8" fill="${ledColor}" />
          <circle cx="${ledX}" cy="${cy}" r="1.4" fill="#F8FAFC" />
        `
        : `
          <circle cx="${ledX}" cy="${cy}" r="6.5" fill="#090D16" stroke="#334155" stroke-width="1.5" />
          <circle cx="${ledX}" cy="${cy}" r="2.5" fill="#1E293B" />
        `;

      const badgeStroke = isMod ? '#F59E0B' : ledColor || '#334155';
      const accentBarX = isLeft ? boxX : boxX + 171;
      const msb = f.bit_offset + f.bit_width - 1;
      const bitRangeStr = f.bit_width > 1 ? `[${msb}:${f.bit_offset}]` : `[${f.bit_offset}]`;
      const maskHex = '0x' + ((fieldMask(f.bit_width) << f.bit_offset) >>> 0).toString(16).toUpperCase().padStart(8, '0');
      const enumHint = enumObj ? `${enumObj.name} (${val})` : `${val} (0x${val.toString(16).toUpperCase()})`;

      return `
        <g data-pcb-field="${escapeHtml(f.name)}" data-hl-group="fld-${escapeHtml(f.name)}"
           data-tip-badge="BITFIELD ${bitRangeStr} · ${escapeHtml(f.access || reg.access || 'rw')}"
           data-tip-accent="${isMod ? '#F59E0B' : ledColor || '#38BDF8'}"
           data-tip-title="${escapeHtml(periph.peripheral)}->${escapeHtml(reg.name)}.${escapeHtml(f.name)}"
           data-tip-body="${escapeHtml((f.description || 'Click trực tiếp lên mạch/LED để chuyển trạng thái bitfield này.').slice(0, 180))}"
           data-tip-metrics="Hiện tại=${escapeHtml(enumHint)} | Reset=${rst} | Mask=${maskHex}"
           data-tip-learn="rmw_bitmask"
           data-tip-hint="${isRO ? 'Read-Only (không thể ghi)' : 'Click để đổi trạng thái · Kéo sóng bên dưới để tô bit'}"
           class="${isRO ? 'opacity-65' : 'cursor-pointer'}">
          <!-- Full-row transparent hit rect for reliable hover/click -->
          <rect x="${isLeft ? 16 : 584}" y="${cy - 13}" width="360" height="26" fill="transparent" />
          <!-- IC Pin -->
          <rect x="${isLeft ? 360 : 584}" y="${cy - 3.5}" width="16" height="7" rx="1" fill="#0F172A" stroke="${ledColor || '#334155'}" stroke-width="1.2" />
          <!-- PCB Trace & Live Signal -->
          <path d="${tracePath}" class="sch-trace" />
          ${ledColor ? `<path d="${pktPath}" class="sch-packet ${animCls}" stroke="${ledColor}" stroke-width="2" />` : ''}
          <!-- SMD Resistor Symbol -->
          <rect x="${resX}" y="${cy - 4.5}" width="28" height="9" rx="1.5" fill="#0F172A" stroke="${ledColor || '#475569'}" stroke-width="1.2" />
          <line x1="${resX + 7}" y1="${cy - 4}" x2="${resX + 7}" y2="${cy + 4}" stroke="#F59E0B" stroke-width="1.2" opacity="0.65" />
          <line x1="${resX + 14}" y1="${cy - 4}" x2="${resX + 14}" y2="${cy + 4}" stroke="#38BDF8" stroke-width="1.2" opacity="0.65" />
          <line x1="${resX + 21}" y1="${cy - 4}" x2="${resX + 21}" y2="${cy + 4}" stroke="#94A3B8" stroke-width="1.2" opacity="0.55" />
          <!-- SMD LED Diode -->
          ${ledSvg}
          <!-- Field Control Pill -->
          <rect x="${boxX}" y="${cy - 11}" width="174" height="22" rx="3" fill="#0F172A" stroke="${badgeStroke}" stroke-width="${isMod ? 1.5 : 1}" />
          <rect x="${accentBarX}" y="${cy - 11}" width="3" height="22" rx="1" fill="${isMod ? '#F59E0B' : ledColor || '#334155'}" />
          <text x="${boxX + 9}" y="${cy + 3.5}" class="sch-mono" font-size="9" font-weight="700" fill="#F8FAFC">${escapeHtml(f.name.slice(0, 10))}</text>
          <text x="${boxX + 165}" y="${cy + 3.5}" text-anchor="end" class="sch-mono" font-size="8.5" fill="${ledColor || '#94A3B8'}">${escapeHtml(stateTag)}</text>
        </g>
      `;
    })
    .join('');

  // Integrated 32-Channel Digital Logic Analyzer Waveform at bottom (y=310..396) with Drag-to-Paint hit targets
  const waveX0 = 32;
  const waveW = 896;
  const step = waveW / 32;
  const yHi = 340;
  const yLo = 370;
  const waveParts = [];
  const waveDots = [];
  const waveHits = [];
  for (let i = 0; i < 32; i += 1) {
    const bit = 31 - i;
    const x0 = waveX0 + i * step;
    const x1 = x0 + step;
    const val = (svdState.currentValue >>> bit) & 1;
    const rst = (svdState.resetValue >>> bit) & 1;
    const y = val === 1 ? yHi : yLo;
    const mod = val !== rst;
    const ownerField = (reg.fields || []).find((f) => bit >= f.bit_offset && bit < f.bit_offset + f.bit_width);
    const bitRO = regRO || (ownerField && isReadOnlyAccess(ownerField.access));
    if (i === 0) {
      waveParts.push(`M ${x0.toFixed(1)} ${y}`);
    } else {
      const prevY = ((svdState.currentValue >>> (32 - i)) & 1) === 1 ? yHi : yLo;
      if (prevY !== y) waveParts.push(`L ${x0.toFixed(1)} ${y}`);
    }
    waveParts.push(`L ${x1.toFixed(1)} ${y}`);
    const cx = x0 + step / 2;
    const dotFill = mod ? '#F59E0B' : val === 1 ? '#38BDF8' : '#334155';
    waveDots.push(`<circle cx="${cx.toFixed(1)}" cy="384" r="${val === 1 || mod ? 3 : 2}" fill="${dotFill}" />`);
    if (bit % 4 === 0) {
      waveDots.push(`<text x="${cx.toFixed(1)}" y="396" text-anchor="middle" class="sch-sub" fill="#64748B">b${bit}</text>`);
    }
    waveHits.push(`
      <rect x="${x0.toFixed(1)}" y="326" width="${step.toFixed(1)}" height="72"
            fill="transparent" class="${bitRO ? 'cursor-not-allowed' : 'cursor-pointer'}"
            data-wave-bit="${bit}" data-wave-ro="${bitRO ? '1' : '0'}"
            ${ownerField ? `data-hl-group="fld-${escapeHtml(ownerField.name)}"` : ''}
            data-tip-badge="LOGIC CHANNEL · BIT ${bit}"
            data-tip-accent="${mod ? '#F59E0B' : val ? '#2DD4BF' : '#64748B'}"
            data-tip-title="Bit ${bit} (${ownerField ? escapeHtml(ownerField.name) : 'Reserved'}) = ${val}"
            data-tip-body="${ownerField ? escapeHtml((ownerField.description || 'Thuộc bitfield ' + ownerField.name).slice(0, 140)) : 'Bit dự phòng (Reserved) trong thanh ghi 32-bit.'}"
            data-tip-metrics="Bit=${bit} | Giá trị=${val} | Reset=${rst}"
            data-tip-hint="${bitRO ? 'Read-Only' : 'Click hoặc nhấn giữ & kéo ngang để tô nhiều bit 0/1!'}" />
    `);
  }

  stage.innerHTML = `
    <div class="svg-schematic-frame max-w-[1060px] mx-auto">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 420" role="img" aria-label="Interactive Peripheral IC, SMD LED Circuits, and 32-bit Logic Analyzer Schematic">
        <defs>
          <filter id="svd-glow-led" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        <!-- Corner Fiducials -->
        <g stroke="#334155" stroke-width="1" fill="none" opacity="0.55">
          <path d="M 8 16 V 8 H 16" /><path d="M 944 8 H 952 V 16" />
          <path d="M 8 404 V 412 H 16" /><path d="M 944 412 H 952 V 404" />
        </g>

        <!-- Top Schematic Header -->
        <text x="480" y="22" text-anchor="middle" class="sch-sub" fill="#94A3B8" letter-spacing="0.1em">CLICK ANY LED / BITFIELD TO CYCLE STATE · LIVE REGISTER BUS</text>

        <!-- Left & Right LED Circuits -->
        ${ledCircuitsSvg}

        <!-- Center Peripheral IC Package -->
        <g id="gpio-ic"
           data-tip-badge="MMIO REGISTER · ${escapeHtml(periph.peripheral)}"
           data-tip-accent="#2DD4BF"
           data-tip-title="${escapeHtml(periph.peripheral)}->${escapeHtml(reg.name)} (${escapeHtml(reg.absolute_address)})"
           data-tip-body="${escapeHtml((reg.description || 'Thanh ghi ngoại vi ánh xạ bộ nhớ (Memory-Mapped I/O).').slice(0, 180))}"
           data-tip-metrics="Current=${formatU32Hex(svdState.currentValue)} | Reset=${escapeHtml(reg.reset_value)} | Offset=${escapeHtml(reg.address_offset)}"
           data-tip-learn="derived_from">
          <rect x="376" y="34" width="208" height="252" rx="8" fill="#0F172A" stroke="${activeBitsCount > 0 ? '#2DD4BF' : '#334155'}" stroke-width="1.5" />
          <rect x="384" y="42" width="192" height="236" rx="4" fill="#090D16" stroke="#334155" stroke-width="1.5" />

          <!-- Pin-1 Orientation Dot & Live Status LED -->
          <circle cx="396" cy="54" r="3.5" fill="#0F172A" stroke="#334155" stroke-width="1.5" />
          <text x="406" y="57" class="sch-sub" fill="#94A3B8">MMIO REG</text>
          <circle cx="564" cy="54" r="6.5" fill="#2DD4BF" fill-opacity="0.25" class="sch-led-halo" filter="url(#svd-glow-led)" />
          <circle cx="564" cy="54" r="3" fill="#2DD4BF" />

          <!-- Peripheral & Register Title -->
          <text x="480" y="92" text-anchor="middle" class="sch-title" font-size="14" fill="#2DD4BF">${escapeHtml(periph.peripheral)}-&gt;${escapeHtml(reg.name)}</text>
          <text x="480" y="108" text-anchor="middle" class="sch-sub" fill="#94A3B8">ADDR ${escapeHtml(reg.absolute_address)} · ${reg.size_bits}-BIT</text>

          <!-- Live Hex Display Chamber -->
          <rect x="396" y="122" width="168" height="44" rx="4" fill="#0F172A" stroke="#38BDF8" stroke-width="1.2" />
          <text x="480" y="136" text-anchor="middle" class="sch-sub" fill="#94A3B8">CURRENT VALUE</text>
          <text x="480" y="156" text-anchor="middle" class="sch-mono" font-size="16" font-weight="700" fill="#F8FAFC">${formatU32Hex(svdState.currentValue)}</text>

          <!-- Reset vs Active Metrics -->
          <rect x="396" y="176" width="80" height="40" rx="3" fill="#0F172A" stroke="#334155" stroke-width="1" />
          <text x="436" y="191" text-anchor="middle" class="sch-sub" fill="#94A3B8">BITS HIGH</text>
          <text x="436" y="207" text-anchor="middle" class="sch-sec" fill="#38BDF8">${activeBitsCount} / 32</text>

          <rect x="484" y="176" width="80" height="40" rx="3" fill="#0F172A" stroke="${modFieldsCount > 0 ? '#F59E0B' : '#334155'}" stroke-width="1" />
          <text x="524" y="191" text-anchor="middle" class="sch-sub" fill="#94A3B8">MODIFIED</text>
          <text x="524" y="207" text-anchor="middle" class="sch-sec" fill="${modFieldsCount > 0 ? '#F59E0B' : '#94A3B8'}">${modFieldsCount} FLD</text>

          <!-- LED Mode Key inside IC -->
          <rect x="396" y="226" width="168" height="40" rx="3" fill="#0F172A" stroke="#334155" stroke-width="1" />
          <circle cx="410" cy="240" r="3" fill="#2DD4BF" /><text x="418" y="243" class="sch-sub" fill="#CBD5E1">1: ON/OUT</text>
          <circle cx="490" cy="240" r="3" fill="#38BDF8" /><text x="498" y="243" class="sch-sub" fill="#CBD5E1">2: ALT/AF</text>
          <circle cx="410" cy="256" r="3" fill="#F59E0B" /><text x="418" y="259" class="sch-sub" fill="#CBD5E1">3+: MULTI</text>
          <circle cx="490" cy="256" r="3" fill="#334155" /><text x="498" y="259" class="sch-sub" fill="#94A3B8">0: RESET</text>
        </g>

        <!-- Bottom Integrated 32-Channel Digital Logic Analyzer -->
        <g id="logic-waveform">
          <rect x="16" y="302" width="928" height="104" rx="6" fill="#0F172A" stroke="#334155" stroke-width="1.5" />
          <text x="32" y="320" class="sch-bus" fill="#38BDF8">32-CHANNEL LOGIC ANALYZER (DRAG ACROSS BITS TO PAINT 0/1)</text>
          <text x="928" y="320" text-anchor="end" class="sch-rail" fill="#94A3B8">RESET: ${escapeHtml(reg.reset_value)} · ACCESS: ${escapeHtml(reg.access || 'read-write')}</text>
          <line x1="32" y1="${yHi}" x2="928" y2="${yHi}" stroke="#1E293B" stroke-dasharray="3 4" />
          <line x1="32" y1="${yLo}" x2="928" y2="${yLo}" stroke="#1E293B" stroke-dasharray="3 4" />
          <path d="${waveParts.join(' ')}" fill="none" stroke="#2DD4BF" stroke-width="2" stroke-linejoin="round" />
          ${waveDots.join('')}
          ${waveHits.join('')}
        </g>
      </svg>
    </div>
  `;

  enhanceSchematicStage(stage, {
    title: `Peripheral IC & Logic Analyzer · ${periph.peripheral}->${reg.name}`,
  });

  // Clicking any LED / pin overlay cycles that field's enum or toggles its bit!
  stage.querySelectorAll('[data-pcb-field]').forEach((g) => {
    g.addEventListener('click', (e) => {
      if (e.altKey || regRO) return;
      const f = reg.fields.find((item) => item.name === g.dataset.pcbField);
      if (!f || isReadOnlyAccess(f.access)) return;
      const cur = extractFieldValue(svdState.currentValue, f.bit_offset, f.bit_width);
      const maxVal = fieldMask(f.bit_width);
      let nextFieldVal = 0;
      if (f.enums && f.enums.length > 0) {
        const idx = f.enums.findIndex((eItem) => eItem.value === cur);
        nextFieldVal = f.enums[(idx + 1) % f.enums.length].value;
      } else {
        nextFieldVal = cur >= maxVal ? 0 : cur + 1;
      }
      applyRegisterValue(insertFieldValue(svdState.currentValue, f.bit_offset, f.bit_width, nextFieldVal));
    });
  });

  // Drag-to-Paint across the 32-Channel Digital Logic Analyzer Waveform!
  const waveGroup = stage.querySelector('#logic-waveform');
  if (waveGroup && !regRO) {
    let painting = false;
    let paintTargetBitVal = 1;
    let draftValue = svdState.currentValue;
    let changedDuringPaint = false;

    const paintBitEl = (bitEl) => {
      if (!bitEl || bitEl.dataset.waveRo === '1') return;
      const bit = Number(bitEl.dataset.waveBit);
      if (!Number.isInteger(bit) || bit < 0 || bit > 31) return;
      const mask = (1 << bit) >>> 0;
      const next = paintTargetBitVal ? ((draftValue | mask) >>> 0) : ((draftValue & (~mask >>> 0)) >>> 0);
      if (next !== draftValue) {
        draftValue = next;
        changedDuringPaint = true;
        bitEl.setAttribute('fill', paintTargetBitVal ? 'rgba(45,212,191,0.22)' : 'rgba(244,63,94,0.18)');
      }
    };

    const onWaveMove = (e) => {
      if (!painting) return;
      const elUnder = document.elementFromPoint(e.clientX, e.clientY);
      const hit = elUnder?.closest?.('[data-wave-bit]');
      if (hit && waveGroup.contains(hit)) paintBitEl(hit);
    };

    const onWaveUp = () => {
      if (!painting) return;
      painting = false;
      window.removeEventListener('pointermove', onWaveMove);
      window.removeEventListener('pointerup', onWaveUp);
      if (changedDuringPaint) {
        applyRegisterValue(draftValue);
      }
    };

    waveGroup.addEventListener('pointerdown', (e) => {
      if (e.altKey) return;
      const hit = e.target.closest?.('[data-wave-bit]');
      if (!hit || hit.dataset.waveRo === '1') return;
      e.preventDefault();
      e.stopPropagation();
      const bit = Number(hit.dataset.waveBit);
      const curBit = (svdState.currentValue >>> bit) & 1;
      paintTargetBitVal = curBit ? 0 : 1;
      draftValue = svdState.currentValue;
      changedDuringPaint = false;
      painting = true;
      paintBitEl(hit);
      window.addEventListener('pointermove', onWaveMove);
      window.addEventListener('pointerup', onWaveUp);
    });
  }
}

function applyRegisterValue(nextU32) {
  svdState.currentValue = toU32(nextU32);
  updateValueReadouts();
  renderPcbLedSimulator();
  renderWaveformStage();
  renderBitGrid();
  renderFieldsTable();
  refreshCodegen();
}

function selectRegister(reg, highlightFieldName = null) {
  const periph = svdState.activePeripheral;
  if (!periph || !reg) return;

  svdState.activeRegister = reg;
  svdState.resetValue = toU32(Number.parseInt(reg.reset_value, 16) || 0);
  svdState.currentValue = svdState.resetValue;
  svdState.highlightedFieldName = highlightFieldName;
  setLiveWatchAddress(reg.absolute_address);

  renderRegisterList();

  document.getElementById('svd-reg-heading').textContent = `${periph.peripheral}->${reg.name}`;
  document.getElementById('svd-reg-access-badge').textContent = reg.access || 'read-write';
  document.getElementById('svd-reg-desc').textContent = reg.description || 'No register description provided.';
  document.getElementById('svd-reg-abs-addr').textContent = reg.absolute_address;
  document.getElementById('svd-reg-offset').textContent = reg.address_offset;
  document.getElementById('svd-reg-reset').textContent = reg.reset_value;
  document.getElementById('svd-reg-size').textContent = `${reg.size_bits}-bit`;

  const derivedBadge = document.getElementById('svd-reg-derived-badge');
  if (derivedBadge) {
    if (periph.derived_from) {
      derivedBadge.textContent = `derivedFrom ${periph.derived_from}`;
      derivedBadge.classList.remove('hidden');
    } else {
      derivedBadge.classList.add('hidden');
    }
  }

  applyRegisterValue(svdState.resetValue);

  if (highlightFieldName) {
    const row = document.querySelector(`#svd-fields-tbody tr[data-field-row="${CSS.escape(highlightFieldName)}"]`);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

/* ========================================================================== */
/* Global Cross-Chip Search                                                   */
/* ========================================================================== */
function hideSearchDropdown() {
  document.getElementById('svd-search-dropdown')?.classList.add('hidden');
}

async function runGlobalSearch(query) {
  const dropdown = document.getElementById('svd-search-dropdown');
  if (!dropdown || !svdState.svdId) return;

  const q = query.trim();
  if (!q) {
    hideSearchDropdown();
    return;
  }

  try {
    const res = await fetch(
      `/api/v1/svd/${encodeURIComponent(svdState.svdId)}/search?q=${encodeURIComponent(q)}`
    );
    if (!res.ok) return;
    const data = await res.json();
    const matches = data.matches || [];

    if (matches.length === 0) {
      dropdown.innerHTML = `
        <div class="p-3.5 text-xs text-slate-400 space-y-1">
          <p class="font-medium text-slate-300">No matches for "${escapeHtml(q)}"</p>
          <p class="text-[11px] text-slate-500">Try searching for a register name (e.g. <code class="font-mono text-slate-300">MODER</code>, <code class="font-mono text-slate-300">CR1</code>) or a bitfield name.</p>
        </div>
      `;
      dropdown.classList.remove('hidden');
      return;
    }

    dropdown.innerHTML = matches
      .slice(0, 25)
      .map((m) => {
        const badge = m.match_type === 'field'
          ? '<span class="px-1.5 py-0.5 rounded text-[10px] bg-sky-500/15 text-sky-300 border border-sky-500/30">FIELD</span>'
          : '<span class="px-1.5 py-0.5 rounded text-[10px] bg-teal-500/15 text-teal-300 border border-teal-500/30">REG</span>';
        const title = m.field
          ? `${escapeHtml(m.peripheral)}->${escapeHtml(m.register)}.<span class="text-sky-300">${escapeHtml(m.field)}</span> <span class="text-slate-500">${escapeHtml(m.bit_range || '')}</span>`
          : `${escapeHtml(m.peripheral)}->${escapeHtml(m.register)}`;

        return `
          <button
            type="button"
            role="option"
            data-search-periph="${escapeHtml(m.peripheral)}"
            data-search-reg="${escapeHtml(m.register)}"
            data-search-field="${escapeHtml(m.field || '')}"
            class="w-full text-left px-3 py-2 hover:bg-elevated transition-colors focus:outline-none focus-visible:bg-elevated"
          >
            <div class="flex items-center justify-between gap-2 font-mono text-xs">
              <span class="text-slate-100 truncate">${title}</span>
              <span class="flex items-center gap-1.5 shrink-0">
                <span class="text-[10px] text-slate-500">${escapeHtml(m.address)}</span>
                ${badge}
              </span>
            </div>
            <p class="text-[11px] text-slate-400 truncate mt-0.5">${escapeHtml(m.description || '—')}</p>
          </button>
        `;
      })
      .join('');

    dropdown.classList.remove('hidden');

    dropdown.querySelectorAll('[data-search-periph]').forEach((btn) => {
      btn.addEventListener('click', () => {
        hideSearchDropdown();
        selectPeripheral(
          btn.dataset.searchPeriph,
          btn.dataset.searchReg,
          btn.dataset.searchField || null
        );
      });
    });
  } catch (err) {
    console.error('SVD search failed:', err);
  }
}

/* ========================================================================== */
/* SVD File Upload                                                            */
/* ========================================================================== */
async function uploadSvdFile(file) {
  clearSvdError();
  if (!file) return;

  const dropzone = document.getElementById('svd-dropzone');
  const skeleton = document.getElementById('svd-loading-skeleton');
  const workspace = document.getElementById('svd-workspace');

  dropzone.classList.add('hidden');
  workspace.classList.add('hidden');
  skeleton.classList.remove('hidden');

  const formData = new FormData();
  formData.append('file', file);

  try {
    const res = await fetch('/api/v1/svd/upload', {
      method: 'POST',
      body: formData,
    });
    const payload = await res.json();
    if (!res.ok) {
      throw new Error(payload.detail || `Server returned HTTP ${res.status}`);
    }

    svdState.svdId = payload.svd_id;
    svdState.deviceName = payload.device_name;
    svdState.peripherals = payload.peripherals || [];
    svdState.peripheralCache.clear();
    svdState.activePeripheral = null;
    svdState.activeRegister = null;

    appState.currentSvdId = payload.svd_id;
    syncArtifactBadges();

    document.getElementById('svd-device-name').textContent = payload.device_name;
    document.getElementById('svd-device-stats').textContent = `${svdState.peripherals.length} peripherals · ${payload.interrupt_count} IRQs`;
    document.getElementById('svd-meta-id').textContent = payload.svd_id;

    skeleton.classList.add('hidden');
    workspace.classList.remove('hidden');

    renderPeripheralList();
    if (svdState.peripherals.length > 0) {
      await selectPeripheral(svdState.peripherals[0].name);
    }
  } catch (err) {
    skeleton.classList.add('hidden');
    if (svdState.svdId) {
      workspace.classList.remove('hidden');
    } else {
      dropzone.classList.remove('hidden');
    }
    showSvdError(err.message || 'Failed to parse CMSIS-SVD file.');
  }
}

function _dlText(filename, content) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function renderSequencePanel() {
  const panel = document.getElementById('svd-sequence-panel');
  const chips = document.getElementById('seq-steps-chips');
  const cnt = document.getElementById('seq-count');
  const out = document.getElementById('seq-c-output');
  if (!panel) return;

  if (svdState.pinnedSteps.length === 0) {
    panel.classList.add('hidden');
    svdState.lastSequence = null;
    return;
  }

  panel.classList.remove('hidden');
  if (cnt) cnt.textContent = String(svdState.pinnedSteps.length);
  if (chips) {
    let dragFromIdx = null;
    const rccIdx = svdState.pinnedSteps.findIndex((s) => s.peripheral.toUpperCase().startsWith('RCC'));
    const periphBeforeRcc = rccIdx > 0;
    chips.innerHTML =
      svdState.pinnedSteps
        .map(
          (s, i) => `
            <span draggable="true" data-seq-idx="${i}"
                  title="Kéo thả để sắp xếp lại thứ tự khởi tạo thanh ghi"
                  class="seq-chip-draggable inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-surface border border-hairline text-[11px] font-mono text-slate-200">
              <span class="text-slate-500">⋮⋮</span>
              ${i + 1}. ${escapeHtml(s.peripheral)}-&gt;${escapeHtml(s.register)} (${escapeHtml(s.value_hex)})
              <button type="button" data-rm-seq="${i}" aria-label="Remove step" class="text-rose-400 hover:text-rose-300">×</button>
            </span>
          `
        )
        .join('') +
      (periphBeforeRcc
        ? '<span class="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/45 text-[11px] font-mono text-amber-300">⚠ Kéo RCC lên bước #1 để bật Clock trước khi cấu hình ngoại vi!</span>'
        : '');

    chips.querySelectorAll('[data-rm-seq]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        svdState.pinnedSteps.splice(Number(btn.dataset.rmSeq), 1);
        renderSequencePanel();
      });
    });

    chips.querySelectorAll('[data-seq-idx]').forEach((chip) => {
      chip.addEventListener('dragstart', (e) => {
        dragFromIdx = Number(chip.dataset.seqIdx);
        e.dataTransfer.effectAllowed = 'move';
        chip.classList.add('opacity-50');
      });
      chip.addEventListener('dragend', () => {
        chip.classList.remove('opacity-50');
        chips.querySelectorAll('.drag-over-chip').forEach((c) => c.classList.remove('drag-over-chip'));
      });
      chip.addEventListener('dragover', (e) => {
        e.preventDefault();
        chip.classList.add('drag-over-chip');
      });
      chip.addEventListener('dragleave', () => {
        chip.classList.remove('drag-over-chip');
      });
      chip.addEventListener('drop', (e) => {
        e.preventDefault();
        chip.classList.remove('drag-over-chip');
        const toIdx = Number(chip.dataset.seqIdx);
        if (dragFromIdx === null || dragFromIdx === toIdx) return;
        const [moved] = svdState.pinnedSteps.splice(dragFromIdx, 1);
        svdState.pinnedSteps.splice(toIdx, 0, moved);
        dragFromIdx = null;
        renderSequencePanel();
      });
    });
  }

  const fnName = (document.getElementById('seq-fn-name')?.value || 'Board_Peripheral_Init').trim();
  try {
    const res = await fetch('/api/v1/svd/codegen/sequence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ function_name: fnName, steps: svdState.pinnedSteps }),
    });
    if (!res.ok) return;
    const data = await res.json();
    svdState.lastSequence = data;
    if (out) out.textContent = data.c_file_content;
  } catch (err) {
    console.error('Sequence codegen failed:', err);
  }
}

export async function hydrateSvdFromDemo(payload) {
  svdState.svdId = payload.svd_id;
  svdState.deviceName = payload.device_name;
  svdState.peripherals = payload.peripherals || [];
  svdState.peripheralCache.clear();
  svdState.activePeripheral = null;
  svdState.activeRegister = null;

  appState.currentSvdId = payload.svd_id;
  syncArtifactBadges();

  document.getElementById('svd-device-name').textContent = payload.device_name;
  document.getElementById('svd-device-stats').textContent = `${svdState.peripherals.length} peripherals · ${payload.interrupt_count} IRQs`;
  document.getElementById('svd-meta-id').textContent = payload.svd_id;

  document.getElementById('svd-dropzone')?.classList.add('hidden');
  document.getElementById('svd-loading-skeleton')?.classList.add('hidden');
  document.getElementById('svd-workspace')?.classList.remove('hidden');

  renderPeripheralList();
  const preferred = svdState.peripherals.find((p) => p.name === 'GPIOB') || svdState.peripherals[0];
  if (preferred) {
    await selectPeripheral(preferred.name);
  }
}

/* ========================================================================== */
/* Initialization                                                             */
/* ========================================================================== */
export function initSvdTab() {
  window.addEventListener('workbench:jump-svd', (e) => {
    const m = e.detail;
    if (m?.peripheral) selectPeripheral(m.peripheral, m.register, m.field || null);
  });

  document.getElementById('btn-pin-sequence')?.addEventListener('click', () => {
    const periph = svdState.activePeripheral;
    const reg = svdState.activeRegister;
    if (!periph || !reg) return;
    const step = {
      peripheral: periph.peripheral,
      register: reg.name,
      value_hex: formatU32Hex(svdState.currentValue),
      reset_value_hex: reg.reset_value,
      modified_fields: computeModifiedFields(),
    };
    const existingIdx = svdState.pinnedSteps.findIndex((s) => s.peripheral === step.peripheral && s.register === step.register);
    if (existingIdx >= 0) svdState.pinnedSteps[existingIdx] = step;
    else svdState.pinnedSteps.push(step);
    renderSequencePanel();
  });

  document.getElementById('seq-fn-name')?.addEventListener('change', renderSequencePanel);
  document.getElementById('btn-seq-clear')?.addEventListener('click', () => {
    svdState.pinnedSteps = [];
    renderSequencePanel();
  });
  document.getElementById('btn-seq-copy')?.addEventListener('click', async () => {
    if (svdState.lastSequence) await navigator.clipboard.writeText(svdState.lastSequence.c_file_content);
  });
  document.getElementById('btn-seq-dl-c')?.addEventListener('click', () => {
    if (svdState.lastSequence) _dlText(`${svdState.lastSequence.function_name.toLowerCase()}.c`, svdState.lastSequence.c_file_content);
  });
  document.getElementById('btn-seq-dl-h')?.addEventListener('click', () => {
    if (svdState.lastSequence) _dlText(`${svdState.lastSequence.function_name.toLowerCase()}.h`, svdState.lastSequence.h_file_content);
  });
  document.getElementById('btn-dismiss-svd-error')?.addEventListener('click', clearSvdError);

  const fileInput = document.getElementById('svd-file-input');
  const dropzone = document.getElementById('svd-dropzone');

  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    ['dragenter', 'dragover'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('drag-over');
      });
    });
    dropzone.addEventListener('drop', (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) uploadSvdFile(file);
    });
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) uploadSvdFile(file);
      fileInput.value = '';
    });
  }

  document.getElementById('btn-replace-svd')?.addEventListener('click', () => fileInput?.click());
  document.getElementById('svd-periph-filter')?.addEventListener('input', renderPeripheralList);

  // Global cross-chip search (debounced)
  const searchInput = document.getElementById('svd-global-search');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => runGlobalSearch(searchInput.value), 180);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideSearchDropdown();
        searchInput.blur();
      }
    });
  }

  document.addEventListener('click', (e) => {
    const dropdown = document.getElementById('svd-search-dropdown');
    if (dropdown && !dropdown.contains(e.target) && e.target !== searchInput) {
      hideSearchDropdown();
    }
  });

  // Editable Hex input decoder
  const hexInput = document.getElementById('svd-hex-input');
  const hexErr = document.getElementById('svd-hex-error');
  function commitHexInput() {
    if (!hexInput || !svdState.activeRegister) return;
    const raw = hexInput.value.trim().replace(/^0x/i, '').replace(/_/g, '');
    if (!/^[0-9a-fA-F]{1,8}$/.test(raw)) {
      if (hexErr) {
        hexErr.textContent = 'Enter a valid 32-bit hex value (e.g. 0xA8000400).';
        hexErr.classList.remove('hidden');
      }
      return;
    }
    if (hexErr) hexErr.classList.add('hidden');
    applyRegisterValue(Number.parseInt(raw, 16) >>> 0);
  }
  hexInput?.addEventListener('change', commitHexInput);
  hexInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitHexInput();
    }
  });

  // Reset & Clear buttons (preserve read-only bits from resetValue)
  document.getElementById('btn-svd-reset')?.addEventListener('click', () => {
    applyRegisterValue(svdState.resetValue);
  });

  document.getElementById('btn-svd-clear')?.addEventListener('click', () => {
    const reg = svdState.activeRegister;
    if (!reg) return;
    let nextVal = 0;
    for (const f of reg.fields) {
      if (isReadOnlyAccess(f.access)) {
        const roVal = extractFieldValue(svdState.resetValue, f.bit_offset, f.bit_width);
        nextVal = insertFieldValue(nextVal, f.bit_offset, f.bit_width, roVal);
      }
    }
    applyRegisterValue(nextVal);
  });

  // C codegen mode switcher (Bitmask RMW / Annotated Learning / Direct Write)
  const rmwBtn = document.getElementById('btn-c-mode-rmw');
  const annBtn = document.getElementById('btn-c-mode-annotated');
  const directBtn = document.getElementById('btn-c-mode-direct');
  function setCMode(mode) {
    svdState.cMode = mode;
    rmwBtn?.classList.toggle('active', mode === 'rmw');
    annBtn?.classList.toggle('active', mode === 'annotated');
    directBtn?.classList.toggle('active', mode === 'direct');
    renderCodegenOutput();
  }
  rmwBtn?.addEventListener('click', () => setCMode('rmw'));
  annBtn?.addEventListener('click', () => setCMode('annotated'));
  directBtn?.addEventListener('click', () => setCMode('direct'));

  // Self-Check Bitwise Mask Quiz (Learning Mode)
  const quizBtn = document.getElementById('btn-toggle-mask-quiz');
  const quizBox = document.getElementById('svd-mask-quiz-box');
  const codePre = document.getElementById('svd-c-code-pre');
  const quizFb = document.getElementById('quiz-feedback');

  quizBtn?.addEventListener('click', () => {
    const opening = quizBox?.classList.contains('hidden');
    quizBox?.classList.toggle('hidden', !opening);
    codePre?.classList.toggle('hidden', Boolean(opening));
    if (quizFb) quizFb.classList.add('hidden');
  });

  document.getElementById('btn-reveal-mask-quiz')?.addEventListener('click', () => {
    codePre?.classList.remove('hidden');
    if (quizFb && svdState.lastCodegen) {
      quizFb.className = 'font-sans text-xs text-sky-300';
      quizFb.textContent = `Đáp án chuẩn: CLEAR_MASK = ${svdState.lastCodegen.clear_mask_hex}, SET_VALUE = ${svdState.lastCodegen.set_value_hex}.`;
      quizFb.classList.remove('hidden');
    }
  });

  document.getElementById('btn-check-mask-quiz')?.addEventListener('click', () => {
    const cg = svdState.lastCodegen;
    if (!cg || !quizFb) return;
    const parseHex = (s) => {
      const clean = (s || '').trim().replace(/^0x/i, '').replace(/ul$/i, '').replace(/_/g, '');
      return /^[0-9a-fA-F]{1,8}$/.test(clean) ? (Number.parseInt(clean, 16) >>> 0) : null;
    };
    const uMask = parseHex(document.getElementById('quiz-input-mask')?.value);
    const uVal = parseHex(document.getElementById('quiz-input-val')?.value);
    const expMask = Number.parseInt(cg.clear_mask_hex, 16) >>> 0;
    const expVal = Number.parseInt(cg.set_value_hex, 16) >>> 0;

    if (uMask === null || uVal === null) {
      quizFb.className = 'font-sans text-xs text-rose-300';
      quizFb.textContent = 'Vui lòng nhập đúng định dạng hex 32-bit (ví dụ: 0x00000C00).';
    } else if (uMask === expMask && uVal === expVal) {
      quizFb.className = 'font-sans text-xs text-emerald-300 font-semibold';
      quizFb.textContent = `Chuẩn xác 100%! CLEAR_MASK = ${cg.clear_mask_hex}, SET_VALUE = ${cg.set_value_hex}. Bạn đã nắm chắc phép toán bit!`;
      codePre?.classList.remove('hidden');
    } else {
      quizFb.className = 'font-sans text-xs text-amber-300';
      quizFb.textContent = `Chưa khớp (Mask ${uMask === expMask ? 'ĐÚNG' : 'SAI'}, Value ${uVal === expVal ? 'ĐÚNG' : 'SAI'}). Gợi ý: với field rộng W bit ở vị trí offset O, Mask = ((1<<W)-1) << O, Value = val << O.`;
    }
    quizFb.classList.remove('hidden');
  });

  // Live Hardware Bridge Read / Write on active SVD register (Phase 3D)
  const hwFeedback = document.getElementById('svd-hw-feedback');
  function showSvdHwFeedback(msg, isError = false) {
    if (!hwFeedback) return;
    hwFeedback.className = isError
      ? 'rounded-md bg-rose-950/45 border border-rose-500/45 px-3 py-1.5 text-xs font-mono text-rose-200'
      : 'rounded-md bg-teal-950/35 border border-teal-500/40 px-3 py-1.5 text-xs font-mono text-teal-200';
    hwFeedback.textContent = msg;
    hwFeedback.classList.remove('hidden');
  }

  document.getElementById('btn-svd-hw-read')?.addEventListener('click', async () => {
    const reg = svdState.activeRegister;
    const periph = svdState.activePeripheral;
    if (!reg || !periph) return;
    try {
      const data = await hwReadRegister32(reg.absolute_address);
      if (data.word32_int != null) {
        applyRegisterValue(data.word32_int >>> 0);
      }
      showSvdHwFeedback(`⬇ Read ${periph.peripheral}->${reg.name} (${data.address}) = ${data.word32}${data.simulated ? ' [MOCK]' : ' [LIVE MCU]'}`);
    } catch (err) {
      showSvdHwFeedback(err.message || 'Hardware read failed.', true);
    }
  });

  document.getElementById('btn-svd-hw-write')?.addEventListener('click', async () => {
    const reg = svdState.activeRegister;
    const periph = svdState.activePeripheral;
    if (!reg || !periph) return;
    const valHex = formatU32Hex(svdState.currentValue);
    try {
      const data = await hwWriteRegister32(reg.absolute_address, valHex);
      showSvdHwFeedback(
        `⬆ Wrote ${periph.peripheral}->${reg.name} (${data.address}) <= ${data.written_value} | Readback: ${data.readback_value} (${data.verified ? 'VERIFIED' : 'MISMATCH'})${data.simulated ? ' [MOCK]' : ' [LIVE MCU]'}`
      );
    } catch (err) {
      showSvdHwFeedback(err.message || 'Hardware write failed.', true);
    }
  });

  // Live Realtime WebSocket Register Sync (Tab 2 LEDs & 32-bit Waveform track real STM32F411RE 1:1!)
  window.addEventListener('workbench:hw-live-tick', (e) => {
    const pkt = e.detail;
    const reg = svdState.activeRegister;
    if (!pkt || !reg || pkt.watch_value_int == null) return;
    if (String(pkt.watch_addr || '').toUpperCase() !== String(reg.absolute_address || '').toUpperCase()) return;
    if (document.activeElement?.id === 'svd-hex-input') return;
    const nextU32 = pkt.watch_value_int >>> 0;
    if (nextU32 !== svdState.currentValue) {
      applyRegisterValue(nextU32);
    }
  });

  // Copy C Code button with accessible feedback
  const copyBtn = document.getElementById('btn-copy-c-code');
  const copyLabel = document.getElementById('copy-c-label');
  copyBtn?.addEventListener('click', async () => {
    const text = document.getElementById('svd-c-code-output')?.textContent || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (copyLabel) {
        copyLabel.textContent = 'Copied!';
        setTimeout(() => {
          copyLabel.textContent = 'Copy C Code';
        }, 1600);
      }
    } catch {
      showSvdError('Clipboard access was blocked by the browser. Select and copy the C snippet manually.');
    }
  });
}
