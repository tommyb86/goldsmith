// Goldsmith: reads the static JSON in ./data and renders the gold-making ledgers.
import { WHERE, wowheadUrl } from './where.js';
const DATA = './data';
const PAGE = 100;
const TIME_LEFT = ['under 30m', '30m to 2h', '2h to 8h', '8h to 24h'];
const FACTION_NAME = { alliance: 'Alliance', horde: 'Horde', blackwater: 'Blackwater' };
const QUALITY_NAME = ['Poor', 'Common', 'Uncommon', 'Rare', 'Epic', 'Legendary'];
const SOURCE_NAME = { own: 'this house', region: 'the other rulesets', hist: 'its 7-day history' };
// The API lists the same 15 houses under every ruleset, as five Alliance/Horde/Blackwater sets. Each
// set is one ruleset's economy (community-mapped, keyed by its Alliance house id; not in the API itself).
const RULESET_OF = { 110: 'PvP', 111: 'Normal', 112: 'Hardcore', 119: 'RP', 123: 'RP-PvP' };
const rulesetName = a => RULESET_OF[Math.min(...a.houses.map(h => h.id))] || `Set ${a.id}`;
const MAT_SOURCE = ['auction house', 'vendor', 'craft it'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const GATHER_NAME = { herb: 'Herbs', mine: 'Ore, stone and bars', skin: 'Leather and hides', cloth: 'Cloth', cook: 'Meat and fish', elem: 'Elemental', ench: 'Enchanting mats' };

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const S = {
  meta: null, items: {}, houses: new Map(),
  area: null, faction: 'all', tab: 'vendor', params: new URLSearchParams(),
  deals: new Map(), index: new Map(), shards: new Map(),
  limit: PAGE, watch: store.get('bh.watch', {}),
  me: store.get('bh.me', null), // your character: { level, cls, p1, s1, p2, s2, cook, aid }
};

// ---------- your character ----------
const PROFESSIONS = ['Alchemy', 'Blacksmithing', 'Enchanting', 'Engineering', 'Herbalism', 'Leatherworking', 'Mining', 'Skinning', 'Tailoring'];
const CLASSES = ['Druid', 'Hunter', 'Mage', 'Paladin', 'Priest', 'Rogue', 'Shaman', 'Warlock', 'Warrior'];
const GATHER_PROF = { Herbalism: 'herb', Mining: 'mine', Skinning: 'skin', Enchanting: 'ench' };
// Profession -> skill. A blank skill is taken as 5 per character level, the usual pace when levelling with it.
function myProfs() {
  const me = S.me; if (!me) return {};
  const guess = Math.min(300, (me.level || 1) * 5);
  const out = {};
  if (me.p1) out[me.p1] = me.s1 || guess;
  if (me.p2) out[me.p2] = me.s2 || guess;
  if (me.cook) out.Cooking = me.cook;
  if (me.aid) out['First Aid'] = me.aid;
  return out;
}
// The recipe API has no skill requirement, so it's estimated from the crafted item's level
// (checked against known tailoring and leatherworking recipes; usually within 15 points).
const craftSkill = l => Math.max(1, (l - 8) * 5);
// Gathering: vanilla's skinning rule, mob level -> skill, with the material's item level as the mob level.
const gatherSkill = l => l <= 20 ? Math.max(1, (l - 10) * 10) : l * 5;
function canCraft(d) { const sk = myProfs()[d.p]; return sk != null && d.lvl > 0 && craftSkill(d.lvl) <= sk + 15; }
function canFarm(d) {
  if (!S.me) return true;
  if (!(d.lvl > 1) || d.lvl > (S.me.level || 60) + LEVEL_SLACK) return false; // level 1 means the API doesn't know
  const prof = Object.keys(GATHER_PROF).find(p => GATHER_PROF[p] === d.g);
  if (!prof) return true; // cloth, meat and elementals drop for anyone
  const sk = myProfs()[prof];
  if (sk == null) return false;
  return d.g === 'ench' || gatherSkill(d.lvl || 0) <= sk + 10;
}
// Farming suggestions go at most this many levels above yours.
const LEVEL_SLACK = 2;
// Gathered by anyone: no herbalism, mining, skinning or enchanting needed (cloth, meat, elementals and other drops).
const noProfNeeded = d => !Object.values(GATHER_PROF).includes(d.g);
// At your level and needing no profession (level 1 means the API doesn't know the item's level).
const atMyLevel = d => !S.me || (d.lvl > 1 && d.lvl <= (S.me.level || 60) + LEVEL_SLACK && noProfNeeded(d));
// The gathering profession a material needs, if you don't have it.
function missingProf(d) {
  const need = Object.keys(GATHER_PROF).find(p => GATHER_PROF[p] === d.g);
  return need && !(need in myProfs()) ? need : '';
}
// Your side: from your character, else the house picked in the top bar.
const myFaction = () => S.me?.faction || (['alliance', 'horde'].includes(S.faction) ? S.faction : '');
// Faction home zones (as in the classic game); everything else counts as contested.
const ZONE_SIDE = {};
for (const z of ['Elwynn Forest', 'Westfall', 'Redridge Mountains', 'Duskwood', 'Dun Morogh', 'Loch Modan', 'Wetlands', 'Teldrassil', 'Darkshore', 'Stormwind City', 'Ironforge', 'Darnassus']) ZONE_SIDE[z] = 'alliance';
for (const z of ['Durotar', 'Mulgore', 'The Barrens', 'Tirisfal Glades', 'Silverpine Forest', 'Orgrimmar', 'Thunder Bluff', 'Undercity']) ZONE_SIDE[z] = 'horde';
const isEnemyZone = z => { const side = ZONE_SIDE[z]; const me = myFaction(); return !!(side && me && side !== me); };
// With a faction set, 'All' in the top bar means the houses you can use.
function updateAllLabel() {
  const b = document.querySelector('#faction [data-f="all"]');
  if (!b) return;
  b.textContent = S.me?.faction ? 'Yours' : 'All';
  b.title = S.me?.faction ? `${FACTION_NAME[S.me.faction]} and Blackwater houses` : 'Every house';
}
function meLabel() {
  const me = S.me; if (!me) return 'Your character';
  return `Level ${me.level}${me.faction ? ' ' + FACTION_NAME[me.faction] : ''}${me.cls ? ' ' + me.cls.toLowerCase() : ''}`;
}

// ---------- formatting ----------
function money(c, extra = '') {
  if (c == null || Number.isNaN(c)) return '<span class="muted">none</span>';
  const neg = c < 0; c = Math.abs(Math.round(c));
  const g = Math.floor(c / 10000), s = Math.floor((c % 10000) / 100), cp = c % 100;
  const parts = [];
  if (g) parts.push(`<span>${g.toLocaleString('en-US')}<i class="coin coin--g" aria-hidden="true"></i></span>`);
  if (s) parts.push(`<span>${s}<i class="coin coin--s" aria-hidden="true"></i></span>`);
  if (!g && (cp || !s)) parts.push(`<span>${cp}<i class="coin coin--c" aria-hidden="true"></i></span>`);
  const label = `${neg ? 'minus ' : ''}${g ? g + ' gold ' : ''}${s ? s + ' silver ' : ''}${!g && cp ? cp + ' copper' : ''}`.trim();
  return `<span class="money ${extra}${neg ? ' money--neg' : ''}" aria-label="${label || '0 copper'}">${neg ? '−' : ''}${parts.join('')}</span>`;
}
function moneyText(c) {
  c = Math.round(c); const g = Math.floor(c / 10000), s = Math.floor((c % 10000) / 100), cp = c % 100;
  return g ? `${g.toLocaleString('en-US')}g ${s}s` : s ? `${s}s ${cp}c` : `${cp}c`;
}
function heat(frac, down = false) {
  const pct = Math.round(frac * 100);
  const on = Math.max(0, Math.min(5, Math.ceil(Math.abs(frac) * 5 - 0.0001)));
  const cells = Array.from({ length: 5 }, (_, i) => `<i class="${i < on ? 'on' + (i + 1) : ''}"></i>`).join('');
  return `<span class="heat${down ? ' heat--down' : ''}"><span class="heat__bar" aria-hidden="true">${cells}</span><span class="heat__pct">${pct}%</span></span>`;
}
function heatBar(frac) {
  const on = Math.max(0, Math.min(5, Math.ceil(frac * 5 - 0.0001)));
  return `<span class="heat__bar" aria-hidden="true">${Array.from({ length: 5 }, (_, i) => `<i class="${i < on ? 'on' + (i + 1) : ''}"></i>`).join('')}</span>`;
}
function ago(sec) {
  const m = Math.round((Date.now() / 1000 - sec) / 60);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.round(h / 24)} days ago`;
}
const item = id => {
  const a = S.items[id];
  return a ? { id, name: a[0], q: a[1], icon: a[2], cls: a[3], className: a[4], sub: a[5], sp: a[6], stack: a[7], rl: a[8] }
    : { id, name: `Item #${id}`, q: 1, icon: 134400, cls: -1, className: '', sub: '', sp: 0, stack: 0, rl: 0 };
};
const iconUrl = fid => `https://render.worldofwarcraft.com/forever-${(S.meta?.region || 'us').toLowerCase()}/icons/56/${fid}.jpg`;
const house = id => S.houses.get(id) || { faction: 'blackwater', name: `House ${id}` };
const houseTag = id => { const h = house(id); return `<span class="house house--${h.faction}">${FACTION_NAME[h.faction]}</span>`; };

function itemCell(id, v) {
  const it = item(id);
  const sub = [it.sub || it.className, v ? 'random-enchant variant' : '', it.rl > 1 ? `level ${it.rl}` : ''].filter(Boolean).join(', ');
  return `<div class="item"><img class="item__icon" src="${iconUrl(it.icon)}" alt="" loading="lazy" width="34" height="34">
    <div class="item__text"><button type="button" class="item__name q${it.q}" data-open="${id}">${esc(it.name)}</button>
    <span class="item__sub">${esc(sub)}</span></div></div>`;
}

const starSvg = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5l2.3 4.8 5.2.7-3.8 3.6.9 5.2L10 14.3l-4.6 2.5.9-5.2L2.5 8l5.2-.7z"/></svg>';
const copySvg = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7"/></svg>';
function rowActions(id) {
  const on = id in S.watch;
  return `<span class="row-actions">
    <button type="button" class="icon-btn" data-watch="${id}" aria-pressed="${on}" aria-label="${on ? 'Remove from' : 'Add to'} watchlist">${starSvg}</button>
    <button type="button" class="icon-btn" data-copy="${id}" aria-label="Copy item name for the auction house search">${copySvg}</button></span>`;
}
const NOT_YET = '<span class="muted" title="Sell-through is measured between hourly snapshots and shows once the site has a few hours of it">soon</span>';
function spdCell(v) {
  if (v == null) return NOT_YET;
  if (v === 0) return '<span class="muted">none seen</span>';
  return v < 0.1 ? '<span class="muted">under 0.1</span>' : v >= 10 ? Math.round(v).toLocaleString('en-US') : v.toFixed(1);
}
const spdCol = (cls = 'hide-md') => ({ key: 'spd', label: 'Sold a day', r: 1, render: d => spdCell(d.spd), sortVal: d => d.spd ?? -1, cls });
// UTC hour from the data -> this browser's local hour
const localHour = h => ((Math.round(h - new Date().getTimezoneOffset() / 60) % 24) + 24) % 24;
const fmtHour = h => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
const whereOf = id => WHERE[item(id).name.toLowerCase()] || '';
// Best recorded source near your level, else the hand-kept classic zones, else Wowhead.
function farmWhere(id) {
  const all = S.sourcesNow;
  const top = all ? sourcesFor(all, id)[0] : null;
  if (top) { const t = `${sourceText(top)}: ${chanceText(top)}`; return `<span class="where-cell" title="${t}">${t}</span>`; }
  const w = whereOf(id);
  return w ? `<span class="where-cell" title="${esc(w)}">${esc(w)}</span>` : wowheadLink(id);
}
const wowheadLink = (id, text = 'View on Wowhead') => `<a class="ext-link" href="${wowheadUrl(id)}" target="_blank" rel="noopener">${text}</a>`;
function pctText(f) { const p = Math.round(f * 100); return `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p)}%`; }
function matsCell(d) {
  return `<details class="mats"><summary>${d.mats.length} material${d.mats.length === 1 ? '' : 's'}</summary><ul>${d.mats.map(([id, q, u, src]) =>
    `<li><span>${q} × <button type="button" class="item__name q${item(id).q}" data-open="${id}">${esc(item(id).name)}</button></span>${money(u)}<span class="muted">${MAT_SOURCE[src]}</span></li>`).join('')}</ul></details>`;
}
// Small bar chart (HTML, so its labels stay readable at any width); the top bars are highlighted.
function bars(values, labels, { title, fmt = v => v, top = 3 } = {}) {
  const max = Math.max(...values, 0);
  if (!max) return '';
  const cut = [...values].sort((a, b) => b - a)[Math.min(top, values.length) - 1];
  const every = values.length > 12 ? 3 : 1;
  const cols = values.map((v, i) => `<span class="bar${v >= cut && v > 0 ? ' bar--hot' : ''}" style="--h: ${Math.max(1, Math.round((v / max) * 100))}%" title="${esc(labels[i])}: ${esc(fmt(v))}"></span>`).join('');
  const axis = labels.map((l, i) => `<span>${i % every ? '' : esc(l)}</span>`).join('');
  return `<div class="bars" role="img" aria-label="${esc(title)}"><div class="bars__plot">${cols}</div><div class="bars__axis" aria-hidden="true">${axis}</div></div>`;
}

