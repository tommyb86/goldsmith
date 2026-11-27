// Bargain Hunter: reads the static JSON in ./data and renders the deal ledgers.
const DATA = './data';
const PAGE = 100;
const TIME_LEFT = ['under 30m', '30m to 2h', '2h to 8h', '8h to 24h'];
const FACTION_NAME = { alliance: 'Alliance', horde: 'Horde', blackwater: 'Blackwater' };
const QUALITY_NAME = ['Poor', 'Common', 'Uncommon', 'Rare', 'Epic', 'Legendary'];
const SOURCE_NAME = { own: 'this house', region: 'other areas', hist: 'its 7-day history' };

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
};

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
  const cache = kind === 'deals' ? S.deals : S.index;
  if (!cache.has(key)) cache.set(key, getJson(`area-${S.area}/${kind}.json`));
  return cache.get(key);
}
async function shard(kind, id) {
  const key = `${S.area}/${kind}/${id % S.meta.buckets}`;
  if (!S.shards.has(key)) S.shards.set(key, getJson(`area-${S.area}/${kind}/${id % S.meta.buckets}.json`).catch(() => ({})));
  return (await S.shards.get(key))[id];
}

// ---------- tabs ----------
const TABS = {
  vendor: {
    title: 'Buyouts under vendor price',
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
    title: 'Listings far below market',
    lead: 'Each listing is compared with the going rate on its own house, in the other areas and, once the site has a week of history, its own past. The lowest of those is the reference, so profit is on the cautious side.',
    filters: ['q', 'minProfit', 'minDisc', 'conf', 'quality', 'cls', 'group'],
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
      { key: 't', label: 'Time left', render: d => TIME_LEFT[d.t] || '', cls: 'hide-md' },
    ],
  },
  bids: {
    title: 'Cheap bids ending soon',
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
    title: 'Price gaps between houses',
    lead: 'The same item is cheaper on one house in your area than another. Buy the cheap stock and relist where it sells for more, priced just under the cheapest listing there and after that house\'s cut. Moving goods between Alliance and Horde needs a friend or an alt on the other side, or a trip through Blackwater.',
    filters: ['q', 'minProfit', 'route', 'quality', 'cls'],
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
    ],
    prep: d => ({ ...d, avg: d.cost / d.q, disc: 1 - d.cost / d.q / d.sell }),
  },
  movers: {
    title: 'Prices that moved',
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
    ],
    prep: d => ({ ...d, mag: Math.abs(d.change) }),
  },
};

// ---------- URL state ----------
function readHash() {
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  S.tab = path || 'vendor';
  S.params = new URLSearchParams(qs || '');
}
function writeHash(replace = true) {
  const qs = S.params.toString();
  const h = `#/${S.tab}${qs ? '?' + qs : ''}`;
  if (replace) history.replaceState(null, '', h); else location.hash = h;
}
const param = (k, tab = TABS[S.tab]) => S.params.get(k) ?? tab?.defaults?.[k] ?? '';

