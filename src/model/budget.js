// Technical budgets and margins (INCOSE SE Handbook, technical performance measures): a value
// such as mass, power or cost rolled up through a block's parts, times each part's
// multiplicity, plus a contingency for immature estimates, against a limit that usually comes
// from a requirement. The margin is what is left: limit − (estimate + contingency).
//
// A block that has the value itself and also has parts that do is read as an allocation: the
// parts' sum is the estimate, and the block's own value is what it was allotted.
import { convert } from '../analysis/units.js';

/** @typedef {import('./model.js').Model} Model */
/** @typedef {import('./model.js').Element} Element */
/**
 * @typedef {{ id: string, name: string, attr: string, unit: string, root: string,
 *   contingency: number, limit: string, req: string }} Budget
 * @typedef {{ id: string, part: string | null, name: string, type: string, qty: number,
 *   own: number | null, sum: number | null, each: number, total: number, missing: boolean,
 *   badUnit: string, children: Line[] }} Line
 */

/** The project's budgets, kept on the root package. @param {Model} m @returns {Budget[]} */
export function budgetsOf(m) {
  try {
    const v = JSON.parse(String(m.root().props.budgets || '[]'));
    return Array.isArray(v) ? v.filter((b) => b && typeof b === 'object').map(clean) : [];
  } catch { return []; }
}
/** @param {any} b @returns {Budget} */
const clean = (b) => ({
  id: String(b.id || ''), name: String(b.name || 'Budget'), attr: String(b.attr || 'mass'), unit: String(b.unit || ''),
  root: String(b.root || ''), contingency: Number.isFinite(+b.contingency) ? +b.contingency : 10, limit: String(b.limit || ''), req: String(b.req || ''),
});
/**
 * JSON text in the key order a project folder writes it (src/storage/folder.js stableJson:
 * small flat objects keep their order, others are sorted), so saving to a folder and loading
 * back gives the same text.
 * @param {any} v @returns {string}
 */
export function canonJson(v) {
  /** @param {any} x @returns {any} */
  const order = (x) => {
    if (x === null || typeof x !== 'object') return x;
    if (Array.isArray(x)) return x.map(order);
    const keys = Object.keys(x);
    const flat = keys.every((k) => x[k] === null || typeof x[k] !== 'object');
    return Object.fromEntries((flat && keys.length <= 6 ? keys : keys.sort()).map((k) => [k, order(x[k])]));
  };
  return JSON.stringify(order(v));
}
/** Save the budgets in one undoable step. @param {Model} m @param {string} label @param {Budget[]} list */
export function saveBudgets(m, label, list) {
  m.transact(label, (tx) => tx.setProps(m.root().id, { budgets: list.length ? canonJson(list) : '' }));
}

/** How many of a part there are: "4" → 4, "0..2" → 2, "2..*" → 2, "*" → 1. @param {unknown} text */
export function quantity(text) {
  const t = String(text ?? '1').trim();
  if (!t) return 1;
  const [lo, hi] = t.split('..').map((x) => x.trim());
  const n = hi !== undefined ? (hi === '*' ? +lo : +hi) : lo === '*' ? 1 : +lo;
  return Number.isFinite(n) && n >= 0 ? n : 1;
}

/** A number in the budget's unit, or why not. @param {string} value @param {string} from @param {string} to */
function inUnit(value, from, to) {
  const v = parseFloat(String(value).replace(/,/g, ''));
  if (!Number.isFinite(v)) return { v: null, bad: '' };
  if (!from || !to || from === to) return { v, bad: '' };
  try { return { v: convert(v, from, to), bad: '' }; } catch { return { v: null, bad: `${from} is not ${to}` }; }
}

