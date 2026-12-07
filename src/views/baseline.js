// Baselines and changes (INCOSE configuration management): save the model as it stands at a
// review gate (SRR, PDR, CDR…), then see what has been added, changed and removed since.
// "Mark on diagrams" outlines added boxes in green and changed ones in amber.
import { h, icon, toast } from '../ui/dom.js';
import { modal, confirm } from '../ui/dialog.js';
import { snapshot } from '../model/serialize.js';
import { diffSnapshots } from '../model/diff.js';
import { kindName, isRel } from '../model/metamodel.js';

/** @typedef {import('../model/model.js').Model} Model */
/** @typedef {import('../model/model.js').Element} Element */
/** @typedef {import('../storage/projects.js').Baseline} Baseline */

const memory = new WeakMap();
const GATES = ['SRR (system requirements review)', 'SDR (system design review)', 'PDR (preliminary design review)', 'CDR (critical design review)', 'TRR (test readiness review)', 'Release'];
const when = (/** @type {string} */ iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * @param {{ model: Model, notation: () => any, selected: () => string | null, select: (id: string | null) => void,
 *   projects: import('../storage/projects.js').ProjectStore, projectId: () => string, flush: () => Promise<void>,
 *   marks: (m: Map<string, 'added' | 'changed'> | null) => void }} ctx
 */
export function createBaselineView(ctx) {
  const { model } = ctx;
  const st = memory.get(model) || { id: '', mark: false, filter: 'all' };
  memory.set(model, st);
  /** @type {Baseline[]} */
  let list = [];
  /** @type {any} */
  let base = null, baseId = '';
  let dirty = true, raf = 0, stamp = -1, loading = false;
  const toolbar = h('div', { class: 'dtool', role: 'toolbar', 'aria-label': 'Baseline tools' });
  const body = h('div', { class: 'bl-scroll', tabindex: '0' });
  const el = h('div', { class: 'dview bl-view' }, toolbar, body);

  async function load() {
    loading = true;
    try {
      list = await ctx.projects.baselines(ctx.projectId());
      const cur = list.find((b) => b.id === st.id) || list[list.length - 1];
      st.id = cur?.id || '';
      if (st.id !== baseId) { base = st.id ? await ctx.projects.baseline(ctx.projectId(), st.id) : null; baseId = st.id; }
    } finally { loading = false; dirty = true; invalidate(); }
  }

  async function take() {
    const v = await modal({
      title: 'Take a baseline', ok: 'Save baseline',
      build: () => {
        const name = h('input', { class: 'field', list: 'bl-gates', value: list.length ? '' : 'SRR', maxlength: 80, placeholder: 'PDR' });
        const note = h('textarea', { class: 'field', rows: '2', placeholder: 'What this baseline is for (optional)' });
        const err = h('div', { class: 'field-error', role: 'alert' });
        return {
          focus: name,
          body: h('div', { class: 'bud-form' }, h('datalist', { id: 'bl-gates' }, GATES.map((g) => h('option', { value: g.split(' ')[0] }, g))),
            h('p', { class: 'dialog-text' }, 'A baseline freezes the model as it is now, so later changes can be compared against it. Take one at each review gate.'),
            h('label', { class: 'field-label' }, 'Name', name), h('label', { class: 'field-label' }, 'Note', note), err),
          value: () => { if (!name.value.trim()) { err.textContent = 'Name the baseline.'; name.focus(); return null; } return { name: name.value.trim(), note: note.value.trim() }; },
        };
      },
    });
    if (!v) return;
    await ctx.flush();
    const b = await ctx.projects.addBaseline(ctx.projectId(), v.name, v.note, model);
    st.id = b.id; toast(`Baseline “${b.name}” saved`);
    await load();
  }
  async function removeCurrent() {
    const b = list.find((x) => x.id === st.id); if (!b) return;
    if (!await confirm({ title: `Delete the baseline “${b.name}”?`, body: 'The model is not changed. This baseline cannot be brought back.', ok: 'Delete', danger: true })) return;
    await ctx.projects.removeBaseline(ctx.projectId(), b.id);
    st.id = ''; baseId = '__'; await load();
  }
  function setMark(on) {
    st.mark = on;
    paintToolbar();
    publishMarks();
  }
  /** @type {ReturnType<typeof diffSnapshots> | null} */
  let diff = null;
  function publishMarks() {
    if (!st.mark || !diff) { ctx.marks(null); return; }
    /** @type {Map<string, 'added' | 'changed'>} */
    const marks = new Map();
    for (const e of diff.added) if (!isRel(e.kind)) marks.set(e.id, 'added');
    for (const c of diff.changed) if (!isRel(c.el.kind)) marks.set(c.el.id, 'changed');
    ctx.marks(marks);
  }

  function paintToolbar() {
    const b = list.find((x) => x.id === st.id);
    const pick = h('select', { class: 'field sm', 'aria-label': 'Baseline' }, list.length ? [...list].reverse().map((x) => h('option', { value: x.id, selected: x.id === st.id ? true : undefined }, `${x.name} · ${new Date(x.created).toLocaleDateString()}`)) : [h('option', { value: '' }, 'No baselines yet')]);
    pick.addEventListener('change', () => { st.id = pick.value; load(); });
    toolbar.replaceChildren(
      h('span', { class: 'mlabel' }, 'Compare with'), pick,
      h('button', { class: 'btn sm', type: 'button', onclick: () => take() }, icon('flag'), 'Take a baseline'),
      h('button', { class: 'btn sm danger-outline', type: 'button', disabled: b ? undefined : true, onclick: () => removeCurrent() }, 'Delete'),
      h('span', { style: { flex: '1' } }),
      h('button', { class: 'btn sm', type: 'button', disabled: b ? undefined : true, 'aria-pressed': String(st.mark), title: 'Outline added boxes in green and changed ones in amber on every diagram', onclick: () => setMark(!st.mark) }, icon('eye'), 'Mark on diagrams'));
  }

  function paintBody() {
    const b = list.find((x) => x.id === st.id);
    if (!b || !base) {
      diff = null; publishMarks();
      body.replaceChildren(h('div', { class: 'dempty' }, h('b', {}, loading ? 'Loading…' : 'No baselines yet'),
        h('p', {}, 'Take a baseline at each review gate (SRR, PDR, CDR). Loom then shows what was added, changed and removed since, element by element and field by field.'),
        loading ? null : h('button', { class: 'btn primary', type: 'button', onclick: () => take() }, icon('flag'), 'Take a baseline')));
      return;
    }
    diff = diffSnapshots(base, snapshot(model));
    publishMarks();
    const n = ctx.notation();
    const nameOf = (/** @type {Element} */ e) => {
      if (isRel(e.kind)) return `${model.get(e.source || '')?.name || '?'} → ${model.get(e.target || '')?.name || '?'}`;
      return e.kind === 'requirement' && e.props.reqId ? `${e.props.reqId} ${e.name}` : e.name;
    };
    const row = (/** @type {'add' | 'chg' | 'del'} */ kind, /** @type {Element} */ e, /** @type {any} */ extra) => {
      const live = kind !== 'del' && model.get(isRel(e.kind) ? e.source || '' : e.id);
      const item = h(live ? 'button' : 'div', { class: `bl-row ${kind}`, type: live ? 'button' : undefined, title: live ? 'Select' : undefined, onclick: live ? () => ctx.select(isRel(e.kind) ? /** @type {string} */ (e.source) : e.id) : undefined },
        h('span', { class: 'bl-mark', 'aria-hidden': 'true' }, kind === 'add' ? '+' : kind === 'chg' ? '~' : '−'),
        h('span', { class: 'bl-kind' }, kindName(e.kind, n)),
        h('span', { class: 'bl-name' }, nameOf(e)),
        extra);
      return h('li', {}, item);
    };
    const show = (/** @type {string} */ f) => st.filter === 'all' || st.filter === f;
    const section = (/** @type {string} */ num, /** @type {string} */ title, /** @type {any[]} */ items) => h('section', { class: 'bl-sec' }, h('h3', {}, h('span', { class: 'imp-num' }, num), title, h('span', { class: 'bl-count' }, String(items.length))), items.length ? h('ul', { class: 'bl-list' }, items) : h('p', { class: 'imp-none' }, 'Nothing'));
    const filters = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }, ...(/** @type {[string, string][]} */ ([['all', 'All'], ['add', 'Added'], ['chg', 'Changed'], ['del', 'Removed']])).map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(st.filter === v), onclick: () => { st.filter = v; dirty = true; invalidate(); } }, l)));
    const total = diff.counts.added + diff.counts.changed + diff.counts.removed;
    body.replaceChildren(
      h('section', { class: 'bud-head bl-head' },
        h('div', { class: 'bl-meta' }, h('span', { class: 'bud-ro-l' }, 'Baseline'), h('b', {}, b.name), h('span', { class: 'muted small' }, `${when(b.created)} · ${b.elements} elements${b.note ? ` · ${b.note}` : ''}`)),
        h('div', { class: 'bud-ros' },
          h('div', { class: 'bud-ro bl-add' }, h('span', { class: 'bud-ro-l' }, 'Added'), h('b', { class: 'bud-ro-v' }, String(diff.counts.added))),
          h('div', { class: 'bud-ro bl-chg' }, h('span', { class: 'bud-ro-l' }, 'Changed'), h('b', { class: 'bud-ro-v' }, String(diff.counts.changed))),
          h('div', { class: 'bud-ro bl-del' }, h('span', { class: 'bud-ro-l' }, 'Removed'), h('b', { class: 'bud-ro-v' }, String(diff.counts.removed))))),
      total ? h('div', { class: 'bl-filters' }, filters) : h('p', { class: 'muted' }, 'Nothing has changed since this baseline.'),
      ...(total ? [
        show('add') ? section('01', 'Added', diff.added.map((e) => row('add', e, null))) : null,
        show('chg') ? section('02', 'Changed', diff.changed.map((c) => row('chg', c.el, h('span', { class: 'bl-fields' }, c.fields.map((f) => h('span', { class: 'bl-field' }, h('b', {}, f.label), f.was ? h('del', {}, f.was) : h('i', { class: 'muted' }, 'empty'), ' → ', f.now ? h('ins', {}, f.now) : h('i', { class: 'muted' }, 'empty'))))))) : null,
        show('del') ? section('03', 'Removed', diff.removed.map((e) => row('del', e, null))) : null,
      ].filter(Boolean) : []));
  }

  function render() {
    if (dirty || stamp !== model.version()) { stamp = model.version(); dirty = false; paintToolbar(); paintBody(); }
  }
  function invalidate() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }
  const unsub = model.subscribe(() => { dirty = true; invalidate(); });
  load();
  return {
    el, render, invalidate,
    syncSelection: () => {},
    focus: () => body.focus({ preventScroll: true }),
    dispose() { cancelAnimationFrame(raf); unsub(); ctx.marks(null); },
  };
}
