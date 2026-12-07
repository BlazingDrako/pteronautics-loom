// Trade studies: options down the columns, weighted criteria down the rows, a 0–10 score in
// each cell. The bottom row is each option's weighted result; the best is marked. The last
// column says how far each weight can move before the winner changes. The decision and its
// rationale are kept with the study (INCOSE decision management).
import { h, icon, toast } from '../ui/dom.js';
import { modal, confirm, prompt } from '../ui/dialog.js';
import { tradesOf, saveTrades, scoreKey, results, winnerOf, sensitivity } from '../model/trade.js';
import { formatNumber } from '../analysis/units.js';
import { download } from '../ui/home.js';
import { toCsv } from '../interop/sheet.js';

/** @typedef {import('../model/model.js').Model} Model */
/** @typedef {import('../model/trade.js').Trade} Trade */

const memory = new WeakMap();
const newId = () => Math.random().toString(36).slice(2, 10);

/** @param {{ model: Model, notation: () => any, selected: () => string | null, select: (id: string | null) => void }} ctx */
export function createTradeView(ctx) {
  const { model } = ctx;
  const st = memory.get(model) || { id: '' };
  memory.set(model, st);
  let dirty = true, raf = 0, stamp = -1;
  const toolbar = h('div', { class: 'dtool', role: 'toolbar', 'aria-label': 'Trade study tools' });
  const body = h('div', { class: 'trd-scroll', tabindex: '0' });
  const el = h('div', { class: 'dview trd-view' }, toolbar, body);

  const list = () => tradesOf(model);
  const current = () => { const l = list(); return l.find((t) => t.id === st.id) || l[0] || null; };
  /** Change the current study in one undoable step. @param {string} label @param {(t: Trade) => void} fn */
  function change(label, fn) {
    const l = list(), t = l.find((x) => x.id === current()?.id);
    if (!t) return;
    fn(t);
    saveTrades(model, label, l);
  }

  async function add() {
    const name = await prompt({ title: 'New trade study', label: 'What is being decided?', value: 'Battery chemistry', ok: 'Create', hint: 'Name the choice. You add the options and criteria next.' });
    if (!name) return;
    // options from the selected block's alternatives: blocks that specialize it
    const sel = ctx.selected() ? model.get(/** @type {string} */ (ctx.selected())) : undefined;
    const alts = sel?.kind === 'partDef' ? model.relsTo(sel.id).filter((r) => r.kind === 'generalize').map((r) => model.get(String(r.source))).filter(Boolean) : [];
    /** @type {Trade} */
    const t = {
      id: newId(), name, decision: '',
      criteria: [{ name: 'Performance', weight: 5 }, { name: 'Mass', weight: 4 }, { name: 'Cost', weight: 3 }, { name: 'Risk', weight: 3 }],
      options: alts.length >= 2 ? alts.map((a) => ({ name: /** @type {any} */ (a).name, el: /** @type {any} */ (a).id })) : [{ name: 'Option A', el: '' }, { name: 'Option B', el: '' }],
      scores: {},
    };
    saveTrades(model, `New trade study: ${name}`, [...list(), t]);
    st.id = t.id; dirty = true; invalidate();
  }
  async function removeCurrent() {
    const t = current(); if (!t) return;
    if (await confirm({ title: `Delete ${t.name}?`, body: 'Its options, scores and decision go with it. Undo brings it back.', ok: 'Delete', danger: true })) {
      saveTrades(model, `Delete ${t.name}`, list().filter((x) => x.id !== t.id)); st.id = '';
    }
  }
  async function linkOption(/** @type {number} */ o) {
    const t = current(); if (!t) return;
    const blocks = model.byKind('partDef');
    const v = await modal({
      title: `${t.options[o].name}: element in the model`, ok: 'Link',
      build: () => {
        const sel = h('select', { class: 'field' }, h('option', { value: '' }, '— not in the model'), blocks.map((b) => h('option', { value: b.id, selected: b.id === t.options[o].el ? true : undefined }, b.name)));
        return { body: h('label', { class: 'field-label' }, 'The block this option stands for', sel, h('small', { class: 'muted' }, 'Clicking the option then selects it, and its name follows the block.')), focus: sel, value: () => sel.value };
      },
    });
    if (v === null) return;
    change('Link an option to the model', (x) => { x.options[o].el = v; if (v) x.options[o].name = model.get(v)?.name || x.options[o].name; });
  }
  function sheet() {
    const t = current(); if (!t) return [];
    const r = results(t);
    return [['Criterion', 'Weight', ...t.options.map((o) => o.name)], ...t.criteria.map((c, ci) => [c.name, String(c.weight), ...t.options.map((_, oi) => String(t.scores[scoreKey(oi, ci)] ?? ''))]), ['Weighted result (0–100)', '', ...r.map((x) => formatNumber(x, 3))], [], ['Decision', t.decision]];
  }

  function paintToolbar() {
    const l = list(), t = current();
    const pick = h('select', { class: 'field sm', 'aria-label': 'Trade study' }, l.length ? l.map((x) => h('option', { value: x.id, selected: x.id === t?.id ? true : undefined }, x.name)) : [h('option', { value: '' }, 'No trade studies yet')]);
    pick.addEventListener('change', () => { st.id = pick.value; dirty = true; invalidate(); });
    toolbar.replaceChildren(
      h('span', { class: 'mlabel' }, 'Trade study'), pick,
      h('button', { class: 'btn sm', type: 'button', onclick: () => add() }, icon('plus'), 'New study'),
      h('button', { class: 'btn sm', type: 'button', disabled: t ? undefined : true, onclick: async () => { const n = t && await prompt({ title: 'Rename trade study', label: 'Name', value: t.name, ok: 'Rename' }); if (n) change('Rename trade study', (x) => { x.name = n; }); } }, 'Rename'),
      h('button', { class: 'btn sm danger-outline', type: 'button', disabled: t ? undefined : true, onclick: () => removeCurrent() }, 'Delete'),
      h('span', { style: { flex: '1' } }),
      h('button', { class: 'btn sm', type: 'button', disabled: t ? undefined : true, title: 'Download as a CSV file', onclick: () => { const name = `${(t?.name || 'trade').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-')}.csv`; download(name, toCsv(sheet()), 'text/csv'); toast(`Exported ${name}`); } }, icon('download'), 'CSV'));
  }

  function paintBody() {
    const t = current();
    if (!t) {
      body.replaceChildren(h('div', { class: 'dempty' }, h('b', {}, 'No trade studies yet'),
        h('p', {}, 'A trade study compares options against weighted criteria and records the decision. Select a block first and its specializations become the options.'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => add() }, icon('compare'), 'New trade study')));
      return;
    }
    const r = results(t), win = winnerOf(r), sens = win >= 0 ? sensitivity(t) : [];
    const sorted = [...r].sort((a, b) => b - a);
    const close = win >= 0 && sorted.length > 1 && sorted[0] - sorted[1] < 5;
    const num = (/** @type {number} */ v, /** @type {string} */ label, /** @type {(n: number) => void} */ set, max = 10) => {
      const inp = h('input', { class: 'field sm trd-num', type: 'number', min: '0', max: String(max), step: max === 10 ? '1' : '0.5', value: Number.isFinite(v) ? String(v) : '', 'aria-label': label, placeholder: '–' });
      inp.addEventListener('change', () => { const n = parseFloat(inp.value); if (Number.isFinite(n)) set(Math.max(0, Math.min(max, n))); });
      return inp;
    };
    const text = (/** @type {string} */ v, /** @type {string} */ label, /** @type {(s: string) => void} */ set, cls = '') => {
      const inp = h('input', { class: `field sm ${cls}`, value: v, 'aria-label': label, maxlength: 60 });
      inp.addEventListener('change', () => { if (inp.value.trim()) set(inp.value.trim()); });
      return inp;
    };
    const wsum = t.criteria.reduce((s, c) => s + c.weight, 0) || 1;
    const table = h('table', { class: 'trd' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col', class: 'trd-crit' }, 'Criterion'),
        h('th', { scope: 'col', class: 'num' }, 'Weight'),
        ...t.options.map((o, oi) => h('th', { scope: 'col', class: 'trd-opt' + (oi === win ? ' win' : '') },
          h('div', { class: 'trd-opt-h' }, text(o.name, `Option ${oi + 1} name`, (s) => change('Rename option', (x) => { x.options[oi].name = s; }), 'trd-optname'),
            h('button', { class: 'icon-btn xs', type: 'button', 'aria-label': `Link ${o.name} to a block`, title: o.el ? `Stands for ${model.get(o.el)?.name || 'a block'}; click to change` : 'Link to a block in the model', onclick: () => linkOption(oi) }, icon(o.el ? 'related' : 'plus')),
            t.options.length > 2 ? h('button', { class: 'icon-btn xs', type: 'button', 'aria-label': `Remove ${o.name}`, title: 'Remove this option', onclick: () => change('Remove option', (x) => { x.options.splice(oi, 1); x.scores = reindex(x.scores, (k) => { const [a, c] = k.split(':').map(Number); return a === oi ? null : `${a > oi ? a - 1 : a}:${c}`; }); }) }, icon('x')) : null),
          o.el && model.get(o.el) ? h('button', { class: 'linkish small', type: 'button', onclick: () => ctx.select(o.el) }, `${model.get(o.el)?.name}`) : null)),
        h('th', { scope: 'col', class: 'trd-sens', title: 'The range this weight can take, the others held, before a different option wins' }, 'Winner holds for weight'))),
      h('tbody', {}, t.criteria.map((c, ci) => h('tr', {},
        h('th', { scope: 'row', class: 'trd-crit' }, h('div', { class: 'trd-crit-h' }, text(c.name, `Criterion ${ci + 1} name`, (s) => change('Rename criterion', (x) => { x.criteria[ci].name = s; })),
          t.criteria.length > 1 ? h('button', { class: 'icon-btn xs', type: 'button', 'aria-label': `Remove ${c.name}`, title: 'Remove this criterion', onclick: () => change('Remove criterion', (x) => { x.criteria.splice(ci, 1); x.scores = reindex(x.scores, (k) => { const [a, cc] = k.split(':').map(Number); return cc === ci ? null : `${a}:${cc > ci ? cc - 1 : cc}`; }); }) }, icon('x')) : null)),
        h('td', { class: 'num' }, num(c.weight, `${c.name} weight`, (n) => change('Change a weight', (x) => { x.criteria[ci].weight = n; }), 100), h('span', { class: 'trd-wpct muted small' }, `${Math.round((c.weight / wsum) * 100)} %`)),
        ...t.options.map((o, oi) => { const v = t.scores[scoreKey(oi, ci)]; return h('td', { class: 'num trd-cell' + (oi === win ? ' win' : ''), style: { '--s': String((v ?? 0) / 10) } }, num(v ?? NaN, `${o.name} on ${c.name}`, (n) => change('Score an option', (x) => { x.scores[scoreKey(oi, ci)] = n; }))); }),
        h('td', { class: 'trd-sens' }, sens[ci] ? h('span', { class: near(c.weight, sens[ci]) ? 'trd-flip' : 'muted', title: near(c.weight, sens[ci]) ? 'Close to where a different option would win' : undefined }, sens[ci].flips ? `${formatNumber(sens[ci].lo, 3)} – ${formatNumber(sens[ci].hi, 3)}` : 'any weight') : h('span', { class: 'muted' }, '—'))))),
      h('tfoot', {}, h('tr', {},
        h('th', { scope: 'row', colspan: '2' }, 'Weighted result'),
        ...r.map((x, oi) => h('td', { class: 'num trd-res' + (oi === win ? ' win' : '') }, h('span', { class: 'trd-bar', style: { '--w': `${x}%` } }, h('i', {})), h('b', {}, formatNumber(x, 3)), oi === win ? h('span', { class: 'trd-badge' }, close ? 'Leads' : 'Best') : null)),
        h('td', {}))));
    const decision = h('textarea', { class: 'field trd-decision', rows: '3', placeholder: 'What was decided, and why. Name the risks the choice accepts.', 'aria-label': 'Decision and rationale' }, t.decision);
    decision.addEventListener('change', () => change('Record the decision', (x) => { x.decision = decision.value; }));
    body.replaceChildren(
      h('div', { class: 'trd-actions' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => change('Add criterion', (x) => { x.criteria.push({ name: `Criterion ${x.criteria.length + 1}`, weight: 3 }); }) }, icon('plus'), 'Criterion'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => change('Add option', (x) => { x.options.push({ name: `Option ${String.fromCharCode(65 + x.options.length)}`, el: '' }); }) }, icon('plus'), 'Option'),
        h('span', { class: 'muted small' }, 'Score each option 0–10 on each criterion; 10 is best. Weights are relative.')),
      h('div', { class: 'trd-wrap' }, table),
      ...(close ? [h('p', { class: 'bud-warn' }, icon('alert'), `A close call: ${t.options[win].name} leads by under 5 points. Check the scores the result hangs on before deciding.`)] : []),
      h('label', { class: 'field-label trd-dec' }, 'Decision and rationale', decision));
  }
  /** Is a weight within 30 % (at least 1) of where the winner changes? @param {number} w @param {{ lo: number, hi: number, flips: boolean }} r */
  function near(w, r) { const d = Math.max(1, w * 0.3); return r.flips && ((r.lo > 0 && w - r.lo < d) || (r.hi - w < d)); }
  /** Re-key scores after removing a row or column. @param {Record<string, number>} s @param {(k: string) => string | null} fn */
  function reindex(s, fn) { /** @type {Record<string, number>} */ const out = {}; for (const [k, v] of Object.entries(s)) { const nk = fn(k); if (nk) out[nk] = v; } return out; }

  function render() {
    if (dirty || stamp !== model.version()) {
      // keep focus in a cell across the repaint that saving causes
      const a = /** @type {HTMLElement | null} */ (document.activeElement), label = el.contains(a) ? a?.getAttribute('aria-label') : null;
      stamp = model.version(); dirty = false; paintToolbar(); paintBody();
      if (label) /** @type {HTMLElement | null} */ (el.querySelector(`[aria-label="${CSS.escape(label)}"]`))?.focus();
    }
  }
  function invalidate() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }
  const unsub = model.subscribe(() => { dirty = true; invalidate(); });
  return {
    el, render, invalidate,
    syncSelection: () => {},
    focus: () => body.focus({ preventScroll: true }),
    dispose() { cancelAnimationFrame(raf); unsub(); },
  };
}
