// Crafting profit and farming value, per auction house.
import { CUT, marketOf } from './analyze.mjs';
import { VENDOR_REAGENTS, isCooldown } from './recipes.mjs';

const SRC = { ah: 0, vendor: 1, craft: 2 };

// Trade goods worth gathering, keyed by the item subclass names the API uses.
export const GATHER = {
  Herb: 'herb', 'Metal & Stone': 'mine', Leather: 'skin', Cloth: 'cloth',
  Cooking: 'cook', Elemental: 'elem', Enchanting: 'ench',
};

// Rough recipe tier: the crafted item's level, or its highest-level trade-good material (a Mageweave
// bolt marks a Mageweave recipe even when the result is low level). Level 1 means unknown in the API.
const lv = it => (it && it.l > 1 ? it.l : 0);
export function recipeLevel(r, catalog) {
  let l = lv(catalog.get(r.c));
  for (const [id] of r.r) { const it = catalog.get(id); if (it?.c === 7) l = Math.max(l, lv(it)); }
  return l;
}

export function computeCrafts({ recipes, houses, itemGroups, catalog, spd }) {
  const byOutput = new Map();
  for (const r of recipes) {
    if (isCooldown(r)) continue;
    if (!byOutput.has(r.c)) byOutput.set(r.c, []);
    byOutput.get(r.c).push(r);
  }
  // Median market of each item across every house with 3+ listings: a sanity cap on thin markets.
  const all = new Map();
  for (const ig of itemGroups.values()) for (const [id, E] of ig) if (E.length >= 3) { if (!all.has(id)) all.set(id, []); all.get(id).push(marketOf(E)); }
  const regional = new Map([...all].map(([id, ms]) => [id, ms.sort((a, b) => a - b)[ms.length >> 1]]));
  const out = [];

  for (const h of houses) {
    const ig = itemGroups.get(h.id);
    if (!ig?.size) continue;
    const cut = CUT[h.faction] ?? 0.05;
    const mkt = new Map();
    const market = id => {
      if (!mkt.has(id)) { const E = ig.get(id); mkt.set(id, E?.length ? marketOf(E) : 0); }
      return mkt.get(id);
    };

    // Cheapest way to get one unit of an item here: buy it, buy from a vendor, or craft it.
    const memo = new Map(), busy = new Set();
    const unitCost = (id, depth = 0) => {
      if (memo.has(id)) return memo.get(id);
      let best = null;
      const ah = market(id);
      if (ah) best = { c: ah, s: SRC.ah };
      const pp = catalog.get(id)?.pp;
      if (VENDOR_REAGENTS.has(id) && pp && (!best || pp < best.c)) best = { c: pp, s: SRC.vendor };
      if (depth < 2 && !busy.has(id)) {
        busy.add(id);
        for (const r of byOutput.get(id) || []) {
          const rc = recipeCost(r, depth + 1);
          if (rc && rc.cost / r.cq < (best?.c ?? Infinity)) best = { c: Math.round(rc.cost / r.cq), s: SRC.craft };
        }
        busy.delete(id);
      }
      if (depth === 0 || !busy.size) memo.set(id, best);
      return best;
    };
    const recipeCost = (r, depth = 0) => {
      let cost = 0;
      const mats = [];
      for (const [id, q] of r.r) {
        const u = unitCost(id, depth);
        if (!u) return null;
        cost += u.c * q;
        mats.push([id, q, u.c, u.s]);
      }
      return { cost, mats };
    };

    for (const r of recipes) {
      const E = ig.get(r.c);
      const sp = catalog.get(r.c)?.sp || 0;
      if ((!E || E.length < 2) && !sp) continue;
      const rc = recipeCost(r);
      if (!rc || !rc.cost) continue;
      let sell = 0, via = 'vendor', each = sp;
      if (E && E.length >= 2) {
        let target = Math.min(E[0].u - 1, marketOf(E));
        if (regional.has(r.c)) target = Math.min(target, Math.round(regional.get(r.c) * 1.2));
        const net = Math.floor(target * (1 - cut) * r.cq);
        if (net > sp * r.cq) { sell = net; via = 'ah'; each = target; }
      }
      if (via === 'vendor') sell = sp * r.cq;
      const profit = sell - rc.cost;
      if (profit < 100 || profit / rc.cost < 0.05) continue;
      out.push({
        h: h.id, i: r.c, r: r.id, rn: r.n, p: r.p, cq: r.cq, cost: rc.cost, sell, each, via,
        profit, margin: +(profit / rc.cost).toFixed(3), n: E?.length || 0, cd: isCooldown(r) ? 1 : 0, lvl: recipeLevel(r, catalog), spd: spd(h.id, r.c), mats: rc.mats,
      });
    }
  }
  return out;
}

export function computeFarm({ houses, itemGroups, catalog, spd, histRef, recipes }) {
  const crafted = new Set(recipes.map(r => r.c));
  const out = [];
  for (const h of houses) {
    const ig = itemGroups.get(h.id);
    if (!ig) continue;
    for (const [id, E] of ig) {
      const it = catalog.get(id);
      if (!it || it.c !== 7 || !GATHER[it.sn] || E.length < 3) continue;
      let qty = 0; for (const e of E) qty += e.q;
      const m = marketOf(E);
      const ref = histRef(h.id, id);
      const s = spd(h.id, id);
      out.push({
        h: h.id, i: id, g: GATHER[it.sn], m, low: E[0].u, qty, n: E.length, spd: s,
        gpd: s == null ? null : Math.round(m * s), trend: ref ? +(m / ref - 1).toFixed(3) : null,
        crafted: crafted.has(id) ? 1 : 0, lvl: it.l,
      });
    }
  }
  return out;
}

// Per area: when items sell (hour of day, UTC) and how prices sit by weekday, for the site.
export function timingFor(T, obs) {
  if (!T) return null;
  const pc = T.pc.reduce((a, b) => a + b, 0);
  const sold = T.h.reduce((a, b) => a + b, 0);
  if (!pc && !sold) return null;
  return {
    h: T.h.map((q, i) => obs.hour[i] ? +(q / obs.hour[i]).toFixed(2) : 0), // units per observed hour
    d: T.d.map((q, i) => obs.dow[i] ? +(q / (obs.dow[i] / 24)).toFixed(2) : 0), // units per observed day
    p: T.ps.map((s, i) => T.pc[i] ? +(s / T.pc[i]).toFixed(3) : null), // avg price vs its 7-day median
    pn: T.pc,
  };
}
