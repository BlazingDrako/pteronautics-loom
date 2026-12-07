// Impact analysis: if this element changes, what else has to be looked at again? Follows the
// trace relationships both ways (what it realizes, and what realizes or verifies it), then
// the structure (blocks that use it as a part, values and ports typed by it, connectors to
// it), and lists the tests to run again and the diagrams that show any of it.
import { step, cardOf } from './trace.js';
import { isRel, isDiagram } from './metamodel.js';

/** @typedef {import('./model.js').Model} Model */
/** @typedef {import('./model.js').Element} Element */
/** @typedef {{ el: Element, hops: number, via: string }} Hit */

/** What a trace relationship from `a` to `b` means, read from `a`'s side. @param {Model} m @param {string} a @param {string} b */
function why(m, a, b) {
  const r = m.relsFrom(a).find((x) => x.target === b) || m.relsTo(a).find((x) => x.source === b);
  return r ? r.kind : 'trace';
}

/** @param {Model} m @param {string} id */
export function impactOf(m, id) {
  const start = m.get(id);
  if (!start) return null;
  /** Breadth first in one direction; parts carry their block's thread. @param {'up' | 'down'} dir */
  const walk = (dir) => {
    /** @type {Map<string, Hit>} */
    const out = new Map();
    const seeds = [id, ...m.children(id).filter((c) => c.kind === 'part').map((p) => p.id)];
    const seen = new Set(seeds);
    let frontier = seeds, hops = 0;
    while (frontier.length && hops < 12) {
      hops++;
      /** @type {string[]} */
      const next = [];
      for (const x of frontier) for (const y of step(m, x, dir)) {
        if (seen.has(y)) continue;
        seen.add(y);
        const e = m.get(y);
        if (!e) continue;
        const card = cardOf(m, e);
        if (card.id !== id && !out.has(card.id)) out.set(card.id, { el: card, hops, via: why(m, x, y) });
        next.push(y);
      }
      frontier = next;
    }
    return [...out.values()];
  };
  const up = walk('up'), down = walk('down');
  // structure: who uses it as a type, its connectors, its parts' and values' types
  /** @type {Map<string, Hit>} */
  const structure = new Map();
  const add = (/** @type {Element | undefined} */ e, /** @type {string} */ via) => { if (e && e.id !== id && !structure.has(e.id)) structure.set(e.id, { el: e, hops: 1, via }); };
  for (const r of m.referrers(id)) {
    if (isDiagram(r.kind) || isRel(r.kind)) continue;
    const owner = r.owner ? m.get(r.owner) : undefined;
    add(owner && (r.kind === 'part' || r.kind === 'port' || r.kind === 'attribute' || r.kind === 'constraint') ? owner : r, r.kind === 'part' ? 'uses it as a part' : r.kind === 'port' ? 'has a port of it' : 'refers to it');
  }
  for (const c of m.connectorsTouching(id)) add(c.owner ? m.get(c.owner) : undefined, 'connects to it');
  for (const r of m.relsTo(id)) if (r.kind === 'generalize') add(m.get(String(r.source)), 'specializes it');
  const all = new Set([id, ...up.map((x) => x.el.id), ...down.map((x) => x.el.id), ...structure.keys()]);
  const tests = [...all].map((x) => m.get(x)).filter((e) => e?.kind === 'testCase');
  for (const e of [...all]) for (const r of m.relsTo(e)) if (r.kind === 'verify') { const t = m.get(String(r.source)); if (t && !tests.includes(t)) tests.push(t); }
  const diagrams = [...new Map([...all].flatMap((x) => m.diagramsShowing(x)).map((d) => [d.id, d])).values()];
  return { start, up, down, structure: [...structure.values()], tests: /** @type {Element[]} */ (tests), diagrams, count: all.size - 1 };
}