// How likely a resale actually happens, from units sold a day (unknown counts as fairly likely).
const liq = spd => spd == null ? 0.7 : spd >= 2 ? 1 : spd >= 0.5 ? 0.85 : spd > 0 ? 0.6 : 0.3;
const qtyName = d => `${d.q > 1 ? d.q.toLocaleString('en-US') + ' × ' : ''}${esc(item(d.i).name)}`;
const where = id => `on ${FACTION_NAME[house(id).faction]}`;

// ---------- mobs (drop data: Drop Tables contributors, CC BY-SA 4.0) ----------
const hasSkinning = () => 'Skinning' in myProfs();
const mobValue = d => d.ev + (hasSkinning() ? d.skin : 0);
const mobLevel = d => d.lo == null ? 'level unknown' : d.lo === d.hi ? `level ${d.lo}` : `level ${d.lo} to ${d.hi}`;
const mobWhere = d => d.z ? `${esc(d.z)}${d.x != null ? ` around ${d.x}, ${d.y}` : ''}${isEnemyZone(d.z) ? ` <span class="tag tag--warn">${FACTION_NAME[ZONE_SIDE[d.z]]} zone</span>` : ''}` : '<span class="muted">unknown</span>';
// Fewer recorded kills, less trust: full weight from 50 kills.
const mobTrust = d => Math.sqrt(Math.min(1, d.k / 50));
// Mobs from 5 levels under to 2 over the level you set.
const nearLevel = (d, L) => !L || (d.lo != null && d.lo <= L + LEVEL_SLACK && d.hi >= L - 5);
const pct = f => f >= 0.995 ? '100%' : f >= 0.1 ? `${Math.round(f * 100)}%` : f >= 0.01 ? `${(f * 100).toFixed(1)}%` : 'under 1%';
const dropList = (list, n = 2) => list.slice(0, n).map(([id, chance]) => `<button type="button" class="item__name q${item(id).q}" data-open="${id}">${esc(item(id).name)}</button> <span class="muted">${pct(chance)}</span>`).join(', ');

// Kills an hour, for gold an hour (your setting, remembered in this browser).
const kph = () => +S.params.get('kph') || +store.get('bh.kph', 60) || 60;
// This ruleset's mobs by npc id (from its mobs.json), for sources and the mob panel.
async function mobMap() {
  const data = await areaFile('mobs');
  if (S.mobMapArea !== S.area) { S.mobMapNow = new Map(data.mobs.map(m => [m.n, m])); S.mobMapArea = S.area; }
  return S.mobMapNow;
}
// Which mobs drop an item: rows [npc, chance (units per skin when skinned), units per kill, skinned].
function loadSources() {
  if (!S.sources) S.sources = Promise.all([getJson('sources.json'), mobMap()]).then(([j]) => (S.sourcesNow = j.items || {})).catch(() => { S.sources = null; return {}; });
  return S.sources.then(x => mobMap().then(() => x).catch(() => x));
}
// Resolved sources, nearest your level first, then by chance: [{ m (mob), chance, per, skin }].
function sourcesFor(all, id) {
  const map = S.mobMapNow;
  if (!map) return [];
  const L = S.me?.level;
  const rows = (all?.[id] || []).map(([npc, chance, per, skin]) => ({ m: map.get(npc), chance, per, skin })).filter(r => r.m);
  const fit = r => r.m.lo != null && (!L || nearLevel(r.m, L)) && !isEnemyZone(r.m.z);
  return rows.sort((a, b) => (fit(b) - fit(a)) || (isEnemyZone(a.m.z) - isEnemyZone(b.m.z)) || (b.chance - a.chance));
}
const mobLink = m => `<button type="button" class="mob-link" data-mob="${m.n}">${esc(m.name)}</button>`;
const sourceText = r => `${esc(r.m.name)}${r.m.lo != null ? ` (${r.m.lo === r.m.hi ? r.m.lo : `${r.m.lo} to ${r.m.hi}`})` : ''}${r.m.z ? `, ${esc(r.m.z)}` : ''}`;
const chanceText = r => r.skin ? `${r.chance.toFixed(1)} per skin` : pct(r.chance);
// Skinning skill a mob needs (vanilla rule).
const skinSkill = L => L <= 10 ? 1 : L <= 20 ? (L - 10) * 10 : L * 5;

function bestOf(tab, rows) {
  if (!tab.pick || !rows.length) return null;
  let best = null, top = -Infinity;
  for (const d of rows) { const v = tab.pick.score(d); if (v > top) { top = v; best = d; } }
  return top > 0 ? best : null;
}

function confCell(d) {
  const src = d.src ? Object.keys(d.src).map(k => SOURCE_NAME[k]).join(', ') : '';
  const n = d.conf || 1;
  return `<span class="conf" title="Reference price agreed by: ${esc(src || 'this house')}">${n} source${n > 1 ? 's' : ''}</span>`;
}

