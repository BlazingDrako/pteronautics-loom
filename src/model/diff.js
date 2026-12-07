// Differences between a baseline (a saved snapshot) and the model now: what was added,
// removed or changed, and for a change, which fields. Diagram layouts are left out: moving a
// box is not a change to the system.
import { isRel, ELEMENTS, RELATIONSHIPS } from './metamodel.js';

/** @typedef {import('./serialize.js').Snapshot} Snapshot */
/** @typedef {import('./model.js').Element} Element */
/** @typedef {{ field: string, label: string, was: string, now: string }} FieldChange */
/** @typedef {{ el: Element, was?: Element, fields: FieldChange[] }} Change */

/** A value as text, for showing. @param {unknown} v */
const show = (v) => (v === undefined || v === null || v === '' ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** @param {Element} a @param {Element} b @param {Map<string, string>} nameOf @returns {FieldChange[]} */
function fieldsOf(a, b, nameOf) {
  /** @type {FieldChange[]} */
  const out = [];
  if (a.name !== b.name) out.push({ field: 'name', label: 'Name', was: a.name, now: b.name });
  if (a.owner !== b.owner) out.push({ field: 'owner', label: 'Moved', was: nameOf.get(a.owner || '') || '', now: nameOf.get(b.owner || '') || '' });
  if (a.source !== b.source || a.target !== b.target) out.push({ field: 'ends', label: 'Ends', was: `${nameOf.get(a.source || '')} → ${nameOf.get(a.target || '')}`, now: `${nameOf.get(b.source || '')} → ${nameOf.get(b.target || '')}` });
  const spec = ELEMENTS[b.kind]?.props || RELATIONSHIPS[b.kind]?.props || {};
  for (const k of new Set([...Object.keys(a.props || {}), ...Object.keys(b.props || {})])) {
    if (k === 'validation' || k === 'budgets' || k === 'trades' || k === 'framework') continue;
    const x = show(a.props?.[k]), y = show(b.props?.[k]);
    if (x === y) continue;
    const p = /** @type {any} */ (spec)[k];
    const ref = (/** @type {string} */ v) => (p?.type === 'ref' ? nameOf.get(v) || v : v);
    out.push({ field: k, label: p?.label || k, was: ref(x), now: ref(y) });
  }
  return out;
}

/**
 * @param {Snapshot} base @param {Snapshot} now
 * @returns {{ added: Element[], removed: Element[], changed: Change[], counts: { added: number, removed: number, changed: number } }}
 */
export function diffSnapshots(base, now) {
  const all = (/** @type {Snapshot} */ s) => [...s.elements, ...s.relationships];
  const before = new Map(all(base).map((e) => [e.id, e]));
  const after = new Map(all(now).map((e) => [e.id, e]));
  const nameOf = new Map([...before, ...after].map(([id, e]) => [id, e.name || e.kind]));
  /** @type {Element[]} */ const added = [];
  /** @type {Element[]} */ const removed = [];
  /** @type {Change[]} */ const changed = [];
  for (const [id, e] of after) {
    const was = before.get(id);
    if (!was) { added.push(e); continue; }
    const fields = fieldsOf(was, e, nameOf);
    if (fields.length) changed.push({ el: e, was, fields });
  }
  for (const [id, e] of before) if (!after.has(id)) removed.push(e);
  return { added, removed, changed, counts: { added: added.length, removed: removed.length, changed: changed.length } };
}

/** Is this a relationship? (for grouping) @param {Element} e */
export const isRelationship = (e) => isRel(e.kind);
