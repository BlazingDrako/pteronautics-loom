// The project workspace: the model browser (resizable, or hidden), tabs (the open views and
// diagrams), the floating properties panel, the project menu and the status bar.
import { h, icon, brandMark, formatKeys, toast, resolvedTheme, toggleTheme } from './dom.js';
import { createTree, kindBadge } from './tree.js';
import { createPropsPanel } from './props.js';
import { openFrameworkDialog } from './framework.js';
import { frameworkOf, roleNote, addSet, setColor } from '../model/framework.js';
import { popupMenu } from './menu.js';
import { LAYERS, ELEMENTS, kindName, isRel, childKinds, isDiagram, DIAGRAM_KINDS } from '../model/metamodel.js';
import { createDiagramView } from '../canvas/view.js';
import { populate, startingBlocks } from '../canvas/populate.js';
import { createIbdView } from '../canvas/ibdview.js';
import { packIbd } from '../canvas/ibd.js';
import { ModelError } from '../model/model.js';
import { createTableView } from '../views/table.js';
import { createMatrixView } from '../views/matrix.js';
import { createTraceView } from '../views/trace.js';
import { createIcdView } from '../views/icd.js';
import { createGenericTableView } from '../views/gtable.js';
import { replaceDialog } from './replace.js';
import { bulkEditDialog, kindWithin } from './bulk.js';
import { createVHomeView } from '../views/vhome.js';
import { nextReqId, coverage, pct } from '../model/trace.js';
import { populateReq } from '../canvas/populate.js';
import { createTextPane } from './textpane.js';
import { createSequenceView } from '../canvas/sdview.js';
import { populateAct } from '../canvas/act.js';
import { populateStm } from '../canvas/stm.js';
import { populatePar } from '../canvas/par.js';
import { populateUc, populatePkg } from '../canvas/uc.js';
import { modal, confirm, prompt } from './dialog.js';
import { snapshot } from '../model/serialize.js';
import { applySnapshot } from '../text/build.js';
import { projectFiles, signature, snapshotFromFiles, pick, FileError, PROJECT_FILE } from '../storage/folder.js';
import { canUseFolders, pickFolder, hasAccess, readFolder, writeFolder } from '../storage/folderfs.js';
import { LAYER_FILES } from '../text/printer.js';
import { createValidator, updateConfig, configText, fixRun } from '../validate/engine.js';
import { createProblemsPanel, SEV_ICON } from './problems.js';
import { openRulesDialog } from './rulesdlg.js';
import { openPreferences } from './prefs.js';
import { presetById, presetProps } from '../custom/presets.js';
import { createLibraryView } from '../views/library.js';
import { createBudgetView } from '../views/budget.js';
import { createTradeView } from '../views/trade.js';
import { impactOf } from '../model/impact.js';
import { createBaselineView } from '../views/baseline.js';
import { createReviewView, commentTarget, raiseComment } from '../views/review.js';
import { openPresentation } from './present.js';
import { importRequirements, exportRequirements, exportModelXmi, documentDialog, sendToApi, imageDialog } from './interop.js';

/** @typedef {import('../model/model.js').Model} Model */
/** @typedef {import('../storage/projects.js').ProjectMeta} ProjectMeta */

/** Views listed in the sidebar; `ready: false` shows a "soon" tag. */
const VIEWS = [
  { id: 'v:home', name: 'Systems V', icon: 'vee', ready: true },
  { id: 'v:trace', name: 'RFLP trace', icon: 'trace', ready: true },
  { id: 'v:icd', name: 'Interfaces (ICD, N²)', icon: 'plug', ready: true },
  { id: 'v:budget', name: 'Budgets & margins', icon: 'scale', ready: true },
  { id: 'v:trade', name: 'Trade studies', icon: 'compare', ready: true },
  { id: 'v:baseline', name: 'Baselines & changes', icon: 'flag', ready: true },
  { id: 'v:review', name: 'Design review', icon: 'comment', ready: true },
  { id: 'overview', name: 'Model overview', icon: 'grid', ready: true },
  { id: 'diagrams', name: 'Diagrams', icon: 'diagram', ready: true },
  { id: 'tables', name: 'Tables & matrices', icon: 'table', ready: true },
  { id: 'v:library', name: 'SysML library', icon: 'book', ready: true },
];
/** Project views that are not model elements. */
const PROJECT_VIEWS = /** @type {Record<string, { name: string, icon: string }>} */ ({ 'v:home': { name: 'Systems V', icon: 'vee' }, 'v:trace': { name: 'RFLP trace', icon: 'trace' }, 'v:icd': { name: 'Interfaces', icon: 'plug' }, 'v:budget': { name: 'Budgets', icon: 'scale' }, 'v:trade': { name: 'Trade studies', icon: 'compare' }, 'v:baseline': { name: 'Baselines', icon: 'flag' }, 'v:review': { name: 'Design review', icon: 'comment' }, 'v:library': { name: 'SysML library', icon: 'book' } });
/** Tabs for kinds of view. */
const KIND_ICON = /** @type {Record<string, string>} */ ({ table: 'table', gtable: 'table', matrix: 'matrix', req: 'req', act: 'trace', stm: 'diagram', sd: 'list', uc: 'diagram', pkg: 'folder', par: 'sigma' });
/** What a diagram must be made inside, when nothing suitable is selected. */
const DIAGRAM_NEEDS = /** @type {Record<string, string>} */ ({
  act: 'Select a function first: an activity diagram shows what that function does',
  stm: 'Select a block first: a state machine shows that block\'s states',
  ibd: 'Select a block first: an internal block diagram shows its inside',
  par: 'Select a block first: a parametric diagram shows that block\'s equations',
});
/** Kinds the "Tables & matrices" menu lists. */
const GRID_KINDS = ['table', 'gtable', 'matrix'];

/**
 * @param {HTMLElement} root
 * @param {{
 *   meta: ProjectMeta, model: Model,
 *   settings: import('../settings.js').SettingsStore,
 *   commands: import('../commands.js').CommandRegistry,
 *   save: (m: Model) => Promise<ProjectMeta>,
 *   projects: import('../storage/projects.js').ProjectStore,
 * }} ctx
 */