// ---------- data loading ----------
async function getJson(path) {
  const r = await fetch(`${DATA}/${path}`, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}
async function areaFile(kind) {
  const key = `${S.area}/${kind}`;
  const cache = kind === 'deals' ? S.deals : S.index; // index.json and timing.json
  if (!cache.has(key)) cache.set(key, getJson(`area-${S.area}/${kind}.json`));
  return cache.get(key);
}
// Listings and history are split into files by item id. A failed load is retried once and never
// cached, so a blip (say, mid-deploy) doesn't leave an item looking empty for the whole visit.
async function shard(kind, id) {
  const key = `${S.area}/${kind}/${id % S.meta.buckets}`;
  const path = `area-${S.area}/${kind}/${id % S.meta.buckets}.json`;
  if (!S.shards.has(key)) {
    const p = getJson(path).catch(() => new Promise(r => setTimeout(r, 800)).then(() => getJson(path)));
    S.shards.set(key, p);
    p.catch(() => S.shards.delete(key));
  }
  return (await S.shards.get(key))[id];
}

// ---------- tabs ----------
const TABS = {
  vendor: {
    title: 'Vendor flips',
    pick: {
      title: 'Easiest money right now',
      score: d => d.profit,
      say: d => `Buy ${qtyName(d)} ${where(d.h)} for ${money(d.cost)}${d.kind === 'bid' ? ' (a bid, so you could be outbid)' : ''} and sell to any vendor for ${money(d.value)}. No risk.`,
      num: d => ['Profit', money(d.profit, 'money--big')],
    },
    lead: 'Buy these, sell them to any vendor, keep the difference. No risk and no waiting, but the margins are small.',
    filters: ['q', 'minProfit', 'quality', 'cls', 'kind', 'group'],
    defaults: { minProfit: 0, kind: 'all', group: '1' },
    sort: { key: 'profit', dir: -1 },
    filter: (d, p) => p.get('kind') === 'buyout' ? d.kind === 'buyout' : p.get('kind') === 'bid' ? d.kind === 'bid' : true,
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i, d.v), sortVal: d => item(d.i).name },
      { key: 'h', label: 'House', render: d => houseTag(d.h), cls: 'hide-sm' },
      { key: 'q', label: 'Qty', r: 1, render: d => d.q.toLocaleString('en-US') + (d.n > 1 ? ` <span class="muted">in ${d.n}</span>` : '') },
      { key: 'cost', label: 'Pay', r: 1, render: d => money(d.cost) + (d.kind === 'bid' ? ' <span class="tag">bid</span>' : '') },
      { key: 'value', label: 'Vendor pays', r: 1, render: d => money(d.value), cls: 'hide-sm' },
      { key: 'disc', label: 'Under vendor', render: d => heat(d.disc) },
      { key: 'profit', label: 'Profit', r: 1, render: d => money(d.profit, 'money--profit') },
      { key: 't', label: 'Time left', render: d => TIME_LEFT[d.t] || '', cls: 'hide-md' },
    ],
    prep: d => ({ ...d, disc: 1 - d.cost / d.value }),
  },
  snipe: {
    title: 'Snipes: listings far below market',
    pick: {
      title: 'Best snipe',
      score: d => d.profit * liq(d.spd) * ((d.conf || 1) >= 2 ? 1 : 0.6),
      say: d => `Buy ${qtyName(d)} ${where(d.h)} at ${money(d.unit)} each, ${Math.round(d.disc * 100)}% under the going rate of ${money(d.ref)}. Relist just under the going rate.${d.spd ? ` About ${spdCell(d.spd)} sell a day there.` : ''}`,
      num: d => ['Profit after cut', money(d.profit, 'money--big')],
    },
    lead: 'Each listing is compared with the going rate on its own house, in the other rulesets and, once the site has a week of history, its own past. The lowest of those is the reference, so profit is on the cautious side.',
    filters: ['q', 'minProfit', 'minDisc', 'conf', 'minSpd', 'quality', 'cls', 'group'],
    defaults: { minProfit: 1, minDisc: 30, conf: '2', group: '1' },
    sort: { key: 'profit', dir: -1 },
    filter: (d, p) => d.disc * 100 >= +(p.get('minDisc') || 0) && (d.conf || 1) >= +(p.get('conf') || 1),
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i, d.v), sortVal: d => item(d.i).name },
      { key: 'h', label: 'House', render: d => houseTag(d.h), cls: 'hide-sm' },
      { key: 'q', label: 'Qty', r: 1, render: d => d.q.toLocaleString('en-US') + (d.n > 1 ? ` <span class="muted">in ${d.n}</span>` : '') },
      { key: 'unit', label: 'Each', r: 1, render: d => money(d.unit) + (d.belowVendor ? ' <span class="tag tag--strong">under vendor</span>' : '') },
      { key: 'ref', label: 'Market', r: 1, render: d => money(d.ref), cls: 'hide-sm' },
      { key: 'disc', label: 'Below market', render: d => heat(d.disc) },
      { key: 'profit', label: 'Profit after cut', r: 1, render: d => money(d.profit, 'money--profit') },
      { key: 'conf', label: 'Backed by', render: confCell, cls: 'hide-md' },
      spdCol(),
      { key: 't', label: 'Time left', render: d => TIME_LEFT[d.t] || '', cls: 'hide-md' },
    ],
  },
  bids: {
    title: 'Cheap bids ending soon',
    pick: {
      title: 'Best bid',
      score: d => d.profit,
      say: d => `Bid ${money(d.next)} on ${qtyName(d)} ${where(d.h)} before it ends (${TIME_LEFT[d.t] || 'soon'} left). Its going rate is ${money(d.ref * d.q)}.`,
      num: d => ['Profit after cut', money(d.profit, 'money--big')],
    },
    lead: 'Auctions with under two hours left where the next bid is well under market. Bids can be beaten, so treat these as chances, not sure things.',
    filters: ['q', 'minProfit', 'quality', 'cls'],
    defaults: { minProfit: 0 },
    sort: { key: 'profit', dir: -1 },
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i, d.v), sortVal: d => item(d.i).name },
      { key: 'h', label: 'House', render: d => houseTag(d.h), cls: 'hide-sm' },
      { key: 'q', label: 'Qty', r: 1, render: d => d.q.toLocaleString('en-US') },
      { key: 'next', label: 'Bid at least', r: 1, render: d => money(d.next) },
      { key: 'buyout', label: 'Buyout', r: 1, render: d => d.buyout ? money(d.buyout) : '<span class="muted">bid only</span>', cls: 'hide-sm' },
      { key: 'ref', label: 'Market each', r: 1, render: d => money(d.ref), cls: 'hide-md' },
      { key: 'disc', label: 'Below market', render: d => heat(d.disc) },
      { key: 'profit', label: 'Profit after cut', r: 1, render: d => money(d.profit, 'money--profit') },
      { key: 't', label: 'Time left', render: d => TIME_LEFT[d.t] || '' },
    ],
  },
  arb: {
    title: 'Faction flips',
    pick: {
      title: 'Best flip between houses',
      score: d => d.profit * liq(d.spd),
      say: d => `Buy ${qtyName(d)} ${where(d.from)} (about ${money(d.avg)} each) and list them ${where(d.to)} at ${money(d.sell)} each.`,
      num: d => ['Profit after cut', money(d.profit, 'money--big')],
    },
    lead: 'The same item is cheaper on one house in your ruleset than another. Buy the cheap stock and relist where it sells for more, priced just under the cheapest listing there and after that house\'s cut. Moving goods between Alliance and Horde needs a friend or an alt on the other side, or a trip through Blackwater.',
    filters: ['q', 'minProfit', 'route', 'minSpd', 'quality', 'cls'],
    defaults: { minProfit: 5, route: 'all' },
    sort: { key: 'profit', dir: -1 },
    filter: (d, p) => {
      const r = p.get('route'); const f = house(d.from).faction, t = house(d.to).faction;
      if (r === 'neutral') return f === 'blackwater' || t === 'blackwater';
      if (r === 'cross') return f !== 'blackwater' && t !== 'blackwater';
      return true;
    },
    houseOf: d => [d.from, d.to],
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i, d.v), sortVal: d => item(d.i).name },
      { key: 'from', label: 'Buy on, sell on', render: d => `<span class="route">${houseTag(d.from)}<svg viewBox="0 0 16 16" aria-label="then"><path d="M3 8h10M9 4l4 4-4 4"/></svg>${houseTag(d.to)}</span>` },
      { key: 'q', label: 'Qty', r: 1, render: d => d.q.toLocaleString('en-US') },
      { key: 'avg', label: 'Avg cost', r: 1, render: d => money(d.avg) },
      { key: 'sell', label: 'List at', r: 1, render: d => money(d.sell) },
      { key: 'disc', label: 'Margin', render: d => heat(d.disc) },
      { key: 'cost', label: 'Outlay', r: 1, render: d => money(d.cost), cls: 'hide-md' },
      { key: 'profit', label: 'Profit after cut', r: 1, render: d => money(d.profit, 'money--profit') },
      { ...spdCol(), label: 'Sold a day there' },
    ],
    prep: d => ({ ...d, avg: d.cost / d.q, disc: 1 - d.cost / d.q / d.sell }),
  },
  movers: {
    title: 'Price moves',
    pick: {
      title: 'Biggest price move',
      score: d => Math.abs(d.usual - d.now) * liq(d.spd),
      say: d => d.change < 0
        ? `Now ${money(d.now)} ${where(d.h)}, usually ${money(d.usual)}. Stock up if you use it, or buy to resell once it recovers.`
        : `Now ${money(d.now)} ${where(d.h)}, usually ${money(d.usual)}. If you hold any, this is the time to sell.`,
      num: d => ['Change', pctText(d.change)],
    },
    lead: 'Items now priced well off their own 7-day typical price on the same house. A crash can be a buying window; a spike can be a time to sell what you hold.',
    filters: ['q', 'dir', 'quality', 'cls'],
    defaults: { dir: 'down' },
    sort: { key: 'mag', dir: -1 },
    filter: (d, p) => p.get('dir') === 'up' ? d.change > 0 : p.get('dir') === 'down' ? d.change < 0 : true,
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i), sortVal: d => item(d.i).name },
      { key: 'h', label: 'House', render: d => houseTag(d.h), cls: 'hide-sm' },
      { key: 'usual', label: 'Usually', r: 1, render: d => money(d.usual) },
      { key: 'now', label: 'Now', r: 1, render: d => money(d.now) },
      { key: 'mag', label: 'Change', render: d => heat(Math.min(1, Math.abs(d.change)), d.change > 0).replace(/>\d+%</, `>${d.change > 0 ? '+' : '−'}${Math.round(Math.abs(d.change) * 100)}%<`) },
      { key: 'n', label: 'Listings', r: 1, render: d => d.n, cls: 'hide-sm' },
      spdCol(),
    ],
    prep: d => ({ ...d, mag: Math.abs(d.change) }),
  },
  craft: {
    title: "Crafts in profit",
    pick: {
      title: () => S.me ? 'Best thing for you to craft' : 'Best thing to craft',
      score: d => d.profit * liq(d.spd) * (d.cd ? 0.7 : 1),
      say: d => `${esc(d.p)}${d.cd ? ' (daily cooldown)' : ''}. Materials cost ${money(d.cost)} ${where(d.h)}; it sells for ${money(d.each)}${d.via === 'vendor' ? ' to a vendor' : ''}. You'll need ${d.mats.map(m => `${m[1]} × ${esc(item(m[0]).name)}`).join(', ')}.`,
      num: d => ['Profit each craft', money(d.profit, 'money--big')],
    },
    lead: "Every recipe priced on your houses: materials at the cheapest of auction house, vendor or crafting them, against what the result sells for after the cut.",
    headline: rows => `${rows.length.toLocaleString('en-US')} crafts in profit`,
    bestNote: "Best first: profit, weighed by how often the result sells.",
    filters: ['mine', 'prof', 'minProfit'],
    more: ['q', 'minSpd', 'cd', 'quality'],
    exportable: true,
    get defaults() { return { minProfit: 1, prof: '', cd: '1', mine: S.me ? '1' : '0' }; },
    mineLabel: 'Only what I can make',
    sort: { key: 'profit', dir: -1 },
    filter: (d, p) => (!p.get('prof') || d.p === p.get('prof')) && (p.get('cd') === '1' || !d.cd) && (p.get('mine') !== '1' || canCraft(d)),
    columns: [
      { key: 'name', label: 'Makes', render: d => itemCell(d.i).replace(/<span class="item__sub">[^<]*/, `<span class="item__sub">${esc(d.p)}${d.cq !== 1 ? `, makes ${d.cq}` : ''}${d.cd ? ', daily cooldown' : ''}`), sortVal: d => item(d.i).name },
      { key: 'h', label: 'House', render: d => houseTag(d.h), cls: 'hide-sm' },
      { key: 'mats', label: 'Materials', render: matsCell, sortVal: d => d.mats.length, cls: 'hide-sm' },
      { key: 'cost', label: 'Materials cost', r: 1, render: d => money(d.cost) },
      { key: 'each', label: 'Sells for', r: 1, render: d => money(d.each) + (d.via === 'vendor' ? ' <span class="tag">to a vendor</span>' : '') },
      { key: 'margin', label: 'Margin', render: d => heat(Math.min(1, d.margin)).replace(/>\d+%</, `>${Math.round(d.margin * 100).toLocaleString('en-US')}%<`) },
      { key: 'profit', label: 'Profit', r: 1, render: d => money(d.profit, 'money--profit') },
      spdCol(''),
      { key: 'n', label: 'Listed', r: 1, render: d => d.n || '<span class="muted">none</span>', cls: 'hide-md' },
      { key: 'lvl', label: 'Skill, roughly', r: 1, render: d => d.lvl ? `${craftSkill(d.lvl)}` : '<span class="muted">unknown</span>', sortVal: d => d.lvl || 0, cls: 'hide-md' },
    ],
    tally: () => [],
    exportNames: rows => rows.slice(0, 40).flatMap(d => d.mats.filter(m => m[3] === 0).map(m => item(m[0]).name)),
  },
  farm: {
    title: "Gathering",
    pick: {
      title: () => S.me ? 'Best thing for you to farm' : 'Best thing to farm',
      score: d => d.gpd ?? d.m * Math.min(d.n, 20) * 0.05,
      say: d => (d.gpd != null
        ? `${esc(GATHER_NAME[d.g])}. About ${money(d.gpd)} of it changes hands a day ${where(d.h)}, at ${money(d.m)} each.${d.trend != null ? ` Price is ${pctText(d.trend)} on its week.` : ''}`
        : `${esc(GATHER_NAME[d.g])}. Sells for ${money(d.m)} each ${where(d.h)}, with ${d.qty.toLocaleString('en-US')} listed.`) + (S.me && missingProf(d) ? ` <strong>Needs ${missingProf(d)}.</strong>` : '') + (() => { const top = S.sourcesNow ? sourcesFor(S.sourcesNow, d.i)[0] : null; return top ? ` <span class="pick__where">Best source: ${sourceText(top)}${top.m.x != null ? ` around ${top.m.x}, ${top.m.y}` : ''} (${top.skin ? chanceText(top) : `${pct(top.chance)} of kills`}).</span>` : whereOf(d.i) ? ` <span class="pick__where">Where: ${esc(whereOf(d.i))}.</span>` : ` ${wowheadLink(d.i)}.`; })(),
      num: d => d.gpd != null ? ['Traded a day', money(d.gpd, 'money--big')] : ['Each', money(d.m, 'money--big')],
    },
    lead: "Gathered materials ranked by the gold that changes hands for them each day.",
    headline: rows => `${rows.length.toLocaleString('en-US')} materials to gather`,
    bestNote: "Best first: gold traded a day, or price and stock until sales are measured.",
    needs: loadSources,
    filters: ['mine', 'gather'],
    more: ['q', 'lvl', 'raw', 'minSpd'],
    get defaults() { return { gather: '', raw: '1', mine: S.me ? '1' : '0', lvl: '0' }; },
    mineLabel: 'Only what I can gather',
    get sort() { return { key: (S.meta?.salesHours || 0) >= 6 ? 'gpd' : 'value', dir: -1 }; },
    filter: (d, p) => (!p.get('gather') || d.g === p.get('gather')) && (p.get('raw') !== '1' || !d.crafted) && (p.get('mine') !== '1' || canFarm(d)) && (p.get('lvl') !== '1' || atMyLevel(d)),
    prep: d => ({ ...d, value: d.m * d.qty }),
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i).replace(/<span class="item__sub">[^<]*/, `<span class="item__sub">${esc(GATHER_NAME[d.g])}${d.lvl ? `, item level ${d.lvl}` : ''}`), sortVal: d => item(d.i).name },
      { key: 'h', label: 'House', render: d => houseTag(d.h), cls: 'hide-sm' },
      { key: 'm', label: 'Market each', r: 1, render: d => money(d.m) },
      { key: 'low', label: 'Lowest', r: 1, render: d => money(d.low), cls: 'hide-md' },
      { key: 'qty', label: 'Listed', r: 1, render: d => d.qty.toLocaleString('en-US'), cls: 'hide-sm' },
      spdCol(''),
      { key: 'gpd', label: 'Gold traded a day', r: 1, render: d => d.gpd == null ? NOT_YET : money(d.gpd, 'money--profit'), sortVal: d => d.gpd ?? -1 },
      { key: 'value', label: 'Listed value', r: 1, render: d => money(d.value), cls: 'hide-md' },
      { key: 'trend', label: 'Week trend', r: 1, render: d => d.trend == null ? '<span class="muted">needs history</span>' : pctText(d.trend), sortVal: d => d.trend ?? -9, cls: 'hide-sm' },
      { key: 'where', label: 'Where to farm', render: d => farmWhere(d.i), sortVal: d => whereOf(d.i), cls: 'hide-md' },
    ],
    tally: rows => {
      const gpd = rows.reduce((a, d) => a + (d.gpd || 0), 0);
      return gpd ? [['Gold traded a day', money(gpd, 'money--big')]] : [];
    },
  },
  mobs: {
    title: "Mobs worth farming",
    lead: "Steady gold per kill from real WoW Forever loot: coins plus drops of 1% or more at your ruleset's prices, skinning included if you have it.",
    headline: rows => `${rows.length.toLocaleString('en-US')} mobs${S.me ? ` near level ${S.me.level}` : ''}`,
    bestNote: "Best first: gold a kill, trusting mobs with more recorded kills.",
    source: 'mobs',
    rowsOf: data => data.mobs,
    noActions: true,
    filters: ['mlvl', 'zone'],
    more: ['q', 'minKills', 'kph', 'enemy'],
    get defaults() { return { mlvl: S.me?.level ? String(S.me.level) : '', zone: '', minKills: '15', kph: String(kph()), enemy: '0' }; },
    sort: { key: 'value', dir: -1 },
    houseOf: () => [],
    textOf: d => `${d.name} ${d.z}`,
    prep: d => ({ ...d, value: mobValue(d) }),
    filter: (d, p) => nearLevel(d, +p.get('mlvl') || 0) && (!p.get('zone') || d.z === p.get('zone')) && d.k >= (+p.get('minKills') || 0) && (p.get('enemy') === '1' || !isEnemyZone(d.z)),
    pick: {
      title: () => S.me ? `Best mob to kill at level ${S.me.level}` : 'Best mob to kill',
      head: d => ({ name: d.name, icon: item(d.drops[0]?.[0]).icon, mob: d.n }),
      score: d => d.value * mobTrust(d),
      say: d => `${mobLevel(d)[0].toUpperCase() + mobLevel(d).slice(1)}, in ${mobWhere(d)}. About ${money(d.value)} a kill, ${d.money ? `${money(d.money)} of it coins` : 'no coins'}${d.drops.length ? `. Best drops: ${dropList(d.drops, 3)}` : ''}${hasSkinning() && d.skin ? `, plus ${money(d.skin)} from skinning` : ''}.${d.rare ? ` Rare drops add about ${money(d.rare)} a kill on average.` : ''} At ${kph()} kills an hour that's about ${money(d.value * kph())} an hour. From ${d.k} recorded kills.`,
      num: d => ['Per kill', money(d.value, 'money--big')],
    },
    columns: [
      { key: 'name', label: 'Mob', render: d => `<div class="item__text">${mobLink(d)}<span class="item__sub">${mobLevel(d)}</span></div>`, sortVal: d => d.name },
      { key: 'z', label: 'Where', render: mobWhere, sortVal: d => d.z },
      { key: 'value', label: 'Gold a kill', r: 1, render: d => `<span class="heat">${heatBar(d.value / S.viewMax)}${money(d.value, 'money--profit')}</span>` },
      { key: 'gph', label: 'Gold an hour', r: 1, render: d => money(d.value * kph()), sortVal: d => d.value, cls: 'hide-sm' },
      { key: 'money', label: 'Coins', r: 1, render: d => money(d.money), cls: 'hide-sm' },
      { key: 'drops', label: 'Best drops', render: d => d.drops[0]?.[2] > 0 ? dropList(d.drops) : '<span class="muted">coins only</span>', sortVal: d => d.drops[0]?.[2] || 0, cls: 'hide-sm' },
      { key: 'rare', label: 'Rare drops add', r: 1, render: d => d.rare ? money(d.rare) : '<span class="muted">none</span>', cls: 'hide-md' },
      { key: 'skin', label: 'Skinning', r: 1, render: d => d.skin ? money(d.skin) : '<span class="muted">none</span>', cls: 'hide-md' },
      { key: 'k', label: 'Kills recorded', r: 1, render: d => d.k.toLocaleString('en-US'), cls: 'hide-md' },
    ],
    exportNames: rows => rows.slice(0, 40).flatMap(d => d.drops.slice(0, 2).map(x => item(x[0]).name)),
    tally: () => [],
    empty: () => ['No mobs match', 'Widen the level, pick any zone, or lower the minimum recorded kills.'],
  },
  flip: {
    title: "Flips",
    lead: "Buy on the auction house, sell for more: under the going rate, under vendor price, ending bids and gaps between houses. Profit is after the cut.",
    headline: rows => `${rows.length.toLocaleString('en-US')} flips on your houses`,
    bestNote: "Best first: profit, weighed by how often it sells and how sure the price is.",
    rowsOf: data => flipRows(data),
    filters: ['type', 'minProfit'],
    more: ['q', 'minSpd', 'conf', 'quality', 'cls'],
    defaults: { type: 'all', minProfit: '', conf: '2' },
    exportable: true,
    sort: { key: 'profit', dir: -1 },
    houseOf: d => d.type === 'arb' ? [d.h, d.to] : [d.h],
    filter: (d, p) => (p.get('type') === 'all' || d.type === p.get('type')) && (d.conf || 2) >= +(p.get('conf') || 1),
    pick: {
      title: 'Best flip right now',
      score: d => d.type === 'vendor' ? d.profit : d.profit * liq(d.spd) * ((d.conf || 2) >= 2 ? 1 : 0.6),
      say: d => `${FLIP_NAME[d.type]}. ${TABS[FLIP_SRC[d.type]].pick.say(d.src)}`,
      num: d => ['Profit', money(d.profit, 'money--big')],
    },
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i, d.v), sortVal: d => item(d.i).name },
      { key: 'type', label: 'Type', render: d => `<span class="tag">${FLIP_NAME[d.type]}</span>`, cls: 'hide-sm' },
      { key: 'unit', label: 'Buy', r: 1, render: d => `${money(d.unit)} <span class="muted">${FACTION_NAME[house(d.h).faction]}</span>${d.type === 'bid' ? ' <span class="tag">bid</span>' : ''}` },
      { key: 'sellEach', label: 'Sell', r: 1, render: d => `${money(d.sellEach)} <span class="muted">${d.type === 'vendor' ? 'vendor' : d.type === 'arb' ? FACTION_NAME[house(d.to).faction] : 'relist'}</span>`, cls: 'hide-sm' },
      { key: 'q', label: 'Qty', r: 1, render: d => d.q.toLocaleString('en-US'), cls: 'hide-md' },
      { key: 'disc', label: 'Below its price', render: d => heat(Math.max(0, d.disc || 0)), cls: 'hide-sm' },
      { key: 'profit', label: 'Profit', r: 1, render: d => `${money(d.profit, 'money--profit')}${d.q > 1 ? `<span class="item__sub">for ${d.q.toLocaleString('en-US')}</span>` : ''}` },
      spdCol(),
      { key: 't', label: 'Time left', render: d => TIME_LEFT[d.t] || '', cls: 'hide-md' },
    ],
    tally: rows => [['Cost to buy them all', money(rows.reduce((a, d) => a + d.cost, 0), 'money--big')], ['Profit if all resold', money(rows.reduce((a, d) => a + d.profit, 0), 'money--big')]],
  },
  sell: {
    title: "Sell now",
    lead: "Items selling well above their usual price on your houses. If you hold any, list them now.",
    headline: rows => rows.length ? `${rows.length.toLocaleString('en-US')} items selling above usual` : 'Sell now',
    bestNote: "Best first: the biggest gain over the usual price, weighed by sales.",
    // Selling high, not just priced high: several listings, a believable rise, and sales when they're measured.
    rowsOf: data => (data.movers || []).filter(d => d.change > 0 && d.change <= 3 && d.n >= 5 && (d.spd == null || d.spd > 0)),
    filters: [],
    more: ['q', 'minSpd', 'quality', 'cls'],
    defaults: {},
    sort: { key: 'gain', dir: -1 },
    prep: d => ({ ...d, gain: d.now - d.usual }),
    pick: {
      title: 'Best thing to sell now',
      score: d => (d.now - d.usual) * liq(d.spd),
      say: d => `Now ${money(d.now)} ${where(d.h)}, usually ${money(d.usual)}. If you hold any, list them before the price settles.`,
      num: d => ['Above usual', pctText(d.change)],
    },
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i), sortVal: d => item(d.i).name },
      { key: 'h', label: 'House', render: d => houseTag(d.h), cls: 'hide-sm' },
      { key: 'usual', label: 'Usually', r: 1, render: d => money(d.usual), cls: 'hide-sm' },
      { key: 'now', label: 'Now', r: 1, render: d => money(d.now) },
      { key: 'gain', label: 'Above usual', r: 1, render: d => pctText(d.change), sortVal: d => d.now - d.usual },
      spdCol(),
    ],
    tally: () => [],
    empty: () => (S.meta.historySnapshots || 0) < 12
      ? ['Not enough history yet', `This compares today's prices with the last seven days. The site has ${S.meta.historySnapshots} snapshots so far; it fills in after about half a day.`]
      : ['Nothing is selling above usual', 'No item on your ruleset is well above its usual price right now.'],
  },
  loot: {
    title: "Loot finder",
    lead: "Every item mobs drop, with the best mob to farm it. Search finds mobs too.",
    headline: rows => `${rows.length.toLocaleString('en-US')} items to farm`,
    bestNote: "Best first: what the drop alone is worth a kill.",
    source: 'mobs',
    needs: loadSources,
    rowsOf: data => lootRows(data),
    filters: ['q', 'mlvl'],
    more: ['zone', 'minKills', 'minChance', 'kph', 'enemy'],
    get defaults() { return { mlvl: S.me?.level ? String(S.me.level) : '', zone: '', minKills: '10', minChance: '', kph: String(kph()), enemy: '0' }; },
    sort: { key: 'gph', dir: -1 },
    houseOf: () => [],
    textOf: d => `${item(d.i).name} ${d.m.name}`,
    above: data => mobMatches(data),
    pick: {
      title: () => S.me ? `Most valuable drop to farm at level ${S.me.level}` : 'Most valuable drop to farm',
      score: d => d.worth * mobTrust(d.m),
      say: d => `${d.skin ? 'Skin' : 'Kill'} ${mobLink(d.m)} (${mobLevel(d.m)}) in ${mobWhere(d.m)}: ${chanceText(d)}${d.skin ? '' : ' of kills'}, worth about ${money(d.worth)} a kill on its own. The mob is worth ${money(mobValue(d.m))} a kill in all.`,
      num: d => ['This drop, a kill', money(d.worth, 'money--big')],
    },
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i), sortVal: d => item(d.i).name },
      { key: 'mob', label: 'Best mob', render: d => `<div class="item__text">${mobLink(d.m)}<span class="item__sub">${mobLevel(d.m)}${d.skin ? ', skinned' : ''}</span></div>`, sortVal: d => d.m.name },
      { key: 'z', label: 'Where', render: d => mobWhere(d.m), sortVal: d => d.m.z, cls: 'hide-sm' },
      { key: 'chance', label: 'Chance', r: 1, render: d => chanceText(d) },
      { key: 'worth', label: 'This drop, a kill', r: 1, render: d => d.worth ? money(d.worth) : '<span class="muted">none</span>', cls: 'hide-sm' },
      { key: 'gph', label: 'Mob gold an hour', r: 1, render: d => money(d.gph, 'money--profit') },
      { key: 'k', label: 'Kills recorded', r: 1, render: d => d.m.k.toLocaleString('en-US'), sortVal: d => d.m.k, cls: 'hide-md' },
    ],
    tally: () => [],
    empty: () => ['Nothing drops that here', 'Widen the level, pick any zone, or lower the minimum kills or chance.'],
  },
  when: {
    title: "When to sell",
    pick: {
      title: 'Biggest weekday swing',
      score: d => d.profit,
      say: d => `Sell on ${DAYS[d.best]}, buy on ${DAYS[d.worst]}: the price moves about ${Math.round(d.swing * 100)}% across the week.${d.peak != null ? ` Buyers are busiest ${fmtHour(localHour(d.peak))} to ${fmtHour(localHour(d.peak + 3))} your time.` : ''}`,
      num: d => ['Swing', `${Math.round(d.swing * 100)}%`],
    },
    lead: "When buyers on your ruleset are on, and which items fetch more on certain days. Hours are your local time.",
    headline: () => 'When to sell',
    bestNote: "Best first: the biggest weekday swing.",
    source: 'timing',
    filters: ['q'],
    more: ['minSpd'],
    defaults: {},
    sort: { key: 'profit', dir: -1 },
    houseOf: () => [],
    above: whenCharts,
    empty: () => (S.meta.timingDays || 0) < 14
      ? ['Weekday patterns need two weeks', `An item needs at least two readings on every day of the week before its best day means anything. The site has ${S.meta.timingDays || 0} day${S.meta.timingDays === 1 ? '' : 's'} so far.`]
      : ['No items match', 'Clear the name filter or lower the minimum sold a day.'],
    columns: [
      { key: 'name', label: 'Item', render: d => itemCell(d.i), sortVal: d => item(d.i).name },
      { key: 'best', label: 'Best day to sell', render: d => DAYS[d.best], sortVal: d => d.best },
      { key: 'worst', label: 'Cheapest day to buy', render: d => DAYS[d.worst], sortVal: d => d.worst, cls: 'hide-sm' },
      { key: 'swing', label: 'Price swing', render: d => heat(Math.min(1, d.swing * 4)).replace(/>\d+%</, `>${Math.round(d.swing * 100)}%<`) },
      { key: 'price', label: 'Typical price', r: 1, render: d => money(d.price), cls: 'hide-md' },
      { key: 'peak', label: 'Busiest hours', render: d => d.peak == null ? '<span class="muted">no sales seen</span>' : `${fmtHour(localHour(d.peak))} to ${fmtHour(localHour(d.peak + 3))}`, sortVal: d => d.peak == null ? 99 : localHour(d.peak), cls: 'hide-sm' },
      spdCol(''),
    ],
    tally: rows => [['Days of sales data', (S.meta.timingDays || 0).toLocaleString('en-US')], ['Items with a best day', rows.length.toLocaleString('en-US')]],
  },
};

