# Pteronautics Loom: build plan

Loom is the systems engineering program of the Pteronautics family. It is a model-based systems engineering (MBSE) tool built on SysML. It runs in the browser, works offline, and can be installed as a desktop app. It aims to do the core work people use Cameo for, but faster, better looking and easier to learn.

| Program | What it's for |
| --- | --- |
| Pteronautics Atlas | Learn the physics, one concept at a time |
| **Pteronautics Loom** | Model the system: requirements, functions, architecture, interfaces and verification |

Design mockup (five screens: workspace, Systems V, RFLP trace, requirements, library): https://claude.ai/artifact/GucPyhafgDe8fZ8u8V2uLD

---

## 1. Principles

1. **Loom stands on its own.** Nothing in Loom depends on or loads another program.
2. **The model is the truth; diagrams are views.** Every diagram, table, matrix and text file shows the same model. Removing something from a view never deletes it from the model unless you ask.
3. **Cameo-level depth.** Nested parts several levels deep, compartments, proxy and full ports, conjugation, item flows, all the SysML diagram types, matrices and tables, and models with tens of thousands of elements.
4. **Easy for newcomers, quick for experts.** Two notations over one model:
   - **SysML**: «stereotypes», `: Type`, strict vocabulary.
   - **Guided**: plain words ("Part", "is a…", "Properties").

   Context help (`?`) and a built-in SysML/MBSE library are always one keystroke away. Experts get a command palette, keyboard shortcuts and the text notation.
5. **Connections feel fluid.** Drag from a port and compatible ports light up. The route is drawn orthogonally for you, labels place themselves, and moving a block re-routes its lines.
6. **Highly customizable.**
   - View options per diagram, saved as reusable presets.
   - Profiles and stereotypes with your own icons, colors and tagged values.
   - Custom table and matrix columns.
   - Validation rule sets, themes and remappable shortcuts.
7. **Fast, with numbers to hold it to.** See the performance budgets in section 6.
8. **The Pteronautics design language**: Space Grotesk and JetBrains Mono, the shared color tokens, light and dark themes, and the same brand mark with the product name LOOM.

## 2. Decisions

| Topic | Decision | Why |
| --- | --- | --- |
| Language | Plain ES modules, **no build step**. Types written as JSDoc and checked with `tsc --noEmit` (a dev-only check that needs Node; it is never needed to run Loom). | Same as Atlas: host the folder as-is, nothing to install. Type checking keeps a large codebase safe. |
| UI | No framework. A small keyed DOM/SVG renderer of our own (`h()`). | Full control over performance, no dependencies, no build. |
| Diagram rendering | **SVG**, with viewport culling and level-of-detail. Canvas/WebGL only if benchmarks demand it. | Crisp text and easy hit-testing and accessibility. A real SysML diagram has hundreds to low thousands of shapes, which SVG handles at 60 fps with culling. |
| Heavy work | A Web Worker handles validation, text parsing, layout, import and search indexing. | Keeps the canvas at 60 fps. |
| Model standard | **SysML v2 semantics internally**, with SysML v1 diagram vocabulary on top. | v2 is the current OMG standard (adopted 2025) and has a textual notation. v1 vocabulary keeps Cameo users at home. |
| Save format | A project is a **folder**: `.sysml` text files (the model) plus `.loom/` (diagram layouts as JSON, settings). | Readable diffs and merges in git. The model stays portable to other v2 tools. |
| Storage | Autosave to IndexedDB/OPFS. Open and save real folders with the File System Access API (Chromium); zip import/export elsewhere. | Works offline in any browser. |
| Desktop | 1) A **PWA** (manifest and service worker: installable and offline). 2) A **Tauri** wrapper later, for native files and git. | A PWA costs almost nothing. Tauri is about 10 MB versus Electron's 150 MB. |
| Layout engine | Our own layered (Sugiyama) layout and orthogonal router. dagre (MIT) is a fallback. **Not elkjs**: it is EPL-2.0, and its GPL compatibility needs checking first. | License cleanliness under GPLv3. |
| License | **GPLv3**, free, like Atlas. Copyright (C) 2026 Andrew Aguiar. | Family consistency. |
| Repository | A new repo, `pteronautics-loom`, developed in `Pteronautics/Loom/`. Local server on port **8800** (Atlas 8765). | Separate program, like Atlas. |
| Commits | Authored by Andrew only. **No co-author or "generated with" lines.** | Owner's instruction. |
| Name | Pteronautics **Loom** (it weaves the digital thread). | Matches the one-word family names. |

