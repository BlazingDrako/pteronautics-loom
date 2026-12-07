// The diagram canvas. A retained SVG scene: boxes are built once and only rebuilt when what
// they show changes; panning and zooming only move the camera. Only boxes in (or near) the
// window are in the DOM, and far-out zoom drops compartment text (level of detail), so large
// diagrams stay smooth.
//
// Mouse: drag a box to move it (snaps to other boxes' edges and centers, then the grid),
// drag its handles to resize, drag empty space to lasso, space or middle button to pan,
// wheel to scroll, pinch or ⌘/Ctrl+wheel to zoom, double-click to rename. Drop elements
// from the model browser to show them.
import { h, s, icon, toast, formatKeys } from '../ui/dom.js';
import { popupMenu } from '../ui/menu.js';
import { ARRANGE, arrange, arrangeMenu } from './arrange.js';
import { naturalSize, heightAt, wraps, compartmentLines, titleH, BOX, bddKind } from './bdd.js';
import { reqKind } from './req.js';
import { actKind } from './act.js';
import { stmKind } from './stm.js';
import { ucKind, pkgKind } from './uc.js';
import { wrapLines } from './measure.js';
import { parKind } from './par.js';
import { createRunPanel, emptyMarks } from '../ui/runpanel.js';
import { activityAdapter, machineAdapter } from '../sim/adapters.js';

/** Diagram kinds drawn by this canvas. */
const KINDS = /** @type {Record<string, any>} */ ({ bdd: bddKind, req: reqKind, act: actKind, stm: stmKind, uc: ucKind, pkg: pkgKind, par: parKind });
/** Diagram kinds that can be run, and how. */
const RUNS = /** @type {Record<string, (m: any, d: any) => import('../ui/runpanel.js').RunAdapter>} */ ({ act: activityAdapter, stm: machineAdapter });
/** The element a layout key stands for: its last id ("p1/p2/attr" is the value attr). @param {string} key */
const lastId = (key) => key.slice(key.lastIndexOf('/') + 1);
import { routeAll, pathData, bridgePoints } from './route.js';
import { layered } from './layout.js';
import { FONTS, ellipsize, resetMeasureCache } from './measure.js';
import { ELEMENTS, RELATIONSHIPS, kindName } from '../model/metamodel.js';
import { FILLS, ModelError } from '../model/model.js';
import { parseQuick, quickHelp } from './quickadd.js';
import { decorate } from '../custom/stereo.js';
import { presetsFor, presetProps, matches, currentOptions, newPresetId } from '../custom/presets.js';
import { worst } from '../validate/engine.js';
import { prompt } from '../ui/dialog.js';
import { createToolPalette, symbolFor } from './tools.js';
import { shapeRoute, moveSegment, nearestSegment, lineToKeep } from './lines.js';

/** @typedef {import('../model/model.js').Model} Model */
/** @typedef {import('../model/model.js').Rect} Rect */
/** @typedef {import('../model/metamodel.js').Notation} Notation */
/** @typedef {{ x: number, y: number, k: number }} Camera */
/**
 * @typedef {{
 *   model: Model, diagramId: string,
 *   notation: () => Notation,
 *   selected: () => string | null,
 *   select: (id: string | null) => void,
 *   edit: (label: string, fn: (tx: any) => void) => boolean,
 *   problemsFor?: (id: string) => import('../validate/engine.js').Problem[],
 *   showProblems?: (id: string) => void,
 *   settings?: import('../settings.js').SettingsStore,
 *   offscreen?: boolean,
 *   openProps?: (id: string) => void,
 *   image?: () => void,
 *   open?: (id: string) => void,
 *   openIcd?: (blockId: string) => void,
 * }} ViewCtx
 */

/**
 * The View menu's preset items: apply one, save the current options as one, make one the default.
 * @param {ViewCtx} ctx @param {import('../model/model.js').Element} d @returns {import('../ui/menu.js').MenuItem[]}
 */
export function presetItems(ctx, d) {
  const st = ctx.settings;
  if (!st) return [];
  const list = presetsFor(d.kind, st.get().presets);
  if (!list.length) return [];
  const def = st.get().defaultPresets[d.kind];
  return [
    'sep',
    ...list.map((p) => ({
      label: `Preset: ${p.name}${p.id === def ? ' (default)' : ''}`, hint: matches(d, p) ? '✓' : '',
      run: () => ctx.edit(`Apply the ${p.name} preset`, (tx) => tx.setProps(d.id, presetProps(d.kind, p))),
    })),
    {
      label: 'Save these options as a preset…', hint: '+',
      run: async () => {
        const name = await prompt({ title: 'Save view preset', label: 'Name', value: '', ok: 'Save', hint: 'For every diagram of this kind, in every project. Find it in this View menu.' });
        if (!name) return;
        st.update((s) => { s.presets.push({ id: newPresetId(), name, kind: d.kind, props: currentOptions(d) }); });
      },
    },
  ];
}

const GRID = 10;
const LOD_ZOOM = 0.2;      // below this zoom (text a couple of pixels high), boxes show only their name
const CULL_MARGIN = 160;   // px around the window that is still drawn
const MIN_K = 0.08, MAX_K = 3;
/** The smallest zoom a diagram opens at, so its text stays readable (Fit still shows all of it). */
const READABLE = 0.85;

/** Cameras survive switching tabs. @type {Map<string, Camera>} */
const cameras = new Map();
/** The format painter's copied look (shared by every diagram, so a look can go from one to another). @type {null | { fill?: string, w: number, h: number, kind: string, from: string }} */
let painted = null;

let fontsReady = false;
if (typeof document !== 'undefined' && document.fonts) document.fonts.ready.then(() => { fontsReady = true; resetMeasureCache(); });

/** The point a fraction of the way along a polyline. @param {{ x: number, y: number }[]} pts @param {number} t */
function along(pts, t) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  let left = total * t;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (left <= l && l > 0) return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * (left / l), y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * (left / l) };
    left -= l;
  }
  return pts[pts.length - 1];
}

