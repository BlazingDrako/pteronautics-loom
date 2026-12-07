// Engineering views: budgets and margins, trade studies, impact analysis, baselines and their
// differences, design review comments, the INCOSE requirement-writing rules, and line bridges.
import { createModel } from '../../src/model/model.js';
import { buildKestrel } from '../../src/model/sample.js';
import { snapshot, restore } from '../../src/model/serialize.js';
import { budgetsOf, saveBudgets, quantity, rollup, evaluate, limitOf, limitValue, topBlock, budgetableValues, canonJson, flatten } from '../../src/model/budget.js';
import { tradesOf, saveTrades, results, winnerOf, sensitivity, scoreKey } from '../../src/model/trade.js';
import { impactOf } from '../../src/model/impact.js';
import { diffSnapshots } from '../../src/model/diff.js';
import { createProjectStore, memoryBackend } from '../../src/storage/projects.js';
import { projectFiles, modelFromFiles } from '../../src/storage/folder.js';
import { commentTarget } from '../../src/views/review.js';
import { openComments } from '../../src/ui/present.js';
import { validate, parseConfig } from '../../src/validate/engine.js';
import { bridgePoints, pathData } from '../../src/canvas/route.js';

const near = (/** @type {number} */ a, /** @type {number} */ b, eps = 1e-6) => Math.abs(a - b) < eps;

