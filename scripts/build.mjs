// Pulls every WoW Forever auction house (all rulesets list the same 15), works out gold-making
// opportunities and writes static JSON for the site into site/data/. Price history lives in store/history.json.
//
//   node scripts/build.mjs            (reads credentials from .env)
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, api, pool, en, DYNAMIC } from './lib/blizzard.mjs';
import { Catalog } from './lib/catalog.mjs';
import { parseHouse, analyze, updateHistory, marketOf, CUT } from './lib/analyze.mjs';
import { loadDrops, loadZones, mobTable, mobValues, itemSources, DROPS_CREDIT } from './lib/drops.mjs';
import { loadRecipes } from './lib/recipes.mjs';
import { loadPrev, savePrev, diffSales, recordSales, recordWeekdayPrices, salesRates } from './lib/sales.mjs';
import { computeCrafts, computeFarm, timingFor } from './lib/craft.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(ROOT, '.env'));

const STORE = path.join(ROOT, process.env.STORE_DIR || 'store');
const OUT = path.join(ROOT, 'site', 'data');
const RULESET_NAME = process.env.RULESET || 'PvP';
const BUCKETS = 64;
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
// Tell a GitHub Actions workflow whether this run produced a new build.
const setOutput = (k, v) => { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };

const writeJson = (file, obj) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj));
};
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };

function factionOf(name) {
  if (/alliance/i.test(name)) return 'alliance';
  if (/horde/i.test(name)) return 'horde';
  return 'blackwater';
}