## 3. Architecture

```
index.html, css/loom.css         app shell and styles (tokens shared with Atlas)
src/app.js                       routing (#/ home, #/p/<project>/…) and startup
src/model/                       the semantic model
  metamodel.js                   element kinds, allowed owners, properties, v1/v2/guided display names
  store.js                       element graph with indices (by kind, owner, relationship ends)
  tx.js                          transactions, undo/redo, change events
  units.js                       quantities and SI units, dimension checking
  ids.js                         stable ids (so git diffs stay small)
src/text/                        SysML v2 textual notation
  lexer.js, parser.js            recursive-descent parser for the supported subset
  printer.js                     canonical, stable formatter (round-trips with the parser)
src/views/                       diagrams, tables, matrices: views onto the model
  diagram.js                     a diagram = shown elements + layout, kept apart from semantics
  kinds/bdd.js, ibd.js, req.js, act.js, stm.js, sd.js, par.js, uc.js, pkg.js
  table.js, matrix.js            generic tables and dependency matrices
  trace.js, vhome.js             RFLP trace lanes, Systems V home
src/canvas/                      the diagram engine
  render.js                      retained SVG scene, keyed diffing, culling, level-of-detail
  spatial.js                     spatial index for hit-testing and culling
  tools.js                       tool state machine: select, create, connect, pan, lasso
  connect.js                     smart connect: which ports are compatible, and why
  route.js                       orthogonal routing (visibility graph + A*), bundling, label placement
  layout.js                      layered auto-layout, nesting-aware
  snap.js                        grid, alignment guides, equal spacing
src/validate/                    rule engine, built-in rule sets, problems list (runs in the worker)
src/sim/                         parametric solver, activity token simulation, state machine execution
src/interop/                     XMI (Cameo/MagicDraw SysML 1.x) import, ReqIF, CSV, SysML v2 API client, document export
src/integrations/works.js        OPTIONAL, off by default; loaded only when turned on
src/library/                     the SysML/MBSE reference (entries as data) and context help
src/custom/                      profiles, stereotypes, view presets, themes, shortcuts
src/ui/                          shell, model browser, inspector, command palette, panels
src/worker/                      worker entry and message protocol
tests/                           browser test page (same pattern as Atlas) and benchmarks
samples/                         example projects (Kestrel UAS and a few small ones)
docs/                            user docs, one page per feature
```

### Key ideas

- **Element graph.** Every element has `{ id, kind, name, owner, …props }`. Relationships (satisfy, verify, allocate, connection, flow, …) are elements too, with typed ends. The store keeps indices, so "everything that satisfies REQ-12" or "every port typed by DCPower" is a constant-time lookup.
- **Transactions.** Every edit is a command with an inverse, giving unlimited undo/redo. Edits are grouped, so dragging ten blocks is one undo step. Change events drive the views, validation and autosave incrementally.
- **Notation is presentation only.** SysML, SysML v2 and Guided rename and restyle things; they never change the model.
- **Diagram kinds are plugins.** Each kind declares its allowed elements, palette, shape renderers, connection rules and layout defaults. Adding a new view type does not touch the engine.
- **Smart connect** uses port types, flow direction, conjugation and interface compatibility to rank candidate ports. The hint says why one is compatible or not ("direction mismatch: both are out").

## 4. Diagrams and views (target for v1.0)