/** @param {import('../run.js').Log} log */
export async function engineeringTests(log) {
  const k = createModel({ name: 'Kestrel' });
  buildKestrel(k);
  const block = (/** @type {string} */ name) => /** @type {any} */ (k.byKind('partDef').find((b) => b.name === name));
  const av = block('Kestrel Air Vehicle');

  // ---------- budgets ----------
  log('Multiplicities read as counts', quantity('4') === 4 && quantity('0..2') === 2 && quantity('2..*') === 2 && quantity('*') === 1 && quantity('') === 1 && quantity('x') === 1);
  log('The top block is the one no part uses', topBlock(k) === av.id, k.get(topBlock(k))?.name);
  log('Mass is offered as a value to budget', budgetableValues(k)[0]?.name === 'mass' && budgetableValues(k)[0].unit === 'kg', JSON.stringify(budgetableValues(k).slice(0, 3)));
  const tree = /** @type {any} */ (rollup(k, av.id, 'mass', 'kg'));
  log('Mass rolls up through the parts, grams converted to kilograms', near(tree.total, 8.01), tree.total);
  const prop = tree.children.find((/** @type {any} */ c) => c.name === 'propulsion');
  log('A block with its own value and parts that have one reads its value as the allocation', near(prop.sum, 4.31) && prop.own === 6 && near(prop.total, 4.31));
  log('Every line is listed, depth first', flatten(tree).map((x) => x.depth).join('') === '0122211', flatten(tree).map((x) => `${x.depth}${x.line.name}`).join());
  log('The sample comes with a mass budget', budgetsOf(k).length === 1 && budgetsOf(k)[0].attr === 'mass');
  const r = evaluate(k, budgetsOf(k)[0]);
  log('Contingency, predicted and margin follow from the estimate and the limit', near(r.contingency, 8.01 * 0.15) && near(r.predicted, 8.01 * 1.15) && near(/** @type {number} */ (r.margin), 12 - 8.01 * 1.15) && r.status === 'ok', JSON.stringify({ p: r.predicted, m: r.margin }));
  log('A limit in other units is converted', near(/** @type {number} */ (limitValue('12000 g', 'kg').v), 12) && limitValue('12 V', 'kg').v === null && !!limitValue('12 V', 'kg').bad);
  const over = evaluate(k, { ...budgetsOf(k)[0], limit: '9 kg' });
  log('Going over the limit is flagged', over.status === 'over' && /** @type {number} */ (over.margin) < 0);
  log('A tight margin is flagged', evaluate(k, { ...budgetsOf(k)[0], limit: '9.5 kg' }).status === 'tight');
  log('A requirement\'s limit is read from its check or its text', limitOf(/** @type {any} */ ({ props: { check: 'mass <= 25 [kg]' } })) === '25 kg' && limitOf(/** @type {any} */ ({ props: { text: 'The air vehicle shall have a takeoff mass of no more than 12 kg.' } })) === '12 kg' && limitOf(/** @type {any} */ ({ props: { text: 'The UAS shall be blue.' } })) === '');
  {
    // a part tree that loops back on itself is cut, not followed forever
    const m = createModel({ name: 'Loop' });
    const L = m.layers()[2].id;
    m.transact('Build', (tx) => {
      const a = tx.create('partDef', { owner: L, name: 'A' }), b = tx.create('partDef', { owner: L, name: 'B' });
      tx.create('part', { owner: a, name: 'b', props: { type: b, multiplicity: '3' } });
      tx.create('part', { owner: b, name: 'a', props: { type: a } });
      tx.create('attribute', { owner: b, name: 'power', props: { value: '2', unit: 'kW' } });
      tx.create('attribute', { owner: a, name: 'power', props: { value: '5', unit: 'parsecs' } });
    });
    const t = /** @type {any} */ (rollup(m, /** @type {string} */ (m.byKind('partDef').find((x) => x.name === 'A')?.id), 'power', 'W'));
    log('A loop in the part tree is cut, and multiplicities multiply', near(t.total, 6000), t.total);
    const bad = /** @type {any} */ (rollup(m, /** @type {string} */ (m.byKind('partDef').find((x) => x.name === 'A')?.id), 'power', 'W'));
    log('A value in an unknown unit is reported, not counted', bad.badUnit !== '' || bad.own === null);
  }
  {
    const m = createModel({ name: 'B' }); buildKestrel(m);
    saveBudgets(m, 'Power', [...budgetsOf(m), { id: 'p', name: 'Power budget', attr: 'power', unit: 'W', root: av.id, contingency: 20, limit: '400 W', req: '' }]);
    log('Saving budgets is one undo step', budgetsOf(m).length === 2 && (m.undo(), budgetsOf(m).length === 1));
    const back = modelFromFiles(projectFiles(m, { name: 'B', description: '' })).model;
    log('Budgets and trade studies survive a project folder', back.root().props.budgets === m.root().props.budgets && back.root().props.trades === m.root().props.trades && budgetsOf(back)[0].root === m.byKind('partDef').find((x) => x.name === 'Kestrel Air Vehicle')?.id);
    log('Budget text is canonical (folder order)', canonJson({ b: 1, a: { d: 1, c: 2 } }) === '{"a":{"d":1,"c":2},"b":1}' && canonJson({ y: 1, x: 2 }) === '{"y":1,"x":2}' && canonJson({ g: 1, f: 2, e: 3, d: 4, c: 5, b: 6, a: { x: 1 } }).startsWith('{"a":'));
  }

  // ---------- trade studies ----------
  const t = tradesOf(k)[0];
  const res = results(t);
  log('Weighted results are 0–100', res.every((x) => x >= 0 && x <= 100) && near(res[1], 920 / 12, 1e-9), res.map((x) => x.toFixed(2)).join());
  log('The best option wins', winnerOf(res) === 1 && t.options[1].name === 'Li-ion 21700');
  log('Nothing scored, no winner', winnerOf(results({ ...t, scores: {} })) === -1);
  const sens = sensitivity(t);
  log('Sensitivity says how far each weight can move', sens.length === t.criteria.length && sens.every((s) => s.lo <= t.criteria[sens.indexOf(s)].weight && s.hi >= t.criteria[sens.indexOf(s)].weight), JSON.stringify(sens));
  log('Raising the specific-energy weight far enough hands it to Li-S', sens[0].flips && sens[0].hi < 40);
  {
    const m = createModel({ name: 'T' });
    m.transact('Raw', (tx) => tx.setProps(m.root().id, { trades: JSON.stringify([{ name: 'X', criteria: [{ name: 'c', weight: -3 }], options: [{ name: 'o' }], scores: { [scoreKey(0, 0)]: 42, '0:1': 'x' } }]) }));
    const x = tradesOf(m)[0];
    log('Stored trade studies are cleaned: weights not negative, scores 0–10', x.criteria[0].weight === 0 && x.scores['0:0'] === 10 && !('0:1' in x.scores));
    saveTrades(m, 'Clear', []);
    log('Removing the last trade study clears it', m.root().props.trades === '' && tradesOf(m).length === 0);
  }

  // ---------- impact analysis ----------
  const imp = /** @type {any} */ (impactOf(k, block('Battery Pack').id));
  const names = (/** @type {any[]} */ xs) => xs.map((x) => x.el.name);
  log('Impact goes up to the requirements and needs it carries', names(imp.up).includes('Usable energy') && names(imp.up).includes('Endurance') && imp.up.find((x) => x.el.name === 'Endurance').hops === 2, names(imp.up).join());
  log('Impact goes down to what realizes it', names(imp.down).includes('LiPo 12S 16 Ah pack'), names(imp.down).join());
  log('Impact lists the blocks that use it', names(imp.structure).includes('Propulsion System'), names(imp.structure).join());
  log('Impact lists the tests to run again and the diagrams to check', imp.tests.some((x) => x.name === 'Battery discharge test') && imp.diagrams.length >= 2);
  log('An element nothing touches affects only itself', impactOf(k, k.byKind('interfaceDef').find((x) => x.name === 'Three-Phase AC')?.id || '')?.up.length === 0);

  // ---------- baselines and differences ----------
  {
    const m = createModel({ name: 'D' }); buildKestrel(m);
    const base = snapshot(m);
    const req = /** @type {any} */ (m.byKind('requirement').find((x) => x.props.reqId === 'REQ-PRF-001'));
    const diag = /** @type {any} */ (m.byKind('bdd')[0]);
    const moved = Object.keys(diag.layout.nodes)[0];
    m.transact('Edit', (tx) => {
      tx.rename(req.id, 'Flight endurance');
      tx.setProps(req.id, { text: 'The air vehicle shall fly for at least 3.5 h at survey speed.' });
      tx.create('partDef', { owner: m.layers()[2].id, name: 'Parachute' });
      tx.remove(/** @type {string} */ (m.byKind('testCase').find((x) => x.name === 'Payload fit check')?.id));
    });
    m.transact('Move', (tx) => tx.place(diag.id, { [moved]: { ...diag.layout.nodes[moved], x: diag.layout.nodes[moved].x + 40 } }));
    const d = diffSnapshots(base, snapshot(m));
    const ch = d.changed.find((c) => c.el.id === req.id);
    log('A difference finds what was added', d.added.some((e) => e.name === 'Parachute'), d.added.map((e) => e.name).join());
    log('A difference finds what was removed, with its relationships', d.removed.some((e) => e.name === 'Payload fit check') && d.removed.some((e) => e.kind === 'verify'), d.removed.map((e) => e.kind).join());
    log('A change lists each field, before and after', !!ch && ch.fields.some((f) => f.field === 'name' && f.was === 'Endurance' && f.now === 'Flight endurance') && ch.fields.some((f) => f.label === 'Text' && /3\.5 h/.test(f.now)));
    log('Moving a box is not a change to the system', !d.changed.some((c) => c.el.id === diag.id), d.changed.map((c) => c.el.name).join());
    log('No change, no difference', diffSnapshots(base, base).counts.added + diffSnapshots(base, base).counts.changed + diffSnapshots(base, base).counts.removed === 0);

    const store = createProjectStore(memoryBackend());
    const meta = await store.importModel('D', '', restore(base));
    const b1 = await store.addBaseline(meta.id, 'SRR', 'first', restore(base));
    await store.addBaseline(meta.id, 'PDR', '', m);
    const list = await store.baselines(meta.id);
    log('Baselines are kept in order with their names', list.map((x) => x.name).join() === 'SRR,PDR' && list[0].note === 'first' && list[0].elements > 30);
    const got = await store.baseline(meta.id, b1.id);
    log('A baseline gives back the model as it was', diffSnapshots(base, got).counts.changed === 0 && diffSnapshots(base, got).counts.added === 0);
    await store.removeBaseline(meta.id, b1.id);
    log('A baseline can be deleted', (await store.baselines(meta.id)).map((x) => x.name).join() === 'PDR' && !(await store.baseline(meta.id, b1.id)));
    await store.remove(meta.id);
    log('Deleting a project deletes its baselines', (await store.baselines(meta.id)).length === 0);
  }

  // ---------- design review ----------
  {
    const m = createModel({ name: 'R' }); buildKestrel(m);
    const batt = /** @type {any} */ (m.byKind('partDef').find((x) => x.name === 'Battery Pack'));
    const part = /** @type {any} */ (m.byKind('part').find((x) => x.props.type === batt.id));
    log('A comment on a part goes on its block', commentTarget(m, part.id)?.id === batt.id);
    log('A comment needs something selected', commentTarget(m, null) === null && commentTarget(m, m.root().id) === null);
    m.transact('Review', (tx) => {
      tx.create('comment', { owner: batt.id, name: 'Thermal', props: { doc: 'Show the thermal margin.', review: 'Open', author: 'A' } });
      tx.create('comment', { owner: batt.id, name: 'Done', props: { doc: 'Fixed.', review: 'Resolved' } });
      tx.create('comment', { owner: batt.id, name: 'Plain note', props: { doc: 'Just a note.' } });
    });
    log('Only open review comments are action items', openComments(m).length === 1 && openComments(m)[0].on.id === batt.id);
    log('A plain note stays a note', m.byKind('comment').find((c) => c.name === 'Plain note')?.props.review === 'Note');
    const back = restore(snapshot(m));
    log('Review state survives saving', openComments(back).length === 1 && back.byKind('comment').find((c) => c.name === 'Done')?.props.review === 'Resolved');
    const folder = modelFromFiles(projectFiles(m, { name: 'R', description: '' })).model;
    log('Review state survives a project folder', openComments(folder).length === 1 && openComments(folder)[0].c.props.author === 'A');
  }

  // ---------- INCOSE requirement wording ----------
  {
    const m = createModel({ name: 'W' });
    const [R] = m.layers().map((l) => l.id);
    /** @type {Record<string, string>} */
    const x = {};
    m.transact('Build', (tx) => {
      const need = tx.create('requirement', { owner: R, name: 'Need', props: { reqId: 'N-1', text: 'The crew needs the system to land safely.', level: 'Need' } });
      const add = (/** @type {string} */ key, /** @type {string} */ text) => { x[key] = tx.create('requirement', { owner: R, name: key, props: { reqId: key, text, level: 'System' } }); tx.link('derive', x[key], need); };
      add('escape', 'The system shall land within 10 m of the target if possible.');
      add('units', 'The system shall weigh no more than 25.');
      add('pronoun', 'The system shall report its position when it lands.');
      add('all', 'The system shall log all faults within 1 s.');
      add('good', 'The system shall land within 10 m of the target.');
      x.badNeed = tx.create('requirement', { owner: R, name: 'Bad need', props: { reqId: 'N-2', text: 'Land safely.', level: 'Need' } });
    });
    const incose = validate(m, { ...parseConfig(''), set: 'incose' });
    const hit = (/** @type {string} */ rule, /** @type {string} */ id) => incose.problems.some((p) => p.rule === rule && p.id === id);
    log('GtWR R8: escape clauses are caught', hit('req-escape', x.escape) && !hit('req-escape', x.good));
    log('GtWR R6: numbers without units are caught', hit('req-units', x.units) && !hit('req-units', x.good));
    log('GtWR R24: pronouns are caught', hit('req-pronoun', x.pronoun) && !hit('req-pronoun', x.good));
    log('GtWR R32: "all" is caught in the INCOSE set', hit('req-universal', x.all) && !hit('req-universal', x.good));
    log('Needs are written as needs (NRM)', hit('need-form', x.badNeed));
    log('A requirement that traces to a need is not flagged', !hit('req-traced-up', x.good));
    log('Every INCOSE problem names its source', incose.problems.filter((p) => /^req-|^need-/.test(p.rule)).length > 0);
  }

  // ---------- line bridges ----------
  {
    const v = [{ x: 50, y: 0 }, { x: 50, y: 100 }];
    const hz = [{ x: 0, y: 50 }, { x: 100, y: 50 }];
    const hops = bridgePoints([v, hz]);
    log('A later line hops over an earlier one where they cross', hops[0].length === 0 && hops[1].length === 1 && hops[1][0].x === 50 && hops[1][0].y === 50, JSON.stringify(hops));
    log('Lines that only touch at an end do not hop', bridgePoints([v, [{ x: 50, y: 100 }, { x: 150, y: 100 }]])[1].length === 0);
    log('A hop draws an arc', /A/.test(pathData(hz, 6, hops[1])) && !/A/.test(pathData(hz, 6, [])));
  }
}
