// The properties panel: everything about one element, editable in place, in a column docked
// on the right of the workspace (double-click an element on a diagram or in the browser, or
// press Mod+.). With no element it shows the project: its files, exchange, display and rules.
// While open it follows the selection, so you can click through elements and edit each.
// Drag its left edge to make it wider or narrower; it opens at the width you left it.
import { h, icon, formatKeys } from './dom.js';
import { createInspector } from './inspector.js';
import { kindName, ELEMENTS } from '../model/metamodel.js';

/**
 * @param {Omit<import('./inspector.js').InspectorCtx, 'selected'> & {
 *   select: (id: string | null) => void,
 *   onOpenChange?: () => void,
 * }} ctx
 */
export function createPropsPanel(ctx) {
  /** The element shown, or null for the project. @type {string | null} */
  let shown = null;
  let open = false;
  /** Where focus was before the panel opened, to give it back. @type {HTMLElement | null} */
  let returnTo = null;

  const inspector = createInspector({
    ...ctx,
    selected: () => shown,
    // links inside the panel (a relationship's other end, a child) move the panel there too
    select: (id) => { if (id) shown = id; ctx.select(id); render(); },
  });
  const title = h('div', { class: 'ppanel-title' });
  const closeBtn = h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Close properties', title: 'Close (Esc)', onclick: () => hide() }, icon('x'));
  const head = h('div', { class: 'ppanel-head' }, title, closeBtn);
  const el = h('section', { class: 'ppanel', role: 'complementary', 'aria-label': 'Properties', hidden: true }, head, inspector.el);

  // ---------- place and size ----------
  // The panel is a docked column on the right of the workspace, never a floating window: a
  // floating panel always ends up over something (a view's toolbar, a canvas's tool tiles).
  // Drag its left edge to resize it; double-click the edge for the default width.
  const DEFAULT_W = 360, MIN_W = 280, MAX_W = 640;
  const grip = h('div', { class: 'ppanel-resize', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the properties panel', tabindex: '0', title: 'Drag to resize; double-click for the default width' });
  el.prepend(grip);
  const width = () => Math.min(MAX_W, Math.max(MIN_W, ctx.settings.get().props?.w || DEFAULT_W));
  function place() {
    const shell = el.parentElement;
    if (!shell) return;
    shell.style.setProperty('--props-w', `${width()}px`);
    shell.classList.toggle('with-props', open);
  }
  /** @param {number} w */
  const save = (w) => { const next = Math.round(Math.min(MAX_W, Math.max(MIN_W, w))); if (ctx.settings.get().props?.w !== next) ctx.settings.update((s) => { s.props = { x: 0, y: 0, w: next, h: 0 }; }); };
  grip.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const x0 = ev.clientX, w0 = width(), shell = el.parentElement;
    grip.setPointerCapture(ev.pointerId);
    document.body.classList.add('col-resizing');
    let w = w0;
    const move = (/** @type {PointerEvent} */ e) => { w = Math.min(MAX_W, Math.max(MIN_W, w0 - (e.clientX - x0))); shell?.style.setProperty('--props-w', `${w}px`); };
    const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); document.body.classList.remove('col-resizing'); save(w); };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
  });
  grip.addEventListener('dblclick', () => { save(DEFAULT_W); place(); });
  grip.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    save(width() + (ev.key === 'ArrowLeft' ? 16 : -16)); place();
  });

  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !(ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLSelectElement)) { ev.stopPropagation(); hide(); }
  });

  function render() {
    if (!open) return;
    if (shown && !ctx.model.get(shown)) { hide(); return; } // its element was deleted
    const e = shown ? ctx.model.get(shown) : null;
    const n = ctx.settings.get().notation;
    title.replaceChildren(
      h('span', { class: 'ppanel-kind' }, e ? (e.layer ? 'RFLP layer' : kindName(e.kind, n)) : 'Project'),
      h('span', { class: 'ppanel-name', title: e ? e.name : ctx.model.root().name }, e ? e.name : ctx.model.root().name));
    el.dataset.kind = e ? e.kind : 'project';
    inspector.render();
  }

  /**
   * Open the panel on an element (or the project, with null).
   * @param {string | null} id @param {{ focusName?: boolean }} [o]
   */
  function show(id, o = {}) {
    shown = id && ctx.model.get(id) ? id : null;
    if (!open) {
      returnTo = document.activeElement instanceof HTMLElement && !el.contains(document.activeElement) ? document.activeElement : null;
      open = true; el.hidden = false; place();
      ctx.onOpenChange?.();
    }
    render();
    if (o.focusName) {
      const name = /** @type {HTMLInputElement | null} */ (inspector.el.querySelector('input.field'));
      name?.focus(); name?.select();
    } else closeBtn.focus({ preventScroll: true });
  }
  function hide() {
    if (!open) return;
    open = false; el.hidden = true; place();
    ctx.onOpenChange?.();
    returnTo?.focus({ preventScroll: true });
    returnTo = null;
  }
  return {
    el,
    show, hide, render,
    isOpen: () => open,
    shown: () => shown,
    /** The selection changed: follow it (an empty selection keeps what is shown). @param {string | null} id */
    follow(id) { if (!open) return; if (id && ctx.model.get(id)) shown = id; render(); },
    /** Open on the selection, or close if already showing it. @param {string | null} id */
    toggle(id) { if (open && (shown === id || !id)) hide(); else show(id); },
    hint: () => `Properties (${formatKeys('Mod+.')})`,
    dispose() {},
    /** Is this element kind one the panel edits (everything but relationships)? @param {string} kind */
    edits: (kind) => kind in ELEMENTS,
  };
}