/** @param {string} t */
const esc = (t) => t.replace(/[&<>"]/g, (c) => /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** The relationship tools each kind of diagram offers ('*': any link the diagram allows). */
const LINK_TOOLS = /** @type {Record<string, string[]>} */ ({
  bdd: ['generalize'], req: ['satisfy', 'verify', 'derive', 'refine', 'copy', 'trace'], act: ['control', 'object'],
  stm: ['transition'], uc: ['participate', 'include', 'extend'], pkg: ['import', 'trace'], par: ['*'],
});
/** What a relationship tool is called and does, where the metamodel has no entry. */
const LINK_HELP = /** @type {Record<string, [string, string, string]>} */ ({
  control: ['Control flow', 'Then: what happens next', 'control'],
  object: ['Object flow', 'Hands an item from one action to the next', 'object'],
  transition: ['Transition', 'A change of state, on a trigger, with a guard and an effect', 'transition'],
  '*': ['Binding', 'Binds an equation\'s parameter to a value', 'bind'],
});

/** @param {ViewCtx} ctx */
export function createDiagramView(ctx) {
  const { model, diagramId } = ctx;
  const diagram = () => model.get(diagramId);
  /** What this kind of diagram shows and how. @type {import('./bdd.js').DiagramKind} */
  const K = KINDS[/** @type {string} */ (diagram()?.kind)] || bddKind;
  const { canShow } = K;
  /** The element behind a box (a parametric diagram keys values by their path). @param {string} key */
  const elOf = (key) => model.get(lastId(key));
  /** Run marks: what the run panel lights up. */
  let marks = emptyMarks();
  let marksStamp = 0;
  /** @type {ReturnType<typeof createRunPanel> | null} */
  let runPanel = null;
  /** @type {Camera} */
  // an offscreen view (a document snapshot) has its own camera and leaves yours alone
  const cam = ctx.offscreen ? { x: 0, y: 0, k: 1 } : cameras.get(diagramId) || { x: 0, y: 0, k: 1 };
  if (!ctx.offscreen) cameras.set(diagramId, cam);
  let firstFit = !ctx.offscreen && !cameras.has(diagramId + ':seen');
  if (!ctx.offscreen) cameras.set(diagramId + ':seen', cam);

  /** Selected boxes. @type {Set<string>} */
  let sel = new Set();
  /** Positions while dragging, before they are committed. @type {Map<string, Rect>} */
  const override = new Map();
  /** @type {{ x1: number, y1: number, x2: number, y2: number }[]} */
  let guides = [];
  /** @type {{ x: number, y: number, w: number, h: number } | null} */
  let lasso = null;
  /** Dragging from a box's link handle to relate it to another box (only: a relationship tool's kind; pending: waiting for the target's click). @type {null | { from: string, at: { x: number, y: number }, over: string | null, ok: boolean | null, kinds: string[], only?: string, pending?: boolean }} */
  let linking = null;
  const tip = h('div', { class: 'ctip', hidden: true });
  let spaceDown = false;
  let lastRenderMs = 0;

  // ---------- DOM ----------
  const camG = s('g', { class: 'cam' });
  const edgesG = s('g', { class: 'edges' });
  const nodesG = s('g', { class: 'nodes' });
  /** Containers (lanes, system boundaries, composite states), drawn behind lines and boxes. */
  const underG = s('g', { class: 'under' });
  const overlayG = s('g', { class: 'overlay' });
  camG.append(underG, edgesG, nodesG, overlayG);
  const defs = s('defs');
  const svg = s('svg', { class: 'dsvg', 'aria-hidden': 'true' }, defs, camG);
  const live = h('div', { class: 'sr-only', 'aria-live': 'polite' });
  const empty = h('div', { class: 'dempty', hidden: true },
    h('b', {}, 'This diagram is empty'),
    h('p', {}, K.empty));
  const stage = h('div', { class: 'dstage', tabindex: '0', role: 'application', 'aria-roledescription': 'diagram' }, svg, empty, live, tip);
  const zoomLabel = h('span', { class: 'dzoom mono' });
  /** A diagram's verdict (a parametric diagram: solved, or its problems). */
  const statusPill = K.status ? h('button', { class: 'pill dstatus', type: 'button', 'aria-haspopup': 'menu', onclick: (/** @type {Event} */ e) => statusMenu(/** @type {HTMLElement} */ (e.currentTarget)) }) : null;
  let statusVersion = -1;
  const toolbar = h('div', { class: 'dtool', role: 'toolbar', 'aria-label': 'Diagram tools' },
    h('button', { class: 'btn sm', type: 'button', onclick: () => addRelated(), title: K.kind === 'req' ? 'Show what the selection breaks down into, comes from, and is satisfied, refined or verified by' : 'Show the types of the selected blocks\' parts and their generalizations' }, icon('related'), 'Add related'),
    h('button', { class: 'btn sm', type: 'button', onclick: () => tidy(), title: `Tidy layout (${formatKeys('Shift+L')})` }, icon('layout'), 'Tidy layout'),
    h('button', { class: 'btn sm', type: 'button', 'aria-haspopup': 'menu', onclick: (/** @type {Event} */ e) => viewMenu(/** @type {HTMLElement} */ (e.currentTarget)) }, icon('eye'), 'View'),
    h('button', { class: 'btn sm', type: 'button', 'aria-haspopup': 'menu', title: 'Align, space evenly or match the sizes of the selected boxes', onclick: (/** @type {Event} */ e) => arrangeMenuAt(/** @type {HTMLElement} */ (e.currentTarget)) }, icon('align'), 'Arrange'),
    h('button', { class: 'btn sm', type: 'button', 'aria-haspopup': 'menu', title: 'Color the selected boxes (on this diagram only)', onclick: (/** @type {Event} */ e) => colorMenu(/** @type {HTMLElement} */ (e.currentTarget)) }, icon('palette'), 'Color'),
    RUNS[/** @type {string} */ (diagram()?.kind)] ? h('button', { class: 'btn sm run-btn', type: 'button', title: 'Run this diagram to see it work, and check it for problems', onclick: () => toggleRun() }, icon('play'), 'Run') : null,
    h('span', { style: { flex: '1' } }),
    statusPill,
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out (−)', onclick: () => zoomBy(1 / 1.25) }, icon('minus')),
    zoomLabel,
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in (+)', onclick: () => zoomBy(1.25) }, icon('plus')),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fit to window', title: 'Fit (0)', onclick: () => fit() }, icon('fit')),
    ctx.image ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Copy or download as a picture', title: `Copy or download as a picture (PNG, SVG). ${formatKeys('Mod+Alt+C')} copies at once`, onclick: () => ctx.image?.() }, icon('image')) : null);
  // ---------- the tool palette ----------
  /** The armed tool: place an element where you click, or relate two boxes. @type {null | { item: import('./tools.js').ToolItem, kind?: string, props?: Record<string, any>, link?: string, sticky: boolean }} */
  let tool = null;
  const toolChip = h('div', { class: 'tool-chip', hidden: true });
  /** @type {Map<string, { kind?: string, props?: Record<string, any>, link?: string, add?: any }>} */
  const toolSpec = new Map();
  function paletteItems() {
    const n = ctx.notation();
    const d = diagram();
    toolSpec.clear();
    /** @type {import('./tools.js').ToolItem[]} */
    const items = [{ id: 'select', label: 'Select', symbol: 'pointer', help: 'Select, move and resize boxes. Drag from the dot on a box\'s edge to relate it to another.', group: 'select', type: 'select' }];
    for (const a of K.add) {
      const list = a.menu && d ? a.menu(model, d, n) : null;
      // a menu of fixed variants (control nodes, pseudo-states) becomes one tool each
      if (list && list.length && list.every((/** @type {any} */ it) => it.props && !it.place)) {
        for (const it of list) {
          const id = `${a.kind}:${JSON.stringify(it.props)}`;
          toolSpec.set(id, { kind: it.kind || a.kind, props: it.props });
          items.push({ id, label: it.label, symbol: symbolFor(it.kind || a.kind, it.props), help: `${it.label}: ${a.title.replace(/^Add (an? )?/, '').replace(/^[a-z]/, (c) => c.toUpperCase())}`, hint: 'Click, then click on the diagram to place it.', group: 'element', type: 'place' });
        }
        continue;
      }
      const id = `add:${a.label}`;
      toolSpec.set(id, { kind: a.kind, props: a.props, add: a });
      // the kind's name in this notation ("Block", "part def", "Part type"); a step in an activity is an action
      const named = a.kind === 'action' ? (n === 'guided' ? 'Step' : 'Action') : !a.menu && !a.create && !a.props && ELEMENTS[a.kind] ? kindName(a.kind, n) : a.label;
      items.push({
        id, label: named, symbol: a.label === 'Lane' ? 'lane' : a.label === 'Subject' ? 'subject' : symbolFor(a.kind, a.props), help: a.title,
        hint: a.menu ? 'Click to choose which one.' : a.create ? 'Click to add one.' : 'Click, then click on the diagram to place it. Double-click to place several.',
        group: 'element', type: a.menu ? 'menu' : a.create ? 'run' : 'place',
      });
    }
    for (const k of LINK_TOOLS[K.kind] || []) {
      const rel = RELATIONSHIPS[k];
      const [label, help, symbol] = LINK_HELP[k] || [rel ? rel.names[n] : k, rel ? `${rel.verb[n].replace(/^[a-z]/, (c) => c.toUpperCase())}` : '', k];
      const id = `link:${k}`;
      toolSpec.set(id, { link: k });
      items.push({ id, label, symbol, help, hint: 'Click a box, then the box it relates to (or drag from one to the other).', group: 'relationship', type: 'link' });
    }
    return items;
  }
  const palette = createToolPalette({
    items: paletteItems,
    labels: () => !!ctx.settings?.get().paletteLabels,
    setLabels: (on) => ctx.settings?.update((st) => { st.paletteLabels = on; }),
    pick(item, sticky, button) {
      const spec = toolSpec.get(item.id) || {};
      if (item.type === 'select') { armTool(null); return; }
      if (item.type === 'run') { armTool(null); createWith(spec.add); return; }
      if (item.type === 'menu') {
        armTool(null);
        const a = spec.add;
        const items = a.menu(model, diagram(), ctx.notation());
        popupMenu(button, items.length ? items.map((/** @type {any} */ it) => ({ label: it.label, hint: it.hint, disabled: it.disabled, run: () => (it.place ? placeExisting(it.place) : addNew(it.kind || a.kind, it.props)) })) : [{ label: a.empty || 'Nothing to add', disabled: true, run: () => {} }], { title: a.label });
        return;
      }
      if (tool && tool.item.id === item.id && !sticky) { armTool(null); return; } // clicking an armed tool puts it down
      armTool({ item, kind: spec.kind, props: spec.props, link: spec.link, sticky });
    },
  });
  /** @param {typeof tool} t */
  function armTool(t) {
    tool = t;
    if (linking?.pending) { linking = null; tip.hidden = true; }
    palette.setActive(t ? t.item.id : 'select', !!t?.sticky);
    stage.classList.toggle('tool-place', t?.item.type === 'place');
    stage.classList.toggle('tool-link', t?.item.type === 'link');
    toolChip.hidden = !t;
    if (t) toolChip.replaceChildren(h('b', {}, t.item.label), h('span', {}, t.item.type === 'place' ? ' Click on the diagram to place it' : ' Click a box, then the one it relates to'), h('span', { class: 'muted' }, t.sticky ? ' · kept until Esc' : ' · Esc to cancel'));
    invalidate();
    if (t) stage.focus({ preventScroll: true });
  }
  const dbody = h('div', { class: 'dbody' }, palette.el, stage, toolChip);
  const el = h('div', { class: 'dview k-' + diagram()?.kind }, toolbar, dbody);

  // ---------- running ----------
  function toggleRun(open = !runPanel) {
    const d = diagram();
    const make = d ? RUNS[d.kind] : null;
    if (!open || !make) {
      runPanel?.dispose(); runPanel?.el.remove(); runPanel = null;
      marks = emptyMarks(); marksStamp++; invalidate();
      return;
    }
    if (runPanel) return;
    runPanel = createRunPanel({
      adapter: () => make(model, /** @type {any} */ (diagram())),
      onMarks: (mk) => { marks = mk; marksStamp++; invalidate(); },
      onSelect: (ids) => {
        const node = ids.find((id) => layout()[id]);
        if (node) { setSel(new Set([node])); revealIfHidden(node); }
        else if (ids[0]) { ctx.select(ids[0]); invalidate(); }
      },
      onClose: () => toggleRun(false),
    });
    dbody.append(runPanel.el);
    requestAnimationFrame(() => fit());
  }
  /** The problems behind the status pill. @param {HTMLElement} anchor */
  function statusMenu(anchor) {
    const st = K.status(model, diagram());
    if (!st.problems.length) { toast(st.text); return; }
    popupMenu(anchor, st.problems.slice(0, 30).map((/** @type {any} */ p) => ({ label: p.message, hint: p.level === 'error' ? '✕' : '!', run: () => { if (p.id) ctx.select(p.id); } })), { title: st.text });
  }
  /** Make something with a tool's own recipe (a new equation), place it and select it. @param {any} a */
  function createWith(a) {
    const d = diagram();
    if (!d) return;
    const sz = K.newSize?.(a.kind) || { w: 200, h: 60 };
    const { w, h: hh } = size();
    const c = toWorld(w / 2, hh / 2);
    /** @type {{ id: string, select?: string }} */
    let made = { id: '' };
    if (!ctx.edit(a.label, (tx) => { made = a.create(model, tx, d); tx.place(diagramId, { [made.id]: freeSpot(c.x - sz.w / 2, c.y - sz.h / 2, sz.w, sz.h) }); })) return;
    setSel(new Set([made.id]), false);
    ctx.select(made.select || made.id);
    invalidate();
  }
  /** Give the selected boxes a fill color, or take it away. @param {HTMLElement} anchor */
  function colorMenu(anchor) {
    if (!sel.size) { toast('Select one or more boxes first'); return; }
    const set = (/** @type {string | null} */ fill) => {
      /** @type {Record<string, Rect>} */
      const patch = {};
      for (const id of sel) { const r = { ...layout()[id] }; if (fill) r.fill = fill; else delete r.fill; patch[id] = r; }
      commit(fill ? `Color ${fill}` : 'Default color', patch);
    };
    popupMenu(anchor, [{ label: 'Default', hint: '', run: () => set(null) }, ...FILLS.map((f) => ({ label: f[0].toUpperCase() + f.slice(1), hint: '●', swatch: f, run: () => set(f) })),
      'sep',
      { label: 'Copy this box\'s look', hint: formatKeys('Alt+Shift+C'), disabled: sel.size !== 1, run: () => copyLook() },
      { label: painted ? `Paste the look of ${painted.from}` : 'Paste a look', hint: formatKeys('Alt+Shift+V'), disabled: !painted, run: () => pasteLook() }], { title: 'Fill on this diagram' });
  }
  /** Format painter: remember the selected box's fill and size. */
  function copyLook() {
    const id = [...sel][0];
    const r = id ? layout()[id] : undefined;
    if (!id || sel.size !== 1 || !r) { toast('Select one box to copy its look'); return; }
    const e = elOf(id);
    painted = { fill: r.fill, w: r.w, h: r.h, kind: e?.kind || '', from: e?.name || 'the box' };
    toast(`Copied the look of ${painted.from}. Select boxes and paste it (${formatKeys('Alt+Shift+V')})`);
  }
  /** Format painter: give the selected boxes the copied fill, and its size when they are the same kind. */
  function pasteLook() {
    if (!painted) { toast('Copy a box\'s look first'); return; }
    const look = painted;
    const ids = [...sel].filter((id) => layout()[id]);
    if (!ids.length) { toast('Select the boxes to paste the look onto'); return; }
    /** @type {Record<string, Rect>} */
    const patch = {};
    for (const id of ids) {
      const r = { ...layout()[id] };
      if (look.fill) r.fill = look.fill; else delete r.fill;
      if (elOf(id)?.kind === look.kind) { r.w = look.w; r.h = look.h; }
      patch[id] = r;
    }
    commit(`Paste the look of ${look.from}`, patch);
  }

  // ---------- geometry ----------
  const layout = () => /** @type {Record<string, Rect>} */ (diagram()?.layout?.nodes || {});
  const shownIds = () => Object.keys(layout()).filter((id) => canShow(elOf(id)));
  // What each box shows is cached per element and recomputed only when a change touches it
  // (the element, something inside it, or a type its parts refer to).
  /** @type {Map<string, { content: import('./bdd.js').NodeContent, min: { w: number, h: number }, wrap: boolean, heights: Map<number, number>, stamp: number }>} */
  const contentCache = new Map();
  let stamp = 0;
  /** Things that change every box at once. */
  const globalKey = () => `${ctx.notation()}|${fontsReady}|${JSON.stringify(diagram()?.props || {})}`;
  let lastGlobal = '';
  /** Geometry (box sizes, lines) needs recomputing. */
  let geomDirty = true;
  /** @param {string} id */
  function content(id) {
    const hit = contentCache.get(id);
    if (hit) return hit;
    const e = /** @type {any} */ (elOf(id));
    const c = decorate(model, e, diagram(), ctx.notation(), K.nodeContent(model, e, /** @type {any} */ (diagram()), ctx.notation(), id));
    const v = { content: c, min: naturalSize(c), wrap: wraps(c), heights: new Map(), stamp: ++stamp };
    contentCache.set(id, v);
    return v;
  }
  /** The shortest a box can be at a width (wrapped text needs more lines when narrower). @param {string} id @param {number} w */
  function minH(id, w) {
    const c = content(id);
    if (!c.wrap) return c.min.h;
    let v = c.heights.get(w);
    if (v === undefined) { v = heightAt(c.content, w); c.heights.set(w, v); }
    return v;
  }
  const unsubModel = model.subscribe((e) => {
    geomDirty = true;
    if (runPanel) runPanel.refresh();
    if (K.volatile) { contentCache.clear(); return; }
    if (e.ids.size > 300) { contentCache.clear(); return; }
    for (const id of e.ids) {
      const el = model.get(id);
      if (!el) { contentCache.clear(); return; } // something was deleted: start over (rare)
      // a stereotype (or one of its tags) changed: every box that shows it may change
      if (el.kind === 'stereotype' || el.kind === 'profile' || (el.owner && model.get(el.owner)?.kind === 'stereotype')) { contentCache.clear(); return; }
      contentCache.delete(id);
      if (el.source) contentCache.delete(el.source);
      if (el.target) contentCache.delete(el.target);
      if (el.owner) contentCache.delete(el.owner);
      if (el.kind === 'partDef' || el.kind === 'interfaceDef') for (const r of model.referrers(id)) if (r.owner) contentCache.delete(r.owner);
    }
  });
  /** The box as drawn: stored size, never shorter than the content. @param {string} id @returns {Rect} */
  function rectOf(id) {
    const r = override.get(id) || layout()[id];
    return { x: r.x, y: r.y, w: r.w, h: Math.max(r.h, minH(id, r.w)) };
  }
  const size = () => ({ w: stage.clientWidth || 800, h: stage.clientHeight || 600 });
  /** @param {number} sx @param {number} sy */
  const toWorld = (sx, sy) => ({ x: cam.x + sx / cam.k, y: cam.y + sy / cam.k });
  /** @param {PointerEvent | MouseEvent | DragEvent} e */
  const eventWorld = (e) => { const b = stage.getBoundingClientRect(); return toWorld(e.clientX - b.left, e.clientY - b.top); };
  function viewRect() {
    const { w, hh } = { w: size().w, hh: size().h };
    const m = CULL_MARGIN / cam.k;
    return { x: cam.x - m, y: cam.y - m, w: w / cam.k + 2 * m, h: hh / cam.k + 2 * m };
  }
  /** @param {Rect} a @param {Rect} b */
  const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  // ---------- rendering ----------
  /** @type {Map<string, { g: SVGElement, key: string }>} */
  const built = new Map();
  /** Routed lines, reused until the geometry changes (panning and zooming never re-route). */
  let routeCache = { key: '', routes: /** @type {import('./route.js').Route[]} */ ([]) };
  /** Every shown box as drawn, from the last geometry pass. @type {Map<string, Rect>} */
  let allRects = new Map();
  let lastEdgeSig = '';
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let fullTimer;
  /** Re-route everything once things settle, so ports shared with unmoved lines are spread again. */
  function scheduleFullRoute() {
    clearTimeout(fullTimer);
    fullTimer = setTimeout(() => {
      const ids = shownIds();
      routeCache = { key: String(++stamp), routes: routeAll(new Map(ids.map((id) => [id, rectOf(id)])), K.edgesFor(model, new Set(ids))) };
      invalidate();
    }, 250);
  }
  /** The last lines drawn, so an unchanged set is not redrawn. */
  let edgesKey = '';
  let raf = 0;
  function invalidate() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }

  /** Containers go behind those nested in them. @param {SVGElement} g @param {number} depth */
  function insertUnder(g, depth) {
    g.dataset.depth = String(depth);
    const after = [...underG.children].find((x) => Number(/** @type {SVGElement} */ (x).dataset.depth || 0) > depth);
    if (after) underG.insertBefore(g, after); else underG.append(g);
  }

  /** Build one box. @param {string} id @param {Rect} r @param {boolean} lod */
  function buildNode(id, r, lod) {
    const { content: c } = content(id);
    const selected = sel.has(id);
    const shape = c.shape || 'box';
    const run = marks.nodes.get(id);
    const fill = layout()[id]?.fill || c.stereoFill;
    const g = s('g', { class: `node shape-${shape}` + (c.tone ? ` tone-${c.tone}` : '') + (fill ? ` fill-${fill}` : '') + (run ? ` run-${run}` : '') + (selected ? ' sel' : '') + (c.under ? ' under' : ''), 'data-id': id, transform: `translate(${r.x} ${r.y})` });
    if (c.tint) g.style.setProperty('--tint', c.tint);
    const inner = r.w - BOX.padX * 2;
    const text = (/** @type {string} */ cls, /** @type {number} */ x, /** @type {number} */ y, /** @type {string} */ t, /** @type {number} */ max, /** @type {string} */ font, anchor = 'middle') =>
      // inline style: the stylesheet centers names, and a style beats a presentation attribute
      g.append(s('text', { class: cls, x, y, style: `text-anchor:${anchor}` }, ellipsize(t, Math.max(0, max), font)));
    const cx = r.w / 2, cy = r.h / 2, rad = Math.max(4, Math.min(r.w, r.h) / 2 - 2);
    // a label beside a small shape (control nodes, pseudo-states)
    const outside = () => { if (c.label && !lod) text('n-out', cx, r.h + 14, c.label, 160, FONTS.label); };
    switch (shape) {
      case 'circle':
        g.append(s('rect', { class: 'hit', width: r.w, height: r.h }), s('circle', { class: 'solid', cx, cy, r: rad }));
        outside(); break;
      case 'bullseye':
        g.append(s('rect', { class: 'hit', width: r.w, height: r.h }), s('circle', { class: 'ring', cx, cy, r: rad }), s('circle', { class: 'solid', cx, cy, r: Math.max(2, rad - 5) }));
        outside(); break;
      case 'circlex':
        g.append(s('rect', { class: 'hit', width: r.w, height: r.h }), s('circle', { class: 'ring', cx, cy, r: rad }), s('path', { class: 'cross', d: `M${cx - rad * 0.7} ${cy - rad * 0.7} L${cx + rad * 0.7} ${cy + rad * 0.7} M${cx + rad * 0.7} ${cy - rad * 0.7} L${cx - rad * 0.7} ${cy + rad * 0.7}` }));
        outside(); break;
      case 'history':
        g.append(s('rect', { class: 'hit', width: r.w, height: r.h }), s('circle', { class: 'ring', cx, cy, r: rad }));
        text('n-hist', cx, cy + 4.5, c.glyph || 'H', rad * 2, FONTS.name);
        outside(); break;
      case 'diamond':
        g.append(s('polygon', { class: 'box', points: `${cx},1 ${r.w - 1},${cy} ${cx},${r.h - 1} 1,${cy}` }));
        outside(); break;
      case 'bar':
        g.append(s('rect', { class: 'hit', width: r.w, height: r.h }), s('rect', { class: 'solid', x: 0, y: cy - 3, width: r.w, height: 6, rx: 2 }));
        outside(); break;
      case 'actor': {
        const hx = cx, top = 6;
        g.append(s('rect', { class: 'hit', width: r.w, height: r.h }), s('circle', { class: 'ring', cx: hx, cy: top + 9, r: 9 }),
          s('path', { class: 'stick', d: `M${hx} ${top + 18} V${top + 44} M${hx - 16} ${top + 28} H${hx + 16} M${hx} ${top + 44} L${hx - 13} ${top + 64} M${hx} ${top + 44} L${hx + 13} ${top + 64}` }));
        if (c.stereo && !lod && r.h > 96) text('n-stereo', cx, r.h - 22, c.stereo, r.w - 4, FONTS.stereo);
        text('n-name', cx, r.h - 6, c.name, r.w - 4, FONTS.name);
        break;
      }
      case 'ellipse': {
        g.append(s('ellipse', { class: 'box', cx, cy, rx: r.w / 2 - 1, ry: r.h / 2 - 1 }));
        // text sits in the middle band of the ellipse, where it is widest
        const w = r.w * 0.78 - 8;
        const lines = lod ? [ellipsize(c.name, w, FONTS.name)] : wrapLines(c.name, w, FONTS.name, 2);
        const lh = 17, stereo = c.stereo && !lod && r.h >= 56;
        const total = lines.length * lh + (stereo ? 14 : 0);
        let y = cy - total / 2 + (stereo ? 14 : 0) + 12;
        if (stereo) text('n-stereo', cx, cy - total / 2 + 10, c.stereo, w, FONTS.stereo);
        for (const l of lines) { text('n-name', cx, y, l, w, FONTS.name); y += lh; }
        break;
      }
      case 'lane':
        g.append(s('rect', { class: 'lane', width: r.w, height: r.h }), s('rect', { class: 'lane-head', width: r.w, height: 30 }));
        if (c.layerColor) g.append(s('rect', { class: 'strip', x: 0, y: 0, width: r.w, height: 3, style: `fill:${c.layerColor}` }));
        text('n-name', cx, 20, c.name, r.w - 16, FONTS.name);
        break;
      case 'boundary':
        g.append(s('rect', { class: 'boundary', width: r.w, height: r.h, rx: 4 }));
        text('n-stereo', 14, 18, c.stereo, r.w - 28, FONTS.stereo, 'start');
        text('n-name', 14, 36, c.name, r.w - 28, FONTS.name, 'start');
        break;
      case 'region':
        g.append(s('rect', { class: 'region', width: r.w, height: r.h, rx: 8 }));
        text('n-title', 10, 15, c.name.toUpperCase(), r.w - 20, FONTS.title, 'start');
        break;
      default: {
        const folder = shape === 'folder';
        const top = folder ? 14 : 0;
        if (folder) g.append(s('path', { class: 'box tab', d: `M0 ${top} V3 a3 3 0 0 1 3 -3 H${Math.min(120, r.w * 0.45) - 3} a3 3 0 0 1 3 3 V${top}` }));
        g.append(s('rect', { class: 'box', y: top, width: r.w, height: r.h - top, rx: shape === 'round' ? 16 : folder ? 3 : 10 }));
        if ((c.layerColor || fill) && !folder) g.append(s('rect', { class: 'strip', x: 12, y: top, width: Math.max(0, r.w - 24), height: 3, rx: 1.5, style: fill ? '' : `fill:${c.layerColor}` }));
        if (lod) {
          text('n-name lod', cx, Math.min(r.h / 2 + 6, 40) + top, c.name, inner, FONTS.name);
          break;
        }
        text('n-stereo', cx, 19 + top, c.stereo, inner, FONTS.stereo);
        text('n-name', cx, 37 + top, c.name, inner, FONTS.name);
        let y = BOX.header + top;
        for (const comp of c.compartments) {
          const th = titleH(comp);
          if (y + th > r.h) break;
          if (!comp.joined) g.append(s('line', { class: 'n-sep', x1: 0, x2: r.w, y1: y, y2: y }));
          if (comp.title) g.append(s('text', { class: 'n-title', x: BOX.padX, y: y + 14 }, ellipsize(comp.title.toUpperCase(), inner, FONTS.title)));
          let ry = y + th;
          const lines = compartmentLines(comp, inner);
          for (const row of lines) {
            if (ry + BOX.rowH > r.h + 2) break;
            g.append(s('text', { class: 'n-row' + (comp.wrap ? ' wrap' : ''), x: BOX.padX, y: ry + 12 }, ellipsize(row, inner, FONTS.row)));
            ry += BOX.rowH;
          }
          y += th + lines.length * BOX.rowH + BOX.compPad;
        }
      }
    }
    // a problem badge on the top-right corner: the worst severity and how many
    const probs = ctx.problemsFor?.(lastId(id)) || [];
    if (probs.length) {
      const sev = worst(probs);
      const round = shape === 'circle' || shape === 'bullseye' || shape === 'circlex' || shape === 'history' || shape === 'diamond' || shape === 'ellipse';
      const b = s('g', { class: `pbadge sev-${sev}`, 'data-badge': lastId(id), transform: `translate(${round ? r.w * 0.85 : r.w - 3} ${round ? r.h * 0.15 : 3})` });
      b.append(s('title', {}, probs.map((p) => p.message).join('\n')), s('circle', { r: lod ? 11 : 8.5 }), s('text', { y: lod ? 4.5 : 3.5, style: lod ? 'font-size:13px' : '' }, probs.length > 9 ? '9+' : String(probs.length)));
      g.append(b);
    }
    // an open design review comment: a pin on the top-left corner
    const openRev = model.children(lastId(id)).filter((x) => x.kind === 'comment' && x.props.review === 'Open');
    if (openRev.length && !c.under) {
      const pin = s('g', { class: 'rpin', transform: `translate(3 3)` });
      pin.append(s('title', {}, openRev.map((x) => `${x.props.author ? `${x.props.author}: ` : ''}${x.props.doc || x.name}`).join('\n')), s('path', { d: 'M-8 -7 H8 V5 H-1 L-5 9 V5 H-8 Z' }), s('text', { y: 2.5 }, openRev.length > 9 ? '9+' : String(openRev.length)));
      g.append(pin);
    }
    if (selected && sel.size === 1) {
      const handles = /** @type {[number, number, string][]} */ (c.fixed ? (shape === 'bar' ? [[r.w, r.h / 2, 'e']] : []) : [[r.w, r.h / 2, 'e'], [r.w / 2, r.h, 's'], [r.w, r.h, 'se']]);
      for (const [hx, hy, kind] of handles) g.append(s('rect', { class: `handle h-${kind}`, 'data-handle': kind, x: hx - 4.5, y: hy - 4.5, width: 9, height: 9, rx: 2 }));
      if (c.linkable !== false) {
        // drag from here to another box to relate them
        const lk = s('g', { class: 'link-handle', 'data-link': id, transform: `translate(${r.w + 14} ${Math.min(14, r.h / 2)})` });
        lk.append(s('title', {}, K.linkHint || 'Drag to another box to relate them'), s('circle', { r: 9 }), s('path', { d: 'M-3.5 3.5 L3.5 -3.5 M-1 -3.5 H3.5 V1' }));
        g.append(lk);
      }
    }
    return g;
  }

  // ---------- lines shaped by hand ----------
  /** A line being dragged (its bends, or its label's offset), before it is committed. @type {null | { id: string, pts?: { x: number, y: number }[], label?: { x: number, y: number } }} */
  let lineDrag = null;
  /** The points a line is drawn through (see lines.js). @param {{ edge: { id: string }, points: { x: number, y: number }[] }} rt */
  function shapedPoints(rt) {
    if (lineDrag?.id === rt.edge.id && lineDrag.pts) return lineDrag.pts;
    return shapeRoute(rt.points, diagram()?.layout?.lines?.[rt.edge.id]);
  }
  /** Keep a line's shape (bends and label) as one edit. @param {string} id @param {{ pts?: { x: number, y: number }[], label?: { x: number, y: number } }} next @param {string} label */
  function commitLine(id, next, label) {
    ctx.edit(label, (tx) => tx.shape(diagramId, { [id]: lineToKeep(diagram()?.layout?.lines?.[id], next) }));
  }
  /** The route of a line, by its edge id. @param {string} id */
  const routeOf = (id) => routeCache.routes.find((rt) => rt.edge.id === id);

  function render() {
    if (!ctx.offscreen) palette.sync(ctx.notation());
    const t0 = performance.now();
    const d = diagram();
    if (!d) return;
    const ids = shownIds();
    empty.hidden = ids.length > 0;
    if (firstFit && ids.length && stage.clientWidth) { firstFit = false; fitNow(true); }
    camG.setAttribute('transform', `matrix(${cam.k} 0 0 ${cam.k} ${-cam.x * cam.k} ${-cam.y * cam.k})`);
    const grid = cam.k * GRID * 2 < 8 ? GRID * 10 : GRID * 2;
    stage.style.backgroundSize = `${grid * cam.k}px ${grid * cam.k}px`;
    stage.style.backgroundPosition = `${-cam.x * cam.k}px ${-cam.y * cam.k}px`;
    zoomLabel.textContent = `${Math.round(cam.k * 100)}%`;
    if (statusPill && statusVersion !== model.version()) {
      statusVersion = model.version();
      const st = K.status(model, d);
      statusPill.textContent = st.text;
      statusPill.className = `pill dstatus ${st.tone}`;
    }
    stage.setAttribute('aria-label', `${kindName(d.kind, ctx.notation())}: ${d.name}. ${ids.length} ${K.noun}. Arrow keys move the selection, Delete removes it from the diagram.`);

    const gk = globalKey();
    if (gk !== lastGlobal) { lastGlobal = gk; contentCache.clear(); geomDirty = true; }
    const vr = viewRect();
    const lod = cam.k < LOD_ZOOM;

    // geometry: every box and every line, recomputed only after a change (never for pan or zoom)
    if (geomDirty || override.size) {
      const rects = new Map(ids.map((id) => [id, rectOf(id)]));
      if (geomDirty && !override.size) {
        const edges = K.edgesFor(model, new Set(ids));
        const esig = edges.map((e) => `${e.id}>${e.from}>${e.to}>${e.label || ''}`).join('|');
        /** @type {string[]} */
        const changed = [];
        for (const [id, r] of rects) { const o = allRects.get(id); if (!o || o.x !== r.x || o.y !== r.y || o.w !== r.w || o.h !== r.h) changed.push(id); }
        const removed = [...allRects.keys()].some((id) => !rects.has(id));
        if (esig === lastEdgeSig && !changed.length && !removed) {
          // nothing that lines depend on changed (a rename, a property edit): keep every route
        } else if (esig === lastEdgeSig && !removed && changed.length <= 50 && routeCache.routes.length) {
          // a few boxes moved: re-route their lines now, everything else a moment later
          const moving = new Set(changed);
          const fresh = new Map(routeAll(rects, edges.filter((e) => moving.has(e.from) || moving.has(e.to))).map((rt) => [rt.edge.id, rt]));
          routeCache = { key: String(++stamp), routes: routeCache.routes.map((rt) => fresh.get(rt.edge.id) || rt) };
          scheduleFullRoute();
        } else {
          routeCache = { key: String(++stamp), routes: routeAll(rects, edges) };
        }
        lastEdgeSig = esig;
        allRects = rects;
      } else if (geomDirty || !routeCache.routes.length) {
        routeCache = { key: String(++stamp), routes: routeAll(rects, K.edgesFor(model, new Set(ids))) };
        allRects = rects;
      } else {
        // while dragging, re-route only the lines touching what moves
        const moving = new Set(override.keys());
        const touched = routeCache.routes.filter((rt) => moving.has(rt.edge.from) || moving.has(rt.edge.to)).map((rt) => rt.edge);
        const fresh = new Map(routeAll(rects, touched).map((rt) => [rt.edge.id, rt]));
        routeCache = { key: String(++stamp), routes: routeCache.routes.map((rt) => fresh.get(rt.edge.id) || rt) };
        allRects = rects;
      }
      geomDirty = false;
    }
    const rects = allRects;
    const visible = new Set();
    for (const [id, r] of rects) if (overlaps(r, vr)) visible.add(id);

    // boxes: reuse what has not changed
    for (const [id, b] of built) if (!visible.has(id)) { b.g.remove(); built.delete(id); }
    for (const id of visible) {
      const r = /** @type {Rect} */ (rects.get(id));
      const probs = ctx.problemsFor?.(lastId(id));
      const key = `${content(id).stamp}|${r.x},${r.y},${r.w},${r.h}|${sel.has(id) ? (sel.size === 1 ? 2 : 1) : 0}|${lod}|${marks.nodes.get(id) || ''}|${layout()[id]?.fill || ''}|${probs?.length ? `${worst(probs)}${probs.length}:${probs.map((p) => p.message).join('|')}` : ''}`;
      const b = built.get(id);
      if (b && b.key === key) continue;
      const g = buildNode(id, r, lod);
      const parent = content(id).content.under ? underG : nodesG;
      if (b && b.g.parentNode === parent) b.g.replaceWith(g);
      else { b?.g.remove(); if (parent === underG) insertUnder(g, content(id).content.depth || 0); else parent.append(g); }
      built.set(id, { g, key });
    }

    // lines: drawn when either end is in view
    const geomKey = routeCache.key;
    const routes = routeCache.routes.filter((rt) => visible.has(rt.edge.from) || visible.has(rt.edge.to));
    const selectedEl = ctx.selected();
    const showRoles = (K.labelsOn ? K.labelsOn(d) : d.props.showRoles !== false) && !lod;
    const shapes = d.layout?.lines || {};
    const eKey = `${geomKey}|${selectedEl}|${lod}|${routes.length}|${routes.length ? routes[0].edge.id + routes[routes.length - 1].edge.id : ''}|${marksStamp}|${d.layout?.lines ? JSON.stringify(d.layout.lines) : ''}|${lineDrag ? JSON.stringify(lineDrag) : ''}`;
    const parts = [];
    const allPts = eKey !== edgesKey ? routes.map((rt) => shapedPoints(rt)) : [];
    const hopsOf = eKey !== edgesKey ? bridgePoints(allPts) : [];
    if (eKey !== edgesKey) for (const [ri, rt] of routes.entries()) {
      const pts = allPts[ri], dPath = pathData(pts, 6, hopsOf[ri]);
      const on = rt.edge.element === selectedEl;
      // a label, moved by hand if it was; labels can be dragged, and double-clicking one puts it back
      const shape = shapes[rt.edge.id];
      const off = lineDrag?.id === rt.edge.id && lineDrag.label ? lineDrag.label : { x: shape?.lx || 0, y: shape?.ly || 0 };
      const label = (/** @type {number} */ x, /** @type {number} */ y, /** @type {string} */ anchor, /** @type {string} */ cls, /** @type {string} */ text) =>
        `<text class="e-label${cls}" data-line="${esc(rt.edge.id)}" x="${x + off.x}" y="${y + off.y}" text-anchor="${anchor}">${text}</text>`;
      parts.push(`<path class="e-hit" data-el="${rt.edge.element}" data-line="${esc(rt.edge.id)}" d="${dPath}"/>`);
      const runE = marks.edges.get(rt.edge.element);
      parts.push(`<path class="edge ${rt.edge.kind}${rt.edge.cls ? ' ' + rt.edge.cls : ''}${rt.edge.dashed ? ' dashed' : ''}${runE ? ' run-' + runE : ''}${on ? ' sel' : ''}" d="${dPath}"/>`);
      const nTok = marks.tokens.get(rt.edge.element);
      if (nTok) {
        // a token: a dot on the middle of the line
        const p = along(pts, 0.5);
        parts.push(`<circle class="run-dotk" cx="${p.x}" cy="${p.y}" r="6.5"/>${nTok > 1 ? `<text class="run-count" x="${p.x}" y="${p.y + 3.5}">${nTok}</text>` : ''}`);
      }
      if (rt.edge.kind === 'composition') {
        const p = pts[0], u = { x: Math.sign(pts[1].x - p.x), y: Math.sign(pts[1].y - p.y) }, n = { x: -u.y, y: u.x };
        const q = (/** @type {number} */ a, /** @type {number} */ b) => `${p.x + u.x * a + n.x * b},${p.y + u.y * a + n.y * b}`;
        parts.push(`<polygon class="diamond${on ? ' sel' : ''}" points="${q(0, 0)} ${q(8, 5)} ${q(16, 0)} ${q(8, -5)}"/>`);
        if (showRoles && rt.edge.label) {
          const end = pts[pts.length - 1], side = rt.toSide;
          const [lx, ly, anchor] = side === 't' ? [end.x + 6, end.y - 6, 'start'] : side === 'b' ? [end.x + 6, end.y + 15, 'start'] : side === 'l' ? [end.x - 6, end.y - 6, 'end'] : [end.x + 6, end.y - 6, 'start'];
          parts.push(label(lx, ly, anchor, '', esc(ellipsize(rt.edge.label, 160, FONTS.label))));
        }
      } else if (rt.edge.kind === 'containment') {
        // ⊕ at the container end
        const p = pts[0], u = { x: Math.sign(pts[1].x - p.x), y: Math.sign(pts[1].y - p.y) }, n = { x: -u.y, y: u.x };
        const c = { x: p.x + u.x * 7, y: p.y + u.y * 7 };
        parts.push(`<circle class="contain${on ? ' sel' : ''}" cx="${c.x}" cy="${c.y}" r="7"/><path class="contain-x${on ? ' sel' : ''}" d="M${c.x - u.x * 7} ${c.y - u.y * 7} L${c.x + u.x * 7} ${c.y + u.y * 7} M${c.x - n.x * 7} ${c.y - n.y * 7} L${c.x + n.x * 7} ${c.y + n.y * 7}"/>`);
      } else if (rt.edge.kind === 'assoc') {
        // a plain line (an actor's association with a use case, a binding), labelled at its far end
        if (showRoles && rt.edge.label) {
          const end = pts[pts.length - 1], side = rt.toSide;
          const [lx, ly, anchor] = side === 't' ? [end.x + 6, end.y - 6, 'start'] : side === 'b' ? [end.x + 6, end.y + 15, 'start'] : side === 'l' ? [end.x - 6, end.y - 6, 'end'] : [end.x + 6, end.y - 6, 'start'];
          parts.push(label(lx, ly, anchor, ' bind', esc(ellipsize(rt.edge.label, 140, FONTS.label))));
        }
      } else if (rt.edge.kind === 'dependency' || rt.edge.kind === 'flow') {
        const q = pts[pts.length - 1], a = pts[pts.length - 2];
        const u = { x: Math.sign(q.x - a.x), y: Math.sign(q.y - a.y) }, n = { x: -u.y, y: u.x };
        parts.push(`<path class="arrow${rt.edge.cls ? ' ' + rt.edge.cls : ''}${runE ? ' run-' + runE : ''}${on ? ' sel' : ''}" d="M${q.x - u.x * 11 + n.x * 6} ${q.y - u.y * 11 + n.y * 6} L${q.x} ${q.y} L${q.x - u.x * 11 - n.x * 6} ${q.y - u.y * 11 - n.y * 6}"/>`);
        if (showRoles && rt.edge.label) {
          // on the longest segment, beside the line
          let bi = 1, bl = -1;
          for (let i = 1; i < pts.length; i++) { const l = Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y); if (l > bl) { bl = l; bi = i; } }
          const s0 = pts[bi - 1], s1 = pts[bi], mx = (s0.x + s1.x) / 2, my = (s0.y + s1.y) / 2;
          const vertical = s0.x === s1.x;
          const text = esc(ellipsize(rt.edge.label, vertical ? 160 : Math.max(90, bl - 16), FONTS.label));
          parts.push(vertical ? label(mx + 6, my + 4, 'start', ' dep', text) : label(mx, my - 6, 'middle', ' dep', text));
        }
      } else {
        const q = pts[pts.length - 1], a = pts[pts.length - 2];
        const u = { x: Math.sign(q.x - a.x), y: Math.sign(q.y - a.y) }, n = { x: -u.y, y: u.x };
        parts.push(`<polygon class="triangle${on ? ' sel' : ''}" points="${q.x},${q.y} ${q.x - u.x * 13 + n.x * 7.5},${q.y - u.y * 13 + n.y * 7.5} ${q.x - u.x * 13 - n.x * 7.5},${q.y - u.y * 13 - n.y * 7.5}"/>`);
      }
    }
    if (eKey !== edgesKey) { edgesG.innerHTML = parts.join(''); edgesKey = eKey; }

    // guides and lasso
    const ov = [];
    for (const gl of guides) ov.push(`<line class="guide" x1="${gl.x1}" y1="${gl.y1}" x2="${gl.x2}" y2="${gl.y2}"/>`);
    if (lasso) ov.push(`<rect class="lasso" x="${lasso.x}" y="${lasso.y}" width="${lasso.w}" height="${lasso.h}"/>`);
    if (linking) {
      const a = rectOf(linking.from);
      ov.push(`<path class="link-ghost${linking.ok === false ? ' bad' : ''}" d="M${a.x + a.w / 2} ${a.y + a.h / 2} L${linking.at.x} ${linking.at.y}"/>`);
      if (linking.over) { const b = rectOf(linking.over); ov.push(`<rect class="link-target${linking.ok ? '' : ' bad'}" x="${b.x - 4}" y="${b.y - 4}" width="${b.w + 8}" height="${b.h + 8}" rx="13"/>`); }
    }
    overlayG.innerHTML = ov.join('');
    lastRenderMs = performance.now() - t0;
  }

  // ---------- camera ----------
  /** @param {number} k @param {{ x: number, y: number }} [at] screen point that stays still */
  function zoomTo(k, at) {
    const { w, h: hh } = size();
    const p = at || { x: w / 2, y: hh / 2 };
    const before = toWorld(p.x, p.y);
    cam.k = Math.min(MAX_K, Math.max(MIN_K, k));
    cam.x = before.x - p.x / cam.k; cam.y = before.y - p.y / cam.k;
    invalidate();
  }
  /** @param {number} f */
  const zoomBy = (f) => zoomTo(cam.k * f);
  /** @param {boolean} [opening] the diagram has just been opened */
  function fitNow(opening = false) {
    const ids = shownIds();
    const { w, h: hh } = size();
    if (!ids.length) { cam.x = -40; cam.y = -40; cam.k = 1; return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of ids) { const r = rectOf(id); x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h); }
    const pad = 48;
    cam.k = Math.min(1.25, Math.max(MIN_K, Math.min((w - pad * 2) / (x1 - x0), (hh - pad * 2) / (y1 - y0))));
    cam.x = (x0 + x1) / 2 - w / 2 / cam.k; cam.y = (y0 + y1) / 2 - hh / 2 / cam.k;
    if (opening && cam.k < READABLE) {
      // opening a big diagram: start where its text is readable, at its top left, rather than shrinking it all
      cam.k = READABLE;
      cam.x = Math.min((x0 + x1) / 2 - w / 2 / cam.k, x0 - pad / cam.k); cam.y = y0 - pad / cam.k;
    }
  }
  function fit() { fitNow(); invalidate(); }

  // ---------- selection ----------
  /** @param {Set<string>} next @param {boolean} [tell] */
  function setSel(next, tell = true) {
    sel = next;
    invalidate();
    if (tell) {
      const primary = sel.size ? [...sel][sel.size - 1] : null;
      ctx.select(primary ? lastId(primary) : null);
      if (primary) live.textContent = sel.size > 1 ? `${sel.size} blocks selected` : `Selected ${elOf(primary)?.name}`;
    }
  }
  /** Keep the canvas selection in step with the browser and inspector. @param {string | null} id */
  function syncSelection(id) {
    const key = id && (layout()[id] ? id : Object.keys(layout()).find((k) => lastId(k) === id));
    if (id && key) { if (!sel.has(key)) { sel = new Set([key]); revealIfHidden(key); } }
    else if (sel.size && (!id || ![...sel].some((k) => lastId(k) === id))) sel = new Set();
    invalidate();
  }
  /** Pan so a box is in view. @param {string} id */
  function revealIfHidden(id) {
    const r = rectOf(id), { w, h: hh } = size();
    const sx = (r.x - cam.x) * cam.k, sy = (r.y - cam.y) * cam.k;
    if (sx < 0 || sy < 0 || sx + r.w * cam.k > w || sy + r.h * cam.k > hh) { cam.x = r.x + r.w / 2 - w / 2 / cam.k; cam.y = r.y + r.h / 2 - hh / 2 / cam.k; }
  }

  // ---------- editing ----------
  /** Commit positions. @param {string} label @param {Record<string, Rect | null>} patch */
  const commit = (label, patch) => ctx.edit(label, (tx) => { tx.place(diagramId, patch); K.afterPlace?.(model, tx, diagram(), Object.keys(patch).filter((k) => patch[k])); });

  /** A free spot near a point, so new boxes never land on top of others. @param {number} x @param {number} y @param {number} w @param {number} hh */
  function freeSpot(x, y, w, hh) {
    const others = shownIds().map(rectOf);
    const base = { x: Math.round(x / GRID) * GRID, y: Math.round(y / GRID) * GRID, w, h: hh };
    const free = (/** @type {Rect} */ r) => !others.some((o) => overlaps({ x: r.x - 20, y: r.y - 20, w: r.w + 40, h: r.h + 40 }, o));
    if (free(base)) return base;
    // search outward in rings, nearest spots first
    for (let ring = 1; ring <= 40; ring++) {
      const step = ring * 40;
      for (const [dx, dy] of [[0, 1], [1, 0], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const r = { ...base, x: base.x + dx * step, y: base.y + dy * step };
        if (free(r)) return r;
      }
    }
    return base;
  }

  /** Add a new element, at a point on the diagram (default: the middle of the view). @param {string} kind @param {Record<string, any>} [props] @param {{ x: number, y: number }} [at] */
  function addNew(kind, props, at) {
    const d = diagram();
    if (!d) return;
    const layerPkg = model.layers().find((l) => l.layer === (ELEMENTS[kind].defaultLayer || K.addLayer))?.id;
    const owner = K.ownerFor ? K.ownerFor(model, d, kind, [...sel]) : d.owner && model.canCreate(d.owner, kind) && model.layerOf(d.owner) === ELEMENTS[kind].defaultLayer ? d.owner : layerPkg;
    if (!owner) { toast(`A ${kindName(kind, ctx.notation()).toLowerCase()} cannot be added here`, true); return; }
    const { w, h: hh } = size();
    const c = at || toWorld(w / 2, hh / 2);
    const sz = K.newSize?.(kind, props) || { w: kind === 'requirement' ? 240 : 180, h: 60 };
    let id = '';
    if (!ctx.edit(`New ${kindName(kind, 'sysml').toLowerCase()}`, (tx) => {
      id = tx.create(kind, { owner, props: { ...ctx.newProps?.(kind, owner), ...props } });
      // placed where you clicked (so it can land inside a lane or a state), or in free space
      const r = at ? { x: Math.round((c.x - sz.w / 2) / GRID) * GRID, y: Math.round((c.y - sz.h / 2) / GRID) * GRID, w: sz.w, h: sz.h } : freeSpot(c.x - sz.w / 2, c.y - sz.h / 2, sz.w, sz.h);
      tx.place(diagramId, { [id]: r });
      K.afterPlace?.(model, tx, diagram(), [id]);
    })) return;
    setSel(new Set([id]));
    render();
    revealIfHidden(id); render();
    if (!K.noRename?.(elOf(id))) startRename(id);
  }
  // ---------- quick-add, Tab for the next one, and dragging out to create ----------
  /** Where a new element of a kind goes in the model, or null. @param {string} kind */
  function newOwner(kind) {
    const d = diagram();
    if (!d) return null;
    const layerPkg = model.layers().find((l) => l.layer === (ELEMENTS[kind].defaultLayer || K.addLayer))?.id || null;
    return K.ownerFor ? K.ownerFor(model, d, kind, [...sel]) : d.owner && model.canCreate(d.owner, kind) && model.layerOf(d.owner) === ELEMENTS[kind].defaultLayer ? d.owner : layerPkg;
  }
  /** What can be made by typing or dragging out: the palette's element tools, with their variants. @returns {import('./quickadd.js').Choice[]} */
  function quickChoices() {
    const d = diagram();
    /** @type {import('./quickadd.js').Choice[]} */
    const out = [];
    if (!d || K.kind === 'par') return out;
    for (const a of K.add) {
      if (a.create) continue;
      if (a.menu) {
        const list = a.menu(model, d, ctx.notation());
        if (list && list.length && list.every((/** @type {any} */ it) => it.props && !it.place)) for (const it of list) out.push({ kind: it.kind || a.kind, label: it.label, props: it.props });
        continue;
      }
      out.push({ kind: a.kind, label: a.kind === 'action' ? 'Action' : a.label, props: a.props });
    }
    return out;
  }
  /**
   * Inside a transaction: make an element and show it around a point (its middle).
   * @param {any} tx @param {string} kind @param {string | undefined} name @param {Record<string, any> | undefined} props
   * @param {{ x: number, y: number }} c @param {boolean} free find free space near the point
   */
  function makeAt(tx, kind, name, props, c, free) {
    const owner = newOwner(kind);
    if (!owner) throw new ModelError(`A ${kindName(kind, ctx.notation()).toLowerCase()} cannot be added here`);
    const id = tx.create(kind, { owner, ...(name ? { name } : {}), props: { ...ctx.newProps?.(kind, owner), ...props } });
    const base = K.newSize?.(kind, props) || { w: kind === 'requirement' ? 240 : 180, h: 60 };
    // wide enough for a long typed name
    const sz = { w: Math.max(base.w, Math.min(360, Math.ceil(((name || '').length * 8 + 40) / GRID) * GRID)), h: base.h };
    const r = free ? freeSpot(c.x - sz.w / 2, c.y - sz.h / 2, sz.w, sz.h) : { x: Math.round((c.x - sz.w / 2) / GRID) * GRID, y: Math.round((c.y - sz.h / 2) / GRID) * GRID, w: sz.w, h: sz.h };
    tx.place(diagramId, { [id]: r });
    K.afterPlace?.(model, tx, diagram(), [id]);
    return id;
  }
  /** Relate two boxes by a link kind (a relationship, or a flow or transition). @param {any} tx @param {string} k @param {string} a @param {string} b */
  const linkIn = (tx, k, a, b) => (K.makeLink ? K.makeLink(model, tx, diagram(), k, a, b) : tx.link(k, a, b));
  /** Select what was made and show it. @param {string[]} ids @param {boolean} [rename] */
  function selectMade(ids, rename = false) {
    const shown = ids.filter((x) => layout()[x]);
    setSel(new Set(shown.length ? [shown[shown.length - 1]] : []));
    render();
    if (shown.length) { revealIfHidden(shown[shown.length - 1]); render(); }
    if (rename && shown.length === 1 && !K.noRename?.(elOf(shown[0]))) startRename(shown[0]);
  }
  const lc = (/** @type {string} */ x) => x.trim().toLowerCase();

  /** Add what was typed (see quickadd.js), around a point. Returns false to keep the field open. @param {string} text @param {{ x: number, y: number }} at */
  function quickAdd(text, at) {
    const res = parseQuick(text, { diagram: K.kind, choices: quickChoices() });
    if (res.error) { toast(res.error, true); return false; }
    const block = [...sel].map((x) => elOf(x)).find((e) => e?.kind === 'partDef');
    /** @type {string[]} */
    const made = [];
    let x = at.x;
    const one = res.items.length === 1 ? res.items[0] : null;
    const label = one ? (one.part ? `Add part ${one.name}` : `New ${kindName(one.kind, 'sysml').toLowerCase()} ${one.name}`) : `Add ${res.items.length} elements`;
    /** A block by name, or a new one next to `near` (shown on the diagram either way). @param {any} tx @param {string} name @param {Rect} near @param {number} dy */
    const blockNamed = (tx, name, near, dy) => {
      let id = model.byKind('partDef').find((b) => lc(b.name) === lc(name))?.id;
      if (!id) {
        const owner = block?.owner && model.canCreate(block.owner, 'partDef') ? block.owner : newOwner('partDef');
        if (!owner) throw new ModelError('A block cannot be added here');
        id = tx.create('partDef', { owner, name });
      }
      if (!layout()[id]) tx.place(diagramId, { [id]: freeSpot(near.x, near.y + dy, Math.max(180, Math.min(360, name.length * 8 + 40)), 60) });
      return id;
    };
    const ok = ctx.edit(label, (tx) => {
      for (const it of res.items) {
        if (it.part) {
          if (!block) throw new ModelError('Select the block to add the part to, then type it again');
          const br = rectOf(block.id);
          const type = blockNamed(tx, it.part.type, br, br.h + 90);
          tx.create('part', { owner: block.id, name: it.name, props: { type, multiplicity: it.part.multiplicity } });
          made.push(type);
          continue;
        }
        const id = makeAt(tx, it.kind, it.name, it.props, { x, y: at.y }, true);
        x = (layout()[id]?.x ?? x) + (layout()[id]?.w ?? 180) + 40 + (layout()[id]?.w ?? 180) / 2;
        if (it.parent) {
          const pr = blockNamed(tx, it.parent, /** @type {Rect} */ (layout()[id]), -150);
          if (!model.canLink('generalize', id, pr)) throw new ModelError(`${it.name} cannot specialize ${it.parent}`);
          tx.link('generalize', id, pr);
        }
        made.push(id);
      }
    });
    if (!ok) return false;
    selectMade(made);
    if (one?.part) toast(`${block?.name} now has ${one.name} : ${one.part.type}${one.part.multiplicity !== '1' ? ` [${one.part.multiplicity}]` : ''}`);
    return true;
  }
  /** @type {HTMLElement | null} */
  let quickBox = null;
  function closeQuick() { quickBox?.remove(); quickBox = null; }
  /** Open the quick-add field at a point on the diagram, with what was typed so far. @param {{ x: number, y: number }} at @param {string} [initial] */
  function openQuick(at, initial = '') {
    const choices = quickChoices();
    if (!choices.length || ctx.offscreen) return;
    closeQuick();
    const sx = (at.x - cam.x) * cam.k, sy = (at.y - cam.y) * cam.k;
    const placeholder = K.kind === 'bdd' ? 'Block name, or part : Type [n]' : K.kind === 'req' ? 'Requirement name, or Name: text' : `${choices[0].label} name`;
    const input = h('input', { class: 'qadd-in', type: 'text', value: initial, placeholder, 'aria-label': 'Add by typing', spellcheck: 'false', autocomplete: 'off', maxlength: 2000 });
    const box = h('div', { class: 'qadd', style: { left: `${Math.max(8, Math.min(sx - 20, stage.clientWidth - 380))}px`, top: `${Math.max(8, Math.min(sy - 18, stage.clientHeight - 90))}px` } },
      input, h('div', { class: 'qadd-help' }, `Enter adds · Esc cancels · ${quickHelp(K.kind, choices)}`));
    let busy = false;
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); busy = true; const done = quickAdd(input.value, at); busy = false; if (done) { closeQuick(); stage.focus({ preventScroll: true }); } else input.focus(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); closeQuick(); stage.focus({ preventScroll: true }); }
    });
    input.addEventListener('blur', () => setTimeout(() => { if (!busy && quickBox === box && document.activeElement !== input) closeQuick(); }, 0));
    box.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    stage.append(box);
    quickBox = box;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  /** Tab: the next one. A new box of the same kind beside the selected one (below it, and joined by a flow or transition, in activities and state machines), named at once. @param {string} id */
  function addNext(id) {
    const e = elOf(id);
    if (!e) return;
    const choices = quickChoices();
    // the same variant (a decision stays a decision); after a start or an end node, a step
    const same = choices.find((c) => c.kind === e.kind && (!c.props || Object.entries(c.props).every(([k, v]) => e.props[k] === v)));
    const pseudo = (e.kind === 'controlNode') || (e.kind === 'state' && e.props.stateKind && e.props.stateKind !== 'normal');
    const pick = pseudo ? choices.find((c) => !c.props) : same || choices.find((c) => c.kind === e.kind && !c.props);
    if (!pick) { toast(`Tab adds the next ${kindName(e.kind, ctx.notation()).toLowerCase()}: this one cannot have one here`); return; }
    const r = rectOf(id);
    const down = K.kind === 'act' || K.kind === 'stm';
    const size = K.newSize?.(pick.kind, pick.props) || { w: 180, h: 60 };
    const c = down ? { x: r.x + r.w / 2, y: r.y + r.h + 70 + size.h / 2 } : { x: r.x + r.w + 60 + size.w / 2, y: r.y + size.h / 2 };
    let made = '';
    if (!ctx.edit(`New ${kindName(pick.kind, 'sysml').toLowerCase()}`, (tx) => {
      made = makeAt(tx, pick.kind, undefined, pick.props, c, true);
      if (down) { const ks = K.linkKinds(model, id, made); if (ks.length) linkIn(tx, ks[0], id, made); }
    })) return;
    selectMade([made], true);
  }

  /** A marker thrown to roll back a trial transaction. */
  const PROBE = {};
  /**
   * What dragging out of a box onto empty space can make: each new element that can be related
   * to it, and how (either way). Each is tried in a transaction that is rolled back.
   * @param {string} from
   * @returns {{ label: string, run: (at: { x: number, y: number }) => void }[]}
   */
  function dragOutOptions(from) {
    const n = ctx.notation();
    const src = elOf(from);
    if (!src) return [];
    /** @type {{ label: string, run: (at: { x: number, y: number }) => void }[]} */
    const out = [];
    const finish = (/** @type {string} */ label, /** @type {(tx: any, at: { x: number, y: number }) => string} */ make, /** @param {{ x: number, y: number }} at */ at) => {
      let id = '';
      if (ctx.edit(label, (tx) => { id = make(tx, at); })) selectMade([id], true);
    };
    if (K.kind === 'bdd' && src.kind === 'partDef') {
      out.push({
        label: `A new block, as a part of ${src.name}`,
        run: (at) => finish('New part block', (tx) => {
          const b = makeAt(tx, 'partDef', undefined, undefined, at, false);
          const nm = /** @type {string} */ (model.get(b)?.name);
          tx.create('part', { owner: src.id, name: nm.charAt(0).toLowerCase() + nm.slice(1).replace(/\s+/g, ''), props: { type: b } });
          return b;
        }, at),
      });
    }
    for (const c of quickChoices()) {
      /** @type {string[]} */
      let fwd = [], rev = [];
      try {
        model.transact('Try', (tx) => {
          const id = makeAt(tx, c.kind, undefined, c.props, { x: -1e6, y: -1e6 }, false);
          fwd = K.linkKinds(model, from, id); rev = K.linkKinds(model, id, from);
          throw PROBE;
        });
      } catch (e) { if (e !== PROBE && !(e instanceof ModelError)) throw e; }
      // the palette's own word (an activity's "Action", a "Fork"), in lower case
      const what = c.label.toLowerCase();
      // flows and transitions read as arrows; relationships as sentences
      const fwdLabel = (/** @type {string} */ k) => (K.linkLabel ? `${src.name} → a new ${what} (${linkName(k)})` : `${src.name} ${linkVerb(k, n)} a new ${what}`);
      const revLabel = (/** @type {string} */ k) => (K.linkLabel ? `A new ${what} → ${src.name} (${linkName(k)})` : `A new ${what} that ${linkVerb(k, n)} ${src.name}`);
      for (const k of fwd) out.push({ label: fwdLabel(k), run: (at) => finish(`Add ${linkName(k)}`, (tx, p) => { const id = makeAt(tx, c.kind, undefined, c.props, p, false); linkIn(tx, k, from, id); return id; }, at) });
      for (const k of rev) if (!(K.makeLink && fwd.includes(k))) out.push({ label: revLabel(k), run: (at) => finish(`Add ${linkName(k)}`, (tx, p) => { const id = makeAt(tx, c.kind, undefined, c.props, p, false); linkIn(tx, k, id, from); return id; }, at) });
    }
    return out;
  }
  /** Show what a drag out of a box can make, where it was let go. @param {string} from @param {{ x: number, y: number }} at @param {PointerEvent} ev */
  function dragOutMenu(from, at, ev) {
    const opts = dragOutOptions(from);
    if (!opts.length) { toast(`Nothing new can be related to ${elOf(from)?.name} here`); return; }
    const sb = stage.getBoundingClientRect();
    const anchor = h('div', { class: 'menu-anchor', style: { left: `${ev.clientX - sb.left}px`, top: `${ev.clientY - sb.top}px` } });
    stage.append(anchor);
    popupMenu(anchor, opts.slice(0, 24).map((o) => ({ label: o.label, run: () => o.run(at) })), { title: 'Make and connect' });
    setTimeout(() => anchor.remove(), 0);
  }

  /** Show an element that is already in the model (a lane's block, say). @param {string} id */
  function placeExisting(id) {
    if (layout()[id]) { setSel(new Set([id])); revealIfHidden(id); invalidate(); return; }
    const e = elOf(id);
    const { w, h: hh } = size();
    const c = toWorld(w / 2, hh / 2);
    const sz = K.dropSize?.(model, diagram(), e, (/** @type {string} */ x) => rectOf(x), shownIds()) || content(id).min;
    if (commit(`Show ${e?.name}`, { [id]: sz.x !== undefined ? sz : freeSpot(c.x - sz.w / 2, c.y - sz.h / 2, Math.max(sz.w, 60), sz.h) })) setSel(new Set([id]));
  }

  /** Show related elements: for blocks, types of parts and generalizations either way. */
  function addRelated() {
    const from = sel.size ? [...sel] : shownIds();
    if (!from.length) { toast(`Select ${K.kind === 'req' ? 'an element' : 'a block'} first, or add one`); return; }
    /** @type {Record<string, Rect>} */
    const patch = {};
    const taken = new Set(shownIds());
    for (const id of from) {
      const r = rectOf(id);
      const rel = K.related(model, id);
      const below = [...new Set(rel.below)].filter((x) => !taken.has(x) && canShow(model.get(x)));
      const above = [...new Set(rel.above)].filter((x) => !taken.has(x) && canShow(model.get(x)));
      const place = (/** @type {string[]} */ list, /** @type {number} */ y) => {
        let x = r.x + r.w / 2 - (list.length * 220) / 2;
        for (const t of list) {
          if (taken.has(t)) continue;
          const nat = naturalSize(K.nodeContent(model, /** @type {any} */ (model.get(t)), /** @type {any} */ (diagram()), ctx.notation()));
          const spot = freeSpot(x, y, Math.max(180, nat.w), nat.h);
          patch[t] = spot; taken.add(t);
          x = spot.x + spot.w + 40;
        }
      };
      place(below, r.y + r.h + 90); place(above, r.y - 180);
    }
    if (!Object.keys(patch).length) { toast('Everything related is already shown'); return; }
    commit('Add related', patch);
    const nAdded = Object.keys(patch).length;
    toast(`Added ${nAdded} related ${K.kind === 'req' ? 'element' : 'block'}${nAdded > 1 ? 's' : ''}`);
  }

  /**
   * Boxes glide from where they were to where they are now (after Tidy layout), and the lines,
   * already routed to the new places, fade in. Nothing moves if the system asks for less motion.
   * @param {Map<string, Rect>} before
   */
  function glide(before) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    requestAnimationFrame(() => {
      /** @type {SVGGElement[]} */
      const moving = [];
      for (const [id, old] of before) {
        const g = /** @type {SVGGElement | undefined} */ (built.get(id)?.g), now = rectOf(id);
        if (!g || (Math.abs(old.x - now.x) < 1 && Math.abs(old.y - now.y) < 1)) continue;
        g.style.transition = 'none';
        g.style.transform = `translate(${old.x}px, ${old.y}px)`;
        moving.push(g);
        g.dataset.to = `translate(${now.x}px, ${now.y}px)`;
      }
      if (!moving.length) return;
      edgesG.style.transition = 'none'; edgesG.style.opacity = '0';
      void svg.getBoundingClientRect();
      for (const g of moving) { g.style.transition = 'transform 320ms cubic-bezier(.2, .8, .2, 1)'; g.style.transform = g.dataset.to || ''; }
      edgesG.style.transition = 'opacity 240ms ease 200ms'; edgesG.style.opacity = '1';
      setTimeout(() => { for (const g of moving) { g.style.transition = ''; g.style.transform = ''; delete g.dataset.to; } edgesG.style.transition = ''; edgesG.style.opacity = ''; }, 520);
    });
  }

  /** Auto-layout everything. */
  function tidy() {
    const ids = shownIds();
    if (!ids.length) return;
    // boxes grow to show their full text (never shrink: a user may have made one wider on purpose)
    const nodes = ids.map((id) => { const r = rectOf(id); return { id, w: Math.max(r.w, Math.ceil(content(id).min.w / GRID) * GRID), h: r.h }; });
    const edges = K.edgesFor(model, new Set(ids)).map((/** @type {any} */ e) => ({ from: e.from, to: e.to, kind: e.kind }));
    /** @type {Record<string, Rect>} */
    let patch = {};
    if (K.tidy) patch = K.tidy(model, diagram(), nodes.map((n) => ({ ...n, h: Math.max(layout()[n.id].h, minH(n.id, n.w)) })), edges);
    else {
      const pos = layered(nodes, /** @type {any} */ (edges));
      for (const n of nodes) { const p = pos.get(n.id); if (p) patch[n.id] = { x: p.x, y: p.y, w: n.w, h: layout()[n.id].h }; }
    }
    // tidying routes every line afresh, so lines shaped by hand go back to automatic
    const lines = diagram()?.layout?.lines;
    const before = new Map(ids.map((id) => [id, rectOf(id)]));
    ctx.edit('Tidy layout', (tx) => {
      tx.place(diagramId, patch);
      K.afterPlace?.(model, tx, diagram(), Object.keys(patch).filter((k) => patch[k]));
      if (lines) tx.shape(diagramId, Object.fromEntries(Object.keys(lines).map((k) => [k, null])));
    });
    fit();
    glide(before);
  }

  /** Align, space or size the selected boxes (what moves with a box, like a state's insides, moves too). @param {import('./arrange.js').ArrangeOp} op */
  function arrangeSel(op) {
    const keys = [...sel].filter((id) => layout()[id]);
    const def = ARRANGE.find((a) => a.id === op);
    if (!def || keys.length < def.min) { toast(`Select ${def?.min || 2} or more boxes first`); return; }
    const boxes = new Map(keys.map((id) => [id, rectOf(id)]));
    const moved = arrange(op, boxes, { grid: GRID });
    if (!Object.keys(moved).length) { toast('Already lined up'); return; }
    /** @type {Record<string, Rect>} */
    const patch = {};
    for (const [id, r] of Object.entries(moved)) {
      const o = layout()[id], b = /** @type {Rect} */ (boxes.get(id));
      patch[id] = { ...o, x: r.x, y: r.y, w: r.w, h: r.h === b.h ? o.h : r.h };
      const dx = r.x - b.x, dy = r.y - b.y;
      if ((dx || dy) && K.dragsWith) for (const c of K.dragsWith(model, diagram(), id, (/** @type {string} */ q) => rectOf(q), shownIds())) {
        if (c === id || sel.has(c) || patch[c]) continue;
        const cr = layout()[c]; if (cr) patch[c] = { ...cr, x: cr.x + dx, y: cr.y + dy };
      }
    }
    commit(def.label, patch);
  }
  /** @param {HTMLElement} anchor */
  function arrangeMenuAt(anchor) { popupMenu(anchor, arrangeMenu([...sel].filter((id) => layout()[id]).length, arrangeSel), { title: 'Arrange the selection' }); }

  /** @param {HTMLElement} anchor */
  function viewMenu(anchor) {
    const d = diagram();
    if (!d) return;
    const flags = /** @type {[string, string][]} */ ([...K.flags, ...('showTags' in (ELEMENTS[d.kind]?.props || {}) && !K.flags.some((/** @type {any} */ f) => f[0] === 'showTags') ? [['showTags', 'Stereotypes and tagged values']] : [])]);
    popupMenu(anchor, [...flags.map(([k, label]) => ({
      label, hint: d.props[k] !== false ? 'on' : 'off',
      run: () => ctx.edit(`${d.props[k] !== false ? 'Hide' : 'Show'} ${label.toLowerCase()}`, (tx) => tx.setProps(diagramId, { [k]: d.props[k] === false })),
    })), ...(d.layout?.lines ? [/** @type {const} */ ('sep'), { label: 'Make every line automatic again', run: () => ctx.edit('Straighten every line', (tx) => tx.shape(diagramId, Object.fromEntries(Object.keys(d.layout?.lines || {}).map((k) => [k, null])))) }] : []), ...presetItems(ctx, d)], { title: 'This diagram shows' });
  }

  function removeFromView() {
    if (!sel.size) return;
    const n = sel.size;
    /** @type {Record<string, null>} */
    const patch = {};
    for (const id of sel) patch[id] = null;
    if (commit(n > 1 ? `Remove ${n} blocks from the diagram` : 'Remove from the diagram', patch)) {
      setSel(new Set());
      toast(`Removed from the diagram (still in the model). ${formatKeys('Mod+Z')} to undo.`);
    }
  }
  function deleteFromModel() {
    if (!sel.size) return;
    const ids = [...sel];
    const names = ids.map((id) => elOf(id)?.name).join(', ');
    if (ctx.edit(ids.length > 1 ? `Delete ${ids.length} blocks` : `Delete ${names}`, (tx) => ids.forEach((id) => { if (elOf(id)) tx.remove(lastId(id)); }))) {
      setSel(new Set());
      toast(`Deleted ${names} from the model. ${formatKeys('Mod+Z')} to undo.`);
    }
  }

  // ---------- rename in place ----------
  /** @param {string} id */
  function startRename(id) {
    const e = elOf(id);
    if (!e) return;
    const r = rectOf(id);
    const input = h('input', { class: 'drename', type: 'text', value: e.name, 'aria-label': 'Name', maxlength: 500 });
    Object.assign(input.style, { left: `${(r.x - cam.x) * cam.k + 8}px`, top: `${(r.y + 22 - cam.y) * cam.k}px`, width: `${Math.max(120, (r.w - 16) * cam.k)}px` });
    let done = false;
    const finish = (/** @type {boolean} */ ok) => {
      if (done) return; done = true; input.remove();
      const v = input.value.trim();
      if (ok && v && v !== e.name) ctx.edit('Rename', (tx) => tx.rename(e.id, v));
      stage.focus();
    };
    input.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    stage.append(input);
    input.focus(); input.select();
  }

  // ---------- pointer ----------
  /**
   * @type {null | { mode: 'move', start: { x: number, y: number }, orig: Map<string, Rect>, moved: boolean }
   *  | { mode: 'resize', id: string, handle: string, start: { x: number, y: number }, orig: Rect }
   *  | { mode: 'lasso', start: { x: number, y: number }, additive: boolean, base: Set<string> }
   *  | { mode: 'pan', sx: number, sy: number, cx: number, cy: number }
   *  | { mode: 'click-edge', el: string, line?: string, start?: { x: number, y: number } }
   *  | { mode: 'segment', id: string, base: { x: number, y: number }[], seg: number, start: { x: number, y: number }, el: string }
   *  | { mode: 'label', id: string, start: { x: number, y: number }, base: { x: number, y: number }, moved: boolean }
   *  | { mode: 'link' }}
   */
  let drag = null;

  stage.addEventListener('pointerdown', (ev) => {
    if (ev.target instanceof HTMLInputElement) return;
    stage.focus({ preventScroll: true });
    const t = /** @type {Element} */ (ev.target);
    const w = eventWorld(ev);
    if (ev.button === 1 || (ev.button === 0 && spaceDown)) {
      drag = { mode: 'pan', sx: ev.clientX, sy: ev.clientY, cx: cam.x, cy: cam.y };
      stage.classList.add('panning');
    } else if (ev.button !== 0) return;
    else if (linking?.pending) {
      // the second click of a relationship tool: the target
      const over = boxAt(w);
      if (over && over !== linking.from) { linking.pending = false; drag = { mode: 'link' }; trackLink(ev, w); }
      else { linking = null; tip.hidden = true; invalidate(); return; }
    }
    else if (tool?.item.type === 'place') {
      ev.preventDefault(); // keep focus off the canvas: the new box's name field takes it
      const t2 = tool;
      addNew(/** @type {string} */ (t2.kind), t2.props, w);
      if (!t2.sticky) armTool(null);
      return;
    }
    else if (tool?.item.type === 'link') {
      const node = t.closest('.node');
      if (!node) return;
      linking = { from: /** @type {string} */ (/** @type {HTMLElement} */ (node).dataset.id), at: w, over: null, ok: null, kinds: [], only: tool.link };
      drag = { mode: 'link' };
    }
    else if (t.closest('[data-badge]') && ctx.showProblems) {
      ctx.showProblems(/** @type {string} */ (/** @type {SVGElement} */ (t.closest('[data-badge]')).dataset.badge));
      return;
    }
    else if (t.closest('[data-link]')) {
      const from = /** @type {string} */ (/** @type {SVGElement} */ (t.closest('[data-link]')).dataset.link);
      linking = { from, at: w, over: null, ok: null, kinds: [] };
      drag = { mode: 'link' };
    } else if (t.closest('[data-handle]')) {
      const id = /** @type {string} */ (/** @type {HTMLElement} */ (t.closest('.node')).dataset.id);
      drag = { mode: 'resize', id, handle: /** @type {string} */ (/** @type {HTMLElement} */ (t.closest('[data-handle]')).dataset.handle), start: w, orig: rectOf(id) };
    } else if (t.closest('.node')) {
      const id = /** @type {string} */ (/** @type {HTMLElement} */ (t.closest('.node')).dataset.id);
      if (ev.shiftKey || ev.metaKey || ev.ctrlKey) {
        const next = new Set(sel); if (next.has(id)) next.delete(id); else next.add(id);
        setSel(next); drag = null; return;
      }
      if (!sel.has(id)) setSel(new Set([id]));
      const moving = new Set(sel);
      if (K.dragsWith) for (const x of sel) for (const y of K.dragsWith(model, diagram(), x, (/** @type {string} */ q) => rectOf(q), shownIds())) moving.add(y);
      drag = { mode: 'move', start: w, orig: new Map([...moving].map((x) => [x, rectOf(x)])), moved: false };
    } else if (t.closest('.e-label[data-line]')) {
      // drag a line's label to move it
      const id = /** @type {string} */ (/** @type {SVGElement} */ (t.closest('.e-label[data-line]')).dataset.line);
      const l = diagram()?.layout?.lines?.[id];
      drag = { mode: 'label', id, start: w, base: { x: l?.lx || 0, y: l?.ly || 0 }, moved: false };
    } else if (t.closest('.e-hit')) {
      const hitEl = /** @type {SVGElement} */ (t.closest('.e-hit'));
      drag = { mode: 'click-edge', el: /** @type {string} */ (hitEl.dataset.el), line: hitEl.dataset.line, start: w };
    } else {
      drag = { mode: 'lasso', start: w, additive: ev.shiftKey, base: new Set(ev.shiftKey ? sel : []) };
    }
    try { stage.setPointerCapture(ev.pointerId); } catch { /* a pointer that already ended */ }
  });

  /** Follow the pointer while relating two boxes. @param {PointerEvent} ev @param {{ x: number, y: number }} w */
  function trackLink(ev, w) {
    if (!linking) return;
    linking.at = w;
    const over = boxAt(w);
    linking.over = over && over !== linking.from ? over : null;
    linking.kinds = linking.over ? K.linkKinds(model, linking.from, linking.over) : [];
    if (linking.only && linking.only !== '*') linking.kinds = linking.kinds.filter((k) => k === linking?.only);
    linking.ok = linking.over ? linking.kinds.length > 0 : null;
    const n = ctx.notation();
    const a = elOf(linking.from)?.name || '', b = linking.over ? elOf(linking.over)?.name || '' : '';
    const sb = stage.getBoundingClientRect();
    if (linking.over) {
      tip.textContent = linking.ok
        ? `${a} ${linking.kinds.map((k) => linkVerb(k, n)).join(' / ')} ${b}`
        : alreadyLinked(linking.from, linking.over) ? `✕ ${a} and ${b} are already related` : `✕ ${a} cannot be related to ${b} ${linking.only && linking.only !== '*' ? `by ${linkName(linking.only).toLowerCase()}` : 'here'}`;
      tip.classList.toggle('bad', !linking.ok);
      tip.hidden = false;
    } else if (linking.pending) {
      tip.textContent = `Now click what ${a} relates to`;
      tip.classList.remove('bad');
      tip.hidden = false;
    } else tip.hidden = true;
    tip.style.left = `${ev.clientX - sb.left + 14}px`; tip.style.top = `${ev.clientY - sb.top + 16}px`;
    invalidate();
  }

  stage.addEventListener('pointermove', (ev) => {
    if (!drag) { if (linking?.pending) trackLink(ev, eventWorld(ev)); return; }
    const w = eventWorld(ev);
    const d = diagram();
    const snap = d?.props.snap !== false && !ev.altKey;
    if (drag.mode === 'pan') {
      cam.x = drag.cx - (ev.clientX - drag.sx) / cam.k; cam.y = drag.cy - (ev.clientY - drag.sy) / cam.k; invalidate();
    } else if (drag.mode === 'move') {
      let dx = w.x - drag.start.x, dy = w.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) * cam.k < 3) return;
      drag.moved = true;
      guides = [];
      if (snap) [dx, dy] = snapMove(drag.orig, dx, dy);
      override.clear();
      for (const [id, r] of drag.orig) override.set(id, { ...r, x: r.x + dx, y: r.y + dy });
      invalidate();
    } else if (drag.mode === 'resize') {
      const o = drag.orig;
      let nw = o.w, nh = o.h;
      if (drag.handle.includes('e')) nw = Math.max(BOX.minW - 40, o.w + w.x - drag.start.x);
      if (snap) { nw = Math.round((o.x + nw) / GRID) * GRID - o.x; }
      nw = Math.max(100, nw);
      if (drag.handle.includes('s')) nh = Math.max(minH(drag.id, nw), o.h + w.y - drag.start.y);
      if (snap) nh = Math.round((o.y + nh) / GRID) * GRID - o.y;
      override.set(drag.id, { x: o.x, y: o.y, w: nw, h: Math.max(minH(drag.id, nw), nh) });
      invalidate();
    } else if (drag.mode === 'click-edge' && drag.line && drag.start) {
      // a press on a line that starts to move becomes moving one of its segments
      if (Math.hypot(w.x - drag.start.x, w.y - drag.start.y) * cam.k < 4) return;
      const rt = routeOf(drag.line);
      if (!rt) return;
      const base = shapedPoints(rt).map((p) => ({ ...p }));
      drag = { mode: 'segment', id: drag.line, base, seg: nearestSegment(base, drag.start), start: drag.start, el: drag.el };
      lineDrag = { id: drag.id, pts: moveSegment(base, drag.seg, drag.start, w) };
      invalidate();
    } else if (drag.mode === 'segment') {
      lineDrag = { id: drag.id, pts: moveSegment(drag.base, drag.seg, drag.start, w) };
      invalidate();
    } else if (drag.mode === 'label') {
      if (!drag.moved && Math.hypot(w.x - drag.start.x, w.y - drag.start.y) * cam.k < 3) return;
      drag.moved = true;
      lineDrag = { id: drag.id, label: { x: drag.base.x + w.x - drag.start.x, y: drag.base.y + w.y - drag.start.y } };
      invalidate();
    } else if (drag.mode === 'link' && linking) {
      trackLink(ev, w);
    } else if (drag.mode === 'lasso') {
      lasso = { x: Math.min(drag.start.x, w.x), y: Math.min(drag.start.y, w.y), w: Math.abs(w.x - drag.start.x), h: Math.abs(w.y - drag.start.y) };
      const hit = new Set(drag.base);
      for (const id of shownIds()) if (overlaps(rectOf(id), lasso)) hit.add(id);
      sel = hit;
      invalidate();
    }
  });

  const endDrag = (/** @type {PointerEvent} */ ev) => {
    if (!drag) return;
    geomDirty = true;
    const d = drag; drag = null;
    stage.classList.remove('panning');
    if (d.mode === 'move') {
      if (d.moved) {
        /** @type {Record<string, Rect>} */
        const patch = {};
        for (const [id, r] of override) patch[id] = { ...r, h: layout()[id]?.h ?? r.h };
        override.clear(); guides = [];
        commit(d.orig.size > 1 ? `Move ${d.orig.size} blocks` : 'Move', patch);
      } else if (!ev.shiftKey && sel.size > 1) {
        const t = /** @type {Element} */ (ev.target).closest?.('.node');
        if (t) setSel(new Set([/** @type {string} */ (/** @type {HTMLElement} */ (t).dataset.id)]));
      }
    } else if (d.mode === 'resize') {
      const r = override.get(d.id);
      override.clear();
      if (r) commit('Resize', { [d.id]: r });
    } else if (d.mode === 'lasso') {
      const tiny = !lasso || (lasso.w * cam.k < 3 && lasso.h * cam.k < 3);
      lasso = null;
      if (tiny && !d.additive) setSel(new Set()); else setSel(sel);
    } else if (d.mode === 'click-edge') {
      setSel(new Set(), false);
      ctx.select(d.el);
    } else if (d.mode === 'segment') {
      const ld = lineDrag; lineDrag = null;
      if (ld?.pts) commitLine(d.id, { pts: ld.pts }, 'Move a line');
      setSel(new Set(), false);
      ctx.select(d.el);
    } else if (d.mode === 'label') {
      const ld = lineDrag; lineDrag = null;
      if (d.moved && ld?.label) commitLine(d.id, { label: ld.label }, 'Move a label');
      else { const rt = routeOf(d.id); if (rt) { setSel(new Set(), false); ctx.select(rt.edge.element); } }
    } else if (d.mode === 'link' && linking) {
      const l = linking; linking = null; tip.hidden = true;
      // a relationship tool, clicked on its source: wait for the target's click
      if (!l.over && l.only) { linking = { ...l, pending: true }; trackLink(ev, eventWorld(ev)); invalidate(); return; }
      // dragged from a box's handle onto empty space: make something there, already connected
      if (!l.over && !l.only) {
        const at = eventWorld(ev), fr = rectOf(l.from);
        const away = at.x < fr.x - 20 || at.x > fr.x + fr.w + 20 || at.y < fr.y - 20 || at.y > fr.y + fr.h + 20;
        if (away && !boxAt(at)) { invalidate(); dragOutMenu(l.from, at, ev); return; }
      }
      if (l.over && !l.kinds.length && l.only) toast(tip.textContent?.replace(/^✕ /, '') || 'Those cannot be related', true);
      if (l.over && l.kinds.length && tool && !tool.sticky) armTool(null);
      if (l.over && l.kinds.length) {
        const n = ctx.notation();
        const make = (/** @type {string} */ k) => {
          const to = /** @type {string} */ (l.over);
          let made = '';
          if (ctx.edit(`Add ${linkName(k)}`, (tx) => { made = K.makeLink ? K.makeLink(model, tx, diagram(), k, l.from, to) : tx.link(k, l.from, to); })) {
            if (K.makeLink && made) ctx.select(made);
            else toast(`${elOf(l.from)?.name} ${linkVerb(k, n)} ${elOf(to)?.name}`);
          }
        };
        if (l.kinds.length === 1) make(l.kinds[0]);
        else {
          const sb = stage.getBoundingClientRect();
          const anchor = h('div', { class: 'menu-anchor', style: { left: `${ev.clientX - sb.left}px`, top: `${ev.clientY - sb.top}px` } });
          stage.append(anchor);
          popupMenu(anchor, l.kinds.map((k) => ({ label: linkVerb(k, n), hint: K.linkLabel ? '' : RELATIONSHIPS[k].names[n], run: () => make(k) })), { title: `${elOf(l.from)?.name} …` });
          setTimeout(() => anchor.remove(), 0);
        }
      }
    }
    invalidate();
  };

  /** How a link kind reads ("satisfies", "then", "on takeoff →"). @param {string} k @param {import('../model/metamodel.js').Notation} n */
  const linkVerb = (k, n) => (K.linkLabel ? K.linkLabel(k, n, model) : RELATIONSHIPS[k].verb[n]);
  /** @param {string} k */
  const linkName = (k) => (K.linkLabel ? K.linkLabel(k, 'sysml', model) : RELATIONSHIPS[k].names.sysml.toLowerCase());

  /** The topmost shown box under a world point (boxes in front of containers). @param {{ x: number, y: number }} p */
  function boxAt(p) {
    let hit = null, under = null;
    for (const [id, r] of allRects) if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) { if (content(id).content.under) under = id; else hit = id; }
    return hit || under;
  }
  /** @param {string} a @param {string} b */
  const alreadyLinked = (a, b) => model.relsFrom(a).some((r) => r.target === b);
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  /**
   * Snap a move: line up the moving group's edges or center with another box's (showing a
   * guide), otherwise to the grid.
   * @param {Map<string, Rect>} orig @param {number} dx @param {number} dy @returns {[number, number]}
   */
  function snapMove(orig, dx, dy) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of orig.values()) { x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h); }
    const bx = [x0 + dx, (x0 + x1) / 2 + dx, x1 + dx], by = [y0 + dy, (y0 + y1) / 2 + dy, y1 + dy];
    const thr = 6 / cam.k;
    const vr = viewRect();
    let bestX = { d: Infinity, v: 0, line: /** @type {null | Rect} */ (null) }, bestY = { d: Infinity, v: 0, line: /** @type {null | Rect} */ (null) };
    for (const id of shownIds()) {
      if (orig.has(id)) continue;
      const r = rectOf(id);
      if (!overlaps(r, vr)) continue;
      for (const tx of [r.x, r.x + r.w / 2, r.x + r.w]) for (const m of bx) { const dd = tx - m; if (Math.abs(dd) < thr && Math.abs(dd) < Math.abs(bestX.d)) bestX = { d: dd, v: tx, line: r }; }
      for (const ty of [r.y, r.y + r.h / 2, r.y + r.h]) for (const m of by) { const dd = ty - m; if (Math.abs(dd) < thr && Math.abs(dd) < Math.abs(bestY.d)) bestY = { d: dd, v: ty, line: r }; }
    }
    if (bestX.line) { dx += bestX.d; guides.push({ x1: bestX.v, x2: bestX.v, y1: Math.min(y0 + dy, bestX.line.y) - 12, y2: Math.max(y1 + dy, bestX.line.y + bestX.line.h) + 12 }); }
    else dx = Math.round((x0 + dx) / GRID) * GRID - x0;
    if (bestY.line) { dy += bestY.d; guides.push({ y1: bestY.v, y2: bestY.v, x1: Math.min(x0 + dx, bestY.line.x) - 12, x2: Math.max(x1 + dx, bestY.line.x + bestY.line.w) + 12 }); }
    else dy = Math.round((y0 + dy) / GRID) * GRID - y0;
    return [dx, dy];
  }

  // double-click a box: its properties (F2 or Enter renames it in place)
  stage.addEventListener('dblclick', (ev) => {
    if (tool) return;
    // the stage holds the pointer while clicking, so look at what is under it
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    const lineEl = /** @type {SVGElement | null | undefined} */ (under?.closest('.e-hit[data-line], .e-label[data-line]'));
    if (lineEl?.dataset.line) {
      // double-click a line or its label: back to automatic
      const id = lineEl.dataset.line;
      if (diagram()?.layout?.lines?.[id] && ctx.edit('Straighten a line', (tx) => tx.shape(diagramId, { [id]: null }))) toast(`The line is automatic again. ${formatKeys('Mod+Z')} to undo.`);
      return;
    }
    const n = under?.closest('.node');
    if (!n) { if (!under?.closest('.qadd')) openQuick(eventWorld(ev)); return; }
    const id = /** @type {string} */ (/** @type {HTMLElement} */ (n).dataset.id);
    const el = model.get(id.split('/').pop() || id);
    if (ctx.openProps && el) ctx.openProps(el.id); else startRename(id);
  });

  stage.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const b = stage.getBoundingClientRect();
    if (ev.ctrlKey || ev.metaKey) zoomTo(cam.k * Math.exp(-ev.deltaY * (ev.deltaMode === 1 ? 0.05 : 0.0025)), { x: ev.clientX - b.left, y: ev.clientY - b.top });
    else { cam.x += (ev.shiftKey && !ev.deltaX ? ev.deltaY : ev.deltaX) / cam.k; cam.y += (ev.shiftKey && !ev.deltaX ? 0 : ev.deltaY) / cam.k; invalidate(); }
  }, { passive: false });

  // drop elements from the model browser
  stage.addEventListener('dragover', (ev) => {
    if (!ev.dataTransfer?.types.includes('application/x-loom-id')) return;
    ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; stage.classList.add('drop-target');
  });
  stage.addEventListener('dragleave', () => stage.classList.remove('drop-target'));
  // the model browser drags with pointer events and hands over the element here
  stage.dataset.loomDrop = '';
  stage.addEventListener('loom-drop', (ev) => { const d = /** @type {CustomEvent} */ (ev).detail; dropElement(d.id, d); });
  stage.addEventListener('drop', (ev) => {
    const id = ev.dataTransfer?.getData('application/x-loom-id');
    if (!id) { stage.classList.remove('drop-target'); return; }
    ev.preventDefault();
    dropElement(id, ev);
  });
  /** Show an element dropped at a point. @param {string} id @param {{ clientX: number, clientY: number }} ev */
  function dropElement(id, ev) {
    stage.classList.remove('drop-target');
    const e = elOf(id);
    if (!canShow(e)) { toast(K.refuse(e, ctx.notation()), true); return; }
    if (layout()[id]) { setSel(new Set([id])); revealIfHidden(id); invalidate(); return; }
    const w = eventWorld(ev);
    const nat = K.dropSize?.(model, diagram(), e, (/** @type {string} */ x) => rectOf(x), shownIds()) || content(id).min;
    if (nat.x !== undefined) { if (commit('Show on diagram', { [id]: nat })) setSel(new Set([id])); return; }
    const fixed = !!content(id).content.fixed;
    if (commit('Show on diagram', { [id]: freeSpot(w.x - nat.w / 2, w.y - 24, fixed ? nat.w : Math.max(180, nat.w), nat.h) })) setSel(new Set([id]));
  }

  // ---------- keyboard ----------
  stage.addEventListener('keydown', (ev) => {
    if (ev.target !== stage) return;
    const mod = ev.metaKey || ev.ctrlKey;
    const stop = () => { ev.preventDefault(); ev.stopPropagation(); };
    if (ev.key === ' ') { spaceDown = true; stage.classList.add('pan-ready'); stop(); return; }
    if (runPanel && !mod && runPanel.key(ev)) { stop(); return; }
    if (ev.key.startsWith('Arrow') && sel.size) {
      const step = ev.shiftKey ? GRID : 1;
      const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0, dy = ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0;
      /** @type {Record<string, Rect>} */
      const patch = {};
      for (const id of sel) { const r = layout()[id]; patch[id] = { ...r, x: r.x + dx, y: r.y + dy }; }
      commit('Nudge', patch); stop(); return;
    }
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && sel.size) { stop(); if (mod) deleteFromModel(); else removeFromView(); return; }
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && ctx.selected()) {
      // a line is selected: lines show parts and relationships, which live in the model
      stop();
      const e = model.get(/** @type {string} */ (ctx.selected()));
      if (mod && e) { if (ctx.edit(`Delete ${e.name || 'relationship'}`, (tx) => tx.remove(e.id))) toast(`Deleted from the model. ${formatKeys('Mod+Z')} to undo.`); }
      else toast(`That line is a ${kindName(e?.kind || '', ctx.notation())} in the model. ${formatKeys('Mod+Delete')} deletes it from the model.`);
      return;
    }
    if (mod && ev.key.toLowerCase() === 'a') { stop(); setSel(new Set(shownIds())); return; }
    // Tab: the next one, beside (or after) the selected box
    if (ev.key === 'Tab' && !ev.shiftKey && !mod && !ev.altKey && sel.size === 1 && !tool && quickChoices().length) { stop(); addNext([...sel][0]); return; }
    // start typing a name to add something (see quickadd.js)
    if (!mod && !ev.altKey && !tool && ev.key.length === 1 && /\p{L}/u.test(ev.key) && !(ev.shiftKey && ev.key === 'L') && quickChoices().length) {
      stop();
      const one = sel.size === 1 ? rectOf([...sel][0]) : null;
      const { w: vw, h: vh } = size();
      openQuick(one ? { x: one.x + one.w + 130, y: one.y + 30 } : toWorld(vw / 2, vh / 2), ev.key);
      return;
    }
    if (ev.key === 'Escape' && (tool || linking)) { stop(); linking = null; tip.hidden = true; armTool(null); return; }
    if (ev.key === 'Escape' && sel.size) { stop(); setSel(new Set()); return; }
    if ((ev.key === 'Enter' || ev.key === 'F2') && sel.size === 1) { stop(); startRename([...sel][0]); return; }
    if (mod) return;
    if (ev.key === '0') { stop(); fit(); }
    else if (ev.key === '=' || ev.key === '+') { stop(); zoomBy(1.25); }
    else if (ev.key === '-') { stop(); zoomBy(1 / 1.25); }
    else if (ev.key === 'L' && ev.shiftKey) { stop(); tidy(); }
  });
  stage.addEventListener('keyup', (ev) => { if (ev.key === ' ') { spaceDown = false; stage.classList.remove('pan-ready'); } });
  stage.addEventListener('blur', () => { spaceDown = false; stage.classList.remove('pan-ready'); });

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => invalidate()) : null;
  ro?.observe(stage);
  if (!fontsReady && typeof document !== 'undefined') document.fonts?.ready.then(() => { contentCache.clear(); geomDirty = true; built.forEach((b) => { b.key = ''; }); invalidate(); });

  invalidate();
  return {
    el, render, invalidate, fit, syncSelection,
    focus: () => stage.focus(),
    zoomIn: () => zoomBy(1.25), zoomOut: () => zoomBy(1 / 1.25),
    tidy, addRelated, removeFromView, deleteFromModel,
    selection: () => [...sel],
    /** @param {import('./arrange.js').ArrangeOp} op */
    arrange: (op) => arrangeSel(op),
    copyLook: () => copyLook(), pasteLook: () => pasteLook(),
    /** Add by typing (as the quick-add field does). @param {string} text @param {{ x: number, y: number }} [at] */
    quickAdd: (text, at) => quickAdd(text, at || toWorld(size().w / 2, size().h / 2)),
    openQuick: () => openQuick(toWorld(size().w / 2, size().h / 2)),
    addNext: () => { if (sel.size === 1) addNext([...sel][0]); },
    dragOutOptions,
    /** For the benchmark page. */
    stats: () => ({ lastRenderMs, built: built.size, shown: shownIds().length }),
    /** For the benchmark page: move the camera without animation. @param {Partial<Camera>} c */
    setCamera(c) { Object.assign(cam, c); render(); },
    /** Open or close the run panel (activity and state machine diagrams). @param {boolean} [open] */
    toggleRun: (open) => toggleRun(open),
    canRun: () => !!RUNS[/** @type {string} */ (diagram()?.kind)],
    dispose() { closeQuick(); ro?.disconnect(); cancelAnimationFrame(raf); clearTimeout(fullTimer); unsubModel(); runPanel?.dispose(); palette.dispose(); },
  };
}

/** @typedef {ReturnType<typeof createDiagramView>} DiagramView */

export { ELEMENTS };
