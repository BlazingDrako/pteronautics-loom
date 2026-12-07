// Presentation mode for design reviews: a full-window slideshow. A title slide with where the
// project stands, one slide per diagram (with its open review comments beside it), and a last
// slide listing every open comment. The buttons at the bottom do everything; arrow keys,
// Space, Home, End and Esc are shortcuts.
import { h, icon } from './dom.js';
import { diagramSvg } from '../interop/snapshot.js';
import { coverage, pct } from '../model/trace.js';
import { kindName } from '../model/metamodel.js';

/** @typedef {import('../model/model.js').Model} Model */
/** @typedef {import('../model/model.js').Element} Element */

/** Open review comments, with the element each is on. @param {Model} m */
export function openComments(m) {
  return m.byKind('comment').filter((c) => c.props.review === 'Open').map((c) => ({ c, on: /** @type {Element} */ (m.get(String(c.owner))) })).filter((x) => x.on);
}

/**
 * @param {{ model: Model, notation: () => any, diagrams: Element[], start?: number, title?: string }} o
 */
export function openPresentation(o) {
  const { model } = o;
  const n = o.notation();
  /** @type {{ kind: 'title' | 'diagram' | 'comments', d?: Element }[]} */
  const slides = [{ kind: 'title' }, ...o.diagrams.map((d) => ({ kind: /** @type {const} */ ('diagram'), d })), { kind: 'comments' }];
  let at = Math.min(Math.max(0, o.start || 0), slides.length - 1);
  let token = 0;
  const returnFocus = /** @type {HTMLElement | null} */ (document.activeElement);

  const stage = h('div', { class: 'pr-stage', 'aria-live': 'polite' });
  const count = h('span', { class: 'pr-count mono' });
  const prev = h('button', { class: 'btn sm', type: 'button', title: 'Previous slide (←)', onclick: () => go(at - 1) }, icon('back'), 'Previous');
  const next = h('button', { class: 'btn sm primary', type: 'button', title: 'Next slide (→ or Space)', onclick: () => go(at + 1) }, 'Next', icon('forward'));
  const full = h('button', { class: 'btn sm', type: 'button', title: 'Fill the screen', onclick: () => { if (document.fullscreenElement) document.exitFullscreen?.(); else el.requestFullscreen?.().catch(() => {}); } }, icon('fit'), 'Full screen');
  const exit = h('button', { class: 'btn sm', type: 'button', title: 'End the presentation (Esc)', onclick: () => close() }, icon('x'), 'End');
  const dots = h('div', { class: 'pr-dots', role: 'tablist', 'aria-label': 'Slides' });
  const bar = h('div', { class: 'pr-bar' }, h('span', { class: 'pr-brand' }, h('b', {}, 'LOOM'), ' · ', o.title || model.root().name), dots, h('span', { class: 'grow' }), prev, count, next, full, exit);
  const el = h('div', { class: 'pr', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Design review presentation', tabindex: '-1' }, stage, bar);

  function titleSlide() {
    const cov = coverage(model);
    const open = openComments(model).length;
    const ro = (/** @type {string} */ l, /** @type {string} */ v) => h('div', { class: 'pr-ro' }, h('span', {}, l), h('b', {}, v));
    return h('div', { class: 'pr-title' },
      h('p', { class: 'pr-eyebrow' }, 'Design review'),
      h('h1', {}, model.root().name),
      h('p', { class: 'pr-sub' }, new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })),
      h('div', { class: 'pr-ros' },
        ro('Requirements', String(cov.requirements.length)),
        ro('Satisfied', `${pct(cov.satisfied)} %`),
        ro('Verified', `${pct(cov.verified)} %`),
        ro('Diagrams', String(o.diagrams.length)),
        ro('Open comments', String(open))));
  }
  function commentsSlide() {
    const list = openComments(model);
    return h('div', { class: 'pr-comments' },
      h('p', { class: 'pr-eyebrow' }, 'Actions'),
      h('h2', {}, list.length ? `${list.length} open review comment${list.length === 1 ? '' : 's'}` : 'No open review comments'),
      list.length ? h('ol', {}, list.map(({ c, on }) => h('li', {}, h('span', { class: 'pr-on' }, `${kindName(on.kind, n)} · ${on.name}`), h('span', {}, String(c.props.doc || c.name)), c.props.author ? h('span', { class: 'pr-by' }, String(c.props.author)) : null))) : h('p', { class: 'pr-sub' }, 'Every comment raised has been resolved.'));
  }
  /** @param {Element} d */
  function diagramSlide(d) {
    const pic = h('div', { class: 'pr-pic' }, h('span', { class: 'pr-wait' }, 'Drawing…'));
    const shown = new Set(Object.keys(d.layout?.nodes || {}));
    const notes = openComments(model).filter(({ on }) => shown.has(on.id));
    const mine = ++token;
    diagramSvg(model, d.id, n).then((r) => {
      if (mine !== token) return;
      if (!r) { pic.replaceChildren(h('span', { class: 'pr-wait' }, 'This view has no picture.')); return; }
      pic.innerHTML = r.svg;
      const svg = pic.querySelector('svg');
      if (svg) { if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${r.w} ${r.h}`); svg.removeAttribute('width'); svg.removeAttribute('height'); svg.setAttribute('preserveAspectRatio', 'xMidYMid meet'); }
    }).catch(() => { if (mine === token) pic.replaceChildren(h('span', { class: 'pr-wait' }, 'This diagram could not be drawn.')); });
    return h('div', { class: 'pr-diagram' + (notes.length ? ' with-notes' : '') },
      h('header', {}, h('p', { class: 'pr-eyebrow' }, kindName(d.kind, n)), h('h2', {}, d.name)),
      pic,
      notes.length ? h('aside', { class: 'pr-notes' }, h('p', { class: 'pr-eyebrow' }, `Open comments · ${notes.length}`), h('ul', {}, notes.map(({ c, on }) => h('li', {}, h('b', {}, on.name), h('span', {}, String(c.props.doc || c.name)), c.props.author ? h('small', {}, String(c.props.author)) : null)))) : null);
  }
  /** @param {number} i */
  function go(i) {
    at = Math.min(Math.max(0, i), slides.length - 1);
    const s = slides[at];
    token++;
    stage.replaceChildren(s.kind === 'title' ? titleSlide() : s.kind === 'comments' ? commentsSlide() : diagramSlide(/** @type {Element} */ (s.d)));
    count.textContent = `${at + 1} / ${slides.length}`;
    prev.toggleAttribute('disabled', at === 0);
    next.toggleAttribute('disabled', at === slides.length - 1);
    dots.replaceChildren(...slides.map((_, k) => h('button', { class: 'pr-dot' + (k === at ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(k === at), 'aria-label': `Slide ${k + 1}`, title: k === 0 ? 'Title' : k === slides.length - 1 ? 'Open comments' : slides[k].d?.name, onclick: () => go(k) })));
  }
  /** @param {KeyboardEvent} e */
  function onKey(e) {
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !(e.target instanceof HTMLButtonElement))) { e.preventDefault(); go(at + 1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(at - 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(slides.length - 1); }
    else if (e.key === 'Escape' && !document.fullscreenElement) { e.preventDefault(); close(); }
  }
  function close() {
    token++;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    el.removeEventListener('keydown', onKey);
    el.remove();
    returnFocus?.focus?.();
  }
  el.addEventListener('keydown', onKey);
  document.body.append(el);
  go(at);
  el.focus();
  return { close };
}