/** Value property names used in the model, with the unit they use most, for picking a budget. @param {Model} m */
export function budgetableValues(m) {
  /** @type {Map<string, Map<string, number>>} */
  const seen = new Map();
  for (const a of m.byKind('attribute')) {
    const o = a.owner ? m.get(a.owner) : null;
    if (o?.kind !== 'partDef' || !Number.isFinite(parseFloat(String(a.props.value ?? '')))) continue;
    const u = String(a.props.unit || ''), by = seen.get(a.name) || new Map();
    by.set(u, (by.get(u) || 0) + 1); seen.set(a.name, by);
  }
  return [...seen].map(([name, by]) => ({ name, unit: [...by].sort((a, b) => b[1] - a[1])[0][0], n: [...by.values()].reduce((s, x) => s + x, 0) })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}

/** The block at the top of the part tree: used by no part, with the most below it. @param {Model} m */
export function topBlock(m) {
  const used = new Set(m.byKind('part').map((p) => p.props.type).filter(Boolean));
  const size = (/** @type {string} */ id, seen = new Set()) => { if (seen.has(id)) return 0; seen.add(id); return m.children(id).filter((c) => c.kind === 'part' && c.props.type).reduce((s, c) => s + 1 + size(String(c.props.type), seen), 0); };
  const blocks = m.byKind('partDef');
  return [...blocks.filter((b) => !used.has(b.id)), ...blocks].sort((a, b) => size(b.id) - size(a.id))[0]?.id || '';
}

/** Roll a value up through a block's parts. @param {Model} m @param {string} rootId @param {string} attr @param {string} unit @returns {Line | null} */
export function rollup(m, rootId, attr, unit) {
  const root = m.get(rootId);
  if (!root || root.kind !== 'partDef') return null;
  /** @param {Element} block @param {Element | null} part @param {Set<string>} path @returns {Line} */
  const walk = (block, part, path) => {
    const a = m.children(block.id).find((c) => c.kind === 'attribute' && c.name === attr);
    const { v: own, bad } = a ? inUnit(String(a.props.value ?? ''), String(a.props.unit || ''), unit) : { v: null, bad: '' };
    const next = new Set(path).add(block.id);
    const children = m.children(block.id).filter((c) => c.kind === 'part' && c.props.type && !next.has(String(c.props.type)))
      .map((p) => walk(/** @type {Element} */ (m.get(String(p.props.type))), p, next)).filter((l) => l.total || l.own !== null || l.missing || l.children.length);
    const counted = children.filter((c) => !c.missing || c.children.length);
    const sum = counted.length ? children.reduce((s, c) => s + c.total, 0) : null;
    const each = sum ?? own ?? 0;
    const qty = part ? quantity(part.props.multiplicity) : 1;
    return { id: block.id, part: part?.id || null, name: part ? part.name : block.name, type: block.name, qty, own, sum, each, total: each * qty, missing: own === null && sum === null, badUnit: bad, children };
  };
  return walk(root, null, new Set());
}

/** Every line, depth first, with its depth. @param {Line} line @returns {{ line: Line, depth: number }[]} */
export function flatten(line, depth = 0) {
  return [{ line, depth }, ...line.children.flatMap((c) => flatten(c, depth + 1))];
}

/** The limit a requirement sets, from its live check ("mass <= 25 [kg]") or its text ("shall not exceed 25 kg"). @param {Element | undefined} req */
export function limitOf(req) {
  if (!req) return '';
  const check = String(req.props.check || '').match(/(?:<=|≤|<)\s*(-?\d[\d.,]*(?:e-?\d+)?)\s*(?:\[\s*([^\]]+?)\s*\])?/);
  if (check) return `${check[1]}${check[2] ? ` ${check[2]}` : ''}`;
  const text = String(req.props.text || '').match(/(?:not exceed|no more than|at most|less than|maximum of|max(?:imum)?|≤|<=)\s*(-?\d[\d.,]*)\s*([^\s.,;)]*)/i);
  return text ? `${text[1]}${text[2] ? ` ${text[2]}` : ''}` : '';
}

/** A limit's number in the budget unit. @param {string} text @param {string} unit */
export function limitValue(text, unit) {
  const mt = String(text).trim().match(/^(-?\d[\d.,]*(?:e-?\d+)?)\s*(.*)$/);
  return mt ? inUnit(mt[1], mt[2].trim(), unit) : { v: null, bad: '' };
}

/**
 * A budget's result: estimate, contingency, predicted, limit and margin, in the budget unit.
 * @param {Model} m @param {Budget} b
 */
export function evaluate(m, b) {
  const tree = rollup(m, b.root, b.attr, b.unit);
  const estimate = tree ? tree.total : 0;
  const contingency = estimate * (b.contingency / 100);
  const predicted = estimate + contingency;
  const limitText = b.limit || limitOf(b.req ? m.get(b.req) : undefined);
  const { v: limit, bad } = limitValue(limitText, b.unit);
  const margin = limit === null ? null : limit - predicted;
  const marginPct = limit ? /** @type {number} */ (margin) / limit * 100 : null;
  const lines = tree ? flatten(tree) : [];
  const missing = lines.filter((x) => x.line.missing && !x.line.children.length).length;
  const badUnits = lines.filter((x) => x.line.badUnit).map((x) => x.line);
  const status = margin === null ? 'none' : margin < 0 ? 'over' : /** @type {number} */ (marginPct) < 5 ? 'tight' : 'ok';
  return { tree, estimate, contingency, predicted, limitText, limit, limitBad: bad, margin, marginPct, missing, badUnits, status };
}
