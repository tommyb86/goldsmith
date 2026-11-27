// Pulls the WoW Forever auction houses for one ruleset (PvP by default), finds bargains and
// writes static JSON for the site into site/data/. Price history lives in store/history.json.
//
//   node scripts/build.mjs            (reads credentials from .env)
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, api, pool, en, DYNAMIC } from './lib/blizzard.mjs';
import { Catalog } from './lib/catalog.mjs';
import { parseHouse, analyze, updateHistory } from './lib/analyze.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(ROOT, '.env'));

const STORE = path.join(ROOT, process.env.STORE_DIR || 'store');
const OUT = path.join(ROOT, 'site', 'data');
const RULESET_NAME = process.env.RULESET || 'PvP';
const BUCKETS = 64;
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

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
  const meta0 = readJson(path.join(OUT, 'meta.json'), null);
  if (meta0?.snapshot === snapshotTime && !process.env.FORCE) {
    log(`snapshot ${new Date(snapshotTime * 1000).toISOString()} already built; nothing to do (set FORCE=1 to rebuild)`);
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

  // ---- item catalog ----
  const catalog = new Catalog(STORE);
  const itemIds = new Set();
  for (const ls of listingsByHouse.values()) for (const L of ls) itemIds.add(L.i);
  await catalog.ensure([...itemIds], log);
  log(`catalog has ${Object.keys(catalog.items).length} items`);

  // ---- analyse ----
  const historyFile = path.join(STORE, 'history.json.gz');
  let history = { houses: {} };
  try { history = JSON.parse(zlib.gunzipSync(fs.readFileSync(historyFile)).toString('utf8')); } catch { /* first run */ }
  const res = analyze({ houses, listingsByHouse, catalog, history, now: snapshotTime });
  log(`deals: vendor ${res.vendor.length}, snipe ${res.snipe.length}, bids ${res.bids.length}, arb ${res.arb.length}, movers ${res.movers.length}`);
  updateHistory(history, res.itemGroups, snapshotTime);
  fs.mkdirSync(STORE, { recursive: true });
  fs.writeFileSync(historyFile, zlib.gzipSync(JSON.stringify(history)));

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
    };
    for (const list of Object.values(deals)) for (const d of list) usedItems.add(d.i);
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
    shards.forEach((s, i) => writeJson(path.join(OUT, `area-${area}`, 'listings', `${i}.json`), s));
    hshards.forEach((s, i) => writeJson(path.join(OUT, `area-${area}`, 'history', `${i}.json`), s));

    areasMeta.push({
      id: area,
      houses: hs.map(h => {
        const ls = listingsByHouse.get(h.id) || [];
        let value = 0; for (const L of ls) value += L.b;
        return { id: h.id, name: h.name, faction: h.faction, listings: ls.length, items: res.itemGroups.get(h.id).size, value };
      }),
      counts: Object.fromEntries(Object.entries(deals).map(([k, v]) => [k, v.length])),
    });
  }

  // compact catalog: id -> [name, quality, iconFileId, classId, className, subclass, sellPrice, stackable, reqLevel]
  const items = {};
  for (const id of usedItems) {
    const it = catalog.get(id);
    if (it) items[id] = [it.n, it.q, catalog.icon(id), it.c, it.cn, it.sn, it.sp, it.st, it.rl];
  }
  writeJson(path.join(OUT, 'items.json'), items);

  writeJson(path.join(OUT, 'meta.json'), {
    snapshot: snapshotTime,
    builtAt: Math.floor(Date.now() / 1000),
    region: (process.env.REGION || 'us').toUpperCase(),
    ruleset: { id: ruleset.id, name: en(ruleset.name) },
    historySnapshots: history.snapshots?.length || 0,
    historyFrom: history.snapshots?.[0] || snapshotTime,
    buckets: BUCKETS,
    areas: areasMeta,
  });
  log('done');
}

main().catch(e => { console.error(e); process.exit(1); });
