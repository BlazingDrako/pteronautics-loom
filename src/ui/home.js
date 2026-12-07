// The Home page: the first thing Loom shows. Your projects, a new-project flow (blank or the
// samples), import and export of .loom.json files, and links to the rest of the family.
import { h, s, icon, brandMark, toast, resolvedTheme } from './dom.js';
import { modal, prompt, confirm } from './dialog.js';
import { LAYERS } from '../model/metamodel.js';
import { canUseFolders, pickFolder, readFolder } from '../storage/folderfs.js';
import { VERSION } from '../version.js';
import { fileFormat, modelFromForeignFile, MODEL_ACCEPT, importFromApi } from './interop.js';
import { SAMPLES, sampleById } from '../model/samples.js';
import { modelFromFiles } from '../storage/folder.js';
import { FRAMEWORKS } from '../model/metamodel.js';
import { canInstall, install, onInstallChange } from '../pwa.js';

/** @typedef {import('../storage/projects.js').ProjectStore} ProjectStore */
/** @typedef {import('../storage/projects.js').ProjectMeta} ProjectMeta */

/** "3 min ago", "yesterday". @param {string} iso */
export function ago(iso) {
  const t = Date.parse(iso); if (!isFinite(t)) return '';
  const sec = (Date.now() - t) / 1000;
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h ago`;
  const d = Math.round(sec / 86400);
  return d === 1 ? 'yesterday' : d < 14 ? `${d} days ago` : new Date(t).toLocaleDateString();
}

/** Download text as a file. @param {string} filename @param {string} text @param {string} [type] */
export function download(filename, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The four stations of the thread on Home, from a need to the part that meets it (the Kestrel sample's own thread). */
const STATIONS = [
  { layer: 'r', n: '01', role: 'Requirement', name: 'REQ-PWR-001 Endurance', text: 'The UAS shall fly for at least 90 minutes with the survey payload.' },
  { layer: 'f', n: '02', role: 'Function', name: 'Store energy', text: 'Hold enough energy for the whole survey, and give it back as power.' },
  { layer: 'l', n: '03', role: 'Logical', name: 'Battery Pack', text: 'capacity = 16 Ah · nominalVoltage = 44.4 V · flight critical' },
  { layer: 'p', n: '04', role: 'Physical', name: 'LiPo 12S 16 Ah pack', text: 'The part that gets bought, traced all the way back to the need.' },
];

/**
 * The thread: one line woven from a requirement down through a function and a logical block to
 * the physical part, drawn as you scroll (1:1 with the scroll, no easing), over the four RFLP lanes.
 */
function thread() {
  const W = 1200, H = 640;
  const svg = s('svg', { class: 'thread-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'xMidYMid meet', 'aria-hidden': 'true' });
  const lanes = ['var(--layer-r)', 'var(--layer-f)', 'var(--layer-l)', 'var(--layer-p)'];
  const ys = [110, 250, 390, 530];
  ys.forEach((y, i) => {
    svg.append(s('line', { class: 'lane', x1: 0, x2: W, y1: y, y2: y, style: `stroke:${lanes[i]}` }));
  });
  for (let x = 40; x < W; x += 40) svg.append(s('line', { class: 'warp', x1: x, x2: x, y1: 60, y2: 580 }));
  // the thread: over and under the warp, stepping down a lane at each station
  const xs = [150, 450, 750, 1050];
  let d = `M 0 ${ys[0]}`;
  for (let i = 0; i < 4; i++) {
    const y = ys[i];
    d += ` L ${xs[i] - 60} ${y} Q ${xs[i]} ${y} ${xs[i]} ${y}`;
    if (i < 3) d += ` L ${xs[i] + 60} ${y} C ${xs[i] + 150} ${y} ${xs[i + 1] - 210} ${ys[i + 1]} ${xs[i + 1] - 60} ${ys[i + 1]}`;
  }
  d += ` L ${W} ${ys[3]}`;
  const glow = s('path', { class: 'thread-glow', d });
  const line = s('path', { class: 'thread-line', d });
  svg.append(glow, line);
  const knots = xs.map((x, i) => {
    const g = s('g', { class: 'knot', transform: `translate(${x} ${ys[i]})`, style: `color:${lanes[i]}` },
      s('circle', { r: 16, class: 'knot-halo' }), s('circle', { r: 6, class: 'knot-dot' }));
    svg.append(g);
    return g;
  });
  return { svg, line, glow, knots };
}

/**
 * The hero's coloured threads: one per layer (requirements, functions, logical, physical), weaving over and under
 * each other across the page, with a light running along each. Static with reduced motion.
 */
function heroThreads() {
  const W = 1600, H = 900;
  const svg = s('svg', { class: 'hero-threads', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': 'true' });
  const defs = s('defs', {},
    s('linearGradient', { id: 'ht-fade', x1: '0', x2: '1', y1: '0', y2: '0' },
      s('stop', { offset: '0', 'stop-color': '#fff', 'stop-opacity': '0' }), s('stop', { offset: '0.46', 'stop-color': '#fff', 'stop-opacity': '0' }), s('stop', { offset: '0.66', 'stop-color': '#fff', 'stop-opacity': '0.85' }), s('stop', { offset: '1', 'stop-color': '#fff', 'stop-opacity': '1' })),
    s('mask', { id: 'ht-mask' }, s('rect', { x: 0, y: 0, width: W, height: H, fill: 'url(#ht-fade)' })));
  svg.append(defs);
  const g = s('g', { mask: 'url(#ht-mask)' });
  ['r', 'f', 'l', 'p'].forEach((k, i) => {
    // a long wave; the four share a wavelength, out of phase, so they cross like weft over warp
    const base = 400 + i * 36, amp = 90 + i * 14, ph = i * 1.35, lam = 760;
    let d = '';
    for (let x = -40; x <= W + 40; x += 16) {
      const y = base + amp * Math.sin((2 * Math.PI * x) / lam + ph) + 26 * Math.sin((2 * Math.PI * x) / 310 + ph * 1.7);
      d += `${d ? ' L' : 'M'} ${x} ${y.toFixed(1)}`;
    }
    const col = `var(--layer-${k})`;
    g.append(
      s('path', { class: 'ht-glow', d, style: `stroke:${col}` }),
      s('path', { class: 'ht-line', d, style: `stroke:${col}` }),
      s('path', { class: 'ht-run', d, pathLength: '1000', style: `stroke:${col};animation-delay:${-i * 2.3}s` }));
  });
  svg.append(g);
  return svg;
}

/**
 * A project's place on the Systems V: the left arm fills as requirements are satisfied and functions
 * allocated, the right arm as they are verified.
 * @param {{ satisfied: number, verified: number, allocated: number, realized: number } | undefined} c
 */
function miniV(c) {
  const svg = s('svg', { class: 'mini-v', viewBox: '0 0 120 56', 'aria-hidden': 'true' });
  const left = 'M6 6 L60 50', right = 'M60 50 L114 6';
  svg.append(s('path', { class: 'mv-base', d: `${left} ${right.replace('M60 50', '')}` }));
  if (c) {
    const down = Math.round((c.satisfied + c.allocated + c.realized) / 3), up = c.verified;
    svg.append(s('path', { class: 'mv-left', d: left, pathLength: '100', style: `stroke-dasharray:${down} 100` }));
    svg.append(s('path', { class: 'mv-right', d: 'M60 50 L114 6', pathLength: '100', style: `stroke-dasharray:${up} 100` }));
  }
  for (const [x, y] of [[6, 6], [33, 28], [60, 50], [87, 28], [114, 6]]) svg.append(s('circle', { class: 'mv-dot', cx: x, cy: y, r: 2.6 }));
  return svg;
}

/**
 * @param {HTMLElement} root
 * @param {{ projects: ProjectStore, open: (id: string) => void }} ctx
 */
export async function mountHome(root, ctx) {
  const { projects } = ctx;
  let list = await projects.list();
  const page = h('div', { class: 'home' });
  root.replaceChildren(page);

  const fileInput = h('input', { type: 'file', accept: MODEL_ACCEPT, hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (f) await openFiles([f]);
  });
  /**
   * Open files as a project: a Loom file, a model or requirements from another tool, or
   * SysML v2 text files (the .sysml files of a project folder). Used by Import and by the
   * installed app when files are opened with it.
   * @param {File[]} files
   */
  async function openFiles(files) {
    if (!files.length) return;
    if (files.some((x) => x.size > 200 * 1024 * 1024)) { toast('That file is larger than 200 MB', true); return; }
    if (files.every((x) => x.name.toLowerCase().endsWith('.sysml'))) {
      try {
        /** @type {Record<string, string>} */
        const texts = {};
        for (const x of files) texts[x.name] = await x.text();
        const { model } = modelFromFiles(texts);
        const name = files.length === 1 ? files[0].name.replace(/\.sysml$/i, '') : model.root().name;
        const meta = await projects.importModel(name, `Opened from ${files.map((x) => x.name).join(', ')}`, model);
        toast(`Opened “${meta.name}”`);
        ctx.open(meta.id);
      } catch (e) { toast(e instanceof Error ? e.message : 'Could not read that SysML file', true); }
      return;
    }
    const f = files[0];
    try {
      if (fileFormat(f.name) !== 'loom') {
        // a model from another tool (Cameo XMI) or requirements (ReqIF, Excel, CSV): a new project
        const r = await modelFromForeignFile(f);
        if (!r) return;
        const meta = await projects.importModel(r.name, `Imported from ${f.name}`, r.model);
        toast(`Imported “${meta.name}”`);
        ctx.open(meta.id);
        return;
      }
      const meta = await projects.importBytes(new Uint8Array(await f.arrayBuffer()));
      toast(`Imported “${meta.name}”`);
      await refresh();
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not import that file', true); }
  }
  /** A project from a SysML v2 API server. */
  async function openFromServer() {
    const r = await importFromApi();
    if (!r) return;
    const meta = await projects.importModel(r.name, 'Imported from a SysML v2 API server', r.model);
    ctx.open(meta.id);
  }

  const refresh = async () => { list = await projects.list(); render(); };

  /** Open a project folder (SysML text plus .loom/) and keep it in step. */
  async function openFolder() {
    if (!canUseFolders()) { toast('This browser cannot open folders. Import a .zip of the folder instead (Chrome, Edge and Arc can open folders).', true); return; }
    const dir = await pickFolder();
    if (!dir) return;
    try {
      const files = await readFolder(dir);
      if (!Object.keys(files).some((p) => p.endsWith('.sysml'))) { toast(`“${dir.name}” has no Loom project (no .sysml files). To save a project into it, open the project and choose Save to a folder.`, true); return; }
      const meta = await projects.importFolder(files, dir, dir.name);
      toast(`Opened “${meta.name}” from the folder ${dir.name}`);
      ctx.open(meta.id);
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not open that folder', true); }
  }

  async function newProject() {
    /** @type {{ name: string, template: string, framework: string } | null} */
    const r = await modal({
      title: 'New project', ok: 'Create',
      build: () => {
        const name = h('input', { class: 'field', type: 'text', value: 'Untitled project', maxlength: 200 });
        const framework = /** @type {HTMLSelectElement} */ (h('select', { class: 'field', 'aria-label': 'Framework' }, FRAMEWORKS.map((f) => h('option', { value: f.id }, `${f.name}: ${Object.values(f.sets).map((x) => x.name).join(', ')}${f.extra ? `, ${f.extra.map((x) => x.name).join(', ')}` : ''}`))));
        let template = 'blank';
        const defaults = new Set(['Untitled project', ...SAMPLES.map((x) => x.name)]);
        const pick = (/** @type {string} */ t) => {
          template = t;
          for (const b of opts.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.t === t));
          if (defaults.has(name.value)) name.value = sampleById(t)?.name || 'Untitled project';
        };
        const opts = h('div', { class: 'templates', role: 'group', 'aria-label': 'Start from' },
          h('button', { type: 'button', class: 'template', 'data-t': 'blank', 'aria-pressed': 'true', onclick: () => pick('blank') },
            h('b', {}, 'Blank'), h('span', {}, 'Empty, organized as RFLP. Pick another framework below, or later from the project menu.')),
          SAMPLES.map((x) => h('button', { type: 'button', class: 'template', 'data-t': x.id, 'aria-pressed': 'false', onclick: () => pick(x.id) },
            h('b', {}, `${x.title} sample`), h('span', {}, x.blurb))));
        return {
          body: h('div', {}, h('label', { class: 'field-label' }, 'Name', name), h('div', { class: 'field-label' }, 'Start from'), opts,
            h('label', { class: 'field-label' }, 'Framework', framework, h('small', {}, 'How the top of the model is organized. RFLP is the default; you can change it, rename sets and add your own any time.'))),
          focus: name,
          value: () => ({ name: name.value.trim() || 'Untitled project', template, framework: framework.value }),
        };
      },
    });
    if (!r) return;
    const meta = await projects.create(r);
    ctx.open(meta.id);
  }

  /** @param {ProjectMeta} p */
  async function renameProject(p) {
    const name = await prompt({ title: 'Rename project', label: 'Name', value: p.name, ok: 'Rename' });
    if (!name) return;
    await projects.rename(p.id, name); await refresh();
  }
  /** @param {ProjectMeta} p */
  async function exportProject(p) {
    const f = await projects.exportFile(p.id);
    download(f.filename, f.text);
    toast(`Exported ${f.filename}`);
  }
  /** @param {ProjectMeta} p */
  async function exportZip(p) {
    const f = await projects.exportZip(p.id);
    download(f.filename, /** @type {any} */ (f.bytes), 'application/zip');
    toast(`Exported ${f.filename}`);
  }
  /** @param {ProjectMeta} p */
  async function deleteProject(p) {
    const ok = await confirm({ title: `Delete “${p.name}”?`, body: `This removes the project and its ${p.stats.elements} elements from this device. It cannot be undone. Export it first if you may want it back.`, ok: 'Delete project', danger: true });
    if (!ok) return;
    await projects.remove(p.id); toast(`Deleted “${p.name}”`); await refresh();
  }
  /** @param {ProjectMeta} p */
  async function duplicateProject(p) { const m = await projects.duplicate(p.id); toast(`Created “${m.name}”`); await refresh(); }

  /** A project, as a row: its picture on the V, its name, where it stands, and its actions. @param {ProjectMeta} p @param {number} i */
  function card(p, i) {
    const c = p.stats.cov;
    const menu = h('div', { class: 'card-menu', role: 'menu', hidden: true },
      ...[['Open', () => ctx.open(p.id)], ['Rename…', () => renameProject(p)], ['Duplicate', () => duplicateProject(p)], ['Export .zip (SysML text)', () => exportZip(p)], ['Export .loom.json', () => exportProject(p)], ['Delete…', () => deleteProject(p)]]
        .map(([label, fn]) => h('button', { type: 'button', role: 'menuitem', class: label === 'Delete…' ? 'danger-text' : '', onclick: (/** @type {Event} */ e) => { e.stopPropagation(); menu.hidden = true; /** @type {() => void} */ (fn)(); } }, /** @type {string} */ (label))));
    const more = h('button', { class: 'icon-btn card-more', type: 'button', 'aria-label': `Actions for ${p.name}`, 'aria-haspopup': 'menu',
      onclick: (/** @type {Event} */ e) => {
        e.stopPropagation();
        const was = menu.hidden;
        document.querySelectorAll('.card-menu').forEach((m) => { /** @type {HTMLElement} */ (m).hidden = true; });
        menu.hidden = !was;
        if (!menu.hidden) /** @type {HTMLElement | null} */ (menu.querySelector('button'))?.focus();
      } }, icon('more'));
    menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { menu.hidden = true; more.focus(); } });
    const ro = (/** @type {string} */ label, /** @type {number | undefined} */ v) => h('span', { class: 'prow-ro' }, h('span', { class: 'prow-ro-l' }, label), h('b', { class: 'mono' }, v === undefined ? '–' : `${v}%`));
    return h('article', { class: 'pcard prow' },
      h('button', { class: 'pcard-open', type: 'button', onclick: () => ctx.open(p.id), 'aria-label': `Open ${p.name}` },
        h('span', { class: 'prow-n mono' }, String(i + 1).padStart(2, '0')),
        miniV(c),
        h('span', { class: 'prow-main' },
          h('h3', { class: 'pcard-title', title: p.name }, p.name),
          h('span', { class: 'pcard-meta' }, p.folder ? h('span', { class: 'pcard-folder', title: `Saved to the folder ${p.folder.name}` }, icon('folder'), p.folder.name) : null, h('span', {}, `${p.stats.elements} elements`), h('span', {}, `${p.stats.relationships} traces`), h('span', {}, `edited ${ago(p.modified)}`))),
        h('span', { class: 'prow-ros' }, ro('Satisfied', c?.satisfied), ro('Verified', c?.verified), ro('Allocated', c?.allocated)),
        h('span', { class: 'prow-layers', 'aria-label': 'Elements in each set' }, LAYERS.map((l) => h('span', { class: 'prow-layer', title: `${p.stats.names?.[l.id] || l.name}: ${p.stats.layers[l.id] || 0}` }, h('i', { style: { background: l.color } }), h('span', { class: 'mono' }, String(p.stats.layers[l.id] || 0)))))),
      more, menu);
  }

  /** Make a sample project and open it. @param {string} id */
  async function openSample(id) {
    const x = sampleById(id);
    if (!x) return;
    const meta = await projects.create({ name: x.name, template: id, framework: 'rflp' });
    ctx.open(meta.id);
  }

  /** @type {(() => void) | null} */
  let stopScroll = null;
  function render() {
    stopScroll?.();
    const art = thread();
    const stations = STATIONS.map((st) => h('div', { class: 'station', style: { '--lc': `var(--layer-${st.layer})` } },
      h('div', { class: 'station-k' }, h('span', { class: 'mono' }, st.n), st.role),
      h('div', { class: 'station-name' }, st.name),
      h('p', { class: 'station-text' }, st.text)));
    const flight = h('section', { class: 'flight', 'aria-label': 'A requirement traced to the part that meets it' },
      h('div', { class: 'flight-sticky' },
        art.svg,
        h('div', { class: 'stations' }, stations),
        h('div', { class: 'telemetry mono', 'aria-hidden': 'true' }, h('span', { class: 'tel-k' }, 'THREAD'), h('span', { class: 'tel-v' }, 'R → F → L → P'), h('span', { class: 'tel-k' }, 'TRACED'), h('span', { class: 'tel-v tel-pct' }, '0%'))));
    const pctEl = /** @type {HTMLElement} */ (flight.querySelector('.tel-pct'));
    const paint = () => {
      const r = flight.getBoundingClientRect();
      const span = Math.max(1, r.height - innerHeight);
      const t = Math.min(1, Math.max(0, -r.top / span));
      const L = art.line.getTotalLength();
      art.line.style.strokeDasharray = `${L} ${L}`; art.glow.style.strokeDasharray = `${L} ${L}`;
      art.line.style.strokeDashoffset = String(L * (1 - t)); art.glow.style.strokeDashoffset = String(L * (1 - t));
      const lit = Math.min(4, Math.floor(t * 4 + 0.15));
      art.knots.forEach((k, i) => k.classList.toggle('on', i < lit));
      stations.forEach((el, i) => el.classList.toggle('on', i < lit));
      pctEl.textContent = `${Math.round(t * 100)}%`;
    };
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const onScroll = () => paint();
    page.replaceChildren(
      h('header', { class: 'home-top' },
        h('a', { class: 'gb-brand', href: '#/', 'aria-label': 'Pteronautics Loom' }, brandMark(), h('span', { class: 'gb-name' }, 'Pteronautics'), h('span', { class: 'gb-sub' }, 'Loom')),
        h('div', { class: 'grow' }),
        h('div', { class: 'gb-cluster' },
          h('button', { class: 'gb-btn gb-icon', type: 'button', 'aria-label': resolvedTheme() === 'dark' ? 'Light theme' : 'Dark theme', title: resolvedTheme() === 'dark' ? 'Light theme' : 'Dark theme', onclick: () => ctx.toggleTheme() }, icon(resolvedTheme() === 'dark' ? 'sun' : 'moon')),
          h('button', { class: 'gb-btn gb-views', type: 'button', onclick: newProject }, icon('plus'), h('span', {}, 'New project')))),
      h('section', { class: 'hero' },
        heroThreads(),
        h('div', { class: 'hero-inner' },
          h('div', { class: 'eyebrow mono' }, 'Model-based systems engineering · SysML'),
          h('h1', { class: 'hero-title' }, 'Every requirement, ', h('em', {}, 'woven through'), ' to the part that meets it.'),
          h('p', { class: 'hero-sub' }, 'Loom models your system in SysML across four layers (requirements, functions, logical and physical) and keeps every thread between them traced, checked and verified.'),
          h('div', { class: 'hero-actions' },
            h('button', { class: 'gb-btn gb-views lg', type: 'button', onclick: newProject }, icon('plus'), h('span', {}, 'New project')),
            canUseFolders() ? h('button', { class: 'gb-btn lg', type: 'button', title: 'Open a folder of .sysml files saved by Loom (for example a git repository)', onclick: openFolder }, icon('folder'), h('span', {}, 'Open folder')) : null,
            h('button', { class: 'gb-btn lg', type: 'button', title: 'Import a Loom project (.loom.json, .zip), a Cameo or MagicDraw model (.mdzip, .xmi), or requirements (ReqIF, Excel, CSV)', onclick: () => fileInput.click() }, icon('upload'), h('span', {}, 'Import')),
            h('button', { class: 'gb-btn lg', type: 'button', title: 'Open a project from a SysML v2 API server', onclick: openFromServer }, icon('plug'), h('span', {}, 'SysML v2 server')),
            canInstall() ? h('button', { class: 'gb-btn lg', type: 'button', title: 'Install Loom as an app: its own window, in your dock or start menu, and it works offline', onclick: () => install() }, icon('download'), h('span', {}, 'Install app')) : null),
          h('div', { class: 'hero-scroll mono', 'aria-hidden': 'true' }, 'Scroll to follow a thread ↓'))),
      flight,
      h('section', { class: 'projects' },
        h('div', { class: 'band-head' },
          h('h2', { class: 'band-title' }, h('span', { class: 'gb-n' }, '01'), 'Your projects'),
          h('span', { class: 'muted' }, list.length ? `${list.length} on this device` : ''),
          projects.persistent ? null : h('span', { class: 'pill warn-pill' }, 'Storage is off in this window: projects last until you close it')),
        list.length
          ? h('div', { class: 'plist' }, list.map(card))
          : h('div', { class: 'pempty' },
            h('b', {}, 'No projects yet'),
            h('p', {}, 'Start a blank project, open one of the samples below, or bring in a project file or folder.'),
            h('button', { class: 'gb-btn gb-views', type: 'button', onclick: newProject }, icon('plus'), h('span', {}, 'New project')))),
      h('section', { class: 'projects samples' },
        h('div', { class: 'band-head' }, h('h2', { class: 'band-title' }, h('span', { class: 'gb-n' }, '02'), 'Start from a sample'), h('span', { class: 'muted' }, 'Each opens as a new project of your own')),
        h('div', { class: 'sgrid' }, SAMPLES.map((x, i) => h('button', { class: 'scard', type: 'button', onclick: () => openSample(x.id) },
          h('span', { class: 'scard-n mono' }, `S${i + 1}`),
          h('b', { class: 'scard-title' }, x.title),
          h('span', { class: 'scard-text' }, x.blurb),
          h('span', { class: 'scard-go' }, 'Open the sample', icon('chevRight')))))),
      h('footer', { class: 'home-foot' },
        h('span', {}, 'Part of the ',
          h('a', { href: 'https://blazingdrako.github.io/pteronautics/', target: '_blank', rel: 'noopener' }, 'Pteronautics'), ' family: ',
          h('a', { href: 'https://blazingdrako.github.io/pteronautics-atlas/', target: '_blank', rel: 'noopener' }, 'Atlas'), ' · Loom'),
        h('span', { class: 'home-credit' }, 'Made by Andrew Aguiar'),
        h('span', { class: 'mono' }, `Loom ${VERSION} · GPLv3`)),
      fileInput);
    if (reduce) { flight.classList.add('still'); }
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', onScroll);
    requestAnimationFrame(paint);
    stopScroll = () => { removeEventListener('scroll', onScroll); removeEventListener('resize', onScroll); };
  }

  const closeMenus = (/** @type {Event} */ e) => { if (!(e.target instanceof Element && e.target.closest('.card-menu, .card-more'))) document.querySelectorAll('.card-menu').forEach((m) => { /** @type {HTMLElement} */ (m).hidden = true; }); };
  document.addEventListener('click', closeMenus);
  addEventListener('themechange', render);
  const unsubInstall = onInstallChange(render);
  render();
  return {
    newProject, importFile: () => fileInput.click(), openFiles, openFolder, openFromServer,
    dispose() { stopScroll?.(); document.removeEventListener('click', closeMenus); removeEventListener('themechange', render); unsubInstall(); },
  };
}
