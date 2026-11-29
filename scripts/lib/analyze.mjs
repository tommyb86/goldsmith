// Turns raw listings into gold-making opportunities.
//
// Prices are in copper. A "key" is an item id, plus its bonus list for gear with random
// enchants ("of the Bear" etc.), so those variants are priced separately.

export const CUT = { alliance: 0.05, horde: 0.05, blackwater: 0.15 };
const TL_ORDER = ['SHORT', 'MEDIUM', 'LONG', 'VERY_LONG'];

// ---------- price maths ----------

// entries: [{u (unit price), q (qty)}] sorted by u ascending.
function weightedQuantile(entries, frac, Q) {
  let c = 0;
  for (const e of entries) { c += e.q; if (c >= Q * frac) return e.u; }
  return entries.length ? entries[entries.length - 1].u : 0;
}

// "Market": the 35th percentile (by quantity) after dropping listings above 3x the median.
// Robust to a single cheap floor listing and to silly high-price listings.
export function marketOf(entries, skip = -1) {
  let Q = 0;
  const list = skip < 0 ? entries : entries.filter((_, i) => i !== skip);
  for (const e of list) Q += e.q;
  if (!Q) return 0;
  const med = weightedQuantile(list, 0.5, Q);
  const cap = med * 3;
  let Q2 = 0;
  const kept = [];
  for (const e of list) { if (e.u > cap) break; kept.push(e); Q2 += e.q; }
  return Math.round(weightedQuantile(kept, 0.35, Q2));
}

const median = xs => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

// ---------- parsing ----------

export function parseHouse(house, auctions, commodities) {
  const out = [];
  for (const a of auctions || []) {
    const q = a.quantity || 1;
    const b = a.buyout || 0;
    const v = a.item.bonus_lists?.length ? a.item.bonus_lists.join('.') : '';
    out.push({ a: a.id, i: a.item.id, v, q, b, d: a.bid || 0, u: b ? Math.round(b / q) : 0, t: TL_ORDER.indexOf(a.time_left), h: house.id });
  }
  for (const a of commodities || []) {
    const q = a.quantity || 1;
    out.push({ a: a.id, i: a.item.id, v: '', q, b: a.unit_price * q, d: 0, u: a.unit_price, t: TL_ORDER.indexOf(a.time_left), h: house.id });
  }
  return out;
}

// ---------- analysis ----------