async function main() {
  // ---- ruleset + auction houses ----
  const { data: rIdx } = await api('/data/wow/ruleset/index', { namespace: DYNAMIC(), locale: 'en_US' });
  const rulesets = await pool(rIdx.rulesets, 4, async r => (await api(`/data/wow/ruleset/${r.id}`, { namespace: DYNAMIC(), locale: 'en_US' })).data);
  const ruleset = rulesets.find(r => en(r.name).toLowerCase() === RULESET_NAME.toLowerCase());
  if (!ruleset) throw new Error(`Ruleset "${RULESET_NAME}" not found. Available: ${rulesets.map(r => en(r.name)).join(', ')}`);
  log(`ruleset ${ruleset.id} (${en(ruleset.name)})`);

  const { data: ahIdx, lastModified } = await api(`/data/wow/ruleset/${ruleset.id}/auctions/`, { namespace: DYNAMIC(), locale: 'en_US' });
  const houses = ahIdx.auctions.map(a => ({ id: a.id, name: en(a.name), faction: factionOf(en(a.name)) }));

  // Houses come as Alliance/Horde/Blackwater triplets: the n-th of each faction share an area.
  const byFaction = { alliance: [], horde: [], blackwater: [] };
  for (const h of [...houses].sort((a, b) => a.id - b.id)) byFaction[h.faction].push(h);
  for (const f of Object.keys(byFaction)) byFaction[f].forEach((h, i) => { h.area = i + 1; });

  const snapshotTime = Math.floor(new Date(lastModified || Date.now()).getTime() / 1000);
  // The last built snapshot lives in the store (persisted between CI runs on the data branch).
  const last = readJson(path.join(STORE, 'last.json'), null) ?? readJson(path.join(OUT, 'meta.json'), null);
  if (last?.snapshot === snapshotTime && !process.env.FORCE) {
    log(`snapshot ${new Date(snapshotTime * 1000).toISOString()} already built; nothing to do (set FORCE=1 to rebuild)`);
    setOutput('built', 'false');
    return;
  }

  // ---- download every house ----
  const listingsByHouse = new Map();
  await pool(houses, 4, async h => {
    const p = `/data/wow/ruleset/${ruleset.id}/auctions/${h.id}`;
    const [a, c] = await Promise.all([
      api(p, { namespace: DYNAMIC() }),
      api(`${p}/commodities`, { namespace: DYNAMIC() }),
    ]);
    listingsByHouse.set(h.id, parseHouse(h, a.data.auctions, c.data.auctions));
    log(`house ${h.id} ${h.name}: ${listingsByHouse.get(h.id).length} listings`);
  });

  // ---- mob drops (Drop Tables, CC BY-SA 4.0); loaded first so every dropped item gets a name and icon ----
  const [drops, zones] = await Promise.all([loadDrops(STORE, log), loadZones(STORE, log)]);
  const mobs = drops ? mobTable(drops, zones) : [];
  log(`mobs: ${mobs.length} with 10+ solo kills recorded`);

  // ---- recipes + item catalog ----
  const recipes = await loadRecipes(STORE, log);
  const catalog = new Catalog(STORE);
  const itemIds = new Set();
  for (const ls of listingsByHouse.values()) for (const L of ls) itemIds.add(L.i);
  for (const r of recipes) { itemIds.add(r.c); for (const [id] of r.r) itemIds.add(id); }
  for (const m of mobs) { for (const [id] of m.items) itemIds.add(id); for (const [id] of m.skins) itemIds.add(id); }
  await catalog.ensure([...itemIds], log);
  log(`catalog has ${Object.keys(catalog.items).length} items`);

  // ---- analyse ----
  const historyFile = path.join(STORE, 'history.json.gz');
  let history = { houses: {} };
  try { history = JSON.parse(zlib.gunzipSync(fs.readFileSync(historyFile)).toString('utf8')); } catch { /* first run */ }

  // ---- sell-through since the last snapshot ----
  const houseMap = new Map(houses.map(h => [h.id, h]));
  const prev = loadPrev(STORE);
  const sold = diffSales(prev, listingsByHouse, snapshotTime);
  if (sold) {
    let n = 0; for (const m of sold.values()) for (const q of m.values()) n += q;
    log(`sell-through: ${n.toLocaleString('en-US')} units sold since ${new Date(prev.t * 1000).toISOString()}`);
  } else log(prev ? `sell-through: previous snapshot ${prev.t === snapshotTime ? 'is this one' : 'too old'}, skipping` : 'sell-through: first snapshot, nothing to compare');
  recordSales(history, { sold, prevT: prev?.t, now: snapshotTime, houses: houseMap });
  const { rates, hours: salesHours } = salesRates(history, snapshotTime);
  log(`sell-through: ${salesHours.toFixed(1)} hours observed in the last 7 days`);

  const res = analyze({ houses, listingsByHouse, catalog, history, now: snapshotTime, rates });
  recordWeekdayPrices(history, { now: snapshotTime, houses: houseMap, itemGroups: res.itemGroups, histRef: res.histRef, marketOf });

  const crafts = computeCrafts({ recipes, houses, itemGroups: res.itemGroups, catalog, spd: res.spd });
  const farm = computeFarm({ houses, itemGroups: res.itemGroups, catalog, spd: res.spd, histRef: res.histRef, recipes });
  log(`crafts ${crafts.length}, farmable ${farm.length}`);
  log(`deals: vendor ${res.vendor.length}, snipe ${res.snipe.length}, bids ${res.bids.length}, arb ${res.arb.length}, movers ${res.movers.length}`);
  updateHistory(history, res.itemGroups, snapshotTime);
  fs.mkdirSync(STORE, { recursive: true });
  fs.writeFileSync(historyFile, zlib.gzipSync(JSON.stringify(history)));
  if (!prev || prev.t < snapshotTime) savePrev(STORE, listingsByHouse, snapshotTime);

  // ---- write site data ----
  fs.rmSync(OUT, { recursive: true, force: true });
  const areaIds = [...new Set(houses.map(h => h.area))].sort((a, b) => a - b);
  const top = (arr, n, by = 'profit') => arr.sort((a, b) => b[by] - a[by]).slice(0, n);
  const usedItems = new Set();
  const areasMeta = [];

  for (const area of areaIds) {
    const hs = houses.filter(h => h.area === area);
    const hids = new Set(hs.map(h => h.id));
    const inArea = d => hids.has(d.h ?? d.from);
    const deals = {
      vendor: top(res.vendor.filter(inArea), 2000),
      snipe: top(res.snipe.filter(inArea), 2500),
      bids: top(res.bids.filter(inArea), 1000),
      arb: top(res.arb.filter(inArea), 1000),
      movers: res.movers.filter(inArea).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 800),
      craft: top(crafts.filter(inArea), 1500),
      farm: farm.filter(inArea),
    };
    for (const list of Object.values(deals)) for (const d of list) usedItems.add(d.i);
    for (const d of deals.craft) for (const [id] of d.mats) usedItems.add(id);

    // Gold per kill on this ruleset. Each drop is worth the better of its vendor price and its lowest
    // going rate on a house here after the cut (3+ listings), so one overpriced house can't inflate it.
    // Grey items count at vendor price only; gear sells slowly, so it counts at 60% of its going rate.
    if (mobs.length) {
      const price = id => {
        const it = catalog.get(id);
        const sp = it?.sp || 0;
        let ah = Infinity;
        for (const h of hs) {
          const r = res.summary.get(id)?.[h.id];
          if (r && r[0] >= 3 && r[3]) ah = Math.min(ah, r[3] * (1 - (CUT[h.faction] ?? 0.05)));
        }
        if (ah === Infinity || (it && it.q === 0)) ah = 0; // grey items only sell to vendors
        if (ah && it && !it.st && it.q >= 2) ah *= 0.6;
        return Math.max(sp, Math.round(ah));
      };
      const rows = mobValues(mobs, price);
      for (const m of rows) { for (const d of m.drops) usedItems.add(d[0]); for (const d of m.sk) usedItems.add(d[0]); }
      writeJson(path.join(OUT, `area-${area}`, 'mobs.json'), { credit: DROPS_CREDIT, mobs: rows });
    }
    writeJson(path.join(OUT, `area-${area}`, 'deals.json'), deals);

    // item summary for this area (search + watchlist)
    const index = {};
    for (const [itemId, s] of res.summary) {
      const row = {};
      for (const hid of hids) if (s[hid]) row[hid] = s[hid];
      if (Object.keys(row).length) { index[itemId] = row; usedItems.add(itemId); }
    }
    writeJson(path.join(OUT, `area-${area}`, 'index.json'), index);

    // listings + history, sharded by item id so the browser only loads what it needs
    const shards = Array.from({ length: BUCKETS }, () => ({}));
    const hshards = Array.from({ length: BUCKETS }, () => ({}));
    for (const h of hs) {
      for (const [key, G] of res.groups.get(h.id)) {
        const itemId = G.all[0].i;
        const rows = (shards[itemId % BUCKETS][itemId] ||= []);
        const sorted = [...G.all].sort((a, b) => (a.u || Infinity) - (b.u || Infinity)).slice(0, 60);
        for (const L of sorted) rows.push([h.id, L.u, L.q, L.b, L.d, L.t, L.v]);
      }
      for (const [itemId, pts] of Object.entries(history.houses[h.id] || {})) {
        ((hshards[itemId % BUCKETS][itemId] ||= {}))[h.id] = pts;
      }
    }
    // when things sell, per item (drawer) and across the area (timing tab)
    const T = history.timing?.[area] || {};
    const obs = history.obs || { hour: Array(24).fill(0), dow: Array(7).fill(0) };
    const areaHours = Array(24).fill(0), areaDays = Array(7).fill(0), priceSum = Array(7).fill(0), priceW = Array(7).fill(0);
    const timingItems = [];
    for (const [itemId, raw] of Object.entries(T)) {
      const t = timingFor(raw, obs);
      if (!t) continue;
      const s = res.summary.get(+itemId);
      const ms = s ? Object.entries(s).filter(([h]) => hids.has(+h)).map(([, r]) => r[3]).filter(Boolean) : [];
      const price = ms.length ? ms.sort((a, b) => a - b)[ms.length >> 1] : 0;
      ((hshards[itemId % BUCKETS][itemId] ||= {})).T = t;
      usedItems.add(+itemId);
      t.h.forEach((q, i) => { areaHours[i] += q * price; });
      t.d.forEach((q, i) => { areaDays[i] += q * price; });
      const perDay = t.d.reduce((a, b) => a + b, 0) / 7;
      t.p.forEach((p, i) => { if (p != null) { const w = Math.max(perDay, 0.1) * price; priceSum[i] += p * w; priceW[i] += w; } });
      // items whose price clearly depends on the weekday (two readings per day at least)
      if (t.pn.every(n => n >= 2) && price) {
        const ps = t.p;
        const best = ps.indexOf(Math.max(...ps)), worst = ps.indexOf(Math.min(...ps));
        const swing = ps[best] / ps[worst] - 1;
        let peak = 0, peakQ = -1;
        for (let i = 0; i < 24; i++) { const q = t.h[i] + t.h[(i + 1) % 24] + t.h[(i + 2) % 24]; if (q > peakQ) { peakQ = q; peak = i; } }
        if (swing >= 0.05) timingItems.push({ i: +itemId, best, worst, swing: +swing.toFixed(3), price, peak: peakQ > 0 ? peak : null, spd: perDay ? +perDay.toFixed(2) : null, profit: Math.round(price * swing) });
      }
    }
    writeJson(path.join(OUT, `area-${area}`, 'timing.json'), {
      hours: areaHours.map(Math.round), days: areaDays.map(Math.round),
      price: priceSum.map((s, i) => priceW[i] ? +(s / priceW[i]).toFixed(4) : null),
      obsHours: obs.hour.map(h => +h.toFixed(1)), obsDays: obs.dow.map(h => +(h / 24).toFixed(2)),
      items: timingItems.sort((a, b) => b.profit - a.profit).slice(0, 600),
    });
    for (const d of timingItems) usedItems.add(d.i);

    shards.forEach((s, i) => writeJson(path.join(OUT, `area-${area}`, 'listings', `${i}.json`), s));
    hshards.forEach((s, i) => writeJson(path.join(OUT, `area-${area}`, 'history', `${i}.json`), s));

    areasMeta.push({
      id: area,
      houses: hs.map(h => {
        const ls = listingsByHouse.get(h.id) || [];
        let value = 0; for (const L of ls) value += L.b;
        return { id: h.id, name: h.name, faction: h.faction, listings: ls.length, items: res.itemGroups.get(h.id).size, value };
      }),
      counts: { ...Object.fromEntries(Object.entries(deals).map(([k, v]) => [k, v.length])), when: timingItems.length },
    });
  }

  // compact catalog: id -> [name, quality, iconFileId, classId, className, subclass, sellPrice, stackable, reqLevel]
  const items = {};
  for (const id of usedItems) {
    const it = catalog.get(id);
    if (it) items[id] = [it.n, it.q, catalog.icon(id), it.c, it.cn, it.sn, it.sp, it.st, it.rl];
  }
  writeJson(path.join(OUT, 'items.json'), items);

  // Which mobs drop each stackable item (materials, cloth, meat...), for "where to farm it".
  if (mobs.length) {
    const sources = itemSources(mobs);
    writeJson(path.join(OUT, 'sources.json'), { credit: DROPS_CREDIT, items: sources });
    log(`sources: drop sources for ${Object.keys(sources).length} items`);
  }

  writeJson(path.join(OUT, 'meta.json'), {
    snapshot: snapshotTime,
    builtAt: Math.floor(Date.now() / 1000),
    region: (process.env.REGION || 'us').toUpperCase(),
    ruleset: { id: ruleset.id, name: en(ruleset.name) },
    historySnapshots: history.snapshots?.length || 0,
    salesHours: +salesHours.toFixed(1),
    timingDays: +((history.obs?.dow || []).reduce((a, b) => a + b, 0) / 24).toFixed(1),
    historyFrom: history.snapshots?.[0] || snapshotTime,
    buckets: BUCKETS,
    drops: mobs.length ? { ...DROPS_CREDIT, built: drops.built, mobs: mobs.length } : null,
    areas: areasMeta,
  });
  writeJson(path.join(STORE, 'last.json'), { snapshot: snapshotTime, builtAt: Math.floor(Date.now() / 1000) });
  setOutput('built', 'true');
  log('done');
}

main().catch(e => { console.error(e); process.exit(1); });