| View | SysML v1 name | v2 view | Must support |
| --- | --- | --- | --- |
| Block definition | bdd | General | blocks, value types, enumerations, interface blocks, composition, aggregation, generalization, associations, compartments, multiplicities |
| Internal block | ibd | Interconnection | nested parts (any depth), proxy/full ports, conjugation, connectors, item flows, binding connectors, collapse/expand, drag-into to nest |
| Requirement | req | General | requirements, derive, satisfy, verify, refine, trace, copy, containment, rationale |
| Activity | act | Action Flow | actions, call behaviors, pins, control/object flow, decisions, forks/joins, partitions (allocation), interrupts |
| State machine | stm | State Transition | states, composite and orthogonal regions, transitions (trigger [guard] / effect), entry/do/exit, history |
| Sequence | sd | Sequence | lifelines, sync/async messages, fragments (alt, opt, loop, par), gates |
| Parametric | par | General | constraint blocks, parameters, binding connectors, live evaluation with units |
| Use case | uc | General | actors, use cases, include/extend, subject boundary |
| Package | pkg | General / Browser | packages, imports, dependencies, profiles |
| Tables & matrices | generic table, dependency matrix | Grid | custom columns with expressions, filters, inline editing, CSV/Excel export |
| RFLP trace | (Loom) | | four lanes, thread highlighting, gaps-only mode, coverage |
| Systems V | (Loom) | | stage progress, left/right pairing, evidence drill-down |

## 5. Milestones

Each milestone ends in something usable and committed. Sizes are relative: S = days, M = 1–2 weeks, L = several weeks.

| # | Milestone | Size | Done when |
| --- | --- | --- | --- |
| M0 ✓ | **Skeleton** (done in 0.1.0) | S | The repo, `serve.py` (8800), shell (sidebar, workspace, inspector), tokens and brand, theme switch, test page, `jsconfig.json` with type checking, LICENSE/COPYRIGHT, README. |
| M1 ✓ | **Model core** (done in 0.2.0, with the Home page) | M | Metamodel, store, transactions and undo, autosave, JSON snapshot. Model browser (create, rename, delete, drag to re-parent), inspector editing, command palette. Tests for all of it. |
| M2 ✓ | **Diagram engine + bdd** (done in 0.3.0; benchmarks in `tests/bench.html`) | L | SVG renderer with pan, zoom and culling. Select, move, resize, lasso, snapping and guides. Blocks with compartments, composition and generalization edges, orthogonal routing, auto-layout. View options, SysML/Guided notation. Benchmarks pass. |
| M3 ✓ | **ibd and interfaces** (done in 0.4.0) | L | Nested parts, proxy/full/conjugated ports, interface blocks, smart connect, item flows, drag-into nesting, collapse/expand, port compatibility checks. |
| M4 ✓ | **Requirements and traceability** (done in 0.5.0) | M | Requirement diagram, requirements table, dependency matrix. All requirement relationships, ID schemes, the RFLP trace view, coverage metrics, the Systems V home. |
| M5 ✓ | **SysML v2 text and projects** (done in 0.6.0) | L | Parser and printer for everything in M1–M4, with round-trip tests. Text pane beside diagrams, both editable. Folder projects with the File System Access API, zip import/export, git-friendly output. |
| M6 ✓ | **Behavior diagrams** (done in 0.7.0) | L | Activity, state machine, sequence, use case and package diagrams. Allocation via swimlanes and allocate relationships. |
| M7 ✓ | **Analysis and simulation** (done in 0.8.0) | L | Units and value types, constraint blocks, the parametric diagram and solver. Verification evidence on requirements with live pass/fail. Activity token simulation and state machine execution, scenario playback, and checks that explore every run. Color for behavior diagrams. |
| M8 ✓ | **Validation and customization** (done in 0.9.0) | M | Rule engine and rule sets, problems panel, canvas badges. Profiles and stereotypes, view presets, themes, shortcut remapping. |
| M9 ✓ | **Interop and documents** (done in 0.10.0) | L | Cameo/MagicDraw XMI import (SysML 1.x), ReqIF import/export, CSV/Excel, SysML v2 API client, document generation (HTML/PDF; .docx later). The library reference completed. |
| M10 ✓ | **Desktop, polish, launch** (done in 1.0.0; the Tauri project is written but not yet built) | M | PWA (installable, offline), Tauri build, performance hardening, sample models, docs. Loom added to the Pteronautics family table and site alongside Atlas. |
| M11 | **Everyday tools and Cameo parity** (in progress, 1.2.0) | L | See section 10. |
| later | **Collaboration** | L | Model-aware diff and merge (by element id), in-app git history (isomorphic-git, MIT), then optional real-time editing. After v1.0. |