export function analyze({ houses, listingsByHouse, catalog, history, now, rates = new Map() }) {
  const houseById = new Map(houses.map(h => [h.id, h]));
  // Units sold per day (null until there's enough sell-through history to say).
  const tracking = rates.size > 0;
  const spd = (hid, itemId) => tracking ? (rates.get(hid)?.get(itemId) ?? 0) : null;

  // house -> key -> {entries (buyout listings, sorted), all (incl. bid-only)}
  const groups = new Map();
  // house -> itemId -> entries (all variants) for item-level stats
  const itemGroups = new Map();
  for (const h of houses) {
    const g = new Map(), ig = new Map();
    for (const L of listingsByHouse.get(h.id) || []) {
      const key = L.v ? `${L.i}:${L.v}` : `${L.i}`;
      let G = g.get(key);
      if (!G) g.set(key, G = { entries: [], all: [] });
      G.all.push(L);
      if (L.u) G.entries.push(L);
      if (L.u) { let I = ig.get(L.i); if (!I) ig.set(L.i, I = []); I.push(L); }
    }
    for (const G of g.values()) { G.entries.sort((x, y) => x.u - y.u); G.market = marketOf(G.entries); }
    for (const I of ig.values()) I.sort((x, y) => x.u - y.u);
    groups.set(h.id, g);
    itemGroups.set(h.id, ig);
  }

  // Market per key in every house (with >=3 buyout listings) for regional comparisons.
  const marketsByKey = new Map();
  for (const [hid, g] of groups) {
    for (const [key, G] of g) {
      if (G.entries.length < 3) continue;
      let arr = marketsByKey.get(key);
      if (!arr) marketsByKey.set(key, arr = []);
      arr.push({ h: hid, m: G.market, n: G.entries.length });
    }
  }
  const regional = (key, hid) => {
    const arr = (marketsByKey.get(key) || []).filter(x => x.h !== hid);
    return arr.length >= 2 ? { m: median(arr.map(x => x.m)), n: arr.length } : null;
  };

  // History: median of this house's market for the item over the last 7 days (before now).
  const histRef = (hid, itemId) => {
    const pts = history?.houses?.[hid]?.[itemId];
    if (!pts || pts.length < 3) return 0;
    const since = now - 7 * 86400;
    const recent = pts.filter(p => p[0] >= since && p[0] < now - 1800);
    if (recent.length < 3 || recent[recent.length - 1][0] - recent[0][0] < 12 * 3600) return 0;
    return median(recent.map(p => p[1]));
  };

  // Best estimate of what a listing could be resold for, from up to three independent sources.
  const reference = (hid, key, itemId, G, idx) => {
    const sources = {};
    if (G.entries.length - 1 >= 3) sources.own = marketOf(G.entries, idx);
    const r = regional(key, hid);
    if (r) sources.region = r.m;
    if (!key.includes(':')) { const hr = histRef(hid, itemId); if (hr) sources.hist = hr; }
    const vals = Object.values(sources).filter(Boolean);
    if (!vals.length) return null;
    return { ref: Math.min(...vals), sources, conf: vals.length };
  };

  const vendor = [], snipe = [], bids = [], arb = [], movers = [];

  for (const h of houses) {
    const g = groups.get(h.id);
    const cut = CUT[h.faction] ?? 0.05;
    for (const [key, G] of g) {
      const itemId = G.all[0].i;
      const it = catalog.get(itemId);
      const sp = it?.sp || 0;

      // 1) Buyouts below vendor price: buy it, sell to any vendor, guaranteed profit.
      if (sp) {
        for (const L of G.all) {
          if (L.b && L.b < sp * L.q) {
            vendor.push({ a: L.a, h: h.id, i: itemId, v: L.v, q: L.q, cost: L.b, value: sp * L.q, profit: sp * L.q - L.b, kind: 'buyout', t: L.t });
          } else if (L.d && L.t <= 1 && L.d < sp * L.q) {
            vendor.push({ a: L.a, h: h.id, i: itemId, v: L.v, q: L.q, cost: L.d, value: sp * L.q, profit: sp * L.q - L.d, kind: 'bid', t: L.t, buyout: L.b });
          }
        }
      }

      // 2) Buyouts well below market.
      const E = G.entries;
      if (E.length) {
        const rough = G.market;
        for (let idx = 0; idx < E.length; idx++) {
          const L = E[idx];
          if (L.u >= rough * 0.8 && idx > 0) break; // sorted ascending; nothing cheaper after this
          const R = reference(h.id, key, itemId, G, idx);
          if (!R || L.u > R.ref * 0.75) continue;
          const resale = Math.floor(R.ref * L.q * (1 - cut));
          const profit = resale - L.b;
          if (profit < 100) continue;
          snipe.push({ a: L.a,
            h: h.id, i: itemId, v: L.v, q: L.q, unit: L.u, cost: L.b, ref: R.ref, src: R.sources, conf: R.conf,
            disc: +(1 - L.u / R.ref).toFixed(3), profit, belowVendor: sp && L.u < sp ? 1 : 0, t: L.t, spd: spd(h.id, itemId),
          });
        }
      }

      // 3) Bids ending soon that are cheap relative to market.
      for (const L of G.all) {
        if (!L.d || L.t > 1) continue;
        const R = reference(h.id, key, itemId, G, -1);
        if (!R) continue;
        const next = Math.ceil(L.d * 1.05);
        const resale = Math.floor(R.ref * L.q * (1 - cut));
        const profit = resale - next;
        if (next > R.ref * L.q * 0.7 || profit < 100) continue;
        bids.push({ a: L.a, h: h.id, i: itemId, v: L.v, q: L.q, bid: L.d, next, buyout: L.b, ref: R.ref, conf: R.conf, profit, disc: +(1 - next / (R.ref * L.q)).toFixed(3), t: L.t, spd: spd(h.id, itemId) });
      }
    }

    // 5) Market movers vs this house's own 7-day history (item level).
    const ig = itemGroups.get(h.id);
    for (const [itemId, entries] of ig) {
      if (entries.length < 3) continue;
      const hr = histRef(h.id, itemId);
      if (!hr) continue;
      const m = marketOf(entries);
      const change = m / hr - 1;
      if (Math.abs(change) >= 0.25 && Math.abs(m - hr) >= 500) movers.push({ h: h.id, i: itemId, now: m, usual: hr, change: +change.toFixed(3), n: entries.length, spd: spd(h.id, itemId) });
    }
  }

  // 4) Arbitrage inside an area: buy on one house, sell on another (same area).
  const areas = new Map();
  for (const h of houses) { if (!areas.has(h.area)) areas.set(h.area, []); areas.get(h.area).push(h); }
  for (const hs of areas.values()) {
    for (const src of hs) for (const dst of hs) {
      if (src === dst) continue;
      const gs = groups.get(src.id), gd = groups.get(dst.id);
      const cut = CUT[dst.faction] ?? 0.05;
      for (const [key, D] of gd) {
        if (D.entries.length < 5) continue;
        const S = gs.get(key);
        if (!S || !S.entries.length) continue;
        // Sell price: undercut the cheapest listing there, never above its market, and never
        // above the regional market (a thin house can show prices nobody is paying).
        const r = regional(key, dst.id);
        let target = Math.min(D.entries[0].u - 1, D.market);
        if (r) target = Math.min(target, Math.round(r.m * 1.2));
        const net = Math.floor(target * (1 - cut));
        const limit = net * 0.8; // need >= 20% margin after the AH cut
        // Don't assume we can sell more than is already listed there.
        let cap = 0; for (const L of D.entries) cap += L.q;
        let qty = 0, cost = 0;
        for (const L of S.entries) {
          if (L.u > limit || qty + L.q > cap) break;
          qty += L.q; cost += L.b;
        }
        if (!qty) continue;
        const profit = net * qty - cost;
        if (profit < 5000) continue; // 50s minimum
        arb.push({ from: src.id, to: dst.id, i: S.entries[0].i, v: S.entries[0].v, q: qty, cost, sell: target, profit, minUnit: S.entries[0].u, dstN: D.entries.length, dstQ: cap, conf: r ? 2 : 1, spd: spd(dst.id, S.entries[0].i) });
      }
    }
  }

  // ---------- per-item summary for search / watchlist ----------
  // item -> house -> [listings, qty, min unit, market]
  const summary = new Map();
  for (const [hid, ig] of itemGroups) {
    for (const [itemId, entries] of ig) {
      let q = 0; for (const e of entries) q += e.q;
      let s = summary.get(itemId);
      if (!s) summary.set(itemId, s = {});
      s[hid] = [entries.length, q, entries[0].u, marketOf(entries), spd(hid, itemId)];
    }
  }
  // bid-only items still deserve a search entry
  for (const [hid, g] of groups) for (const G of g.values()) {
    const id = G.all[0].i;
    if (!summary.has(id)) summary.set(id, {});
    const s = summary.get(id);
    if (!s[hid]) { let q = 0; for (const L of G.all) q += L.q; s[hid] = [G.all.length, q, 0, 0, spd(hid, id)]; }
  }

  return { vendor, snipe, bids, arb, movers, summary, itemGroups, groups, houseById, histRef, spd };
}