// The best pick from each tab, with each tab's default filters, for the overview.
function bestForTab(key, data) {
  const tab = TABS[key];
  const saved = S.params; S.params = new URLSearchParams();
  try {
    let rows = ((tab.rowsOf ? tab.rowsOf(data) : tab.source ? data.items : data[key]) || []).map(d => tab.prep ? tab.prep(d) : d);
    rows = applyFilters(tab, rows);
    if (tab.filters.includes('group') && param('group', tab) === '1') rows = groupRows(rows);
    return { best: bestOf(tab, rows), n: rows.length };
  } finally { S.params = saved; }
}
function busiestWindow(hours) {
  const hrs = Array(24).fill(0);
  hours.forEach((v, utc) => { hrs[localHour(utc)] += v; });
  let best = -1, at = 0;
  for (let i = 0; i < 24; i++) { const v = hrs[i] + hrs[(i + 1) % 24] + hrs[(i + 2) % 24]; if (v > best) { best = v; at = i; } }
  return best > 0 ? at : null;
}
async function renderYou() {
  $('#filters').hidden = true;
  const me = S.me;
  loading();
  let deals, timing, mobData;
  try { [deals, timing, mobData] = await Promise.all([areaFile('deals'), areaFile('timing').catch(() => null), areaFile('mobs').catch(() => null)]); } catch (e) { return showError(e); }
  const peak = timing ? busiestWindow(timing.hours) : null;
  setIntro('Best moves right now',
    `${me ? `For your ${meLabel().replace(/^Level/, 'level')}.` : 'Set your character in the top bar to fit these to your level, side and professions.'}${peak != null ? ` Buyers on your ruleset are busiest from ${fmtHour(peak)} to ${fmtHour((peak + 3) % 24)} your time.` : ''}`);
  const rows = [];
  if (mobData) {
    const saved = S.params; S.params = new URLSearchParams();
    let m = null;
    try { m = bestOf(TABS.mobs, applyFilters(TABS.mobs, mobData.mobs.map(TABS.mobs.prep))); } finally { S.params = saved; }
    if (m) rows.push({ move: 'Farm', href: 'mobs', what: `<div class="item__text">${mobLink(m)}<span class="item__sub">${mobLevel(m)}</span></div>`, how: mobWhere(m), gold: money(m.value, 'money--profit'), unit: 'a kill' });
  }
  const c = bestForTab('craft', deals).best;
  if (c) rows.push({ move: 'Craft', href: 'craft', what: itemCell(c.i), how: `${esc(c.p)}, materials ${money(c.cost)} ${where(c.h)}`, gold: money(c.profit, 'money--profit'), unit: 'profit', heat: heat(Math.min(1, c.margin)).replace(/>\d+%</, `>${Math.round(c.margin * 100).toLocaleString('en-US')}%<`) });
  const f = bestForTab('flip', deals).best;
  if (f) rows.push({ move: 'Flip', href: 'flip', what: itemCell(f.i, f.v), how: `${FLIP_NAME[f.type]}: buy ${f.q > 1 ? `${f.q.toLocaleString('en-US')} at ` : 'at '}${money(f.unit)} each ${where(f.h)}, sell at ${money(f.sellEach)} each${f.type === 'vendor' ? ' to a vendor' : f.type === 'arb' ? ` ${where(f.to)}` : ''}`, gold: money(f.profit, 'money--profit'), unit: f.q > 1 ? `profit for ${f.q.toLocaleString('en-US')}` : 'profit', heat: heat(Math.max(0, f.disc || 0)) });
  const sl = bestForTab('sell', deals).best;
  if (sl) rows.push({ move: 'Sell', href: 'sell', what: itemCell(sl.i), how: `Now ${money(sl.now)} ${where(sl.h)}, usually ${money(sl.usual)}`, gold: pctText(sl.change), unit: 'above usual' });
  view().setAttribute('aria-busy', 'false');
  if (!rows.length) { view().innerHTML = stateBox('empty', 'Nothing stands out right now', 'Try another house in the top bar, or check back after the next hourly update.'); return; }
  view().innerHTML = `<div class="table-wrap"><table class="moves"><thead><tr><th scope="col">Move</th><th scope="col">What</th><th scope="col" class="hide-sm">How</th><th scope="col" class="r">Gold</th><th scope="col" class="hide-md"><span class="visually-hidden">Strength</span></th><th scope="col" class="hide-sm"><span class="visually-hidden">More</span></th></tr></thead><tbody>
    ${rows.map(r => `<tr><th scope="row"><a class="move-link" href="#/${r.href}">${r.move}</a></th><td>${r.what}</td><td class="hide-sm moves__how">${r.how}</td><td class="r">${r.gold}<span class="item__sub">${r.unit}</span></td><td class="hide-md">${r.heat || ''}</td><td class="r hide-sm"><a class="move-more" href="#/${r.href}">See all</a></td></tr>`).join('')}
    </tbody></table></div>`;
}