**v1.0 = M0–M10.** M0–M4 alone already make a usable tool for structure, interfaces and requirements, which is the core of most MBSE work.

## 6. Performance budgets

These are checked by a benchmark page (`tests/bench.html`) on generated models.

| Measure | Budget |
| --- | --- |
| Open a 50,000-element project | < 1 s to first paint, < 2 s fully indexed |
| Edit → repaint | < 16 ms (one frame) |
| Pan or zoom a 2,000-shape diagram | 60 fps |
| Re-route after moving a block with 40 connectors | < 16 ms |
| Incremental validation after an edit | < 50 ms, off the main thread |
| Autosave | < 100 ms, never blocks typing |
| Parse or print a 10,000-line `.sysml` file | < 300 ms in the worker |

## 7. Testing

- The same pattern as Atlas: `tests/index.html` runs every suite in the browser, and results land in `window.__results`. `?only=<suite>` runs one.
- Suites:
  - model and transactions
  - metamodel rules
  - text round-trip (parse → print → parse gives an identical model)
  - routing and layout (no overlaps, no crossings through shapes)
  - smart connect
  - validation rules
  - units
  - parametric solver
  - importers (fixture files)
- Type check: `npx tsc --noEmit -p jsconfig.json` before each commit. It needs Node, as a dev tool only.
- Sample models (Kestrel and a few small ones) open without errors in every release.

## 8. Risks

| Risk | How we handle it |
| --- | --- |
| Scope: Cameo is decades of work | Go deep on structure, interfaces, requirements, traceability and speed first (M0–M5). Add breadth later. |
| SysML v2 conformance | Support a clear subset well. Publish which constructs are supported. Grow it with tests against public v2 examples (check their licenses before copying any into the repo). |
| Cameo XMI is messy (vendor extensions, diagram data) | Import semantics first, diagram layouts as best effort. Report what was skipped. |
| A large no-build codebase gets hard to manage | Strict module boundaries, JSDoc types on every public function, `tsc` checking, and small modules. |
| SVG performance at scale | Culling, level-of-detail and benchmarks from M2. Canvas/WebGL kept as a fallback. |
| Third-party licenses under GPLv3 | MIT/BSD/Apache-2.0 only, vendored with their license files. Nothing EPL or proprietary without a check. |

## 9. First steps (M0 → M1)

1. Create `Loom/` with LICENSE (GPLv3), COPYRIGHT, README (with the family table), `serve.py` (port 8800), `start.command`/`start.bat`, `jsconfig.json`, fonts and tokens from the family design system.
2. App shell: brand lockup "Pteronautics LOOM", sidebar (model browser placeholder), canvas area, inspector, light/dark theme, command palette stub.
3. Test page and runner, copied from the family pattern.
4. `src/model/metamodel.js`: element kinds for M1–M4 (package, part def/part, port def/port, interface def, connection, flow, attribute, requirement def/requirement, satisfy, verify, derive, refine, trace, allocate, comment), with v1, v2 and Guided display names.
5. `src/model/store.js` + `tx.js`: the element graph, indices, transactions, undo/redo, change events, with tests.
6. The model browser and inspector wired to the store, plus autosave to IndexedDB.
7. `git init`, a first commit authored by Andrew only, then the `pteronautics-loom` GitHub repo when you're ready to push.

## 10. M11: everyday tools and Cameo parity

Chosen with the owner on 2026-11-22: the tools people reach for every day in a diagram editor, and the Cameo views engineers expect. ✓ = done.

