// Mob drops for WoW Forever, from the Drop Tables addon's shared database: what players actually
// looted, per mob, with levels, zones and where on the map the kills happened.
//
// Data: "Drop Tables contributors, https://github.com/valcheffnet/DropTables", CC BY-SA 4.0.
// Anything built from it (site/data/mobs and sources files) is shared under CC BY-SA 4.0 too.
//
// Zone names come from WoW Forever's own UiMap table, via wago.tools.
import fs from 'node:fs';
import path from 'node:path';

const DROPS_URL = 'https://raw.githubusercontent.com/valcheffnet/DropTables/main/data/shared.json';
const WAGO_BUILDS = 'https://wago.tools/api/builds';
const WAGO_UIMAP = v => `https://wago.tools/db2/UiMap/csv?build=${v}`;
// Instances the Forever map table doesn't list.
const EXTRA_ZONES = { 213: 'Ragefire Chasm', 279: 'Wailing Caverns' };
const CONTINENTS = new Set(['1414', '1415']); // Kalimdor, Eastern Kingdoms: only used when nothing finer is known

export const DROPS_CREDIT = { name: 'Drop Tables contributors', url: 'https://github.com/valcheffnet/DropTables', license: 'CC BY-SA 4.0' };

async function getText(url, ms = 30000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'goldsmith-site-build' } });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return await r.text();
  } finally { clearTimeout(t); }
}

// Fresh copy each run, falling back to the last good one in the store.
export async function loadDrops(storeDir, log = console.log) {
  const file = path.join(storeDir, 'drops.json');
  try {
    const text = await getText(DROPS_URL);
    const data = JSON.parse(text);
    fs.writeFileSync(file, text);
    log(`drops: ${Object.keys(data.mobs || {}).length} mobs from Drop Tables`);
    return data;
  } catch (e) {
    try { const data = JSON.parse(fs.readFileSync(file, 'utf8')); log(`drops: using cached copy (${e.message})`); return data; } catch { log(`drops: unavailable (${e.message})`); return null; }
  }
}

export async function loadZones(storeDir, log = console.log) {
  const file = path.join(storeDir, 'zones.json');
  let cached = null;
  try { cached = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  try {
    const builds = JSON.parse(await getText(WAGO_BUILDS));
    const version = builds.wowf?.[0]?.version;
    if (!version) throw new Error('no WoW Forever build listed');
    if (cached?.version === version) return { ...EXTRA_ZONES, ...cached.names };
    const csv = await getText(WAGO_UIMAP(version));
    const names = {};
    for (const line of csv.split(/\r?\n/).slice(1)) {
      const m = line.match(/^("(?:[^"]|"")*"|[^,]*),(\d+),/);
      if (m) names[m[2]] = m[1].replace(/^"|"$/g, '').replace(/""/g, '"');
    }
    fs.writeFileSync(file, JSON.stringify({ version, names }));
    log(`zones: ${Object.keys(names).length} map names for WoW Forever ${version}`);
    return { ...EXTRA_ZONES, ...names };
  } catch (e) {
    log(`zones: ${cached ? 'using cached names' : 'unavailable'} (${e.message})`);
    return { ...EXTRA_ZONES, ...(cached?.names || {}) };
  }
}

const MIN_KILLS = 10;

// One entry per mob with enough solo kills: money and items per kill, skinning per skinned corpse,
// its main zone and the busiest spot there (percent coordinates, like the in-game map).
export function mobTable(drops, zones) {
  const out = [];
  for (const [npc, m] of Object.entries(drops?.mobs || {})) {
    const b = m.buckets?.['1'];
    if (!m.name || !b || b.kills < MIN_KILLS || !b.opened) continue;
    const lootRate = b.lootable / b.kills;
    const items = Object.entries(b.items || {}).map(([id, it]) => [+id, lootRate * it.qty / b.opened, lootRate * it.drops / b.opened, it.drops]);
    const skins = m.skins?.skinned >= 5 ? Object.entries(m.skins.items || {}).map(([id, it]) => [+id, it.qty / m.skins.skinned]) : [];
    const maps = Object.entries(m.maps || {}).sort((a, b) => b[1] - a[1]);
    const main = (maps.find(([id]) => !CONTINENTS.has(id)) || maps[0])?.[0];
    let x = null, y = null;
    const cells = main && m.spots?.[main];
    if (cells) {
      const [c] = Object.entries(cells).sort((a, b) => b[1] - a[1])[0] || [];
      if (c != null) { x = Math.round((Math.floor(c / 50) + 0.5) * 2); y = Math.round((c % 50 + 0.5) * 2); }
    }
    out.push({
      npc: +npc, name: m.name, lo: m.minLevel ?? null, hi: m.maxLevel ?? null,
      zone: main ? (zones[main] || `Map ${main}`) : '', x, y, kills: b.kills,
      money: (b.money?.copper || 0) / b.kills, items, skins,
    });
  }
  return out;
}

// Gold per kill on one ruleset: money plus each drop at its price there. `price(id)` returns copper.
// A drop seen fewer than 3 times counts at half value, so one lucky drop doesn't crown a mob.
export function mobValues(mobs, price) {
  return mobs.map(m => {
    const drops = m.items.map(([id, per, chance, seen]) => [id, +chance.toFixed(4), Math.round(per * price(id) * (seen >= 3 ? 1 : 0.5)), +per.toFixed(4)]).sort((a, b) => b[2] - a[2] || b[1] - a[1]);
    const skins = m.skins.map(([id, per]) => [id, +per.toFixed(3), Math.round(per * price(id))]).sort((a, b) => b[2] - a[2] || b[1] - a[1]);
    // Steady value counts drops of 1% or more; rarer ones are a jackpot, shown apart and not ranked on.
    const steady = drops.filter(d => d[1] >= 0.01).reduce((a, d) => a + d[2], 0);
    const rare = drops.filter(d => d[1] < 0.01).reduce((a, d) => a + d[2], 0);
    return {
      n: m.npc, name: m.name, lo: m.lo, hi: m.hi, z: m.zone, x: m.x, y: m.y, k: m.kills,
      money: Math.round(m.money), ev: Math.round(m.money + steady), rare, skin: skins.reduce((a, d) => a + d[2], 0),
      drops, sk: skins,
    };
  });
}

// Item -> the mobs most likely to drop it (or give it when skinned), as [npc, chance, units per kill, skinned].
// For skinning, "chance" is units per skinned corpse.
export function itemSources(mobs) {
  const by = new Map();
  const add = (id, row) => { if (!by.has(id)) by.set(id, []); by.get(id).push(row); };
  for (const m of mobs) {
    for (const [id, per, chance] of m.items) add(id, [m.npc, +chance.toFixed(4), +per.toFixed(4), 0]);
    for (const [id, per] of m.skins) add(id, [m.npc, +per.toFixed(3), +per.toFixed(3), 1]);
  }
  const out = {};
  for (const [id, rows] of by) out[id] = rows.sort((a, b) => b[1] - a[1]).slice(0, 12);
  return out;
}
