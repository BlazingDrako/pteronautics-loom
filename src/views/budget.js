// Budgets and margins: a value (mass, power, cost…) rolled up through a block's parts, with
// contingency, against a limit from a requirement. The readouts at the top say where the
// budget stands; the tree below says where it goes. Click a row to select the block.
import { h, icon, toast } from '../ui/dom.js';
import { download } from '../ui/home.js';
import { modal, confirm } from '../ui/dialog.js';
import { budgetsOf, saveBudgets, budgetableValues, topBlock, evaluate, flatten, limitOf } from '../model/budget.js';
import { formatNumber, isUnit } from '../analysis/units.js';
import { writeXlsx, toCsv } from '../interop/sheet.js';
import { kindName } from '../model/metamodel.js';

/** @typedef {import('../model/model.js').Model} Model */
/** @typedef {import('../model/budget.js').Budget} Budget */

const memory = new WeakMap();
const PRESETS = /** @type {Record<string, { name: string, unit: string }>} */ ({ mass: { name: 'Mass budget', unit: 'kg' }, power: { name: 'Power budget', unit: 'W' }, cost: { name: 'Cost budget', unit: '' } });
const fmt = (/** @type {number | null} */ v, /** @type {string} */ unit) => (v === null ? '—' : `${formatNumber(v, 4)}${unit ? ` ${unit}` : ''}`);
const newId = () => Math.random().toString(36).slice(2, 10);