**Diagram editing**
- ✓ **Align and distribute**: align edges and centers, space evenly across or down, make the same width, height or size. Arrange menu on every block, behavior and internal block diagram, and in the command palette. Moves what goes with a box (a state's insides, a part's nested parts and ports); one undo step.
- ✓ **Pictures of a diagram**: copy or download as PNG (1×, 2×, 4×, scaled down to what browsers can draw) or SVG, with fonts embedded and an optional SysML frame header (`bdd [package] Logical [Air vehicle structure]`). Mod+Alt+C copies at once. If the browser refuses the clipboard, the file is saved instead.
- ✓ **Format painter**: copy a box's look (its fill, and its size for boxes of the same kind) and paste it onto others, on any diagram (Alt+Shift+C, Alt+Shift+V, or the Color menu).
- ✓ **Quick-add in place**: start typing on a diagram (or double-click empty space) and a field opens there. A name adds the diagram's main kind; a kind word first picks another (`interface DC Power`, `test …`, `actor …`); a variant by name (`fork`, `decision`); on block diagrams `battery : Battery Pack [2]` adds a part to the selected block (making the type if needed) and `Li-ion :> Battery` specializes; on requirement diagrams `Name: text`; `;` adds several. One undo step.
- ✓ **Tab for the next one**: a new box of the same kind beside the selected one, named at once; in activities and state machines it goes below and is joined by a flow or transition, so Tab, name, Tab, name builds a sequence. (Enter still renames.)
- ✓ **Quick-add on internal block diagrams**: `Battery Pack` (a part typed by it), `battery : Battery Pack [2]`, `out pwrOut : DC Power` (a port; in, out or inout; the interface is found or made), inside the selected part or the frame, in free space. Tab on a part opens the field beside it for the next part; on a port, for the next port (same direction).
- ✓ **Drag out to create**: drag from a box's handle onto empty space and choose what to make there, already connected: every new element the diagram can hold that can be related to it, either way (each is tried in a transaction that is rolled back, so the list is exactly what the model allows); on block diagrams also a new block as a part. On internal block diagrams, drag a port onto empty space for a new part there with a matching port, already connected; naming it names the new block, its part and the connector.
- **Diagram frames and legends**: an optional frame and a color legend drawn on the diagram itself (the picture export already draws the frame).

**Navigation**
- ✓ **Back and forward** between views (Mod+[ and Mod+]), like a browser; deleted diagrams are skipped.
- ✓ **Breadcrumbs** under the tabs: where the open diagram sits in the model, each step a link.
- **Hover peeks**: hover a part's type or a requirement in a trace for a small card of its compartments.

**Model work**
- ✓ **Find and replace** (Mod+Shift+F) across names, requirement text, descriptions and other text: match case, whole words, patterns with $1; each match keeps its case; a preview where each place can be left out; optionally only inside the selected package; one undo step.
- ✓ **Bulk edit**: set one property on many elements (the boxes selected on a diagram, the rows selected in the model browser, the rows a requirements table shows with **Set…**, or every element of a kind in a package). Stereotypes still to come.
- ✓ **Multi-select in the model browser** (⌘/Ctrl-click, Shift-click), with a menu for the selection: show on a new diagram, set a property, delete.
- ✓ **Diagram from the selection**: a requirement, package or block definition diagram of the rows selected, laid out, in the package that holds them all.
- **Generate related diagrams**: from a block, its ibd (parts and ports placed), a state machine skeleton, or a requirement diagram of everything that traces to it.
- **Templates and snippets**: save a model fragment (a power subsystem with ports and constraints) and drop it into any project.

**Cameo parity: exchange**
- ✓ **Export to Cameo / MagicDraw**: the whole model as SysML 1.6 XMI (UML 2.5.1), with a dialog of what was written and what SysML 1.x has no place for. Round-trips through Loom's own XMI import. Diagram layouts are not written (Cameo's own format). Still to do: try the file in a current Cameo release and adjust to what its importer expects.