// Append this snapshot to history, keeping hourly points for 48h and one point a day for 30 days.
export function updateHistory(history, itemGroups, now) {
  history.houses ||= {};
  for (const [hid, ig] of itemGroups) {
    const H = (history.houses[hid] ||= {});
    for (const [itemId, entries] of ig) {
      let q = 0; for (const e of entries) q += e.q;
      const pts = (H[itemId] ||= []);
      if (pts.length && pts[pts.length - 1][0] === now) continue;
      pts.push([now, marketOf(entries), entries[0].u, q]);
    }
  }
  const hourlyFrom = now - 48 * 3600, keepFrom = now - 30 * 86400;
  for (const H of Object.values(history.houses)) {
    for (const [itemId, pts] of Object.entries(H)) {
      const seenDay = new Set();
      const kept = [];
      for (const p of pts) {
        if (p[0] < keepFrom) continue;
        if (p[0] >= hourlyFrom) { kept.push(p); continue; }
        const day = Math.floor(p[0] / 86400);
        if (seenDay.has(day)) continue;
        seenDay.add(day); kept.push(p);
      }
      if (kept.length) H[itemId] = kept; else delete H[itemId];
    }
  }
  history.snapshots = [...new Set([...(history.snapshots || []), now])].filter(t => t >= keepFrom).sort();
  return history;
}