// ---------- character form (in the drawer) ----------
function openMe() {
  const me = S.me || {};
  const drawer = $('#drawer'), body = $('#drawer-body');
  S.lastFocus = document.activeElement;
  drawer.hidden = false;
  const opt = (list, v) => '<option value="">None</option>' + list.map(x => `<option${x === v ? ' selected' : ''}>${x}</option>`).join('');
  body.innerHTML = `<form class="detail me-form" id="me-form">
    <h2 id="drawer-title">Your character</h2>
    <p class="detail__meta">Saved in this browser only. It narrows crafting and farming to what you can do, and keeps farming out of enemy zones.</p>
    <h3 class="me-head">Character</h3>
    <div class="me-grid me-grid--3">
      <label class="field"><span class="field__label">Level</span><input class="input input--num" name="level" type="number" min="1" max="60" required value="${me.level || ''}"></label>
      <label class="field"><span class="field__label">Faction</span><select class="select" name="faction"><option value="">Not set</option><option value="alliance"${me.faction === 'alliance' ? ' selected' : ''}>Alliance</option><option value="horde"${me.faction === 'horde' ? ' selected' : ''}>Horde</option></select></label>
      <label class="field"><span class="field__label">Class</span><select class="select" name="cls">${opt(CLASSES, me.cls)}</select></label>
    </div>
    <h3 class="me-head">Professions</h3>
    <p class="chart-note">Leave a skill blank and it counts as 5 per level (${Math.min(300, (me.level || 1) * 5)} at level ${me.level || 1}).</p>
    <div class="me-grid me-grid--prof">
      <label class="field"><span class="field__label">First profession</span><select class="select" name="p1">${opt(PROFESSIONS, me.p1)}</select></label>
      <label class="field"><span class="field__label">Skill</span><input class="input input--num" name="s1" type="number" min="1" max="300" placeholder="blank" value="${me.s1 || ''}"></label>
      <label class="field"><span class="field__label">Second profession</span><select class="select" name="p2">${opt(PROFESSIONS, me.p2)}</select></label>
      <label class="field"><span class="field__label">Skill</span><input class="input input--num" name="s2" type="number" min="1" max="300" placeholder="blank" value="${me.s2 || ''}"></label>
      <label class="field"><span class="field__label">Cooking skill</span><input class="input input--num" name="cook" type="number" min="1" max="300" placeholder="none" value="${me.cook || ''}"></label>
      <label class="field"><span class="field__label">First Aid skill</span><input class="input input--num" name="aid" type="number" min="1" max="300" placeholder="none" value="${me.aid || ''}"></label>
    </div>
    <p class="chart-note">The site can't read your character from the game, so set it here.</p>
    <div class="detail__actions"><button type="submit" class="btn btn--primary">Save</button>${S.me ? '<button type="button" class="btn btn--ghost" id="me-clear">Forget my character</button>' : ''}</div>
  </form>`;
  body.querySelector('input[name="level"]').focus();
}
function saveMe(form) {
  const f = new FormData(form);
  const num = k => { const v = parseInt(f.get(k), 10); return v > 0 ? v : null; };
  S.me = { level: Math.min(60, num('level') || 1), faction: f.get('faction') || '', cls: f.get('cls') || '', p1: f.get('p1') || '', s1: num('s1'), p2: f.get('p2') || '', s2: num('s2'), cook: num('cook'), aid: num('aid') };
  store.set('bh.me', S.me);
  $('#me-btn').textContent = meLabel();
  updateAllLabel();
  closeItem(); toast('Saved your character'); render();
}

// Loot finder rows: for every dropped item, the best mob (by gold an hour) among those passing the filters.
// ---------- Flip: the four kinds of flip in one list ----------
const FLIP_NAME = { snipe: 'Under market', vendor: 'Under vendor', bid: 'Ending bid', arb: 'Between houses' };
const FLIP_SRC = { snipe: 'snipe', vendor: 'vendor', bid: 'bids', arb: 'arb' };
function flipRows(data) {
  const out = [];
  for (const d of groupRows((data.vendor || []).map(TABS.vendor.prep))) out.push({ type: 'vendor', src: d, i: d.i, v: d.v, h: d.h, q: d.q, cost: d.cost, unit: d.cost / d.q, sellEach: d.value / d.q, profit: d.profit, spd: null, t: d.t, conf: 3, disc: 1 - d.cost / d.value });
  for (const d of groupRows(data.snipe || [])) out.push({ type: 'snipe', src: d, i: d.i, v: d.v, h: d.h, q: d.q, cost: d.cost, unit: d.unit, sellEach: d.ref, profit: d.profit, spd: d.spd, t: d.t, conf: d.conf, disc: d.disc });
  for (const d of data.bids || []) out.push({ type: 'bid', src: d, i: d.i, v: d.v, h: d.h, q: d.q, cost: d.next, unit: d.next / d.q, sellEach: d.ref, profit: d.profit, spd: d.spd, t: d.t, conf: d.conf, disc: d.disc });
  for (const d of (data.arb || []).map(TABS.arb.prep)) out.push({ type: 'arb', src: d, i: d.i, v: d.v, h: d.from, to: d.to, q: d.q, cost: d.cost, unit: d.avg, sellEach: d.sell, profit: d.profit, spd: d.spd, conf: d.conf, disc: d.disc });
  return out;
}

function lootRows(data) {
  const all = S.sourcesNow || {};
  const map = S.mobMapNow || new Map(data.mobs.map(m => [m.n, m]));
  const t = TABS.loot;
  const L = +param('mlvl', t) || 0, zone = param('zone', t), minK = +param('minKills', t) || 0, minC = (+param('minChance', t) || 0) / 100;
  const k = kph();
  const out = [];
  for (const [id, rows] of Object.entries(all)) {
    let best = null;
    for (const [npc, chance, per, skin] of rows) {
      const m = map.get(npc);
      if (!m || !nearLevel(m, L) || (zone && m.z !== zone) || m.k < minK || (!skin && chance < minC)) continue;
      if (param('enemy', t) !== '1' && isEnemyZone(m.z)) continue;
      if (skin && !hasSkinning() && S.me) continue;
      const v = mobValue(m);
      if (!best || v > best.v) best = { m, chance, per, skin, v };
    }
    if (!best) continue;
    const list = best.skin ? best.m.sk : best.m.drops;
    const worth = list.find(x => x[0] === +id)?.[2] || 0;
    out.push({ i: +id, m: best.m, chance: best.chance, skin: best.skin, worth, gph: best.v * k });
  }
  return out;
}
// Mobs whose name matches the search, above the loot list.
function mobMatches(data) {
  const q = (S.params.get('q') || '').toLowerCase().trim();
  if (q.length < 2) return '';
  const hits = data.mobs.filter(m => m.name.toLowerCase().includes(q)).sort((a, b) => mobValue(b) - mobValue(a)).slice(0, 10);
  if (!hits.length) return '';
  return `<section class="panel mob-hits"><h2>Mobs</h2><ul>${hits.map(m => `<li>${mobLink(m)} <span class="muted">${mobLevel(m)}, ${m.z ? esc(m.z) : 'zone unknown'}, ${moneyText(mobValue(m))} a kill</span></li>`).join('')}</ul></section>`;
}

// ---------- mob panel (in the drawer) ----------
async function openMob(npc) {
  const drawer = $('#drawer'), body = $('#drawer-body');
  if (drawer.hidden) S.lastFocus = document.activeElement;
  drawer.hidden = false;
  body.innerHTML = '<div class="detail"><div class="skeleton" aria-hidden="true"><div></div><div></div><div></div></div></div>';
  drawer.querySelector('.drawer__panel').focus();
  let m;
  try { m = (await mobMap()).get(npc); } catch (e) { body.innerHTML = stateBox('error', 'Couldn\'t load this mob', e.message); return; }
  if (!m) { body.innerHTML = stateBox('empty', 'Not enough kills recorded', 'This mob has fewer than 10 recorded solo kills, so its drops aren\'t shown yet.'); return; }
  const k = kph();
  const icon = item(m.drops[0]?.[0]).icon;
  const dropRows = m.drops.filter(d => d[1] >= 0.001).map(([id, chance, value, per]) => `<tr><td>${itemCell(id)}</td><td class="r">${pct(chance)}</td><td class="r hide-sm">${chance ? (per / chance).toFixed(1) : ''}</td><td class="r">${value ? money(value) : '<span class="muted">none</span>'}</td></tr>`).join('');
  const skinRows = m.sk.map(([id, per, value]) => `<tr><td>${itemCell(id)}</td><td class="r">${per.toFixed(1)}</td><td class="r">${value ? money(value) : '<span class="muted">none</span>'}</td></tr>`).join('');
  body.innerHTML = `<div class="detail">
    <div class="detail__head"><img src="${iconUrl(icon)}" alt="" width="56" height="56"><div><h2 id="drawer-title">${esc(m.name)}</h2>
      <p class="detail__meta">${mobLevel(m)[0].toUpperCase() + mobLevel(m).slice(1)}, ${mobWhere(m)}</p></div></div>
    <dl class="mob-stats">
      <div><dt>Gold a kill</dt><dd>${money(mobValue(m), 'money--big')}</dd></div>
      <div><dt>Gold an hour, at ${k} kills</dt><dd>${money(mobValue(m) * k, 'money--big')}</dd></div>
      <div><dt>Coins a kill</dt><dd>${money(m.money)}</dd></div>
      ${m.rare ? `<div><dt>Rare drops add</dt><dd>${money(m.rare)}</dd></div>` : ''}
      <div><dt>Kills recorded</dt><dd>${m.k.toLocaleString('en-US')}</dd></div>
    </dl>
    <h3>What it drops</h3>
    ${dropRows ? `<div class="table-wrap"><table><thead><tr><th scope="col">Item</th><th scope="col" class="r">Chance</th><th scope="col" class="r hide-sm">Stack</th><th scope="col" class="r">Worth a kill</th></tr></thead><tbody>${dropRows}</tbody></table></div>` : '<p class="muted">Only coins recorded.</p>'}
    ${skinRows ? `<h3>Skinning</h3><p class="chart-note">Needs Skinning ${skinSkill(m.hi || m.lo || 1)}. Amounts are per skinned corpse.${hasSkinning() ? ' Counted in its gold a kill, since you have Skinning.' : ''}</p><div class="table-wrap"><table><thead><tr><th scope="col">Item</th><th scope="col" class="r">Per skin</th><th scope="col" class="r">Worth</th></tr></thead><tbody>${skinRows}</tbody></table></div>` : ''}
    <p class="chart-note">From ${m.k} solo kills players recorded with the <a class="ext-link" href="https://github.com/valcheffnet/DropTables" target="_blank" rel="noopener">Drop Tables</a> addon (CC BY-SA 4.0). Worth uses prices on your ruleset; drops seen fewer than 3 times count at half.</p>
  </div>`;
}

function whenCharts(t) {
  const days = S.meta.timingDays || 0;
  const hrs = Array(24).fill(0);
  t.hours.forEach((v, utc) => { hrs[localHour(utc)] += v; });
  const hourChart = bars(hrs, hrs.map((_, h) => fmtHour(h)), { title: 'Gold spent on the auction house per hour of the day', fmt: v => moneyText(v) + ' an hour' });
  const dayChart = bars(t.days, DAYS.map(d => d.slice(0, 3)), { title: 'Gold spent on the auction house per weekday', fmt: v => moneyText(v) + ' a day', top: 2 });
  const ranked = t.price.map((p, i) => ({ p, i })).filter(x => x.p != null).sort((a, b) => b.p - a.p);
  const priceLine = ranked.length === 7
    ? `<p class="chart-note">Prices across your ruleset run highest on ${DAYS[ranked[0].i]} (${pctText(ranked[0].p - 1)}) and lowest on ${DAYS[ranked[6].i]} (${pctText(ranked[6].p - 1)}) against their weekly typical price.</p>`
    : '';
  const wait = days < 1 ? 'Sell-through tracking has just started, so these charts fill in over the next day.'
    : days < 14 ? `Built from ${days} day${days === 1 ? '' : 's'} of sales so far; they settle down after a couple of weeks.` : '';
  return `<div class="charts">
    <section class="panel"><h2>When buyers buy</h2>${hourChart || '<p class="muted">No sales measured yet.</p>'}<p class="chart-note">Gold spent per hour, in your local time. Post just before the tall bars so your auctions are up while buyers are.</p></section>
    <section class="panel"><h2>Busiest days</h2>${dayChart || '<p class="muted">No sales measured yet.</p>'}${priceLine}</section>
  </div>${wait ? `<p class="chart-note chart-note--wide">${wait}</p>` : ''}`;
}