**Cameo parity: views**
- ✓ **Interface control document (ICD)**: every connector inside a block (and inside its parts, as seen from it): ID, ends, ports and their directions, interface block, item flow, flow direction, what the interface carries, description. Filter, click to select, double-click for the ibd; Excel and CSV.
- ✓ **N² chart**: a block's parts on the diagonal, what flows between them in the cells, the outside world as "External"; Excel and CSV.
- ✓ **Generic tables**: any kinds of element as rows (blocks, parts, ports, values, functions, test cases…), inside the table's package or the whole model; columns chosen and ordered from the element (name, kind, owner, path, stereotypes, description), every property of the kinds, members (parts with types, ports, values with their units), relationships either way (satisfies, satisfied by, allocated to…), and tagged values. Edit names, properties, descriptions and tagged values in place; sort by any column; filter; Set… on the rows shown; Excel and CSV. Saved in the SysML text like any view. Expression columns are still to come.
- **Instance tables and configurations**: values of a block for named configurations (a light and a heavy variant), side by side.
- **Relation map**: a radial graph of everything an element touches, a chosen number of levels deep.
- **Content diagram**: a page of links and thumbnails to the model's diagrams, for reviews and navigation.
- **Hyperlinks and notes**: link any element or diagram to another, a file or a URL; notes and comment callouts on diagrams.

**Reviews**
- ✓ **Presentation mode**: every diagram as a slide, full window or full screen, after a title slide (coverage, open comments) and before a slide of open comments; each diagram slide lists the open comments on what it shows. Buttons for everything; arrows, Space, Home, End and Esc as shortcuts. Run animations in slides are still to come.
- ✓ **Review comments pinned to elements**: a comment whose Review is Open or Resolved; open ones show as a pin on the element's boxes on every diagram. The Design review view lists them by element, to edit, resolve, reopen or delete. Saved in the SysML text as a `[Review: Open; author: …]` tag at the start of the comment.
- ✓ **Baselines and differences** (INCOSE configuration management): save the model at a gate (SRR, PDR, CDR…), then see what was added, changed (field by field) and removed since, and outline added and changed boxes on every diagram. Kept with the project on this device; not in project folders (git is the baseline there) or exported files.

## 11. M12: flight-deck look, INCOSE and engineering views

Chosen with the owner on 2026-12-07. ✓ = done.

**Look (shared with Atlas)**
- ✓ `css/tokens.css` is Atlas's token sheet; Loom's older names are aliases. Atlas-style top bar (wordmark, Search, theme, Views menu), the save state beside the project name and a problem count on the Problems button (no bottom bar), neutral boxes with layer stripes, dot grid, line bridges where lines cross, a glow on the selection, Tidy animated, diagrams opening at a readable zoom.
- ✓ **No panel ever covers a tool**: the model browser is a column or hidden, the properties panel is a floating popup (draggable, resizable, remembered) that first opens below the view's toolbar, and menus are transient. Checked at 1024 px and wide.
- ✓ Home as a poster with the requirement → function → logical → physical thread drawn as you scroll; projects as rows with a small V; samples on Home.
- ✓ Systems V drawn as a V with progress along each leg, ISO/IEC/IEEE 15288 clause per stage, and readiness gates. RFLP trace at full contrast, glowing threads on hover, line widths by count, gaps in red.

**INCOSE**
- ✓ The Guide to Writing Requirements rules, numbered (R2, R5, R6, R8–R10, R16, R17, R20, R21, R24, R26, R27, R32, R33, R35, R36) with the characteristics they serve; needs written as needs (Needs and Requirements Manual); attributes (rationale, success criteria, owner, source, type, criticality, risk); set-level checks (traces to a need, duplicate text, consistent units). An INCOSE rule set turns them all on.

**Engineering views**
- ✓ **Budgets and margins** (technical performance measures): a value (mass, power, cost) rolled up through the part tree with multiplicities and unit conversion, a contingency, a limit (typed, or read from a requirement's check or text), and the margin; a block that has the value and parts that do reads it as an allocation. Excel and CSV.
- ✓ **Trade studies** (decision management): options against weighted criteria, scores 0–10, weighted results, the winner, how far each weight can move before the winner changes, and the decision with its rationale. Options can stand for blocks.
- ✓ **Impact analysis**: from any element, what it realizes (up), what realizes or verifies it (down), what uses it, the tests to run again and the diagrams to check; all of it onto a new diagram in one click.