// ---------- filters ----------
function filterBar(tab, rows) {
  const parts = [];
  const f = tab.filters;
  const has = k => f.includes(k);
  if (has('q')) parts.push(`<label class="field"><span class="field__label">Name contains</span><input class="input" data-p="q" type="search" value="${esc(param('q'))}" placeholder="Any item"></label>`);
  if (has('minProfit')) parts.push(`<label class="field"><span class="field__label">Min profit (gold)</span><input class="input input--num" data-p="minProfit" type="number" min="0" step="0.1" value="${esc(param('minProfit'))}"></label>`);
  if (has('minDisc')) parts.push(`<label class="field"><span class="field__label">Min discount %</span><input class="input input--num" data-p="minDisc" type="number" min="0" max="99" step="5" value="${esc(param('minDisc'))}"></label>`);
  if (has('conf')) parts.push(`<label class="field"><span class="field__label">Reference backed by</span><select class="select" data-p="conf">
      <option value="1"${param('conf') === '1' ? ' selected' : ''}>1 source or more</option>
      <option value="2"${param('conf') === '2' ? ' selected' : ''}>2 sources or more</option>
      <option value="3"${param('conf') === '3' ? ' selected' : ''}>All 3 sources</option></select></label>`);
  if (has('kind')) parts.push(`<label class="field"><span class="field__label">Type</span><select class="select" data-p="kind">
      <option value="all">Buyouts and bids</option><option value="buyout"${param('kind') === 'buyout' ? ' selected' : ''}>Buyouts only</option><option value="bid"${param('kind') === 'bid' ? ' selected' : ''}>Bids only</option></select></label>`);
  if (has('route')) parts.push(`<label class="field"><span class="field__label">Route</span><select class="select" data-p="route">
      <option value="all">Any route</option><option value="neutral"${param('route') === 'neutral' ? ' selected' : ''}>Through Blackwater</option><option value="cross"${param('route') === 'cross' ? ' selected' : ''}>Alliance and Horde</option></select></label>`);
  if (has('dir')) parts.push(`<label class="field"><span class="field__label">Direction</span><select class="select" data-p="dir">
      <option value="down"${param('dir') === 'down' ? ' selected' : ''}>Price drops</option><option value="up"${param('dir') === 'up' ? ' selected' : ''}>Price spikes</option><option value="all"${param('dir') === 'all' ? ' selected' : ''}>Both</option></select></label>`);
  if (has('quality')) parts.push(`<label class="field"><span class="field__label">Quality</span><select class="select" data-p="quality">
      <option value="">Any</option>${[1, 2, 3, 4].map(q => `<option value="${q}"${param('quality') === String(q) ? ' selected' : ''}>${QUALITY_NAME[q]} or better</option>`).join('')}</select></label>`);
  if (has('cls')) {
    const classes = new Map();
    for (const d of rows) { const it = item(d.i); if (it.className) classes.set(it.cls, it.className); }
    parts.push(`<label class="field"><span class="field__label">Category</span><select class="select" data-p="cls"><option value="">All</option>${[...classes].sort((a, b) => a[1].localeCompare(b[1])).map(([id, n]) => `<option value="${id}"${param('cls') === String(id) ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`);
  }
  if (has('group')) parts.push(`<label class="check"><input type="checkbox" data-p="group" ${param('group') === '1' ? 'checked' : ''}> Merge identical listings</label>`);
  parts.push('<span class="spacer"></span>');
  parts.push('<button type="button" class="btn btn--ghost" id="reset-filters">Reset</button>');
  parts.push('<button type="button" class="btn btn--primary" id="export-list" title="Copies the item names as an Auctionator shopping list">Copy shopping list</button>');
  return parts.join('');
}

function applyFilters(tab, rows) {
  const q = param('q').toLowerCase().trim();
  const minProfit = Math.round(+param('minProfit') * 10000) || 0;
  const quality = +param('quality') || 0;
  const cls = param('cls');
  const faction = S.faction;
  return rows.filter(d => {
    const it = item(d.i);
    if (q && !it.name.toLowerCase().includes(q)) return false;
    if (minProfit && (d.profit ?? Infinity) < minProfit) return false;
    if (quality && it.q < quality) return false;
    if (cls !== '' && String(it.cls) !== cls) return false;
    if (faction !== 'all') {
      const hs = tab.houseOf ? tab.houseOf(d) : [d.h];
      if (!hs.some(h => house(h).faction === faction)) return false;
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
  let deals;
  try { deals = await areaFile('deals'); } catch (e) { return showError(e); }
  let rows = (deals[S.tab] || []).map(d => tab.prep ? tab.prep(d) : d);
  filters.hidden = false;
  filters.innerHTML = filterBar(tab, rows);
  rows = applyFilters(tab, rows);
  if (tab.filters.includes('group') && param('group') === '1') rows = groupRows(rows);

  const sortKey = S.params.get('sort') || tab.sort.key;
  const dir = S.params.get('dir_') ? +S.params.get('dir_') : tab.sort.dir;
  const col = tab.columns.find(c => c.key === sortKey);
  const val = col?.sortVal || (d => d[sortKey] ?? 0);
  rows.sort((a, b) => { const x = val(a), y = val(b); return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir; });
  S.rows = rows;

  const totalCost = rows.reduce((s, d) => s + (d.cost ?? d.next ?? 0), 0);
  const totalProfit = rows.reduce((s, d) => s + (d.profit ?? 0), 0);
  const tally = S.tab === 'movers'
    ? [['Items moved', rows.length.toLocaleString('en-US')]]
    : [['Deals', rows.length.toLocaleString('en-US')], ['Cost to buy them all', money(totalCost, 'money--big')], ['Profit if all resold', money(totalProfit, 'money--big')]];
  setIntro(tab.title, tab.lead, tally);

  view().setAttribute('aria-busy', 'false');
  if (!rows.length) {
    const noHistory = S.tab === 'movers' && (S.meta.historySnapshots || 0) < 12;
    view().innerHTML = noHistory
      ? stateBox('empty', 'Not enough history yet', `Price movers compare today with the last seven days on each house. The site has ${S.meta.historySnapshots} hourly snapshot${S.meta.historySnapshots === 1 ? '' : 's'} so far; this fills in after about half a day.`)
      : stateBox('empty', 'Nothing matches these filters', 'Lower the minimum profit or discount, or widen the house and quality choices.', '<button type="button" class="btn btn--ghost" id="reset-filters-2">Reset filters</button>');
    return;
  }
  const shown = rows.slice(0, S.limit);
  const head = tab.columns.map(c => {
    const sorted = c.key === sortKey;
    const arrow = sorted ? `<svg class="arrow" viewBox="0 0 8 8" aria-hidden="true"><path d="${dir < 0 ? 'M0 2h8L4 7z' : 'M0 6h8L4 1z'}"/></svg>` : '';
    return `<th scope="col" class="${c.r ? 'r ' : ''}${c.cls || ''}"${sorted ? ` aria-sort="${dir < 0 ? 'descending' : 'ascending'}"` : ''}><button type="button" class="sort" data-sort="${c.key}">${c.label}${arrow}</button></th>`;
  }).join('') + '<th scope="col"><span class="visually-hidden">Actions</span></th>';
  const body = shown.map(d => `<tr>${tab.columns.map(c => `<td class="${c.r ? 'r ' : ''}${c.cls || ''}">${c.render(d)}</td>`).join('')}<td class="r">${rowActions(d.i)}</td></tr>`).join('');
  view().innerHTML = `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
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
  setIntro(q ? `Items matching “${q}”` : 'Look up an item', 'Lowest buyout on each house in your area. Open an item for every listing and its price history.');
  if (q.length < 2) { view().innerHTML = stateBox('empty', 'Type at least two letters', 'Search covers every item listed in your area right now.'); return; }
  loading();
  let index;
  try { index = await areaFile('index'); } catch (e) { return showError(e); }
  const needle = q.toLowerCase();
  const ids = Object.keys(index).map(Number).filter(id => item(id).name.toLowerCase().includes(needle))
    .sort((a, b) => item(a).name.length - item(b).name.length || item(a).name.localeCompare(item(b).name)).slice(0, 200);
  view().setAttribute('aria-busy', 'false');
  if (!ids.length) { view().innerHTML = stateBox('empty', 'Not on the auction house', `Nothing called “${q}” is listed in this area right now. Try part of the name.`); return; }
  view().innerHTML = `<div class="table-wrap"><table><thead>${summaryHead()}</thead><tbody>${ids.map(id => summaryRow(id, index[id])).join('')}</tbody></table></div>`;
}

async function renderWatch() {
  $('#filters').hidden = true;
  const ids = Object.keys(S.watch).map(Number);
  setIntro('Your watchlist', 'Star any item to keep an eye on it. Set a target price and the row lights up when a house in your area lists it at or under that price. Saved in this browser only.',
    [['Watching', ids.length], ['At or under target', '…']]);
  if (!ids.length) { view().setAttribute('aria-busy', 'false'); view().innerHTML = stateBox('empty', 'Nothing watched yet', 'Use the star on any deal or search result to add it here.', '<a class="btn btn--primary" href="#/snipe">Browse deals</a>'); return; }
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
  setIntro('Your watchlist', 'Star any item to keep an eye on it. Set a target price and the row lights up when a house in your area lists it at or under that price. Saved in this browser only.',
    [['Watching', ids.length], ['At or under target', hits]]);
  view().setAttribute('aria-busy', 'false');
  view().innerHTML = `<div class="table-wrap"><table><thead>${summaryHead('<th scope="col" class="r">Target</th><th scope="col"><span class="visually-hidden">Status</span></th>')}</thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function renderGuide() {
  $('#filters').hidden = true;
  setIntro('How the bargains are found', 'Every hour the site reads every listing on the WoW Forever PvP auction houses, then sorts the bargains into the tabs above.');
  view().setAttribute('aria-busy', 'false');
  view().innerHTML = `<div class="guide">
    <article><h2>Under vendor</h2><p>A buyout priced below what a vendor pays for the item. Buy it, right-click it into any merchant, and the profit is locked in. Bids under vendor price with under two hours left are listed too.</p></article>
    <article><h2>Under market</h2><p>The reference price is the lowest of up to three readings: the going rate on the same house without this listing, the median across the other areas, and the house's own 7-day history. The 35th percentile of listed stock, with silly prices trimmed, counts as the going rate.</p><p>Profit takes off the house's cut: 5% on Alliance and Horde, 15% on Blackwater. Listing deposits aren't included.</p></article>
    <article><h2>Ending bids</h2><p>Auctions with under two hours left, where the next bid (5% over the current one) is at least 30% under market. Someone can still outbid you.</p></article>
    <article><h2>House gaps</h2><p>The same item, cheaper on one house in your area than another. The sell price undercuts the cheapest listing there, never above the regional rate, and the quantity never exceeds what that house already lists.</p></article>
    <article><h2>Areas</h2><p>WoW Forever has no realms. Blizzard's API lists five sets of Alliance, Horde and Blackwater houses under the PvP ruleset; each set is one area here. Pick yours at the top: it's the one whose listings match what you see in game.</p></article>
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
  if (!TABS[S.tab] && !['search', 'watch', 'guide'].includes(S.tab)) S.tab = 'vendor';
  document.querySelectorAll('#tabs a').forEach(a => {
    if (a.dataset.tab === S.tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (S.tab === 'search') return renderSearch();
  if (S.tab === 'watch') return renderWatch();
  if (S.tab === 'guide') return renderGuide();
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
    <div class="detail__actions">${it.sp ? `<span class="tag">Vendor pays ${moneyText(it.sp)}</span>` : '<span class="tag">No vendor price</span>'}${rowActions(id)}</div>
    <div class="skeleton" aria-hidden="true"><div></div><div></div><div></div></div></div>`;
  drawer.querySelector('.drawer__panel').focus();
  try {
    const [listings, hist, index] = await Promise.all([shard('listings', id), shard('history', id), areaFile('index')]);
    const hs = S.meta.areas.find(a => a.id === S.area).houses;
    const stats = index[id] || {};
    const statsRows = hs.filter(h => h.listings).map(h => {
      const s = stats[h.id];
      return `<tr><td>${houseTag(h.id)}</td><td class="r">${s ? s[0] : 0}</td><td class="r">${s ? s[1].toLocaleString('en-US') : 0}</td><td class="r">${s && s[2] ? money(s[2]) : '<span class="muted">none</span>'}</td><td class="r">${s && s[3] ? money(s[3]) : '<span class="muted">none</span>'}</td></tr>`;
    }).join('');
    const lrows = (listings || []).filter(l => S.faction === 'all' || house(l[0]).faction === S.faction).sort((a, b) => (a[1] || Infinity) - (b[1] || Infinity)).slice(0, 150).map(l =>
      `<tr><td>${houseTag(l[0])}</td><td class="r">${l[1] ? money(l[1]) : '<span class="muted">bid only</span>'}</td><td class="r">${l[2].toLocaleString('en-US')}</td><td class="r hide-sm">${l[4] ? money(l[4]) : ''}</td><td>${TIME_LEFT[l[5]] || ''}</td></tr>`).join('');
    body.querySelector('.skeleton').outerHTML = `
      <h3>This area right now</h3>
      <div class="table-wrap"><table><thead><tr><th scope="col">House</th><th scope="col" class="r">Listings</th><th scope="col" class="r">Qty</th><th scope="col" class="r">Lowest</th><th scope="col" class="r">Market</th></tr></thead><tbody>${statsRows}</tbody></table></div>
      <h3>Market price over time</h3>${chart(hist, hs)}
      <h3>Listings, cheapest first</h3>
      ${lrows ? `<div class="table-wrap"><table><thead><tr><th scope="col">House</th><th scope="col" class="r">Each</th><th scope="col" class="r">Qty</th><th scope="col" class="r hide-sm">Bid</th><th scope="col">Time left</th></tr></thead><tbody>${lrows}</tbody></table></div>` : '<p class="muted">No listings in this area right now.</p>'}`;
  } catch (e) {
    body.querySelector('.skeleton').outerHTML = stateBox('error', 'Couldn\'t load this item', e.message);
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
  if (t.dataset.open) { openItem(+t.dataset.open); return; }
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
    const names = [...new Set((S.rows || []).slice(0, 300).map(d => item(d.i).name))];
    if (!names.length) { toast('Nothing to copy'); return; }
    copy(`Bargain Hunter^${names.map(n => `"${n}"`).join('^')}`, `Copied ${names.length} items. In game: Auctionator, Shopping, Import.`);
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
document.addEventListener('change', e => { if (e.target.dataset.target && S.tab === 'watch') render(); });
$('#search-form').addEventListener('submit', e => { e.preventDefault(); const q = $('#search').value.trim(); if (q) { S.tab = 'search'; S.params = new URLSearchParams({ q }); writeHash(false); render(); } });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#drawer').hidden) closeItem();
  if (e.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); $('#search').focus(); }
});
window.addEventListener('hashchange', () => { S.limit = PAGE; if (!$('#drawer').hidden) $('#drawer').hidden = true; render(); });
$('#area').addEventListener('change', e => { S.area = +e.target.value; store.set('bh.area', S.area); S.limit = PAGE; updateCounts(); render(); });

function updateCounts() {
  const a = S.meta.areas.find(x => x.id === S.area);
  document.querySelectorAll('#tabs a').forEach(link => {
    const n = a.counts?.[link.dataset.tab];
    link.querySelector('.count')?.remove();
    if (n != null) link.insertAdjacentHTML('beforeend', `<span class="count">${n >= 1000 ? Math.floor(n / 100) / 10 + 'k' : n}</span>`);
  });
}

// ---------- boot ----------
async function boot() {
  try {
    [S.meta, S.items] = await Promise.all([getJson('meta.json'), getJson('items.json')]);
  } catch (e) {
    setIntro('Bargains on the auction house', 'The data files are missing.');
    view().setAttribute('aria-busy', 'false');
    view().innerHTML = stateBox('error', 'No auction data yet', `Run "npm run build" to fetch the auction houses (${e.message}).`, '<button type="button" class="btn btn--primary" onclick="location.reload()">Reload</button>');
    return;
  }
  for (const a of S.meta.areas) for (const h of a.houses) S.houses.set(h.id, { ...h, area: a.id });
  const areas = S.meta.areas.map(a => ({ ...a, total: a.houses.reduce((s, h) => s + h.listings, 0) }));
  const biggest = [...areas].sort((a, b) => b.total - a.total)[0];
  const saved = store.get('bh.area', null);
  S.area = areas.some(a => a.id === saved && a.total) ? saved : biggest.id;
  $('#area').innerHTML = areas.map(a => `<option value="${a.id}"${a.id === S.area ? ' selected' : ''}${a.total ? '' : ' disabled'}>Area ${a.id}, ${a.total ? `${Math.round(a.total / 1000)}k listings` : 'empty'}</option>`).join('');
  S.faction = store.get('bh.faction', 'all');
  document.querySelectorAll('#faction button').forEach(b => b.setAttribute('aria-checked', b.dataset.f === S.faction));
  $('#scope').textContent = `WoW Forever, ${S.meta.region} ${S.meta.ruleset.name}`;
  $('#freshness').textContent = `Auction snapshot from ${new Date(S.meta.snapshot * 1000).toLocaleString()} (${ago(S.meta.snapshot)}). History: ${S.meta.historySnapshots} snapshot${S.meta.historySnapshots === 1 ? '' : 's'} since ${new Date(S.meta.historyFrom * 1000).toLocaleDateString()}.`;
  updateCounts();
  render();
}
boot();
