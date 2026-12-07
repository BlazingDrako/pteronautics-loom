// Design review: comments pinned to model elements. A review comment is a comment whose
// Review is Open or Resolved; open ones show as a pin on the element's boxes in every diagram.
// Raise one on the selection, resolve or reopen it here, and present the diagrams as slides.
import { h, icon, toast } from '../ui/dom.js';
import { modal, confirm } from '../ui/dialog.js';
import { kindName, isRel, isDiagram } from '../model/metamodel.js';
import { openPresentation } from '../ui/present.js';

/** @typedef {import('../model/model.js').Model} Model */
/** @typedef {import('../model/model.js').Element} Element */

const memory = new WeakMap();
const AUTHOR_KEY = 'loom.reviewAuthor';
const author = () => { try { return localStorage.getItem(AUTHOR_KEY) || ''; } catch { return ''; } };

/** Where a comment on `id` goes: the element, else the nearest one that may hold a comment (a part's block). @param {Model} m @param {string | null} id */
export function commentTarget(m, id) {
  let e = id ? m.get(id) : undefined;
  if (e && isRel(e.kind)) e = e.source ? m.get(e.source) : undefined;
  if (e?.kind === 'part' || e?.kind === 'port') e = e.props.type && m.canCreate(String(e.props.type), 'comment') ? m.get(String(e.props.type)) : m.get(String(e.owner));
  while (e && !m.canCreate(e.id, 'comment')) e = e.owner ? m.get(e.owner) : undefined;
  return e && e.owner ? e : null;
}

/**
 * Ask for a review comment on an element, and add it.
 * @param {Model} m @param {(label: string, fn: (tx: any) => void) => boolean} edit @param {Element} on @param {import('../model/metamodel.js').Notation} n
 */
export async function raiseComment(m, edit, on, n) {
  const v = await modal({
    title: `Comment on ${on.name}`, ok: 'Add comment',
    build: () => {
      const text = h('textarea', { class: 'field', rows: '4', placeholder: 'What should change, or what needs an answer?' });
      const who = h('input', { class: 'field', value: author(), maxlength: 60, placeholder: 'Your name' });
      const err = h('div', { class: 'field-error', role: 'alert' });
      return {
        focus: text,
        body: h('div', { class: 'bud-form' }, h('p', { class: 'dialog-text' }, `${kindName(on.kind, n)} · ${on.name}. The comment is pinned to it on every diagram until it is resolved.`),
          h('label', { class: 'field-label' }, 'Comment', text), h('label', { class: 'field-label' }, 'Raised by', who), err),
        value: () => { if (!text.value.trim()) { err.textContent = 'Write the comment.'; text.focus(); return null; } return { text: text.value.trim(), who: who.value.trim() }; },
      };
    },
  });
  if (!v) return false;
  try { localStorage.setItem(AUTHOR_KEY, v.who); } catch { /* private mode */ }
  const name = v.text.split(/\s+/).slice(0, 6).join(' ').slice(0, 48) + (v.text.length > 48 ? '…' : '');
  return edit('Add a review comment', (tx) => { tx.create('comment', { owner: on.id, name, props: { doc: v.text, review: 'Open', author: v.who } }); });
}

/**
 * @param {{ model: Model, notation: () => any, selected: () => string | null, select: (id: string | null) => void,
 *   edit: (label: string, fn: (tx: any) => void) => boolean, open?: (id: string) => void }} ctx
 */