// ---------- URL state ----------
// Five sections; Farm and Sell have views of their own.
const SECTION_OF = { you: 'you', craft: 'craft', mobs: 'farm', farm: 'farm', loot: 'farm', flip: 'flip', sell: 'sell', when: 'sell', watch: 'sell' };
const SUBVIEWS = {
  farm: [['mobs', 'Mobs'], ['farm', 'Gathering'], ['loot', 'Find an item']],
  sell: [['sell', 'Sell now'], ['when', 'Timing'], ['watch', 'Watchlist']],
};
// Old links keep working.
const OLD_LINKS = { snipe: ['flip', 'snipe'], vendor: ['flip', 'vendor'], bids: ['flip', 'bid'], arb: ['flip', 'arb'], movers: ['sell'] };
function readHash() {
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  S.tab = path || 'you';
  S.params = new URLSearchParams(qs || '');
  const old = OLD_LINKS[S.tab];
  if (old) { S.tab = old[0]; if (old[1]) S.params.set('type', old[1]); writeHash(); }
}
function renderSubnav() {
  const nav = $('#subnav');
  const views = SUBVIEWS[SECTION_OF[S.tab]];
  nav.hidden = !views;
  nav.innerHTML = views ? views.map(([key, label]) => `<a href="#/${key}"${key === S.tab ? ' aria-current="page"' : ''}>${label}</a>`).join('') : '';
}
function writeHash(replace = true) {
  const qs = S.params.toString();
  const h = `#/${S.tab}${qs ? '?' + qs : ''}`;
  if (replace) history.replaceState(null, '', h); else location.hash = h;
}
const param = (k, tab = TABS[S.tab]) => S.params.get(k) ?? tab?.defaults?.[k] ?? '';

