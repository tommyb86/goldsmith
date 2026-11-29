// Sell-through: what sold between two hourly snapshots.
//
// An auction that vanishes while it still had 2h or more left didn't expire, so it was bought
// (or, now and then, cancelled by its seller). A stack that shrank was partly bought. Shorter
// auctions that vanish are ignored because they may simply have run out. The counts are
// therefore a floor, and best used to compare items and hours with each other.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const LONG = 2; // time-left code: 2 = 2h to 12h, 3 = over 12h
const MAX_GAP = 3 * 3600; // longer gaps between snapshots can't tell sales from expiry
const KEEP_DAYS = 14;
const DAY = 86400;

// Weekdays follow US Eastern time (UTC-5), close enough to how US players think of a day.
export const weekday = t => new Date((t - 5 * 3600) * 1000).getUTCDay();
const hourOf = t => new Date(t * 1000).getUTCHours();

export function loadPrev(storeDir) {
  try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(storeDir, 'prev.json.gz'))).toString('utf8')); } catch { return null; }
}

// Remember this snapshot's auctions: per house a flat [idDelta, item, qty, timeLeft, ...] array.
export function savePrev(storeDir, listingsByHouse, now) {
  const h = {};
  for (const [hid, ls] of listingsByHouse) {
    const sorted = [...ls].sort((a, b) => a.a - b.a);
    const flat = new Array(sorted.length * 4);
    let last = 0;
    sorted.forEach((L, k) => { flat[k * 4] = L.a - last; last = L.a; flat[k * 4 + 1] = L.i; flat[k * 4 + 2] = L.q; flat[k * 4 + 3] = L.t; });
    h[hid] = flat;
  }
  fs.writeFileSync(path.join(storeDir, 'prev.json.gz'), zlib.gzipSync(JSON.stringify({ t: now, h })));
}

// Returns house -> item -> qty sold since the previous snapshot, or null when it can't be told.
export function diffSales(prev, listingsByHouse, now) {
  if (!prev || prev.t >= now || now - prev.t > MAX_GAP) return null;
  const sold = new Map();
  for (const [hid, ls] of listingsByHouse) {
    const flat = prev.h[hid];
    if (!flat) continue;
    const cur = new Map();
    for (const L of ls) cur.set(L.a, L.q);
    const out = new Map();
    let id = 0;
    for (let k = 0; k < flat.length; k += 4) {
      id += flat[k];
      const item = flat[k + 1], q = flat[k + 2], t = flat[k + 3];
      const left = cur.get(id);
      let n = 0;
      if (left === undefined) { if (t >= LONG) n = q; } else if (left < q) n = q - left;
      if (n) out.set(item, (out.get(item) || 0) + n);
    }
    sold.set(hid, out);
  }
  return sold;
}

// Fold one interval of sales into the history: daily totals per house and item, plus when in
// the day and week each area's items sell and how their price sits against their own week.
const newTiming = () => ({ h: Array(24).fill(0), d: Array(7).fill(0), ps: Array(7).fill(0), pc: Array(7).fill(0) });

export function recordSales(history, { sold, prevT, now, houses }) {
  history.obs ||= { days: {}, hour: Array(24).fill(0), dow: Array(7).fill(0) };
  history.sales ||= {};
  history.timing ||= {};
  const day = Math.floor(now / DAY);

  if (sold) {
    const hours = (now - prevT) / 3600;
    const mid = Math.round((now + prevT) / 2);
    const hr = hourOf(mid), wd = weekday(mid);
    history.obs.days[day] = (history.obs.days[day] || 0) + hours;
    history.obs.hour[hr] += hours;
    history.obs.dow[wd] += hours;
    for (const [hid, items] of sold) {
      const H = (history.sales[hid] ||= {});
      const area = houses.get(+hid)?.area;
      const T = (history.timing[area] ||= {});
      for (const [item, q] of items) {
        const pts = (H[item] ||= []);
        const last = pts[pts.length - 1];
        if (last && last[0] === day) last[1] += q; else pts.push([day, q]);
        const tt = (T[item] ||= newTiming());
        tt.h[hr] += q; tt.d[wd] += q;
      }
    }
  }

  // Trim daily sales to the last two weeks.
  const from = day - KEEP_DAYS;
  for (const H of Object.values(history.sales)) {
    for (const [item, pts] of Object.entries(H)) {
      const kept = pts.filter(p => p[0] > from);
      if (kept.length) H[item] = kept; else delete H[item];
    }
  }
  for (const d of Object.keys(history.obs.days)) if (+d <= from) delete history.obs.days[d];
}

// Price by weekday: this snapshot's market against the house's own 7-day median.
export function recordWeekdayPrices(history, { now, houses, itemGroups, histRef, marketOf }) {
  history.timing ||= {};
  const wdNow = weekday(now);
  for (const [hid, ig] of itemGroups) {
    const area = houses.get(+hid)?.area;
    const T = (history.timing[area] ||= {});
    for (const [item, entries] of ig) {
      if (entries.length < 5) continue;
      const ref = histRef(hid, item);
      if (!ref) continue;
      const r = marketOf(entries) / ref;
      if (!(r > 0.2 && r < 5)) continue;
      const tt = (T[item] ||= newTiming());
      tt.ps[wdNow] = +(tt.ps[wdNow] + r).toFixed(3);
      tt.pc[wdNow] += 1;
    }
  }

}

// Units sold per day for each house and item over the last 7 days, or null with too little data.
export function salesRates(history, now) {
  const day = Math.floor(now / DAY);
  let hours = 0;
  for (const [d, h] of Object.entries(history.obs?.days || {})) if (+d > day - 7) hours += h;
  const rates = new Map();
  if (hours < 6) return { rates, hours };
  for (const [hid, H] of Object.entries(history.sales || {})) {
    const m = new Map();
    for (const [item, pts] of Object.entries(H)) {
      let q = 0; for (const p of pts) if (p[0] > day - 7) q += p[1];
      if (q) m.set(+item, +(q / (hours / 24)).toFixed(2));
    }
    rates.set(+hid, m);
  }
  return { rates, hours };
}
