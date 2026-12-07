// Trade studies (INCOSE SE Handbook, decision management): options scored against weighted
// criteria. Each option scores 0–10 on each criterion (10 is best); its result is the
// weighted mean, 0–100. Sensitivity says how far each weight can move before the winner
// changes, so a close call is visible as one.

import { canonJson } from './budget.js';

/** @typedef {import('./model.js').Model} Model */
/**
 * @typedef {{ name: string, weight: number }} Criterion
 * @typedef {{ name: string, el: string }} Option
 * @typedef {{ id: string, name: string, criteria: Criterion[], options: Option[], scores: Record<string, number>, decision: string }} Trade
 */

/** @param {Model} m @returns {Trade[]} */
export function tradesOf(m) {
  try {
    const v = JSON.parse(String(m.root().props.trades || '[]'));
    return Array.isArray(v) ? v.filter((t) => t && typeof t === 'object').map((t) => ({
      id: String(t.id || ''), name: String(t.name || 'Trade study'), decision: String(t.decision || ''),
      criteria: Array.isArray(t.criteria) ? t.criteria.map((/** @type {any} */ c) => ({ name: String(c?.name || 'Criterion'), weight: Math.max(0, +c?.weight || 0) })) : [],
      options: Array.isArray(t.options) ? t.options.map((/** @type {any} */ o) => ({ name: String(o?.name || 'Option'), el: String(o?.el || '') })) : [],
      scores: t.scores && typeof t.scores === 'object' ? Object.fromEntries(Object.entries(t.scores).filter(([, x]) => Number.isFinite(+x)).map(([k, x]) => [k, Math.min(10, Math.max(0, +x))])) : {},
    })) : [];
  } catch { return []; }
}
/** @param {Model} m @param {string} label @param {Trade[]} list */
export function saveTrades(m, label, list) {
  m.transact(label, (tx) => tx.setProps(m.root().id, { trades: list.length ? canonJson(list) : '' }));
}

/** Where an option's score on a criterion is kept. @param {number} o @param {number} c */
export const scoreKey = (o, c) => `${o}:${c}`;

/** Each option's weighted result, 0–100. @param {Trade} t @param {number[]} [weights] */
export function results(t, weights = t.criteria.map((c) => c.weight)) {
  const total = weights.reduce((s, w) => s + w, 0);
  return t.options.map((_, o) => (total ? t.criteria.reduce((s, _c, c) => s + weights[c] * (t.scores[scoreKey(o, c)] ?? 0), 0) / total * 10 : 0));
}

/** The best option's index, or -1 when nothing is scored. @param {number[]} r */
export const winnerOf = (r) => (r.length && Math.max(...r) > 0 ? r.indexOf(Math.max(...r)) : -1);

/**
 * For each criterion, the range of its weight (others held) over which the winner stays the
 * winner, scanning 0 to twice the largest weight.
 * @param {Trade} t @returns {{ lo: number, hi: number, flips: boolean }[]}
 */
export function sensitivity(t) {
  const base = t.criteria.map((c) => c.weight);
  const win = winnerOf(results(t));
  const top = Math.max(10, ...base) * 2;
  return t.criteria.map((_c, i) => {
    let lo = Infinity, hi = -Infinity;
    for (let w = 0; w <= top; w += top / 100) {
      const ws = base.slice(); ws[i] = w;
      if (winnerOf(results(t, ws)) === win) { lo = Math.min(lo, w); hi = Math.max(hi, w); }
    }
    return { lo: Math.round(lo * 10) / 10, hi: Math.round(hi * 10) / 10, flips: lo > 0 || hi < top };
  });
}