export function mountWorkspace(root, ctx) {
  const { model, settings, commands } = ctx;
  let meta = ctx.meta;
  /** @type {string | null} */
  let selected = null;
  const expanded = new Set(model.layers().map((l) => l.id));
  /** @type {'saved' | 'saving' | 'error'} */
  let saveState = 'saved';
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let saveTimer;
  let pending = false;

  const notation = () => settings.get().notation;
  /** The validation rules, re-run in a background worker shortly after every edit. */
  const validator = createValidator(model, { worker: true });
  const problemsFor = (/** @type {string} */ id) => validator.problemsFor(id);
  /** @type {ReturnType<typeof createProblemsPanel> | null} */
  let problemsPanel = null;
  /** Open tabs after the overview, in order: views ('v:…') and diagram ids. @type {string[]} */
  const tabs = ['v:home'];
  /** 'overview', a project view ('v:…') or a diagram id. */
  let active = 'v:home';
  /** @type {Map<string, any>} */
  const views = new Map();
  /** The open view, if any. */
  const currentView = () => (active === 'overview' ? null : views.get(active) || null);
  /** The open diagram canvas, if the open view is one (diagram commands act on it). */
  const activeView = () => { const v = currentView(); return v && v.canvas ? /** @type {import('../canvas/view.js').DiagramView} */ (v) : null; };
  const isView = (/** @type {string} */ id) => id in PROJECT_VIEWS;

  /** Run an edit; show model errors as a message instead of throwing. @param {string} label @param {(tx: any) => void} fn */
  function edit(label, fn) {
    try { model.transact(label, fn); return true; }
    catch (e) { if (e instanceof ModelError) { toast(e.message, true); return false; } throw e; }
  }

  /** @param {string | null} id */
  function select(id) {
    if (id && !model.get(id)) id = null;
    if (id === selected) return;
    selected = id;
    tree.render(); props.follow(id); paintStage();
    currentView()?.syncSelection(id);
    pane?.syncSelection(id);
    problemsPanel?.render();
  }

  const tree = createTree({
    model, notation, expanded,
    selected: () => selected,
    select,
    create: (kind, owner) => create(kind, owner),
    rename: (id, name) => { edit('Rename', (tx) => tx.rename(id, name)); },
    move: (id, owner, index) => edit(model.get(id)?.owner === owner ? 'Reorder' : 'Move', (tx) => tx.move(id, owner, index)),
    remove: (id) => removeEl(id),
    open: (id) => openDiagram(id),
    openProps: (id) => openProps(id),
    library: (id) => { const k = model.get(id)?.kind; openDiagram('v:library'); if (k) views.get('v:library')?.show(k); },
    multiMenu: (ids) => [
      { label: `Show on a new diagram`, run: () => diagramFrom(ids) },
      { label: 'Set a property on these…', run: () => bulkEditDialog(model, edit, ids, { notation: notation(), what: `The ${ids.length} rows selected in the model browser` }) },
      'sep',
      { label: `Delete ${ids.length}`, danger: true, run: () => removeMany(ids) },
    ],
    problemsFor,
    showLines: () => settings.get().treeLines,
    setColor: (id, color) => { edit('Change the set\'s color', (tx) => tx.setProps(id, { color })); },
    impact: (id) => impactDialog(id),
    comment: (id) => commentOn(id),
  });
  /** Raise a design review comment on an element (or the nearest one that can hold it). @param {string | null} id */
  async function commentOn(id) {
    const on = commentTarget(model, id);
    if (!on) { toast('Select the element to comment on first', true); return; }
    if (await raiseComment(model, edit, on, notation())) toast(`Comment pinned to ${on.name}. Resolve it in Design review.`);
  }
  /** Present every diagram with a picture as slides. */
  function present() {
    const ds = model.all().filter((d) => isDiagram(d.kind) && !GRID_KINDS.includes(d.kind) && (d.kind === 'sd' || Object.keys(d.layout?.nodes || {}).length));
    if (!ds.length) { toast('There are no diagrams to present yet', true); return; }
    const at = ds.findIndex((d) => d.id === active);
    openPresentation({ model, notation, diagrams: ds, start: at >= 0 ? at + 1 : 0 });
  }
  /** Changes since a baseline, outlined on every diagram: one stylesheet, so canvases need no redraw. */
  const diffStyle = h('style', { 'data-loom': 'baseline-marks' });
  /** @param {Map<string, 'added' | 'changed'> | null} marks */
  function setDiffMarks(marks) {
    if (!marks || !marks.size) { diffStyle.textContent = ''; return; }
    const sel = (/** @type {'added' | 'changed'} */ k) => [...marks].filter(([, v]) => v === k).map(([id]) => `.node[data-id="${CSS.escape(id)}"] .box`).join(',\n');
    const added = sel('added'), changed = sel('changed');
    diffStyle.textContent = `${added ? `${added} { stroke: var(--good) !important; stroke-width: 2.5px !important; filter: drop-shadow(0 0 6px color-mix(in srgb, var(--good) 55%, transparent)); }\n` : ''}${changed ? `${changed} { stroke: var(--warn) !important; stroke-width: 2.5px !important; stroke-dasharray: 6 3; }` : ''}`;
  }
  /** Add a set of your own at the top of the model, and name it. */
  function newSet() {
    let id = '';
    if (!edit('New set', (tx) => { id = addSet(model, tx); })) return;
    selected = id;
    tree.render(); props.follow(selected); paintStage();
    tree.startRename(id);
    toast('Name your set. Right-click it to change its color.');
  }
  const props = createPropsPanel({
    model, settings, commands, select, edit, meta: () => meta, open: (id) => openDiagram(id),
    validator, fix: (p) => fixProblem(p), ignore: (p) => ignoreProblem(p), openRules: () => openRules(), openPrefs: (tab) => openPreferences({ settings, commands }, tab),
    create: (kind, owner) => create(kind, owner), newProfile: () => newProfile(),
    onOpenChange: () => paintTop(),
  });
  /** Open the properties panel on an element (selecting it). @param {string} id */
  function openProps(id) {
    if (!model.get(id)) return;
    if (selected !== id) select(id);
    props.show(id);
  }

  // ---------- validation ----------
  /** @param {import('../validate/engine.js').Problem} p */
  function fixProblem(p) {
    if (!p.fix) return;
    if (p.fix.ui === 'rename') { select(p.id); const e = model.get(p.id); if (e && !e.layer && e.owner) tree.startRename(p.id); return; }
    const run = fixRun(model, p);
    if (!run) { toast('This problem has changed since it was found. Check it again.', true); validator.now(); return; }
    if (edit(p.fix.label, (tx) => run(model, tx))) { validator.now(); toast(`${p.fix.label}. ${formatKeys('Mod+Z')} to undo.`); }
  }
  /** @param {import('../validate/engine.js').Problem} p */
  function ignoreProblem(p) {
    try { updateConfig(model, 'Ignore a problem', (c) => { if (!c.ignored.includes(p.key)) c.ignored.push(p.key); }); }
    catch (e) { if (e instanceof ModelError) toast(e.message, true); else throw e; }
    validator.now();
    toast(`Ignored. Show ignored problems again from Rules. ${formatKeys('Mod+Z')} to undo.`);
  }
  async function openRules() {
    const next = await openRulesDialog(model, notation());
    if (!next) return;
    const text = configText(next);
    if (text === (model.root().props.validation || '')) return;
    edit('Change validation rules', (tx) => tx.setProps(model.root().id, { validation: text }));
    validator.now();
  }
  /** Go to a problem's element, on a diagram that shows it if there is one. @param {string} id */
  function reveal(id) {
    const d = model.diagramsShowing(id)[0] || (model.get(id)?.kind === 'message' || model.get(id)?.kind === 'lifeline' ? model.byKind('sd').find((x) => x.owner === model.get(id)?.owner) : undefined);
    if (d) openDiagram(d.id);
    select(id);
  }
  /** Show the problems panel, filtered to one element (a badge was clicked). @param {string} id */
  function showProblems(id) {
    if (!settings.get().problems) settings.update((s) => { s.problems = true; });
    problemsPanel?.focusOn(id);
  }
  /** A new profile in the Logical layer, with a first stereotype to rename. */
  function newProfile() {
    const L = model.layers().find((l) => l.layer === 'l');
    if (!L) return;
    let st = '';
    if (!edit('New profile', (tx) => { const p = tx.create('profile', { owner: L.id, name: 'Profile' }); st = tx.create('stereotype', { owner: p, name: 'Stereotype' }); })) return;
    const prof = /** @type {string} */ (model.get(st)?.owner);
    expanded.add(L.id); expanded.add(prof);
    selected = st;
    tree.render(); props.render(); paintStage();
    tree.startRename(st);
    props.show(st);
    toast('Name your stereotype, then choose what it applies to.');
  }

  // ---------- diagrams ----------
  /** Open a diagram, table or matrix, or a project view ('v:home', 'v:trace'). @param {string} id */
  function openDiagram(id) {
    if (!isView(id)) {
      const d = model.get(id);
      if (!d || !isDiagram(d.kind)) return;
    }
    if (!tabs.includes(id)) tabs.push(id);
    active = id;
    paintMain();
    currentView()?.syncSelection(selected);
    // with nothing selected, the text shows what the diagram is about (an ibd's block, say)
    pane?.syncSelection(selected || (isView(id) ? null : model.get(id)?.kind === 'ibd' ? model.get(id)?.owner || id : id));
    currentView()?.focus();
  }
  /** Open the first view of a kind, or make one in the Requirements layer. @param {string} kind */
  function openOrCreate(kind) {
    const have = model.byKind(kind);
    const pick = kind === 'matrix' ? have.find((x) => x.props.rel === 'satisfy') || have[0] : have[0];
    if (pick) openDiagram(pick.id); else newDiagram(kind, model.layers().find((l) => l.layer === 'r')?.id);
  }
  /** Open the interfaces view, at a block's interfaces. @param {string} [blockId] */
  function openIcd(blockId) {
    openDiagram('v:icd');
    if (blockId) views.get('v:icd')?.show(blockId);
  }
  /** @param {string} id */
  function closeTab(id) {
    const i = tabs.indexOf(id);
    if (i < 0) return;
    tabs.splice(i, 1);
    views.get(id)?.dispose(); views.delete(id);
    if (active === id) active = tabs[Math.min(i, tabs.length - 1)] || 'overview';
    paintMain();
  }
  /** Props a new element starts with: requirements get the next ID for their package. @param {string} kind @param {string} owner */
  const newProps = (kind, owner) => (kind === 'requirement' ? { reqId: nextReqId(model, owner) } : undefined);
  /** @param {string} id */
  function viewFor(id) {
    let v = views.get(id);
    if (!v) {
      const base = { model, diagramId: id, notation, selected: () => selected, select, edit, newProps, problemsFor, showProblems, settings, openProps, image: () => imageDialog(model, id, notation()), open: (/** @type {string} */ x) => openDiagram(x), openIcd: (/** @type {string} */ b) => openIcd(b) };
      const kind = model.get(id)?.kind;
      if (id === 'v:home') v = createVHomeView({ ...base, create: (k, owner, props) => create(k, owner, props), openTrace: () => openDiagram('v:trace'), openTable: () => openOrCreate('table'), openMatrix: () => openOrCreate('matrix') });
      else if (id === 'v:trace') v = createTraceView(base);
      else if (id === 'v:icd') v = createIcdView(base);
      else if (id === 'v:budget') v = createBudgetView(base);
      else if (id === 'v:trade') v = createTradeView(base);
      else if (id === 'v:baseline') v = createBaselineView({ ...base, projects: ctx.projects, projectId: () => meta.id, flush: () => flush(), marks: (mk) => setDiffMarks(mk) });
      else if (id === 'v:review') v = createReviewView(base);
      else if (id === 'v:library') v = createLibraryView(base);
      else if (kind === 'table') v = createTableView(base);
      else if (kind === 'matrix') v = createMatrixView(base);
      else if (kind === 'gtable') v = createGenericTableView(base);
      else if (kind === 'ibd') v = Object.assign(createIbdView(base), { canvas: true });
      else if (kind === 'sd') v = createSequenceView(base);
      else v = Object.assign(createDiagramView(base), { canvas: true });
      views.set(id, v);
    }
    return v;
  }
  /** Create a diagram in a package (default: the selected one, or the Logical layer), filled with the blocks there. @param {string} kind @param {string | null} [where] */
  function newDiagram(kind, where) {
    let owner = where || ownerFor(kind);
    // a sequence diagram shows an interaction: make one when none is selected
    if (!owner && kind === 'sd') owner = ownerFor('interaction');
    if (!owner) { toast(DIAGRAM_NEEDS[kind] || `Select where the ${kindName(kind, notation()).toLowerCase()} should go`, true); return; }
    const o = /** @type {import('../model/model.js').Element} */ (model.get(owner));
    let id = '';
    const names = /** @type {Record<string, string>} */ ({ req: `${o.name} requirements`, table: `${o.name} table`, matrix: 'Satisfy matrix', act: `${o.name} flow`, stm: `${o.name} states`, uc: `${o.name} use cases`, pkg: `${o.name} organization`, par: `${o.name} equations` });
    if (!edit(`New ${kindName(kind, 'sysml').toLowerCase()}`, (tx) => {
      if (kind === 'sd') {
        const inter = o.kind === 'interaction' ? owner : tx.create('interaction', { owner, name: 'Scenario' });
        id = tx.create('sd', { owner: /** @type {string} */ (inter), name: `${model.get(/** @type {string} */ (inter))?.name || 'Scenario'} sequence` });
        return;
      }
      if (kind === 'act' || kind === 'stm' || kind === 'uc' || kind === 'pkg' || kind === 'par') {
        id = tx.create(kind, { owner, name: names[kind] });
        ({ act: populateAct, stm: populateStm, uc: populateUc, pkg: populatePkg, par: populatePar })[kind](model, tx, id, notation());
        return;
      }
      if (kind === 'ibd') {
        id = tx.create(kind, { owner, name: `${o.name} internals` });
        tx.place(id, packIbd(model, owner, { notation: notation() }));
      } else if (kind === 'req') {
        id = tx.create(kind, { owner, name: names.req });
        populateReq(model, tx, id, notation());
      } else if (kind === 'table' || kind === 'matrix') {
        id = tx.create(kind, { owner, name: names[kind] });
      } else if (kind === 'gtable') {
        // rows: what the package holds most of (blocks in an architecture package, functions in a functional one)
        id = tx.create(kind, { owner, name: `${o.name} table`, props: { rowKinds: mainKindIn(owner) } });
      } else {
        id = tx.create(kind, { owner, name: `${o.name} structure` });
        populate(model, tx, id, startingBlocks(model, owner), notation());
      }
    })) return;
    // new diagrams start with the default preset for their kind, if one is set
    const pid = settings.get().defaultPresets[kind];
    const pre = pid ? presetById(kind, settings.get().presets, pid) : undefined;
    if (pre) model.transact('Apply the default preset', (tx) => tx.setProps(id, presetProps(kind, pre)));
    expanded.add(owner);
    selected = id;
    tree.render(); props.follow(selected);
    openDiagram(id);
  }
  /** @param {HTMLElement} anchor */
  function diagramsMenu(anchor) {
    const all = DIAGRAM_KINDS.filter((k) => !GRID_KINDS.includes(k)).flatMap((k) => model.byKind(k)).sort((a, b) => a.name.localeCompare(b.name));
    popupMenu(anchor, [
      ...all.map((d) => ({ label: d.name, hint: ELEMENTS[d.kind].abbr, run: () => openDiagram(d.id) })),
      ...(all.length ? /** @type {const} */ (['sep']) : []),
      { label: `New ${kindName('bdd', notation())}`, hint: '+', run: () => newDiagram('bdd') },
      { label: `New ${kindName('ibd', notation())}${ownerFor('ibd') ? '' : ' (select a block first)'}`, hint: '+', disabled: !ownerFor('ibd'), run: () => newDiagram('ibd') },
      { label: `New ${kindName('req', notation())}`, hint: '+', run: () => newDiagram('req') },
      { label: `New ${kindName('act', notation())}${ownerFor('act') ? '' : ' (select a function first)'}`, hint: '+', disabled: !ownerFor('act'), run: () => newDiagram('act') },
      { label: `New ${kindName('stm', notation())}${ownerFor('stm') ? '' : ' (select a block first)'}`, hint: '+', disabled: !ownerFor('stm'), run: () => newDiagram('stm') },
      { label: `New ${kindName('par', notation())}${ownerFor('par') ? '' : ' (select a block first)'}`, hint: '+', disabled: !ownerFor('par'), run: () => newDiagram('par') },
      { label: `New ${kindName('sd', notation())}`, hint: '+', run: () => newDiagram('sd') },
      { label: `New ${kindName('uc', notation())}`, hint: '+', run: () => newDiagram('uc') },
      { label: `New ${kindName('pkg', notation())}`, hint: '+', run: () => newDiagram('pkg') },
    ], { title: all.length ? 'Open a diagram' : 'No diagrams yet' });
  }
  /** The kind a package holds most of (for a new generic table's rows). @param {string} owner */
  function mainKindIn(owner) {
    /** @type {Map<string, number>} */
    const n = new Map();
    const walk = (/** @type {string} */ id) => { for (const c of model.children(id)) { if (!isRel(c.kind) && !isDiagram(c.kind) && c.kind !== 'package') n.set(c.kind, (n.get(c.kind) || 0) + 1); if (c.kind === 'package') walk(c.id); } };
    walk(owner);
    return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'partDef';
  }
  /** @param {HTMLElement} anchor */
  function gridsMenu(anchor) {
    const all = GRID_KINDS.flatMap((k) => model.byKind(k)).sort((a, b) => a.name.localeCompare(b.name));
    popupMenu(anchor, [
      ...all.map((d) => ({ label: d.name, hint: ELEMENTS[d.kind].abbr, run: () => openDiagram(d.id) })),
      ...(all.length ? /** @type {const} */ (['sep']) : []),
      { label: `New ${kindName('table', notation())}`, hint: '+', run: () => newDiagram('table') },
      { label: `New ${kindName('gtable', notation())} (any elements)`, hint: '+', run: () => newDiagram('gtable') },
      { label: `New ${kindName('matrix', notation())}`, hint: '+', run: () => newDiagram('matrix') },
    ], { title: all.length ? 'Open a table or matrix' : 'No tables or matrices yet' });
  }

  /** Create an element and start renaming it. @param {string} kind @param {string} owner @param {Record<string, any>} [props] */
  function create(kind, owner, props) {
    if (isDiagram(kind)) { newDiagram(kind, owner); return; }
    /** @type {string} */
    let id = '';
    if (!edit(`New ${kindName(kind, 'sysml').toLowerCase()}`, (tx) => { id = tx.create(kind, { owner, props: { ...newProps(kind, owner), ...props } }); })) return;
    expanded.add(owner);
    selected = id;
    tree.render(); props.follow(selected); paintStage();
    tree.startRename(id);
  }

  /** @param {string} id */
  /** Delete several elements at once (one undo step). @param {string[]} ids */
  function removeMany(ids) {
    const doomed = ids.map((id) => model.get(id)).filter((e) => !!e && !e.layer && !!e.owner);
    // something inside another doomed element goes with it
    const top = doomed.filter((e) => !doomed.some((o) => o !== e && model.path(/** @type {any} */ (e).id).some((a) => a.id === /** @type {any} */ (o).id)));
    if (!top.length) return;
    if (edit(`Delete ${top.length} elements`, (tx) => top.forEach((e) => { if (model.get(/** @type {any} */ (e).id)) tx.remove(/** @type {any} */ (e).id); }))) {
      selected = null;
      tree.clearMulti(); props.render(); paintStage();
      toast(`Deleted ${top.length} elements. ${formatKeys('Mod+Z')} to undo.`);
    }
  }
  /**
   * A new diagram showing these elements, laid out: a requirement diagram for requirements and
   * tests, a package diagram for packages, a block definition diagram otherwise. It goes in
   * the package that holds them all.
   * @param {string[]} ids
   */
  function diagramFrom(ids) {
    diagramFromIds(ids);
  }
  /**
   * Impact analysis: what to look at again if an element changes. Click an entry to select
   * it; "Show on a new diagram" draws them all.
   * @param {string} id
   */
  async function impactDialog(id) {
    const r = impactOf(model, id);
    if (!r) return;
    const n = notation();
    /** @type {string[]} */
    const ids = [];
    await modal({
      title: `Impact of changing ${r.start.name}`, wide: true, ok: 'Close', noCancel: true,
      build: (close) => {
        const item = (/** @type {import('../model/model.js').Element} */ e, /** @type {string} */ note) => h('li', {},
          h('button', { class: 'imp-item', type: 'button', title: `Select ${e.name}`, onclick: () => { close(true); select(e.id); } },
            h('span', { class: 'imp-kind' }, kindName(e.kind, n)), h('span', { class: 'imp-name' }, e.kind === 'requirement' && e.props.reqId ? `${e.props.reqId} ${e.name}` : e.name), note ? h('span', { class: 'imp-note' }, note) : null));
        const col = (/** @type {string} */ num, /** @type {string} */ title, /** @type {string} */ what, /** @type {any[]} */ items) => h('section', { class: 'imp-col' },
          h('h3', {}, h('span', { class: 'imp-num' }, num), title), h('p', { class: 'muted small' }, what),
          items.length ? h('ul', { class: 'imp-list' }, items) : h('p', { class: 'imp-none' }, 'Nothing'));
        const hopNote = (/** @type {{ hops: number, via: string }} */ x) => `${x.via}${x.hops > 1 ? ` · ${x.hops} steps` : ''}`;
        ids.push(...new Set([r.start.id, ...r.up.map((x) => x.el.id), ...r.down.map((x) => x.el.id), ...r.structure.map((x) => x.el.id)]));
        const show = h('button', { class: 'btn sm', type: 'button', disabled: ids.length > 1 ? undefined : true, onclick: () => { close(true); diagramFromIds(ids); } }, icon('diagram'), 'Show on a new diagram');
        return {
          body: h('div', { class: 'imp' },
            h('p', { class: 'imp-sum' }, r.count ? h('span', {}, h('b', {}, String(r.count)), ` element${r.count === 1 ? '' : 's'} to look at again, ${r.tests.length} test${r.tests.length === 1 ? '' : 's'} to run again and ${r.diagrams.length} diagram${r.diagrams.length === 1 ? '' : 's'} to check.`) : 'Nothing traces to or from this element, and nothing uses it. Changing it affects only itself.', show),
            h('div', { class: 'imp-cols' },
              col('01', 'Upstream', 'What it realizes: needs and requirements whose intent it carries.', r.up.sort((a, b) => a.hops - b.hops).map((x) => item(x.el, hopNote(x)))),
              col('02', 'Downstream', 'What realizes, satisfies or verifies it.', r.down.sort((a, b) => a.hops - b.hops).map((x) => item(x.el, hopNote(x)))),
              col('03', 'Structure', 'What uses it as a part, connects to it or specializes it.', r.structure.map((x) => item(x.el, x.via)))),
            h('div', { class: 'imp-cols two' },
              col('04', 'Tests to run again', 'Verifying anything above.', r.tests.map((t) => item(t, String(t.props.result || '')))),
              col('05', 'Diagrams to check', 'Showing any of it. Click to open.', r.diagrams.map((d) => h('li', {}, h('button', { class: 'imp-item', type: 'button', onclick: () => { close(true); openDiagram(d.id); } }, h('span', { class: 'imp-kind' }, kindName(d.kind, n)), h('span', { class: 'imp-name' }, d.name))))))),
          value: () => true,
        };
      },
    });
  }
  /** @param {string[]} ids */
  function diagramFromIds(ids) {
    const els = ids.map((id) => model.get(id)).filter((e) => !!e);
    if (!els.length) return;
    const kinds = new Set(els.map((e) => /** @type {any} */ (e).kind));
    const kind = [...kinds].every((k) => k === 'requirement' || k === 'testCase') ? 'req' : [...kinds].every((k) => k === 'package') ? 'pkg' : 'bdd';
    // the deepest element that holds them all and can own the diagram
    const paths = els.map((e) => model.path(/** @type {any} */ (e).id).map((a) => a.id));
    let owner = null;
    for (const a of paths[0]) if (paths.every((p) => p.includes(a)) && model.canCreate(a, kind) && model.get(a)?.owner) owner = a;
    owner = owner || ownerFor(kind);
    if (!owner) { toast('Select where the diagram should go first', true); return; }
    let id = '';
    const names = { req: 'requirements', pkg: 'organization', bdd: 'structure' };
    if (!edit(`New ${kindName(kind, 'sysml').toLowerCase()} from the selection`, (tx) => {
      id = tx.create(kind, { owner, name: `${model.get(/** @type {string} */ (owner))?.name} ${names[/** @type {'req'} */ (kind)]} (${els.length})` });
      if (kind === 'req') populateReq(model, tx, id, notation(), ids);
      else if (kind === 'pkg') populatePkg(model, tx, id, notation(), ids);
      else {
        // parts and ports stand in for their blocks
        const show = [...new Set(els.map((e) => (/** @type {any} */ (e).kind === 'part' || /** @type {any} */ (e).kind === 'port') && /** @type {any} */ (e).props.type ? String(/** @type {any} */ (e).props.type) : /** @type {any} */ (e).id))];
        populate(model, tx, id, show, notation());
      }
    })) return;
    const shown = Object.keys(model.get(id)?.layout?.nodes || {}).length;
    tree.clearMulti();
    expanded.add(owner);
    selected = id;
    tree.render(); props.follow(selected);
    openDiagram(id);
    if (shown < els.length) toast(`${shown} of ${els.length} can be shown on a ${kindName(kind, notation()).toLowerCase()}`);
  }
  function removeEl(id) {
    const e = model.get(id);
    if (!e || e.layer || !e.owner) return;
    const owner = e.owner;
    const sibs = model.children(owner).map((c) => c.id);
    const next = sibs[sibs.indexOf(id) + 1] || sibs[sibs.indexOf(id) - 1] || owner;
    if (edit(`Delete ${e.name}`, (tx) => tx.remove(id))) {
      selected = model.get(next) ? next : null;
      tree.render(); props.render(); paintStage();
      tree.focus();
      toast(`Deleted ${e.name}. ${formatKeys('Mod+Z')} to undo.`);
    }
  }

  /**
   * Where a new element of `kind` goes: inside the selection if it can hold it, else the
   * nearest ancestor that can, else the kind's default layer.
   * @param {string} kind
   */
  function ownerFor(kind) {
    if (selected) {
      const chain = [selected, ...model.path(selected).reverse().map((p) => p.id)];
      for (const id of chain) if (model.canCreate(id, kind)) return id;
    }
    const layer = ELEMENTS[kind].defaultLayer || 'l';
    const pkg = model.layers().find((l) => l.layer === layer);
    return pkg && model.canCreate(pkg.id, kind) ? pkg.id : null;
  }

  // ---------- autosave ----------
  async function flush() {
    if (!pending) return;
    pending = false; saveState = 'saving'; paintStatus();
    try { meta = await ctx.save(model); saveState = 'saved'; }
    catch (e) { saveState = 'error'; toast(`Could not save: ${e instanceof Error ? e.message : e}`, true); }
    paintStatus(); paintTop();
    if (saveState === 'saved' && meta.folder) await syncFolder(false);
  }

  // ---------- folder on disk ----------
  /** @type {'none' | 'synced' | 'saving' | 'locked' | 'conflict' | 'error' | 'missing'} */
  let folderState = meta.folder ? 'synced' : 'none';
  /** The files Loom writes for the model now. */
  const ourFiles = () => projectFiles(model, meta);
  /** Only Loom's files from what is on disk. @param {Record<string, string>} disk */
  const ours = (disk) => pick(disk, [...new Set([...Object.keys(ourFiles()), ...Object.values(LAYER_FILES)])]);
  let syncing = false;
  /**
   * Write the model to the linked folder. When the folder changed outside Loom since the last
   * sync, ask which version wins instead of overwriting. `ask`: may ask for access (a click).
   * @param {boolean} ask
   */
  async function syncFolder(ask) {
    if (!meta.folder || syncing) return;
    syncing = true;
    try {
      const dir = await ctx.projects.folderHandle(meta.id);
      if (!dir) { folderState = 'missing'; return; }
      if (!(await hasAccess(dir, ask))) { folderState = 'locked'; return; }
      folderState = 'saving'; paintStatus();
      const files = ourFiles(), sig = signature(files);
      const disk = ours(await readFolder(dir)), diskSig = signature(disk);
      if (diskSig !== meta.folder.sig && diskSig !== sig && Object.keys(disk).length) { folderState = 'conflict'; paintStatus(); syncing = false; await resolveConflict(); return; }
      if (diskSig !== sig) await writeFolder(dir, files);
      meta = await ctx.projects.synced(meta.id, sig);
      folderState = 'synced';
    } catch (e) {
      folderState = 'error';
      toast(`Could not save to the folder: ${e instanceof Error ? e.message : e}`, true);
    } finally { syncing = false; paintStatus(); }
  }
  /** The folder changed outside Loom (a git pull, another editor): ask which version to keep. */
  async function resolveConflict() {
    const choice = await modal({
      title: `“${meta.folder?.name}” changed outside Loom`, ok: 'Load the folder\'s version',
      build: (close) => ({
        body: h('div', {},
          h('p', { class: 'dialog-text' }, 'The files in the folder were changed since Loom last saved them, for example by git or another editor.'),
          h('p', { class: 'dialog-text' }, 'Load the folder\'s version into Loom (one step you can undo), or keep Loom\'s version and overwrite the folder\'s files.'),
          h('button', { class: 'btn sm', type: 'button', onclick: () => close('keep') }, 'Keep Loom\'s version and overwrite the folder')),
        value: () => 'load',
      }),
    });
    if (choice === 'load') await loadFromFolder();
    else if (choice === 'keep') { if (meta.folder) meta = await ctx.projects.synced(meta.id, '(overwrite)'); folderState = 'synced'; await syncFolder(true); }
    else paintStatus();
  }
  /** Bring the folder's files into the model, as one undoable edit. */
  async function loadFromFolder() {
    const dir = meta.folder ? await ctx.projects.folderHandle(meta.id) : null;
    if (!dir || !(await hasAccess(dir, true))) { toast('Loom cannot read the folder. Allow access and try again.', true); return; }
    const disk = ours(await readFolder(dir));
    try {
      const snap = snapshotFromFiles(model, disk);
      const s = applySnapshot(model, snap, 'Load from folder');
      meta = await ctx.projects.synced(meta.id, signature(disk));
      folderState = 'synced';
      toast(s.created + s.removed + s.changed ? `Loaded from the folder: ${s.created} added, ${s.removed} removed, ${s.changed} changed. ${formatKeys('Mod+Z')} to undo.` : 'The folder matches the model');
    } catch (e) {
      folderState = 'error';
      toast(e instanceof FileError || e instanceof ModelError ? `The folder has a problem: ${e.message}` : `Could not load the folder: ${e instanceof Error ? e.message : e}`, true);
    }
    paintStatus();
  }
  /** Link this project to a folder (choosing one) and save into it. */
  async function linkFolder() {
    if (!canUseFolders()) { toast('This browser cannot save to folders. Use Export .zip instead (Chrome, Edge and Arc can).', true); return; }
    const dir = await pickFolder();
    if (!dir) return;
    const disk = await readFolder(dir);
    const foreign = PROJECT_FILE in disk || Object.values(LAYER_FILES).some((f) => f in disk);
    if (foreign && !(await confirm({ title: `Replace the project in “${dir.name}”?`, body: 'That folder already holds a Loom project. Saving this project there replaces its .sysml and .loom files. Other files in the folder are left alone.', ok: 'Replace its files', danger: true }))) return;
    const files = ourFiles();
    await writeFolder(dir, files);
    meta = await ctx.projects.link(meta.id, dir, dir.name, signature(files));
    folderState = 'synced';
    paintStatus(); props.render();
    toast(`Saved to “${dir.name}”. Loom now keeps it up to date as you work.`);
  }
  async function unlinkFolder() {
    if (!meta.folder) return;
    const name = meta.folder.name;
    meta = await ctx.projects.unlink(meta.id);
    folderState = 'none';
    paintStatus(); props.render();
    toast(`No longer saving to “${name}”. Its files stay as they are.`);
  }
  /** On opening: if the folder changed since the last sync, offer to load it. */
  async function checkFolderOnOpen() {
    if (!meta.folder) return;
    const dir = await ctx.projects.folderHandle(meta.id);
    if (!dir) { folderState = 'missing'; paintStatus(); return; }
    if (!(await hasAccess(dir, false))) { folderState = 'locked'; paintStatus(); return; }
    try {
      const disk = ours(await readFolder(dir));
      if (Object.keys(disk).length && signature(disk) !== meta.folder.sig) { folderState = 'conflict'; paintStatus(); await resolveConflict(); }
    } catch { folderState = 'error'; paintStatus(); }
  }
  /** The status bar's folder button. */
  function folderPill() {
    if (!meta.folder) return null;
    const n = meta.folder.name;
    /** @type {Record<string, [string, string, () => void]>} */
    const states = {
      synced: [`Folder: ${n}`, 'good', () => syncFolder(true)],
      saving: ['Saving to folder…', '', () => {}],
      locked: [`Allow access to ${n}`, 'warn', () => syncFolder(true)],
      conflict: [`${n} changed outside Loom`, 'warn', () => resolveConflict()],
      error: [`Folder problem: retry`, 'bad', () => syncFolder(true)],
      missing: [`Folder link lost`, 'bad', () => linkFolder()],
      none: ['', '', () => {}],
    };
    const [label, cls, run] = states[folderState];
    return h('button', { class: `pill folder-pill ${cls}`, type: 'button', title: folderState === 'synced' ? `Saved to the folder “${n}” as SysML text. Click to save now.` : label, onclick: run }, icon('folder'), h('span', {}, label));
  }
  let modelRev = 0;
  const unsub = model.subscribe((ev) => {
    modelRev++;
    if (ev.cause === 'load') return;
    pending = true; saveState = 'saving';
    clearTimeout(saveTimer); saveTimer = setTimeout(flush, 400);
    if (selected && !model.get(selected)) selected = null;
    for (const t of [...tabs]) if (!isView(t) && !model.get(t)) closeTab(t);
    tree.render(); props.render(); paintStage(); paintStatus(); paintTop(); paintTabs();
    currentView()?.invalidate();
    if (ev.cause !== 'do') toast(`${ev.cause === 'undo' ? 'Undid' : 'Redid'}: ${ev.label}`);
  });
  const unsubValid = validator.subscribe(() => { tree.render(); props.render(); paintStatus(); problemsPanel?.render(); currentView()?.invalidate(); });
  const unsubSettings = settings.subscribe(() => { paintPane(); paintProblems(); problemsPanel?.render(); tree.render(); props.render(); paintStage(); paintStatus(); paintShell(); paintTop(); paintTabs(); currentView()?.invalidate(); });
  const onUnload = () => { if (pending) flush(); };
  addEventListener('beforeunload', onUnload);

  // ---------- layout ----------
  const shell = h('div', { class: 'shell' });
  /** The sidebar's width and whether it shows. */
  function paintShell() {
    const st = settings.get();
    shell.classList.toggle('no-side', !st.sidebar);
    shell.style.setProperty('--side-w', `${st.sidebarWidth}px`);
  }
  paintShell();
  const top = h('header', { class: 'topbar' });
  top.classList.add('gb-top');
  const stage = h('div', { class: 'stage', role: 'region', 'aria-label': 'Model overview' });
  const tabbar = h('div', { class: 'tabbar', role: 'tablist', 'aria-label': 'Open views' });
  const content = h('div', { class: 'content' });
  /** @type {ReturnType<typeof createTextPane> | null} */
  let pane = null;
  const workrow = h('div', { class: 'workrow' }, content);
  function paintPane() {
    const want = settings.get().textPane;
    if (want && !pane) {
      pane = createTextPane({
        model, selected: () => selected, select, toast,
        close: () => settings.update((st) => { st.textPane = false; }),
        width: () => settings.get().textWidth,
        setWidth: (w) => settings.update((st) => { st.textWidth = w; }),
      });
      workrow.append(pane.el);
      pane.syncSelection(selected);
    } else if (!want && pane) { pane.dispose(); pane.el.remove(); pane = null; }
  }
  const status = h('footer', { class: 'statusbar k-strip', 'aria-label': 'Readouts' });
  const crumbs = h('nav', { class: 'where', 'aria-label': 'Where you are' });
  const mainEl = h('main', { class: 'main' }, tabbar, crumbs, workrow, status);
  function paintProblems() {
    const want = settings.get().problems;
    if (want && !problemsPanel) {
      problemsPanel = createProblemsPanel({ model, validator, settings, notation, selected: () => selected, select, reveal, fix: fixProblem, ignore: ignoreProblem, openRules: () => openRules() });
      mainEl.append(problemsPanel.el);
    } else if (!want && problemsPanel) { problemsPanel.el.remove(); problemsPanel = null; }
  }

  // type to narrow the browser to matching names (Esc clears)
  const treeFilter = h('div', { class: 'tree-filter' }, icon('search'), h('input', { type: 'search', placeholder: 'Filter by name', 'aria-label': 'Filter the model browser by name', spellcheck: 'false' }));
  const filterInput = /** @type {HTMLInputElement} */ (treeFilter.querySelector('input'));
  filterInput.addEventListener('input', () => tree.setFilter(filterInput.value));
  filterInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && filterInput.value) { ev.stopPropagation(); filterInput.value = ''; tree.setFilter(''); }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); /** @type {HTMLElement | null} */ (tree.el.querySelector('.ti-name.hit')?.closest('.ti') || tree.el.querySelector('.ti'))?.focus(); }
  });
  const sidebar = h('aside', { class: 'sidebar', 'aria-label': 'Model' },
    h('div', { class: 'nav-group side-title' }, h('span', { class: 'grow' }, 'Model'),
      h('button', { class: 'icon-btn xs', type: 'button', 'aria-label': 'Add an element', title: 'Add an element where the selection is', 'aria-haspopup': 'menu', onclick: (/** @type {Event} */ e) => addHereMenu(/** @type {HTMLElement} */ (e.currentTarget)) }, icon('plus')),
      h('button', { class: 'icon-btn xs', type: 'button', 'aria-label': 'Collapse all', title: 'Collapse all', onclick: () => tree.collapseAll() }, icon('collapse')),
      h('button', { class: 'icon-btn xs', type: 'button', 'aria-label': 'Browser options', title: 'Browser options', 'aria-haspopup': 'menu', onclick: (/** @type {Event} */ e) => popupMenu(/** @type {HTMLElement} */ (e.currentTarget), [
        { label: 'New set (a top-level folder of your own)', run: () => newSet() },
        { label: `Framework: ${frameworkOf(model).name}…`, run: () => chooseFramework() },
        'sep',
        { label: `${settings.get().treeLines ? '✓ ' : ''}Show lines (flows, transitions, connectors)`, run: () => settings.update((st) => { st.treeLines = !st.treeLines; }) },
        { label: 'Collapse all', run: () => tree.collapseAll() },
        { label: settings.get().density === 'compact' ? 'Comfortable spacing' : 'Compact spacing', run: () => settings.update((st) => { st.density = st.density === 'compact' ? 'comfortable' : 'compact'; }) },
      ], { title: 'Model browser' }) }, icon('more')),
      h('button', { class: 'icon-btn xs', type: 'button', 'aria-label': 'Hide the model browser', title: `Hide the model browser (${formatKeys('Mod+B')})`, onclick: () => commands.run('view.sidebar') }, icon('sidebar'))),
    treeFilter,
    tree.el);

  // ---------- the Views menu (the top bar's Views button): every view, diagram and table, and the app ----------
  const viewsBtn = h('button', { class: 'gb-btn gb-views', type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'views-menu', title: 'Every view of the project, and the app' }, h('span', {}, 'Views'), icon('menu'));
  const viewsMenu = h('div', { class: 'gb-menu', id: 'views-menu', role: 'dialog', 'aria-label': 'Views', hidden: true });
  document.body.append(viewsMenu);
  function paintViewsMenu() {
    const n = notation();
    const col = (/** @type {string} */ num, /** @type {string} */ title, /** @type {any[]} */ items) => h('section', { class: 'gb-menu-col' }, h('h3', {}, h('span', { class: 'gb-n' }, num), title), ...items);
    const item = (/** @type {string} */ ic, /** @type {string} */ label, /** @type {() => void} */ run, /** @type {boolean} */ on = false, /** @type {string} */ hint = '') =>
      h('button', { type: 'button', class: on ? 'active' : '', 'aria-current': on ? 'page' : undefined, title: label, onclick: () => { setViewsMenu(false); run(); } }, icon(ic), h('span', {}, label), hint ? h('span', { class: 'gb-hint' }, hint) : null);
    const diagrams = model.all().filter((e) => isDiagram(e.kind) && !GRID_KINDS.includes(e.kind)).sort((a, b) => a.name.localeCompare(b.name));
    const grids = model.all().filter((e) => GRID_KINDS.includes(e.kind)).sort((a, b) => a.name.localeCompare(b.name));
    viewsMenu.replaceChildren(
      h('div', { class: 'gb-menu-grid' },
        col('01', 'Project', VIEWS.filter((v) => v.id !== 'diagrams' && v.id !== 'tables').map((v) => item(v.icon, v.name, () => { if (v.id === 'overview') { active = 'overview'; paintMain(); } else openDiagram(v.id); }, active === v.id))),
        col('02', 'Diagrams', [
          ...diagrams.slice(0, 12).map((d) => item(KIND_ICON[d.kind] || 'diagram', d.name, () => openDiagram(d.id), active === d.id, d.kind)),
          diagrams.length > 12 ? h('p', { class: 'gb-more' }, `and ${diagrams.length - 12} more in the model browser`) : null,
          h('button', { type: 'button', class: 'gb-new', 'aria-haspopup': 'menu', onclick: (/** @type {Event} */ e) => diagramsMenu(/** @type {HTMLElement} */ (e.currentTarget)) }, icon('plus'), h('span', {}, 'Open or create a diagram…')),
        ]),
        col('03', 'Tables & matrices', [
          ...grids.slice(0, 10).map((d) => item(KIND_ICON[d.kind] || 'table', d.name, () => openDiagram(d.id), active === d.id)),
          h('button', { type: 'button', class: 'gb-new', 'aria-haspopup': 'menu', onclick: (/** @type {Event} */ e) => gridsMenu(/** @type {HTMLElement} */ (e.currentTarget)) }, icon('plus'), h('span', {}, 'Open or create a table…')),
        ]),
        col('04', 'Loom', [
          h('a', { href: '#/', onclick: () => setViewsMenu(false) }, icon('home'), h('span', {}, 'All projects')),
          item('palette', 'Preferences', () => commands.run('prefs.open'), false, formatKeys('Mod+,')),
          item('keyboard', 'Shortcuts', () => commands.run('help.shortcuts')),
          item('sidebar', settings.get().sidebar ? 'Hide the model browser' : 'Show the model browser', () => commands.run('view.sidebar'), false, formatKeys('Mod+B')),
        ])),
      h('div', { class: 'gb-menu-foot' }, h('span', { class: 'gb-credit' }, 'Pteronautics Loom'), h('span', { class: 'gb-credit' }, 'Made by Andrew Aguiar')));
  }
  const placeViews = () => { const r = viewsBtn.getBoundingClientRect(); viewsMenu.style.top = `${r.bottom + 8}px`; viewsMenu.style.right = `${Math.max(8, innerWidth - r.right)}px`; };
  const viewsOutside = (/** @type {Event} */ e) => { const t = /** @type {Node} */ (e.target); if (!viewsMenu.contains(t) && !viewsBtn.contains(t) && !(/** @type {HTMLElement} */ (t).closest?.('.popmenu'))) setViewsMenu(false); };
  const viewsEsc = (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Escape' && !document.querySelector('.popmenu')) { e.preventDefault(); setViewsMenu(false, true); } };
  /** @param {boolean} open @param {boolean} [refocus] */
  function setViewsMenu(open, refocus) {
    if (open === !viewsMenu.hidden) return;
    viewsMenu.hidden = !open; viewsBtn.setAttribute('aria-expanded', String(open));
    if (open) { paintViewsMenu(); placeViews(); addEventListener('pointerdown', viewsOutside, true); addEventListener('keydown', viewsEsc, true); addEventListener('resize', placeViews); /** @type {HTMLElement | null} */ (viewsMenu.querySelector('.active') || viewsMenu.querySelector('button, a'))?.focus(); }
    else { removeEventListener('pointerdown', viewsOutside, true); removeEventListener('keydown', viewsEsc, true); removeEventListener('resize', placeViews); if (refocus) viewsBtn.focus(); }
  }
  viewsBtn.addEventListener('click', () => setViewsMenu(viewsMenu.hidden));
  const themeBtn = h('button', { class: 'gb-btn gb-icon', type: 'button', onclick: () => toggleTheme() });
  const paintThemeBtn = () => { const dark = resolvedTheme() === 'dark'; themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon')); themeBtn.title = dark ? 'Light theme' : 'Dark theme'; themeBtn.setAttribute('aria-label', themeBtn.title); };
  paintThemeBtn(); addEventListener('themechange', paintThemeBtn);

  // drag the sidebar's edge to resize it; double-click the edge for the default width
  const resizer = h('div', { class: 'side-resizer', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the sidebar', tabindex: '0', title: 'Drag to resize · double-click to reset' });
  resizer.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    resizer.setPointerCapture(ev.pointerId);
    const x0 = ev.clientX, w0 = settings.get().sidebarWidth;
    document.body.classList.add('col-resizing');
    const move = (/** @type {PointerEvent} */ e) => shell.style.setProperty('--side-w', `${Math.round(Math.min(560, Math.max(180, w0 + e.clientX - x0)))}px`);
    const up = (/** @type {PointerEvent} */ e) => {
      resizer.removeEventListener('pointermove', move); resizer.removeEventListener('pointerup', up);
      document.body.classList.remove('col-resizing');
      const w = Math.round(Math.min(560, Math.max(180, w0 + e.clientX - x0)));
      settings.update((st) => { st.sidebarWidth = w; });
    };
    resizer.addEventListener('pointermove', move); resizer.addEventListener('pointerup', up);
  });
  resizer.addEventListener('dblclick', () => settings.update((st) => { st.sidebarWidth = 260; }));
  resizer.addEventListener('keydown', (ev) => {
    const step = ev.shiftKey ? 40 : 10;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); settings.update((st) => { st.sidebarWidth += ev.key === 'ArrowLeft' ? -step : step; }); }
  });

  /** Add an element where the selection is (the + beside "Model"). @param {HTMLElement} anchor */
  function addHereMenu(anchor) {
    const sel = selected ? model.get(selected) : undefined;
    const owner = sel && childKinds(sel.kind).length ? sel : sel?.owner ? model.get(sel.owner) : model.layers()[0];
    if (!owner) return;
    popupMenu(anchor, childKinds(owner.kind).map((k) => ({ label: kindName(k, notation()), hint: ELEMENTS[k].abbr, run: () => create(k, owner.id) })), { title: `Add inside ${owner.name}` });
  }

  /** Pick the project's framework (RFLP, Arcadia, MagicGrid, OOSEM, the SysML pillars). */
  async function chooseFramework() {
    if (await openFrameworkDialog(model)) toast(`Now organized as ${frameworkOf(model).name}. ${formatKeys('Mod+Z')} to undo.`);
  }
  /** Everything about the project, in one menu (the project name in the top bar). @param {HTMLElement} anchor */
  function projectMenu(anchor) {
    const st = settings.get();
    const folders = canUseFolders();
    popupMenu(anchor, [
      { label: 'Project settings…', hint: 'name, files, display', run: () => props.show(null) },
      { label: 'Rename project…', run: async () => { const v = await prompt({ title: 'Rename project', label: 'Name', value: model.root().name, ok: 'Rename' }); if (v && v.trim()) edit('Rename project', (tx) => tx.rename(model.root().id, v.trim())); } },
      'sep',
      ...(meta.folder
        ? [{ label: `Save now to “${meta.folder.name}”`, run: () => commands.run('project.folder.sync') }, { label: 'Load changes from the folder', run: () => commands.run('project.folder.load') }, { label: 'Stop saving to the folder', run: () => commands.run('project.folder.unlink') }]
        : folders ? [{ label: 'Save to a folder (SysML text, for git)…', run: () => commands.run('project.folder.link') }] : []),
      { label: 'Export .zip (SysML text)', run: () => commands.run('project.exportZip') },
      { label: 'Export .loom.json', hint: formatKeys('Mod+Shift+E'), run: () => commands.run('project.export') },
      'sep',
      { label: 'Import requirements (ReqIF, Excel, CSV)…', run: () => commands.run('interop.importReqs') },
      { label: 'Export requirements…', run: () => commands.run('interop.exportReqs') },
      { label: 'Export to Cameo (XMI)…', run: () => commands.run('interop.exportModel') },
      { label: 'Generate a document (HTML, PDF)…', run: () => commands.run('doc.generate') },
      { label: 'Send to a SysML v2 server…', run: () => commands.run('api.send') },
      'sep',
      { label: st.textPane ? 'Hide the SysML v2 text' : 'Show the SysML v2 text', hint: formatKeys('Mod+E'), run: () => commands.run('view.text') },
      { label: `Framework: ${frameworkOf(model).name}…`, hint: 'RFLP, Arcadia, MagicGrid…', run: () => chooseFramework() },
      { label: 'New set (a top-level folder of your own)', run: () => newSet() },
      { label: 'Validation rules…', run: () => openRules() },
      { label: 'New profile (your own stereotypes)', run: () => newProfile() },
    ], { title: model.root().name });
  }
  /** The notation switch (the status bar). @param {HTMLElement} anchor */
  function notationMenu(anchor) {
    const cur = notation();
    popupMenu(anchor, /** @type {const} */ ([['sysml', 'SysML', 'Block, part property, block definition diagram'], ['v2', 'SysML v2', 'part def, part, general view'], ['guided', 'Guided', 'Plain words, for newcomers']]).map(([v, label, hint]) => ({
      label: `${cur === v ? '✓ ' : ''}${label}`, hint, run: () => commands.run(`notation.${v}`),
    })), { title: 'Notation' });
  }

  function paintTop() {
    const st = settings.get();
    top.replaceChildren(...[
      h('a', { class: 'gb-brand', href: '#/', title: 'Pteronautics Loom: all projects', 'aria-label': 'Pteronautics Loom: all projects' }, brandMark(), h('span', { class: 'gb-name' }, 'Pteronautics'), h('span', { class: 'gb-sub' }, 'Loom')),
      h('button', { class: 'k-tile side-tile', type: 'button', 'aria-pressed': String(st.sidebar), title: `${st.sidebar ? 'Hide' : 'Show'} the model browser (${formatKeys('Mod+B')})`, onclick: () => commands.run('view.sidebar') }, icon('sidebar'), h('span', { class: 'k-tile-l' }, 'Model')),
      h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' },
        h('a', { href: '#/', class: 'crumb-link' }, 'Projects'), h('span', { class: 'sep' }, '/'),
        h('button', { class: 'crumb-project', type: 'button', 'aria-haspopup': 'menu', title: 'Project: settings, files, exchange and more', onclick: (/** @type {Event} */ e) => projectMenu(/** @type {HTMLElement} */ (e.currentTarget)) },
          h('b', { class: 'crumb-current' }, model.root().name), icon('chevDown'))),
      h('div', { class: 'grow' }),
      h('div', { class: 'undo-group' },
        h('button', { class: 'icon-btn', type: 'button', disabled: model.canUndo() ? undefined : true, 'aria-label': 'Undo', title: model.canUndo() ? `Undo ${model.undoLabel()} (${formatKeys('Mod+Z')})` : 'Nothing to undo', onclick: () => commands.run('edit.undo') }, icon('undo')),
        h('button', { class: 'icon-btn', type: 'button', disabled: model.canRedo() ? undefined : true, 'aria-label': 'Redo', title: model.canRedo() ? `Redo ${model.redoLabel()} (${formatKeys('Mod+Shift+Z')})` : 'Nothing to redo', onclick: () => commands.run('edit.redo') }, icon('redo'))),
      h('div', { class: 'top-tools' },
        h('button', { class: 'icon-btn' + (st.textPane ? ' on' : ''), type: 'button', 'aria-label': 'SysML v2 text', 'aria-pressed': String(st.textPane), title: `SysML v2 text (${formatKeys('Mod+E')})`, onclick: () => commands.run('view.text') }, icon('code')),
        h('button', { class: 'icon-btn' + (st.problems ? ' on' : ''), type: 'button', 'aria-label': 'Problems', 'aria-pressed': String(st.problems), title: `Problems (${formatKeys('Mod+Shift+M')})`, onclick: () => commands.run('view.problems') }, icon('alert')),
        h('button', { class: 'icon-btn' + (props.isOpen() ? ' on' : ''), type: 'button', 'aria-label': 'Properties', 'aria-pressed': String(props.isOpen()), title: `Properties of the selection (${formatKeys('Mod+.')}, or double-click an element)`, onclick: () => toggleProps() }, icon('panel'))),
      h('div', { class: 'gb-cluster' },
        h('button', { class: 'gb-btn gb-search palette-trigger', type: 'button', onclick: () => commands.run('palette.open'), 'aria-label': 'Search the model or run a command', title: `Search the model or run a command (${formatKeys('Mod+K')})` },
          icon('search'), h('span', { class: 'pt-label' }, 'Search'), h('span', { class: 'kbd' }, formatKeys('Mod+K'))),
        themeBtn, viewsBtn),
    ]);
  }
  /** Show the selection's properties, or close them. */
  function toggleProps() { props.toggle(selected); paintTop(); }

  function paintStage() {
    const n = notation();
    const total = (model.elementCount() - 1 - model.sets().length);
    const layerCards = model.sets().map((l) => {
      // a core set (its role's color and what it is for) or a set of your own
      const base = l.layer ? /** @type {typeof LAYERS[number]} */ (LAYERS.find((x) => x.id === l.layer)) : null;
      const info = { name: l.name, note: base ? roleNote(model, /** @type {string} */ (l.layer)) : String(l.props.doc || 'A set of your own'), color: setColor(l) };
      const kids = model.children(l.id);
      let deep = 0; const walk = (/** @type {string} */ x) => { for (const c of model.children(x)) { deep++; walk(c.id); } }; walk(l.id);
      return h('section', { class: 'lcard', style: { '--lc': info.color } },
        h('div', { class: 'lcard-head' },
          h('span', { class: 'lcard-dot' }), h('h3', {}, info.name), h('span', { class: 'lcard-n mono' }, String(deep))),
        h('p', { class: 'lcard-note' }, info.note),
        kids.length
          ? h('ul', { class: 'lcard-list' }, kids.slice(0, 6).map((k) => h('li', {}, h('button', { type: 'button', class: 'lcard-item' + (selected === k.id ? ' sel' : ''), title: k.name, onclick: () => select(k.id) },
            kindBadge(k, info.color, n), h('span', { class: 'lcard-name' }, k.name)))),
          kids.length > 6 ? h('li', { class: 'muted small' }, `and ${kids.length - 6} more`) : null)
          : h('p', { class: 'lcard-empty' }, 'Empty'),
        h('button', { class: 'btn sm lcard-add', type: 'button', 'aria-haspopup': 'menu',
          onclick: (/** @type {Event} */ ev) => popupMenu(/** @type {HTMLElement} */ (ev.currentTarget), childKinds(l.kind).map((k) => ({ label: kindName(k, n), hint: ELEMENTS[k].abbr, run: () => create(k, l.id) })), { title: `Add to ${info.name}` }) },
        icon('plus'), `Add to ${info.name.toLowerCase()}`));
    });
    stage.replaceChildren(h('div', { class: 'overview' },
      h('div', { class: 'overview-head' },
        h('div', {},
          h('div', { class: 'eyebrow' }, total ? 'Model overview' : 'New project'),
          h('h2', {}, total ? model.root().name : 'Start your model')),
        h('p', { class: 'overview-sub' }, total
          ? `${total} elements and ${model.count() - model.elementCount()} relationships, organized as ${frameworkOf(model).name}. Open a diagram with the + beside the tabs, and double-click anything to edit it.`
          : n === 'guided'
            ? 'A Loom model has four layers. Start with what the system must do, then describe the parts that do it.'
            : `Loom organizes this model as ${frameworkOf(model).name} (change it in the project menu), traced end to end from what is needed to what gets built. Use the + buttons or the command palette to add elements.`)),
      h('div', { class: 'lgrid' }, layerCards)));
  }

  // the readout strip under the views: coverage measured from the model (worked out a moment after edits), problems, and the file
  /** @type {import('../model/trace.js').Coverage | null} */
  let cov = null;
  let covTimer = 0;
  let covVersion = -1;
  function refreshCoverage() {
    if (covVersion === modelRev) return;
    clearTimeout(covTimer);
    covTimer = window.setTimeout(() => { try { cov = coverage(model); covVersion = modelRev; } catch { cov = null; } paintStatus(); }, cov ? 300 : 0);
  }
  function paintStatus() {
    const st = settings.get();
    refreshCoverage();
    /** A readout: label, the number, a detail line, and a bar for how far along. */
    const ro = (/** @type {string} */ label, /** @type {{ total: number, done: number } | null} */ m, /** @type {string} */ open, /** @type {string} */ what) => {
      const p = m ? pct(m) : 0;
      return h('button', { class: 'k-ro' + (m && m.total && p < 100 ? ' partial' : ''), type: 'button', style: { '--p': `${p}%` }, title: m ? `${label}: ${m.done} of ${m.total} ${what}. Open the ${open === 'v:trace' ? 'RFLP trace' : 'Systems V'}` : label, onclick: () => openDiagram(open) },
        h('span', { class: 'k-ro-l' }, label),
        h('span', { class: 'k-ro-v' }, h('b', {}, m && m.total ? `${p}%` : '–'), h('span', { class: 'k-ro-d' }, m ? `${m.done}/${m.total}` : '')));
    };
    status.replaceChildren(...[
      ro('Satisfied', cov?.satisfied || null, 'v:home', 'requirements satisfied'),
      ro('Verified', cov?.verified || null, 'v:home', 'requirements verified'),
      ro('Allocated', cov?.functions || null, 'v:trace', 'functions allocated'),
      ro('Realized', cov?.logical || null, 'v:trace', 'logical blocks realized physically'),
      problemsPill(),
      h('div', { class: 'strip-meta' },
        h('span', { class: 'save-state ' + saveState }, h('span', { class: 'ok-dot' }), saveState === 'saved' ? 'Saved on this device' : saveState === 'saving' ? 'Saving…' : 'Not saved'),
        h('span', { class: 'mono' }, `${(model.elementCount() - 1 - model.sets().length)} elements`),
        folderPill(),
        h('button', { class: 'pill notation-pill', type: 'button', 'aria-haspopup': 'menu', title: 'Change the notation: the names Loom uses (the model stays the same)', onclick: (/** @type {Event} */ e) => notationMenu(/** @type {HTMLElement} */ (e.currentTarget)) }, st.notation === 'guided' ? 'Guided' : st.notation === 'v2' ? 'SysML v2' : 'SysML', icon('chevDown'))),
    ].filter((x) => x !== null));
  }

  /** The status bar's problem counts: click to show or hide the problems panel. */
  function problemsPill() {
    const r = validator.report(), c = r.counts;
    const shown = settings.get().problems;
    if (r.version < 0) return h('span', { class: 'k-ro no-bar prob-ro', title: 'Checking the model against the rules' }, h('span', { class: 'k-ro-l' }, 'Problems'), h('span', { class: 'k-ro-v' }, h('b', {}, '…'), h('span', { class: 'k-ro-d' }, 'checking')));
    const total = c.error + c.warning + c.info;
    return h('button', { class: 'k-ro no-bar prob-ro' + (c.error ? ' has-error' : c.warning ? ' has-warning' : ''), type: 'button', 'aria-pressed': String(shown),
      title: `${total ? `${c.error} errors, ${c.warning} warnings, ${c.info} notes` : 'No problems'}. ${shown ? 'Hide' : 'Show'} the problems panel (${formatKeys('Mod+Shift+M')})`,
      onclick: () => commands.run('view.problems') },
    h('span', { class: 'k-ro-l' }, 'Problems'),
    h('span', { class: 'k-ro-v' }, h('b', {}, String(total)),
      h('span', { class: 'k-ro-d prob-counts' }, total
        ? [c.error ? h('span', { class: 'sev-error' }, icon(SEV_ICON.error), String(c.error)) : null, c.warning ? h('span', { class: 'sev-warning' }, icon(SEV_ICON.warning), String(c.warning)) : null, c.info ? h('span', { class: 'sev-info' }, icon(SEV_ICON.info), String(c.info)) : null]
        : [icon('check'), 'none'])));
  }

  function paintTabs() {
    const tab = (/** @type {string} */ id, /** @type {string} */ label, /** @type {string} */ ic, /** @type {boolean} */ closable) => {
      const on = active === id;
      return h('div', { class: 'tab' + (on ? ' on' : ''), role: 'presentation' },
        h('button', { class: 'tab-btn', type: 'button', role: 'tab', 'aria-selected': String(on), title: label, onclick: () => { active = id; paintMain(); if (id !== 'overview') currentView()?.focus(); } },
          icon(ic), h('span', { class: 'tab-label' }, label)),
        closable ? h('button', { class: 'tab-x', type: 'button', 'aria-label': `Close ${label}`, onclick: () => closeTab(id) }, icon('x')) : null);
    };
    tabbar.replaceChildren(
      tab('v:home', PROJECT_VIEWS['v:home'].name, PROJECT_VIEWS['v:home'].icon, false),
      tab('overview', 'Model overview', 'grid', false),
      ...tabs.filter((id) => id !== 'v:home').map((id) => isView(id) ? tab(id, PROJECT_VIEWS[id].name, PROJECT_VIEWS[id].icon, id !== 'v:home') : tab(id, model.get(id)?.name || 'Diagram', KIND_ICON[model.get(id)?.kind || ''] || 'diagram', true)),
      h('button', { class: 'icon-btn sm tab-new', type: 'button', 'aria-label': 'Open or create a diagram', title: 'Open or create a diagram', onclick: (/** @type {Event} */ e) => diagramsMenu(/** @type {HTMLElement} */ (e.currentTarget)) }, icon('plus')));
  }
  // ---------- back and forward, like a browser, across the views you opened ----------
  /** @type {string[]} */
  const backStack = [];
  /** @type {string[]} */
  const fwdStack = [];
  let shownActive = '';
  let navigating = false;
  /** Can this view still be shown (a diagram may have been deleted since)? @param {string} id */
  const stillThere = (id) => id === 'overview' || isView(id) || !!model.get(id);
  /** @param {1 | -1} dir */
  function navigate(dir) {
    const from = dir < 0 ? backStack : fwdStack, to = dir < 0 ? fwdStack : backStack;
    while (from.length && !stillThere(/** @type {string} */ (from[from.length - 1]))) from.pop();
    const id = from.pop();
    if (!id) { toast(dir < 0 ? 'Nothing to go back to' : 'Nothing to go forward to'); return; }
    to.push(active);
    navigating = true;
    try { if (id === 'overview') { active = id; paintMain(); } else openDiagram(id); } finally { navigating = false; }
  }
  function paintCrumbs() {
    const btn = (/** @type {1 | -1} */ dir) => h('button', { class: 'icon-btn sm', type: 'button', disabled: (dir < 0 ? backStack : fwdStack).length ? undefined : true, 'aria-label': dir < 0 ? 'Back' : 'Forward', title: `${dir < 0 ? 'Back' : 'Forward'} (${formatKeys(dir < 0 ? 'Mod+[' : 'Mod+]')})`, onclick: () => navigate(dir) }, icon(dir < 0 ? 'back' : 'forward'));
    /** @type {(Node | null)[]} */
    const trail = [];
    const sep = () => h('span', { class: 'where-sep', 'aria-hidden': 'true' }, '›');
    if (active === 'overview' || isView(active)) trail.push(h('span', { class: 'where-c here' }, active === 'overview' ? 'Model overview' : PROJECT_VIEWS[active].name));
    else {
      const d = model.get(active);
      /** @type {import('../model/model.js').Element[]} */
      const chain = [];
      // from its set down (the project's name is already in the top bar)
      for (let e = d?.owner ? model.get(d.owner) : undefined; e && e.owner; e = model.get(e.owner)) chain.unshift(e);
      for (const e of chain) {
        trail.push(h('button', { class: 'where-c', type: 'button', title: `Show ${e.name} in the model browser`, onclick: () => select(e.id) }, e.name), sep());
      }
      if (d) trail.push(h('span', { class: 'where-c here' }, h('span', { class: 'where-kind mono' }, d.kind), d.name));
    }
    crumbs.replaceChildren(btn(-1), btn(1), h('div', { class: 'where-trail' }, ...trail));
  }
  function paintMain() {
    if (active !== shownActive) {
      if (shownActive && !navigating) { backStack.push(shownActive); fwdStack.length = 0; if (backStack.length > 100) backStack.shift(); }
      shownActive = active;
    }
    paintCrumbs();
    paintTabs();
    if (active === 'overview') { if (content.firstChild !== stage) content.replaceChildren(stage); paintStage(); return; }
    const v = viewFor(active);
    if (content.firstChild !== v.el) content.replaceChildren(v.el);
    v.invalidate();
  }

  shell.append(top, sidebar, resizer, mainEl, props.el);
  paintPane();
  paintProblems();
  checkFolderOnOpen();
  root.replaceChildren(shell, diffStyle);
  paintTop(); paintMain(); paintStatus();

  /** Commands the app routes here while this project is open. */
  return {
    model,
    selected: () => selected,
    select,
    /** @param {string} kind */
    canNew: (kind) => ownerFor(kind) !== null,
    /** @param {string} kind */
    newElement(kind) { const o = ownerFor(kind); if (o) create(kind, o); },
    rename() { if (selected) { const e = model.get(selected); if (e && e.owner) tree.startRename(selected); } },
    /** Can the selection be renamed (anything but the project root and relationships)? */
    canRenameSelection: () => { const e = selected ? model.get(selected) : undefined; return !!e && !!e.owner && !isRel(e.kind); },
    /** Show or hide the selection's properties. */
    toggleProps,
    /** The project's settings, in the properties panel. */
    projectSettings: () => { props.show(null); paintTop(); },
    canEditSelection: () => { const e = selected ? model.get(selected) : undefined; return !!e && !e.layer && !!e.owner && !isRel(e.kind); },
    remove() { if (selected) removeEl(selected); },
    flush,
    meta: () => meta,
    /** Elements for the palette's search. */
    searchItems: () => model.all().filter((e) => !isRel(e.kind) && e.owner).map((e) => ({ id: e.id, name: e.name, kind: kindName(e.kind, notation()) })),
    newDiagram,
    openDiagram,
    openOrCreate,
    openIcd,
    diagramFrom,
    /** Impact analysis of the selection. */
    impact() { if (selected) impactDialog(selected); },
    /** Raise a review comment on the selection. */
    comment() { commentOn(selected); },
    canComment: () => !!commentTarget(model, selected),
    present,
    /** The rows selected in the model browser (⌘/Shift-click selects several). */
    browserSelection: () => tree.multi(),
    /** Set a property on many elements: the boxes selected on the diagram, or everything of a kind inside the selected package. */
    async bulkEdit() {
      const inTree = tree.multi();
      if (inTree.length > 1) { bulkEditDialog(model, edit, inTree, { notation: notation(), what: `The ${inTree.length} rows selected in the model browser` }); return; }
      const v = activeView();
      const onCanvas = v ? [...new Set(v.selection().map((k) => k.slice(k.lastIndexOf('/') + 1).replace(/^.*#/, '')))].filter((id) => model.get(id)) : [];
      if (onCanvas.length > 1) { bulkEditDialog(model, edit, onCanvas, { notation: notation(), what: `The ${onCanvas.length} boxes selected on the diagram` }); return; }
      const s = selected ? model.get(selected) : undefined;
      if (!s || !model.children(s.id).length) { toast('Select several boxes on a diagram, or a package in the model browser, first'); return; }
      /** @type {Map<string, number>} */
      const kinds = new Map();
      const walk = (/** @type {string} */ id) => { for (const c of model.children(id)) { if (!isRel(c.kind) && !isDiagram(c.kind)) kinds.set(c.kind, (kinds.get(c.kind) || 0) + 1); walk(c.id); } };
      walk(s.id);
      const list = [...kinds.entries()].sort((a, b) => b[1] - a[1]);
      if (!list.length) { toast(`There is nothing inside ${s.name} to edit`); return; }
      let kind = list[0][0];
      if (list.length > 1) {
        const pickKind = await modal({
          title: `Edit everything of one kind in ${s.name}`, ok: 'Next',
          build: () => {
            const sel = h('select', { class: 'field', 'aria-label': 'Kind' }, list.map(([k, n]) => h('option', { value: k }, `${kindName(k, notation())} (${n})`)));
            return { body: h('label', { class: 'field-label' }, 'Which', sel), focus: sel, value: () => sel.value };
          },
        });
        if (!pickKind) return;
        kind = pickKind;
      }
      const ids = kindWithin(model, s.id, kind);
      bulkEditDialog(model, edit, ids, { notation: notation(), what: `Every ${kindName(kind, notation()).toLowerCase()} in ${s.name} (${ids.length})` });
    },
    /** Find and replace across the model (inside the selected package, if one is). */
    findReplace() {
      const s = selected ? model.get(selected) : undefined;
      const within = s && s.owner && (s.kind === 'package' || s.kind === 'partDef' || s.kind === 'requirement') ? s.id : null;
      return replaceDialog(model, edit, { notation: notation(), within, select });
    },
    /** Go back (-1) or forward (1) through the views you opened. @param {1 | -1} dir */
    navigate,
    canNavigate: (/** @type {1 | -1} */ dir) => (dir < 0 ? backStack : fwdStack).length > 0,
    /** Copy or download the open diagram as a picture. @param {{ quick?: boolean }} [o] */
    diagramImage: (o) => imageDialog(model, active, notation(), o),
    /** Is the open view a diagram that can be drawn as a picture? */
    canImage: () => { const k = model.get(active)?.kind; return !!k && k !== 'table' && k !== 'matrix' && k !== 'gtable'; },
    activeView,
    /** The open view, if it can run (activity, state machine, sequence). */
    runnable: () => { const v = currentView(); return v && v.canRun?.() ? v : null; },
    currentView,
    /** The package a new view of `kind` goes in. @param {string} kind */
    ownerFor,
    linkFolder, unlinkFolder, loadFromFolder,
    syncFolder: () => syncFolder(true),
    linked: () => !!meta.folder,
    textPane: () => pane,
    validator,
    openRules,
    newProfile,
    /** Open the SysML library, at an entry or the entry for an element kind (default: the selection's). @param {string} [what] */
    openLibrary(what) {
      openDiagram('v:library');
      const k = what || (selected ? model.get(selected)?.kind : undefined);
      if (k) views.get('v:library')?.show(k);
    },
    importRequirements: () => importRequirements(model, selected, edit),
    exportRequirements: () => exportRequirements(model, selected),
    exportModelXmi: () => exportModelXmi(model),
    generateDocument: () => documentDialog(model, notation()),
    sendToApi: () => sendToApi(model),
    /** Go to the next (1) or previous (-1) problem. @param {1 | -1} dir */
    stepProblem(dir) {
      if (!validator.report().problems.length) { toast('No problems'); return; }
      if (!settings.get().problems) settings.update((st) => { st.problems = true; });
      const p = problemsPanel?.step(dir);
      if (p) toast(p.message);
    },
    dispose() { setViewsMenu(false); viewsMenu.remove(); removeEventListener('themechange', paintThemeBtn); clearTimeout(covTimer); props.dispose(); pane?.dispose(); clearTimeout(saveTimer); flush(); unsub(); unsubSettings(); unsubValid(); validator.dispose(); removeEventListener('beforeunload', onUnload); views.forEach((v) => v.dispose()); },
  };
}

/** @typedef {ReturnType<typeof mountWorkspace>} Workspace */