/** @param {{ model: Model, notation: () => any, selected: () => string | null, select: (id: string | null) => void }} ctx */
export function createBudgetView(ctx) {
  const { model } = ctx;
  const st = memory.get(model) || { id: '', open: new Set() };
  memory.set(model, st);
  let dirty = true, raf = 0, stamp = -1;
  const toolbar = h('div', { class: 'dtool', role: 'toolbar', 'aria-label': 'Budget tools' });
  const body = h('div', { class: 'bud-scroll', tabindex: '0' });
  const el = h('div', { class: 'dview bud-view' }, toolbar, body);

  const list = () => budgetsOf(model);
  const current = () => { const l = list(); return l.find((b) => b.id === st.id) || l[0] || null; };

  /** Ask for a budget's settings. @param {Partial<Budget>} b @param {string} title @returns {Promise<Budget | null>} */
  function settingsDialog(b, title) {
    const vals = budgetableValues(model);
    const blocks = model.byKind('partDef');
    const reqs = model.byKind('requirement');
    return modal({
      title, ok: 'Save',
      build: () => {
        const name = h('input', { class: 'field', value: b.name || '', maxlength: 80 });
        const attr = h('input', { class: 'field', value: b.attr || '', list: 'bud-attrs', placeholder: 'mass' });
        const dl = h('datalist', { id: 'bud-attrs' }, vals.map((v) => h('option', { value: v.name }, `${v.n} values${v.unit ? ` in ${v.unit}` : ''}`)));
        const unit = h('input', { class: 'field', value: b.unit || '', placeholder: 'kg' });
        const root = h('select', { class: 'field' }, blocks.map((x) => h('option', { value: x.id, selected: x.id === b.root ? true : undefined }, x.name)));
        const cont = h('input', { class: 'field', type: 'number', min: '0', max: '100', step: '1', value: String(b.contingency ?? 10) });
        const req = h('select', { class: 'field' }, h('option', { value: '' }, '— none'), reqs.map((r) => h('option', { value: r.id, selected: r.id === b.req ? true : undefined }, `${r.props.reqId || ''} ${r.name}`.trim())));
        const limit = h('input', { class: 'field', value: b.limit || '', placeholder: 'From the requirement, or e.g. 25 kg' });
        const from = h('small', { class: 'muted' });
        const showFrom = () => { const t = limitOf(model.get(req.value)); from.textContent = req.value ? (t ? `The requirement sets ${t}. Leave the limit empty to use it.` : 'Loom could not read a limit from this requirement; give one here.') : ''; };
        req.addEventListener('change', showFrom); showFrom();
        attr.addEventListener('change', () => { const v = vals.find((x) => x.name === attr.value.trim()); if (v && !unit.value) unit.value = v.unit; });
        const err = h('div', { class: 'field-error', role: 'alert' });
        const row = (/** @type {string} */ label, /** @type {HTMLElement} */ f, /** @type {any} */ hint) => h('label', { class: 'field-label' }, label, f, hint || null);
        return {
          focus: name,
          body: h('div', { class: 'bud-form' }, dl,
            row('Name', name),
            h('div', { class: 'bud-pair' }, row('Value to roll up', attr, h('small', { class: 'muted' }, 'A value property name on your blocks')), row('Unit', unit)),
            row(`Top ${kindName('partDef', ctx.notation()).toLowerCase()}`, root, h('small', { class: 'muted' }, 'Its parts, and their parts, are added up, times each part\'s multiplicity')),
            row('Contingency (%)', cont, h('small', { class: 'muted' }, 'Added to the estimate for growth while designs mature (AIAA S-120 uses 5–35 %)')),
            row('Requirement', req, from),
            row('Limit', limit),
            err),
          value: () => {
            if (!attr.value.trim()) { err.textContent = 'Name the value to roll up (mass, power, cost…).'; attr.focus(); return null; }
            if (!root.value) { err.textContent = 'This model has no blocks to roll up yet.'; return null; }
            if (unit.value.trim() && !isUnit(unit.value.trim()) && !/^[$€£¥]|^[A-Z]{3}$|^k?\$$/.test(unit.value.trim())) { err.textContent = `Loom does not know the unit “${unit.value.trim()}”.`; unit.focus(); return null; }
            return { id: b.id || newId(), name: name.value.trim() || `${attr.value.trim()} budget`, attr: attr.value.trim(), unit: unit.value.trim(), root: root.value, contingency: Math.max(0, Math.min(100, +cont.value || 0)), req: req.value, limit: limit.value.trim() };
          },
        };
      },
    });
  }
  /** A budget for a value, guessing its block, unit and requirement. @param {string} [attr] */
  async function add(attr) {
    const vals = budgetableValues(model);
    const a = attr || vals[0]?.name || 'mass';
    const re = new RegExp(`^\\s*${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[^<]*(<=|<|≤)`, 'i');
    const req = model.byKind('requirement').find((r) => re.test(String(r.props.check || '')) || new RegExp(`\\b${a}\\b`, 'i').test(r.name) && !!limitOf(r));
    const b = await settingsDialog({ name: PRESETS[a]?.name || `${a[0].toUpperCase()}${a.slice(1)} budget`, attr: a, unit: vals.find((v) => v.name === a)?.unit ?? PRESETS[a]?.unit ?? '', root: topBlock(model), contingency: 10, req: req?.id || '' }, 'New budget');
    if (!b) return;
    saveBudgets(model, `New budget: ${b.name}`, [...list(), b]);
    st.id = b.id; dirty = true; invalidate();
  }
  async function editCurrent() {
    const b = current(); if (!b) return;
    const nb = await settingsDialog(b, `${b.name}: settings`);
    if (nb) saveBudgets(model, `Change ${nb.name}`, list().map((x) => (x.id === b.id ? nb : x)));
  }
  async function removeCurrent() {
    const b = current(); if (!b) return;
    if (await confirm({ title: `Delete ${b.name}?`, body: 'The model\'s values stay as they are; only this budget goes. Undo brings it back.', ok: 'Delete', danger: true })) {
      saveBudgets(model, `Delete ${b.name}`, list().filter((x) => x.id !== b.id)); st.id = '';
    }
  }
  /** The sheet for the current budget. */
  function sheet() {
    const b = current(); if (!b) return [];
    const r = evaluate(model, b);
    const rows = [['Element', 'Type', 'Qty', `Each (${b.unit})`, `Total (${b.unit})`, `Allocated (${b.unit})`]];
    for (const { line, depth } of r.tree ? flatten(r.tree) : []) rows.push(['  '.repeat(depth) + line.name, line.type, String(line.qty), line.missing ? '' : formatNumber(line.each, 6), line.missing ? '' : formatNumber(line.total, 6), line.own !== null && line.sum !== null ? formatNumber(line.own, 6) : '']);
    rows.push([], ['Estimate', '', '', '', formatNumber(r.estimate, 6)], [`Contingency (${b.contingency} %)`, '', '', '', formatNumber(r.contingency, 6)], ['Predicted', '', '', '', formatNumber(r.predicted, 6)], ['Limit', '', '', '', r.limit === null ? '' : formatNumber(r.limit, 6)], ['Margin', '', '', '', r.margin === null ? '' : formatNumber(r.margin, 6)]);
    return rows;
  }
  const fileBase = () => (current()?.name || 'budget').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-');

  function paintToolbar() {
    const l = list(), b = current();
    const pick = h('select', { class: 'field sm', 'aria-label': 'Budget' }, l.length ? l.map((x) => h('option', { value: x.id, selected: x.id === b?.id ? true : undefined }, x.name)) : [h('option', { value: '' }, 'No budgets yet')]);
    pick.addEventListener('change', () => { st.id = pick.value; dirty = true; invalidate(); });
    toolbar.replaceChildren(
      h('span', { class: 'mlabel' }, 'Budget'), pick,
      h('button', { class: 'btn sm', type: 'button', onclick: () => add() }, icon('plus'), 'New budget'),
      h('button', { class: 'btn sm', type: 'button', disabled: b ? undefined : true, onclick: () => editCurrent() }, icon('sliders'), 'Settings'),
      h('button', { class: 'btn sm danger-outline', type: 'button', disabled: b ? undefined : true, onclick: () => removeCurrent() }, 'Delete'),
      h('span', { style: { flex: '1' } }),
      h('button', { class: 'btn sm', type: 'button', title: 'Download as an Excel workbook', disabled: b ? undefined : true, onclick: async () => { const name = `${fileBase()}.xlsx`; download(name, /** @type {any} */ (await writeXlsx([{ name: 'Budget', rows: sheet(), widths: [36, 22, 8, 16, 16, 16] }])), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); toast(`Exported ${name}`); } }, icon('download'), 'Excel'),
      h('button', { class: 'btn sm', type: 'button', title: 'Download as a CSV file', disabled: b ? undefined : true, onclick: () => { const name = `${fileBase()}.csv`; download(name, toCsv(sheet()), 'text/csv'); toast(`Exported ${name}`); } }, icon('download'), 'CSV'));
  }

  function paintEmpty() {
    const vals = budgetableValues(model);
    // the usual budgets first, then values that several blocks have
    const picks = [...new Set([...Object.keys(PRESETS), ...vals.filter((v) => v.n > 1).map((v) => v.name)])].slice(0, 5);
    body.replaceChildren(h('div', { class: 'dempty bud-empty' },
      h('b', {}, 'No budgets yet'),
      h('p', {}, 'A budget adds up a value (mass, power, cost) through your system\'s parts, times each part\'s multiplicity, adds a contingency, and checks the margin against a requirement\'s limit.'),
      h('div', { class: 'bud-picks' }, picks.map((a) => h('button', { class: 'btn', type: 'button', onclick: () => add(a) }, icon('scale'), `${a[0].toUpperCase()}${a.slice(1)} budget`, vals.some((v) => v.name === a) ? h('span', { class: 'muted small' }, ` · ${vals.find((v) => v.name === a)?.n} values`) : null)))));
  }

  function paintBody() {
    const b = current();
    if (!b) { paintEmpty(); return; }
    const r = evaluate(model, b);
    const u = b.unit;
    const req = b.req ? model.get(b.req) : undefined;
    const statusWord = { ok: 'Within limit', tight: 'Under 5 % margin', over: 'Over the limit', none: 'No limit set' }[r.status];
    const ro = (/** @type {string} */ label, /** @type {string} */ value, /** @type {any} */ note, cls = '') => h('div', { class: `bud-ro ${cls}` }, h('span', { class: 'bud-ro-l' }, label), h('b', { class: 'bud-ro-v' }, value), note ? h('span', { class: 'bud-ro-n' }, note) : null);
    const max = Math.max(r.predicted, r.limit || 0) || 1;
    const bar = h('div', { class: `bud-bar s-${r.status}`, role: 'img', 'aria-label': `Estimate ${fmt(r.estimate, u)}, predicted ${fmt(r.predicted, u)}, limit ${fmt(r.limit, u)}` },
      h('span', { class: 'bud-bar-est', style: { width: `${(r.estimate / max) * 100}%` } }),
      h('span', { class: 'bud-bar-cont', style: { left: `${(r.estimate / max) * 100}%`, width: `${(r.contingency / max) * 100}%` } }),
      r.limit !== null ? h('span', { class: 'bud-bar-lim', style: { left: `${(r.limit / max) * 100}%` } }, h('i', {}, 'limit')) : null);
    const head = h('section', { class: 'bud-head' },
      h('div', { class: 'bud-ros' },
        ro('Estimate', fmt(r.estimate, u), r.missing ? `${r.missing} without a value` : 'all parts counted', r.missing ? 'warn' : ''),
        ro(`Contingency ${b.contingency} %`, fmt(r.contingency, u), 'for growth'),
        ro('Predicted', fmt(r.predicted, u), 'estimate + contingency'),
        ro('Limit', r.limit === null ? '—' : fmt(r.limit, u), req ? h('button', { class: 'linkish', type: 'button', onclick: () => ctx.select(req.id) }, `${req.props.reqId || req.name}`) : b.limit ? 'set by hand' : h('button', { class: 'linkish', type: 'button', onclick: () => editCurrent() }, 'Set a limit')),
        ro('Margin', r.margin === null ? '—' : `${r.margin >= 0 ? '' : '−'}${fmt(Math.abs(r.margin), u)}`, r.marginPct === null ? statusWord : `${formatNumber(r.marginPct, 3)} % · ${statusWord}`, `s-${r.status}`)),
      bar,
      r.limitBad ? h('p', { class: 'bud-warn' }, icon('alert'), `The limit's unit does not match: ${r.limitBad}.`) : null,
      r.badUnits.length ? h('p', { class: 'bud-warn' }, icon('alert'), `${r.badUnits.length} value${r.badUnits.length === 1 ? '' : 's'} could not be converted to ${u || 'the budget unit'}: ${r.badUnits.slice(0, 3).map((l) => `${l.type} (${l.badUnit})`).join(', ')}.`) : null);
    const sel = ctx.selected();
    const total = r.tree?.total || 1;
    const rows = r.tree ? flatten(r.tree) : [];
    const table = h('table', { class: 'bud-table' },
      h('thead', {}, h('tr', {}, ['Element', 'Qty', 'Each', 'Total', 'Share', 'Allocated'].map((t, i) => h('th', { scope: 'col', class: i ? 'num' : '' }, t)))),
      h('tbody', {}, rows.map(({ line, depth }) => {
        const alloc = line.own !== null && line.sum !== null;
        const over = alloc && line.sum !== null && line.own !== null && line.sum > line.own;
        const tr = h('tr', { class: (line.id === sel || line.part === sel ? 'on ' : '') + (line.missing ? 'missing' : ''), 'data-id': line.part || line.id, title: 'Click to select' },
          h('td', { class: 'bud-name' }, h('div', { class: 'bud-name-in', style: { paddingLeft: `${depth * 18}px` } },
            h('span', { class: 'bud-n' }, line.name), line.part ? h('span', { class: 'bud-t muted' }, ` : ${line.type}`) : null)),
          h('td', { class: 'num' }, line.part ? `×${formatNumber(line.qty, 3)}` : ''),
          h('td', { class: 'num mono' }, line.missing ? h('span', { class: 'bud-miss', title: `No ${b.attr} on ${line.type}` }, 'no value') : fmt(line.each, u)),
          h('td', { class: 'num mono' }, line.missing ? '' : fmt(line.total, u)),
          h('td', { class: 'num' }, line.missing ? '' : h('span', { class: 'bud-share', style: { '--w': `${Math.min(100, (line.total / total) * 100)}%` } }, h('i', {}), `${formatNumber((line.total / total) * 100, 3)} %`)),
          h('td', { class: 'num mono' + (over ? ' bud-over' : '') }, alloc ? h('span', { title: over ? `Parts add up to ${fmt(line.sum, u)}, more than the ${fmt(line.own, u)} allocated` : `Parts use ${fmt(line.sum, u)} of ${fmt(line.own, u)} allocated` }, fmt(line.own, u)) : ''));
        tr.addEventListener('click', () => ctx.select(line.part || line.id));
        return tr;
      })));
    body.replaceChildren(head, rows.length ? table : h('div', { class: 'dempty' }, h('b', {}, 'Nothing to roll up'), h('p', {}, `${model.get(b.root)?.name || 'The top block'} has no parts with a ${b.attr} value. Add a value property named “${b.attr}” to your blocks.`)));
  }

  function render() {
    if (dirty || stamp !== model.version()) { stamp = model.version(); dirty = false; paintToolbar(); paintBody(); }
  }
  function invalidate() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }
  const unsub = model.subscribe(() => { dirty = true; invalidate(); });
  return {
    el, render, invalidate,
    syncSelection: () => { dirty = true; invalidate(); },
    focus: () => body.focus({ preventScroll: true }),
    dispose() { cancelAnimationFrame(raf); unsub(); },
  };
}