// ---------- filters ----------
function filterField(k, tab, rows) {
  const sel = (key, opts) => `<select class="select" data-p="${key}">${opts.map(([v, label]) => `<option value="${v}"${param(key) === String(v) ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
  const field = (label, control) => `<label class="field"><span class="field__label">${label}</span>${control}</label>`;
  const num = (key, attrs, placeholder = '') => `<input class="input input--num" data-p="${key}" type="number" ${attrs} value="${esc(param(key))}"${placeholder ? ` placeholder="${placeholder}"` : ''}>`;
  const check = (key, label) => `<label class="check"><input type="checkbox" data-p="${key}" ${param(key) === '1' ? 'checked' : ''}> ${label}</label>`;
  switch (k) {
    case 'type': return `<div class="chips" role="radiogroup" aria-label="Kind of flip">${[['all', 'All'], ...Object.entries(FLIP_NAME)].map(([v, label]) => `<button type="button" role="radio" data-chip="type" data-v="${v}" aria-checked="${param('type') === v}">${label}</button>`).join('')}</div>`;
    case 'q': return field('Name contains', `<input class="input" data-p="q" type="search" value="${esc(param('q'))}" placeholder="${tab.textOf ? 'Item or mob' : 'Any item'}">`);
    case 'minProfit': return field('Min profit (gold)', num('minProfit', 'min="0" step="0.1"'));
    case 'conf': return field('Price backed by', sel('conf', [[1, '1 source or more'], [2, '2 sources or more'], [3, 'All 3 sources']]));
    case 'minSpd': return field('Min sold a day', num('minSpd', 'min="0" step="0.5"', 'any'));
    case 'prof': return field('Profession', sel('prof', [['', 'All'], ...[...new Set(rows.map(d => d.p))].sort().map(p => [p, p])]));
    case 'gather': return field('Gathered by', sel('gather', [['', 'Anything'], ...Object.entries(GATHER_NAME)]));
    case 'raw': return check('raw', 'Raw materials only');
    case 'mine': return S.me ? check('mine', `${tab.mineLabel} <span class="muted">(${esc(meLabel().toLowerCase())})</span>`) : '<button type="button" class="btn btn--ghost" data-me>Set your character</button>';
    case 'lvl': return S.me ? check('lvl', 'At my level, no profession needed') : '';
    case 'mlvl': return field('Your level', num('mlvl', 'min="1" max="60"', 'any'));
    case 'zone': return field('Zone', sel('zone', [['', 'Anywhere'], ...[...new Set(rows.map(d => d.z || d.m?.z).filter(Boolean))].sort().map(z => [z, z])]));
    case 'minKills': return field('Recorded kills', sel('minKills', [10, 15, 25, 50, 100].map(n => [n, `${n} or more`])));
    case 'minChance': return field('Min chance %', num('minChance', 'min="0" max="100" step="1"', 'any'));
    case 'kph': return field('Kills an hour', num('kph', 'min="1" max="600" step="10"'));
    case 'enemy': return myFaction() ? check('enemy', `Include ${FACTION_NAME[myFaction() === 'horde' ? 'alliance' : 'horde']} zones`) : '';
    case 'cd': return check('cd', 'Include daily cooldowns');
    case 'quality': return field('Quality', sel('quality', [['', 'Any'], ...[1, 2, 3, 4].map(q => [q, `${QUALITY_NAME[q]} or better`])]));
    case 'cls': {
      const classes = new Map();
      for (const d of rows) { const it = item(d.i); if (it.className) classes.set(it.cls, it.className); }
      return field('Category', sel('cls', [['', 'All'], ...[...classes].sort((a, b) => a[1].localeCompare(b[1]))]));
    }
    default: return '';
  }
}
// The few filters that matter up front; the rest behind "More filters" (open when one of them is set).
function filterBar(tab, rows) {
  const main = tab.filters.map(k => filterField(k, tab, rows)).filter(Boolean).join('');
  const more = (tab.more || []).map(k => filterField(k, tab, rows)).filter(Boolean).join('');
  const moreSet = (tab.more || []).some(k => S.params.has(k) && S.params.get(k) !== String(tab.defaults?.[k] ?? ''));
  return `${main}${more ? `<details class="more-filters"${moreSet ? ' open' : ''}><summary>More filters</summary><div class="more-filters__body">${more}</div></details>` : ''}
    <span class="spacer"></span><button type="button" class="btn btn--ghost" id="reset-filters">Reset</button>${tab.exportable ? '<button type="button" class="btn btn--primary" id="export-list" title="Copies the item names as an Auctionator shopping list">Copy shopping list</button>' : ''}`;
}

function applyFilters(tab, rows) {
  const q = param('q').toLowerCase().trim();
  const minProfit = Math.round(+param('minProfit') * 10000) || 0;
  const quality = +param('quality') || 0;
  const cls = param('cls');
  const minSpd = +param('minSpd') || 0;
  const faction = S.faction;
  return rows.filter(d => {
    const it = item(d.i);
    if (q && !(tab.textOf ? tab.textOf(d) : it.name).toLowerCase().includes(q)) return false;
    if (minProfit && (d.profit ?? Infinity) < minProfit) return false;
    if (quality && it.q < quality) return false;
    if (cls !== '' && String(it.cls) !== cls) return false;
    if (minSpd && d.spd != null && d.spd < minSpd) return false;
    const hs = tab.houseOf ? tab.houseOf(d) : [d.h];
    if (faction !== 'all') {
      if (hs.length && !hs.some(h => house(h).faction === faction)) return false;
    } else if (S.me?.faction && hs.length) {
      // 'Yours': only houses your character can use (your faction's and Blackwater).
      if (!hs.every(h => [S.me.faction, 'blackwater'].includes(house(h).faction))) return false;
    }
    return tab.filter ? tab.filter(d, { get: k => param(k, tab) }) : true;
  });
}

function groupRows(rows) {
  const m = new Map();
  for (const d of rows) {
    const k = `${d.h}|${d.i}|${d.v}|${d.kind || ''}|${d.unit ?? Math.round(d.cost / d.q)}`;
    const g = m.get(k);
    if (!g) { m.set(k, { ...d, n: 1 }); continue; }
    g.n++; g.q += d.q; g.cost += d.cost; g.profit += d.profit; if (g.value != null) g.value += d.value;
  }
  return [...m.values()];
}

// ---------- rendering ----------
const view = () => $('#view');
function setIntro(title, lead, tally = []) {
  $('#tab-title').textContent = title;
  $('#tab-lead').textContent = lead;
  $('#tally').innerHTML = tally.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
}
function stateBox(kind, title, text, action = '') {
  return `<div class="state${kind === 'error' ? ' state--error' : ''}"><h2>${esc(title)}</h2><p>${esc(text)}</p>${action}</div>`;
}
function loading() {
  view().setAttribute('aria-busy', 'true');
  view().innerHTML = '<div class="skeleton" aria-hidden="true">' + '<div></div>'.repeat(8) + '</div>';
}

async function renderDealTab() {
  const tab = TABS[S.tab];
  const filters = $('#filters');
  loading();
  let data;
  try { data = await areaFile(tab.source || 'deals'); if (tab.needs) await tab.needs(); } catch (e) { return showError(e); }
  let rows = ((tab.rowsOf ? tab.rowsOf(data) : tab.source ? data.items : data[S.tab]) || []).map(d => tab.prep ? tab.prep(d) : d);
  let above = tab.above ? tab.above(data) : '';
  filters.hidden = false;
  filters.innerHTML = filterBar(tab, rows);
  rows = applyFilters(tab, rows);
  if (tab.filters.includes('group') && param('group') === '1') rows = groupRows(rows);
  // Best moves first by default: the tab's own score (profit weighed by how often it sells, kills recorded...).
  const sortKey = S.params.get('sort') || (tab.pick ? 'best' : tab.sort.key);
  const dir = S.params.get('dir_') ? +S.params.get('dir_') : tab.sort.dir;
  const col = tab.columns.find(c => c.key === sortKey);
  const val = sortKey === 'best' ? (d => tab.pick.score(d)) : col?.sortVal || (d => d[sortKey] ?? 0);
  S.viewMax = Math.max(1, ...rows.map(d => d.value || 0));
  rows.sort((a, b) => { const x = val(a), y = val(b); return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir; });
  S.rows = rows;

  const totalCost = rows.reduce((s, d) => s + (d.cost ?? d.next ?? 0), 0);
  const totalProfit = rows.reduce((s, d) => s + (d.profit ?? 0), 0);
  const tally = tab.tally ? tab.tally(rows, data) : S.tab === 'movers'
    ? [['Items moved', rows.length.toLocaleString('en-US')]]
    : [['Deals', rows.length.toLocaleString('en-US')], ['Cost to buy them all', money(totalCost, 'money--big')], ['Profit if all resold', money(totalProfit, 'money--big')]];
  setIntro(tab.headline ? tab.headline(rows) : tab.title, tab.lead, tally);

  view().setAttribute('aria-busy', 'false');
  if (!rows.length) {
    const noHistory = S.tab === 'movers' && (S.meta.historySnapshots || 0) < 12;
    const custom = tab.empty?.();
    view().innerHTML = above + (custom ? stateBox('empty', custom[0], custom[1]) : noHistory
      ? stateBox('empty', 'Not enough history yet', `Price movers compare today with the last seven days on each house. The site has ${S.meta.historySnapshots} hourly snapshot${S.meta.historySnapshots === 1 ? '' : 's'} so far; this fills in after about half a day.`)
      : stateBox('empty', 'Nothing matches these filters', 'Lower the minimum profit or discount, or widen the house and quality choices.', '<button type="button" class="btn btn--ghost" id="reset-filters-2">Reset filters</button>'));
    return;
  }
  const shown = rows.slice(0, S.limit);
  const head = tab.columns.map(c => {
    const sorted = c.key === sortKey;
    const arrow = sorted ? `<svg class="arrow" viewBox="0 0 8 8" aria-hidden="true"><path d="${dir < 0 ? 'M0 2h8L4 7z' : 'M0 6h8L4 1z'}"/></svg>` : '';
    return `<th scope="col" class="${c.r ? 'r ' : ''}${c.cls || ''}"${sorted ? ` aria-sort="${dir < 0 ? 'descending' : 'ascending'}"` : ''}><button type="button" class="sort" data-sort="${c.key}">${c.label}${arrow}</button></th>`;
  }).join('') + '<th scope="col"><span class="visually-hidden">Actions</span></th>';
  const bestFirst = sortKey === 'best';
  const body = shown.map((d, n) => `<tr${bestFirst && n === 0 ? ' class="is-best"' : ''}>${tab.columns.map((c, k) => `<td class="${c.r ? 'r ' : ''}${c.cls || ''}">${c.render(d)}${bestFirst && n === 0 && k === 0 ? ' <span class="tag tag--strong">Best move</span>' : ''}</td>`).join('')}<td class="r">${tab.noActions ? '' : rowActions(d.i)}</td></tr>`).join('');
  view().innerHTML = `${above}${bestFirst ? `<p class="table-note">${esc(tab.bestNote || 'Best moves first.')} Click a column to sort by it.</p>` : ''}<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
    <div class="more">${rows.length > shown.length ? `<span>Showing ${shown.length} of ${rows.length.toLocaleString('en-US')}</span><button type="button" class="btn btn--ghost" id="show-more">Show ${Math.min(PAGE, rows.length - shown.length)} more</button>` : `<span>All ${rows.length.toLocaleString('en-US')} shown</span>`}</div>`;
}

function summaryRow(id, row, extra = '') {
  const cells = areaHouses().map(h => {
    const s = row?.[h.id];
    return `<td class="r">${s && s[2] ? money(s[2]) : '<span class="muted">none</span>'}</td><td class="r hide-sm">${s ? s[1].toLocaleString('en-US') : ''}</td>`;
  }).join('');
  return `<tr><td>${itemCell(id)}</td>${cells}${extra}<td class="r">${rowActions(id)}</td></tr>`;
}
function summaryHead(extra = '') {
  return `<tr><th scope="col">Item</th>${areaHouses().map(h => `<th scope="col" class="r">${FACTION_NAME[h.faction]} lowest</th><th scope="col" class="r hide-sm">Qty</th>`).join('')}${extra}<th scope="col"><span class="visually-hidden">Actions</span></th></tr>`;
}
const areaHouses = () => S.meta.areas.find(a => a.id === S.area).houses.filter(h => S.faction === 'all' || h.faction === S.faction);

async function renderSearch() {
  const q = (S.params.get('q') || '').trim();
  $('#filters').hidden = true;
  setIntro(q ? `Items matching “${q}”` : 'Look up an item', 'Lowest buyout on each house in your ruleset. Open an item for every listing and its price history.');
  if (q.length < 2) { view().innerHTML = stateBox('empty', 'Type at least two letters', 'Search covers every item listed on your ruleset right now.'); return; }
  loading();
  let index;
  try { index = await areaFile('index'); } catch (e) { return showError(e); }
  const needle = q.toLowerCase();
  const ids = Object.keys(index).map(Number).filter(id => item(id).name.toLowerCase().includes(needle))
    .sort((a, b) => item(a).name.length - item(b).name.length || item(a).name.localeCompare(item(b).name)).slice(0, 200);
  view().setAttribute('aria-busy', 'false');
  if (!ids.length) { view().innerHTML = stateBox('empty', 'Not on the auction house', `Nothing called “${q}” is listed on your ruleset right now. Try part of the name.`); return; }
  view().innerHTML = `<div class="table-wrap"><table><thead>${summaryHead()}</thead><tbody>${ids.map(id => summaryRow(id, index[id])).join('')}</tbody></table></div>`;
}

async function renderWatch() {
  $('#filters').hidden = true;
  const ids = Object.keys(S.watch).map(Number);
  setIntro('Your watchlist', 'Star any item to keep an eye on it. Set a target price and the row lights up when a house on your ruleset lists it at or under that price. Saved in this browser only.',
    [['Watching', ids.length], ['At or under target', '…']]);
  if (!ids.length) { view().setAttribute('aria-busy', 'false'); view().innerHTML = stateBox('empty', 'Nothing watched yet', 'Use the star on any deal or search result to add it here.', '<a class="btn btn--primary" href="#/flip">Browse flips</a>'); return; }
  loading();
  let index;
  try { index = await areaFile('index'); } catch (e) { return showError(e); }
  let hits = 0;
  const rows = ids.sort((a, b) => item(a).name.localeCompare(item(b).name)).map(id => {
    const target = S.watch[id]?.target;
    const mins = areaHouses().map(h => index[id]?.[h.id]?.[2]).filter(Boolean);
    const best = mins.length ? Math.min(...mins) : null;
    const hit = target && best && best <= target;
    if (hit) hits++;
    const extra = `<td class="r"><input class="input input--num" type="number" min="0" step="0.01" data-target="${id}" value="${target ? (target / 10000).toFixed(2) : ''}" placeholder="gold" aria-label="Target price in gold for ${esc(item(id).name)}"></td><td>${hit ? '<span class="tag tag--strong">at target</span>' : best ? '' : '<span class="muted">not listed</span>'}</td>`;
    return summaryRow(id, index[id], extra);
  });
  setIntro('Your watchlist', 'Star any item to keep an eye on it. Set a target price and the row lights up when a house on your ruleset lists it at or under that price. Saved in this browser only.',
    [['Watching', ids.length], ['At or under target', hits]]);
  view().setAttribute('aria-busy', 'false');
  view().innerHTML = `<div class="table-wrap"><table><thead>${summaryHead('<th scope="col" class="r">Target</th><th scope="col"><span class="visually-hidden">Status</span></th>')}</thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function renderGuide() {
  $('#filters').hidden = true;
  setIntro('How Goldsmith works', 'Every hour the site reads every listing on WoW Forever\'s US auction houses, then works out where the gold is: what to craft, what to farm, what to flip and when to sell.');
  view().setAttribute('aria-busy', 'false');
  view().innerHTML = `<div class="guide">
    <article><h2>Five sections</h2><p><strong>Home</strong> has the best move in each section. <strong>Craft</strong> prices every recipe. <strong>Farm</strong> ranks mobs, gathered materials and, under Find an item, the best mob for any drop. <strong>Flip</strong> lists everything you can buy and resell for more. <strong>Sell</strong> shows what's selling above usual, the best times to post and your watchlist.</p></article>
    <article><h2>Under vendor</h2><p>A buyout priced below what a vendor pays for the item. Buy it, right-click it into any merchant, and the profit is locked in. Bids under vendor price with under two hours left are listed too.</p></article>
    <article><h2>Under market</h2><p>The reference price is the lowest of up to three readings: the going rate on the same house without this listing, the median across the other rulesets, and the house's own 7-day history. The 35th percentile of listed stock, with silly prices trimmed, counts as the going rate.</p><p>Profit takes off the house's cut: 5% on Alliance and Horde, 15% on Blackwater. Listing deposits aren't included.</p></article>
    <article><h2>Ending bids</h2><p>Auctions with under two hours left, where the next bid (5% over the current one) is at least 30% under market. Someone can still outbid you.</p></article>
    <article><h2>Faction flips</h2><p>The same item, cheaper on one house in your ruleset than another. The sell price undercuts the cheapest listing there, never above the regional rate, and the quantity never exceeds what that house already lists.</p></article>
    <article><h2>Crafting</h2><p>Every profession recipe from Blizzard's API, priced on each house. Each material costs the cheapest of its going rate there, a vendor (thread, vials, flux, dyes and the like) or crafting it from its own materials. Transmutes and Mooncloth have cooldowns, so they're never assumed for materials.</p><p>The result's price undercuts the cheapest listing, is capped at 120% of the going rate on the other rulesets, and loses the house's cut. If a vendor pays more, that's the price used.</p></article>
    <article><h2>Sold a day</h2><p>Each hourly snapshot is compared with the one before. An auction that disappears with two hours or more left didn't expire, so somebody bought it (or its seller cancelled). A stack that shrank was partly bought. The rate is units over the last seven days.</p><p>It undercounts short auctions, so read it as a comparison between items, not an exact count.</p></article>
    <article><h2>Farming</h2><p>Herbs, ore, leather, cloth, meat, elemental and enchanting materials, ranked by gold traded a day: the going rate times units sold. The week trend compares today's price with the house's own 7-day typical price.</p></article>
    <article><h2>When to sell</h2><p>Sales are grouped by the hour they happened and by weekday, and each item's price is compared with its own week. Weekday patterns need two readings on every day, so they appear after about two weeks.</p></article>
    <article><h2>Top picks and your character</h2><p>Each tab leads with its single best move. Profit is weighed by how often the item sells, so a big margin on something nobody buys drops down the list.</p><p>Your level and professions (saved in your browser) narrow crafting and farming. Recipe skill isn't in Blizzard's API, so it's estimated from the item's level; expect it to be off by about 15 points either way.</p></article>
    <article><h2>Mobs and where things drop</h2><p>Blizzard's API has no loot data. Drop chances, mob levels and kill spots come from <a class="ext-link" href="https://github.com/valcheffnet/DropTables" target="_blank" rel="noopener">Drop Tables</a>, a WoW Forever addon whose players pool what they loot (shared under CC BY-SA 4.0). Zone names come from the game's own map data. Gold per kill is coins plus each drop at its price on your ruleset; gear counts at 60%, and a drop seen fewer than 3 times at half. Drops under 1% are a jackpot: shown apart and left out of the ranking.</p><p>Mobs with few recorded kills are noisy, so the top pick favours well-recorded ones. Coordinates are the busiest spot players killed them. Gold an hour is gold a kill times your kills an hour (60 unless you change it). Click any mob for its full drop table and the Skinning skill it needs.</p><p>The Loot finder works from the other end: every item mobs drop, with the best mob to farm it.</p></article>
    <article><h2>Rulesets</h2><p>WoW Forever has no realms. Each ruleset (PvP, Normal, RP, RP-PvP and Hardcore) has its own Alliance, Horde and Blackwater auction houses, and you can only trade within yours. Blizzard's API lists all 15 houses without saying which ruleset owns which; the mapping used here comes from the community and matches the listing counts (Hardcore isn't open yet, and its houses are empty).</p></article>
    <article><h2>Before you buy</h2><p>Data is up to an hour old, so the cheapest items may already be gone. Random-enchant gear (“of the Bear” and the like) is priced per enchant, but the enchant name isn't in the API, so check it in game.</p></article>
  </div>`;
}

function showError(e) {
  console.error(e);
  view().setAttribute('aria-busy', 'false');
  view().innerHTML = stateBox('error', 'Couldn\'t load the auction data', `${e.message}. The hourly update may be running; try again in a minute.`, '<button type="button" class="btn btn--primary" id="retry">Try again</button>');
}

async function render() {
  readHash();
  if (!TABS[S.tab] && !['search', 'watch', 'guide', 'you'].includes(S.tab)) S.tab = 'you';
  const section = SECTION_OF[S.tab];
  document.querySelectorAll('#tabs a').forEach(a => {
    if (a.dataset.tab === section) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  renderSubnav();
  if (S.tab === 'search') return renderSearch();
  if (S.tab === 'watch') return renderWatch();
  if (S.tab === 'guide') return renderGuide();
  if (S.tab === 'you') return renderYou();
  return renderDealTab();
}

// ---------- item drawer ----------
async function openItem(id) {
  const it = item(id);
  const drawer = $('#drawer'), body = $('#drawer-body');
  S.lastFocus = document.activeElement;
  drawer.hidden = false;
  body.innerHTML = `<div class="detail"><div class="detail__head"><img src="${iconUrl(it.icon)}" alt="" width="56" height="56"><div><h2 id="drawer-title" class="q${it.q}">${esc(it.name)}</h2>
    <p class="detail__meta">${esc([QUALITY_NAME[it.q], it.sub || it.className, it.rl > 1 ? `requires level ${it.rl}` : ''].filter(Boolean).join(', '))}</p></div></div>
    <div class="detail__actions">${it.sp ? `<span class="tag">Vendor pays ${moneyText(it.sp)}</span>` : '<span class="tag">No vendor price</span>'}${rowActions(id)}${wowheadLink(id)}</div>
    <div id="drawer-sources"></div>
    <div class="skeleton" aria-hidden="true"><div></div><div></div><div></div></div></div>`;
  drawer.querySelector('.drawer__panel').focus();
  try {
    loadSources().then(all => {
      const el = body.querySelector('#drawer-sources'); if (!el) return;
      const rows = sourcesFor(all, id).slice(0, 8);
      if (rows.length) {
        el.innerHTML = `<h3>Where it drops</h3><div class="table-wrap"><table><thead><tr><th scope="col">Mob</th><th scope="col">Where</th><th scope="col" class="r">Chance</th><th scope="col" class="r hide-sm">Gold a kill</th></tr></thead><tbody>${rows.map(r => `<tr><td>${mobLink(r.m)}<span class="item__sub"> ${mobLevel(r.m)}</span></td><td>${mobWhere(r.m)}</td><td class="r">${chanceText(r)}</td><td class="r hide-sm">${money(mobValue(r.m))}</td></tr>`).join('')}</tbody></table></div><p class="chart-note">From kills players recorded with the Drop Tables addon${S.me ? ', nearest your level first' : ''}. Chance is per kill. Open a mob for everything it drops.</p>`;
      } else if (whereOf(id)) {
        el.innerHTML = `<h3>Where to farm it</h3><p class="detail__where">${esc(whereOf(id))}.</p><p class="chart-note">Classic zones; no WoW Forever drops recorded yet. Wowhead has the current list.</p>`;
      }
    });
    const [listings, hist, index] = await Promise.all([shard('listings', id), shard('history', id), areaFile('index')]);
    const hs = S.meta.areas.find(a => a.id === S.area).houses;
    const stats = index[id] || {};
    const statsRows = hs.filter(h => h.listings).map(h => {
      const s = stats[h.id];
      return `<tr><td>${houseTag(h.id)}</td><td class="r hide-sm">${s ? s[0] : 0}</td><td class="r">${s ? s[1].toLocaleString('en-US') : 0}</td><td class="r">${s && s[2] ? money(s[2]) : '<span class="muted">none</span>'}</td><td class="r">${s && s[3] ? money(s[3]) : '<span class="muted">none</span>'}</td><td class="r hide-sm">${spdCell(s ? s[4] : null)}</td></tr>`;
    }).join('');
    const lrows = (listings || []).filter(l => S.faction === 'all' || house(l[0]).faction === S.faction).sort((a, b) => (a[1] || Infinity) - (b[1] || Infinity)).slice(0, 150).map(l =>
      `<tr><td>${houseTag(l[0])}</td><td class="r">${l[1] ? money(l[1]) : '<span class="muted">bid only</span>'}</td><td class="r">${l[2].toLocaleString('en-US')}</td><td class="r hide-sm">${l[4] ? money(l[4]) : ''}</td><td>${TIME_LEFT[l[5]] || ''}</td></tr>`).join('');
    body.querySelector('.skeleton').outerHTML = `
      <h3>Your ruleset right now</h3>
      <div class="table-wrap"><table><thead><tr><th scope="col">House</th><th scope="col" class="r hide-sm">Listings</th><th scope="col" class="r">Qty</th><th scope="col" class="r">Lowest</th><th scope="col" class="r">Market</th><th scope="col" class="r hide-sm">Sold a day</th></tr></thead><tbody>${statsRows}</tbody></table></div>
      <h3>Market price over time</h3>${chart(hist, hs)}
      ${itemTiming(hist?.T)}
      <h3>Listings, cheapest first</h3>
      ${lrows ? `<div class="table-wrap"><table><thead><tr><th scope="col">House</th><th scope="col" class="r">Each</th><th scope="col" class="r">Qty</th><th scope="col" class="r hide-sm">Bid</th><th scope="col">Time left</th></tr></thead><tbody>${lrows}</tbody></table></div>` : '<p class="muted">No listings on your ruleset right now.</p>'}`;
  } catch (e) {
    body.querySelector('.skeleton').outerHTML = stateBox('error', 'Couldn\'t load this item\'s listings', `${e.message}. The site may be mid-update; try again in a moment.`, `<button type="button" class="btn btn--primary" data-open="${id}">Try again</button>`);
  }
}
function chart(hist, hs) {
  const series = hs.map(h => ({ h, pts: (hist?.[h.id] || []).filter(p => p[1] > 0) })).filter(s => s.pts.length);
  const total = series.reduce((n, s) => n + s.pts.length, 0);
  if (!series.length || total < 2 || series.every(s => s.pts.length < 2)) {
    return `<p class="muted">History builds up with every hourly update. ${total ? 'Each house has one reading of this item so far, so the' : 'There are no readings of this item yet; the'} chart appears after the next update.</p>`;
  }
  const W = 600, H = 180, P = { l: 8, r: 64, t: 10, b: 22 };
  const xs = series.flatMap(s => s.pts.map(p => p[0])), ys = series.flatMap(s => s.pts.map(p => p[1]));
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = 0, y1 = Math.max(...ys) * 1.1;
  const X = t => P.l + (x1 === x0 ? 0 : (t - x0) / (x1 - x0)) * (W - P.l - P.r);
  const Y = v => P.t + (1 - (v - y0) / (y1 - y0)) * (H - P.t - P.b);
  const ticks = [0.25, 0.5, 0.75, 1].map(f => y1 * f);
  const grid = ticks.map(v => `<line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${W - P.r + 6}" y="${Y(v) + 4}">${moneyText(v)}</text>`).join('');
  const lines = series.map(s => `<polyline class="line line--${s.h.faction}" points="${s.pts.map(p => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ')}"/>`).join('');
  const fmt = t => new Date(t * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric' });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Market price over time by house">${grid}${lines}
    <text x="${P.l}" y="${H - 4}">${fmt(x0)}</text><text x="${W - P.r}" y="${H - 4}" text-anchor="end">${fmt(x1)}</text></svg>
    <div class="legend">${series.map(s => `<span class="house house--${s.h.faction}">${FACTION_NAME[s.h.faction]}</span>`).join('')}</div>`;
}
function itemTiming(T) {
  if (!T) return '';
  const hrs = Array(24).fill(0);
  T.h.forEach((v, utc) => { hrs[localHour(utc)] += v; });
  const hourChart = bars(hrs, hrs.map((_, h) => fmtHour(h)), { title: 'Units sold per hour of the day', fmt: v => `${v.toFixed(1)} an hour` });
  const full = T.pn.every(n => n >= 2);
  const days = T.p.map((p, i) => p == null ? '' : `<tr><td>${DAYS[i]}</td><td class="r">${pctText(p - 1)}</td><td class="r">${T.d[i] ? T.d[i].toFixed(1) : '<span class="muted">none seen</span>'}</td></tr>`).join('');
  return `<h3>When it sells</h3>${hourChart || '<p class="muted">No sales of this item measured yet.</p>'}
    ${days ? `<div class="table-wrap"><table><thead><tr><th scope="col">Day</th><th scope="col" class="r">Price against its week</th><th scope="col" class="r">Sold a day</th></tr></thead><tbody>${days}</tbody></table></div>${full ? '' : '<p class="chart-note">Some days have only one reading so far; treat this as a first look.</p>'}` : ''}`;
}
function closeItem() {
  $('#drawer').hidden = true;
  S.lastFocus?.focus?.();
}

// ---------- events ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('is-on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('is-on'), 2600);
}
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('Copy failed: your browser blocked the clipboard'); }
}
function toggleWatch(id) {
  if (id in S.watch) delete S.watch[id]; else S.watch[id] = { target: null };
  store.set('bh.watch', S.watch);
  document.querySelectorAll(`[data-watch="${id}"]`).forEach(b => { const on = id in S.watch; b.setAttribute('aria-pressed', on); b.setAttribute('aria-label', `${on ? 'Remove from' : 'Add to'} watchlist`); });
  toast(id in S.watch ? `Watching ${item(id).name}` : `Stopped watching ${item(id).name}`);
}

document.addEventListener('click', e => {
  const t = e.target.closest('button, a');
  if (!t) { if (e.target.id === 'drawer') closeItem(); return; }
  if (t.dataset.chip) { S.params.set(t.dataset.chip, t.dataset.v); S.limit = PAGE; writeHash(); render(); return; }
  if (t.dataset.mob) { openMob(+t.dataset.mob); return; }
  if (t.dataset.open) { openItem(+t.dataset.open); return; }
  if ('me' in t.dataset || t.id === 'me-btn') { openMe(); return; }
  if (t.id === 'me-clear') { S.me = null; store.set('bh.me', null); $('#me-btn').textContent = meLabel(); updateAllLabel(); closeItem(); toast('Forgot your character'); render(); return; }
  if (t.dataset.watch) { toggleWatch(+t.dataset.watch); if (S.tab === 'watch' && !t.closest('#drawer')) render(); return; }
  if (t.dataset.copy) { const n = item(+t.dataset.copy).name; copy(n, `Copied “${n}”`); return; }
  if (t.dataset.sort) {
    const tab = TABS[S.tab]; const cur = S.params.get('sort') || tab.sort.key;
    const dir = cur === t.dataset.sort ? -(+(S.params.get('dir_') || tab.sort.dir)) : (t.dataset.sort === 'name' ? 1 : -1);
    S.params.set('sort', t.dataset.sort); S.params.set('dir_', dir); writeHash(); render(); return;
  }
  if (t.id === 'show-more') { S.limit += PAGE; render(); return; }
  if (t.id === 'reset-filters' || t.id === 'reset-filters-2') { S.params = new URLSearchParams(); writeHash(); S.limit = PAGE; render(); return; }
  if (t.id === 'retry') { S.deals.clear(); S.index.clear(); render(); return; }
  if (t.id === 'drawer-close') { closeItem(); return; }
  if (t.id === 'export-list') {
    const tab = TABS[S.tab];
    const names = [...new Set(tab?.exportNames ? tab.exportNames(S.rows || []) : (S.rows || []).slice(0, 300).map(d => item(d.i).name))];
    if (!names.length) { toast('Nothing to copy'); return; }
    copy(`Goldsmith^${names.map(n => `"${n}"`).join('^')}`, `Copied ${names.length} items. In game: Auctionator, Shopping, Import.`);
    return;
  }
  if (t.closest('#faction') && t.dataset.f) {
    S.faction = t.dataset.f; store.set('bh.faction', S.faction);
    document.querySelectorAll('#faction button').forEach(b => b.setAttribute('aria-checked', b === t));
    S.limit = PAGE; render(); return;
  }
  if (t.matches('#tabs a')) { S.limit = PAGE; }
});

let debounce;
document.addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.p) {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      const v = el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value;
      S.params.set(el.dataset.p, v); S.limit = PAGE; writeHash();
      if (el.dataset.p === 'kph' && +v > 0) store.set('bh.kph', +v);
      const pos = el.selectionStart, key = el.dataset.p;
      render().then(() => { const again = document.querySelector(`[data-p="${key}"]`); if (again && el.type !== 'checkbox' && el.tagName === 'INPUT') { again.focus(); try { again.setSelectionRange(pos, pos); } catch { /* number inputs */ } } });
    }, el.tagName === 'SELECT' || el.type === 'checkbox' ? 0 : 300);
  }
  if (el.dataset.target) {
    const id = +el.dataset.target; const g = parseFloat(el.value);
    S.watch[id] = { target: g > 0 ? Math.round(g * 10000) : null }; store.set('bh.watch', S.watch);
  }
  if (el.id === 'search') {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      const q = el.value.trim();
      if (!q) return;
      S.tab = 'search'; S.params = new URLSearchParams({ q }); writeHash(); render();
    }, 250);
  }
});
document.addEventListener('submit', e => { if (e.target.id === 'me-form') { e.preventDefault(); saveMe(e.target); } });
document.addEventListener('change', e => { if (e.target.dataset.target && S.tab === 'watch') render(); });
$('#search-form').addEventListener('submit', e => { e.preventDefault(); const q = $('#search').value.trim(); if (q) { S.tab = 'search'; S.params = new URLSearchParams({ q }); writeHash(false); render(); } });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#drawer').hidden) closeItem();
  if (e.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); $('#search').focus(); }
});
window.addEventListener('hashchange', () => { S.limit = PAGE; if (!$('#drawer').hidden) $('#drawer').hidden = true; render(); });
$('#area').addEventListener('change', e => { S.area = +e.target.value; store.set('bh.ruleset', rulesetName(S.meta.areas.find(a => a.id === S.area))); S.limit = PAGE; updateCounts(); render(); });

function updateCounts() {
  const c = S.meta.areas.find(x => x.id === S.area).counts || {};
  // Counts would cover every house while the lists show only yours, so the tabs carry none.
  const n = {}; void c;
  document.querySelectorAll('#tabs a').forEach(link => {
    link.querySelector('.count')?.remove();
    const v = n[link.dataset.tab];
    if (v != null) link.insertAdjacentHTML('beforeend', `<span class="count">${v >= 1000 ? Math.floor(v / 100) / 10 + 'k' : v}</span>`);
  });
}

// ---------- boot ----------
async function boot() {
  try {
    [S.meta, S.items] = await Promise.all([getJson('meta.json'), getJson('items.json')]);
  } catch (e) {
    setIntro('Gold making for WoW Forever', 'The data files are missing.');
    view().setAttribute('aria-busy', 'false');
    view().innerHTML = stateBox('error', 'No auction data yet', `Run "npm run build" to fetch the auction houses (${e.message}).`, '<button type="button" class="btn btn--primary" onclick="location.reload()">Reload</button>');
    return;
  }
  for (const a of S.meta.areas) for (const h of a.houses) S.houses.set(h.id, { ...h, area: a.id });
  const areas = S.meta.areas.map(a => ({ ...a, total: a.houses.reduce((s, h) => s + h.listings, 0) }));
  // Default to PvP; remember the ruleset by name.
  const saved = store.get('bh.ruleset', 'PvP');
  const pick = areas.find(a => rulesetName(a) === saved && a.total) || areas.find(a => rulesetName(a) === 'PvP' && a.total) || [...areas].sort((a, b) => b.total - a.total)[0];
  S.area = pick.id;
  const order = ['PvP', 'Normal', 'RP-PvP', 'RP', 'Hardcore'];
  $('#area').innerHTML = [...areas].sort((a, b) => order.indexOf(rulesetName(a)) - order.indexOf(rulesetName(b))).map(a => `<option value="${a.id}"${a.id === S.area ? ' selected' : ''}${a.total ? '' : ' disabled'}>${rulesetName(a)}${a.total ? `, ${Math.round(a.total / 1000)}k listings` : ', not open yet'}</option>`).join('');
  S.faction = store.get('bh.faction', 'all');
  document.querySelectorAll('#faction button').forEach(b => b.setAttribute('aria-checked', b.dataset.f === S.faction));
  $('#scope').textContent = `WoW Forever, ${S.meta.region}`;
  $('#me-btn').textContent = meLabel();
  updateAllLabel();
  $('#freshness').textContent = `Auction snapshot from ${new Date(S.meta.snapshot * 1000).toLocaleString()} (${ago(S.meta.snapshot)}). History: ${S.meta.historySnapshots} snapshot${S.meta.historySnapshots === 1 ? '' : 's'} since ${new Date(S.meta.historyFrom * 1000).toLocaleDateString()}.`;
  updateCounts();
  render();
}
boot();