export function createReviewView(ctx) {
  const { model } = ctx;
  const st = memory.get(model) || { filter: 'Open' };
  memory.set(model, st);
  let dirty = true, raf = 0, stamp = -1;
  const toolbar = h('div', { class: 'dtool', role: 'toolbar', 'aria-label': 'Review tools' });
  const body = h('div', { class: 'bl-scroll', tabindex: '0' });
  const el = h('div', { class: 'dview rv-view' }, toolbar, body);

  const comments = () => model.byKind('comment').filter((c) => c.props.review === 'Open' || c.props.review === 'Resolved');
  /** Diagrams in browser order, those with pictures. */
  const pictures = () => model.all().filter((d) => isDiagram(d.kind) && !['table', 'matrix', 'gtable'].includes(d.kind) && (d.kind === 'sd' || Object.keys(d.layout?.nodes || {}).length));

  async function raise() {
    const on = commentTarget(model, ctx.selected());
    if (!on) { toast('Select the element to comment on first', true); return; }
    await raiseComment(model, ctx.edit, on, ctx.notation());
  }
  function present() {
    const ds = pictures();
    if (!ds.length) { toast('There are no diagrams to present yet', true); return; }
    openPresentation({ model, notation: ctx.notation, diagrams: ds });
  }

  function paintToolbar() {
    const target = commentTarget(model, ctx.selected());
    toolbar.replaceChildren(
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' }, ...['Open', 'Resolved', 'All'].map((v) => h('button', { type: 'button', 'aria-pressed': String(st.filter === v), onclick: () => { st.filter = v; dirty = true; invalidate(); } }, v))),
      h('button', { class: 'btn sm', type: 'button', disabled: target ? undefined : true, title: target ? `Comment on ${target.name}` : 'Select an element first', onclick: () => raise() }, icon('comment'), target ? `Comment on ${target.name}` : 'Comment on the selection'),
      h('span', { style: { flex: '1' } }),
      h('button', { class: 'btn sm primary', type: 'button', title: 'Show the diagrams as slides, with their open comments', onclick: () => present() }, icon('present'), 'Present'));
  }

  function paintBody() {
    const all = comments();
    const n = ctx.notation();
    const shown = all.filter((c) => st.filter === 'All' || c.props.review === st.filter);
    const open = all.filter((c) => c.props.review === 'Open').length;
    const head = h('section', { class: 'bud-head' }, h('div', { class: 'bud-ros' },
      h('div', { class: 'bud-ro bl-chg' }, h('span', { class: 'bud-ro-l' }, 'Open'), h('b', { class: 'bud-ro-v' }, String(open))),
      h('div', { class: 'bud-ro bl-add' }, h('span', { class: 'bud-ro-l' }, 'Resolved'), h('b', { class: 'bud-ro-v' }, String(all.length - open))),
      h('div', { class: 'bud-ro' }, h('span', { class: 'bud-ro-l' }, 'Elements'), h('b', { class: 'bud-ro-v' }, String(new Set(all.map((c) => c.owner)).size))),
      h('div', { class: 'bud-ro' }, h('span', { class: 'bud-ro-l' }, 'Diagrams to present'), h('b', { class: 'bud-ro-v' }, String(pictures().length)))));
    if (!all.length) {
      body.replaceChildren(head, h('div', { class: 'rv-empty' }, h('b', {}, 'No review comments yet'),
        h('p', {}, 'Select an element (in a diagram or the model browser) and choose “Comment on…” above. Each open comment is pinned to its element on every diagram until resolved.')));
      return;
    }
    /** @type {Map<string, Element[]>} */
    const by = new Map();
    for (const c of shown) by.set(String(c.owner), [...(by.get(String(c.owner)) || []), c]);
    const groups = [...by].map(([owner, list]) => {
      const on = /** @type {Element} */ (model.get(owner));
      return h('section', { class: 'rv-group' },
        h('button', { class: 'rv-on', type: 'button', title: 'Select', onclick: () => ctx.select(owner) }, h('span', { class: 'imp-kind' }, kindName(on.kind, n)), h('span', { class: 'imp-name' }, on.kind === 'requirement' && on.props.reqId ? `${on.props.reqId} ${on.name}` : on.name)),
        h('ul', { class: 'rv-list' }, list.map((c) => {
          const resolved = c.props.review === 'Resolved';
          const text = h('textarea', { class: 'field rv-text', rows: '2', 'aria-label': 'Comment text' }, String(c.props.doc || ''));
          text.addEventListener('change', () => ctx.edit('Edit a review comment', (tx) => tx.setProps(c.id, { doc: text.value })));
          return h('li', { class: 'rv-item' + (resolved ? ' done' : '') },
            h('div', { class: 'rv-meta' }, h('span', { class: `rv-state ${resolved ? 'ok' : 'open'}` }, resolved ? 'Resolved' : 'Open'), c.props.author ? h('span', { class: 'muted small' }, String(c.props.author)) : null),
            text,
            h('div', { class: 'rv-acts' },
              h('button', { class: 'btn sm', type: 'button', onclick: () => ctx.edit(resolved ? 'Reopen a review comment' : 'Resolve a review comment', (tx) => tx.setProps(c.id, { review: resolved ? 'Open' : 'Resolved' })) }, icon(resolved ? 'undo' : 'check'), resolved ? 'Reopen' : 'Resolve'),
              h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Delete this comment', title: 'Delete this comment', onclick: async () => { if (await confirm({ title: 'Delete this comment?', body: 'Undo brings it back.', ok: 'Delete', danger: true })) ctx.edit('Delete a review comment', (tx) => tx.remove(c.id)); } }, icon('x'))));
        })));
    });
    body.replaceChildren(head, ...(groups.length ? groups : [h('p', { class: 'muted' }, st.filter === 'Open' ? 'Every comment is resolved.' : 'None yet.')]));
  }

  function render() {
    if (dirty || stamp !== model.version()) {
      const a = document.activeElement, keep = a instanceof HTMLTextAreaElement && el.contains(a);
      if (keep) return; // do not repaint under someone typing
      stamp = model.version(); dirty = false; paintToolbar(); paintBody();
    }
  }
  function invalidate() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }
  const unsub = model.subscribe(() => { dirty = true; invalidate(); });
  el.addEventListener('focusout', () => { if (dirty) invalidate(); });
  return {
    el, render, invalidate,
    syncSelection: () => { dirty = true; invalidate(); },
    focus: () => body.focus({ preventScroll: true }),
    present,
    dispose() { cancelAnimationFrame(raf); unsub(); },
  };
}
