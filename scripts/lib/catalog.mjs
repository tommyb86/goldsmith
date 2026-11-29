// Item catalog: names, quality, class, vendor sell price and icon for every item seen on the AH.
// Cached in store/catalog.json so each run only looks up items it hasn't seen before.
import fs from 'node:fs';
import path from 'node:path';
import { api, pool, en, STATIC, REGION } from './blizzard.mjs';

const QUALITY = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5, ARTIFACT: 6, HEIRLOOM: 7 };

function slim(d) {
  return {
    n: en(d.name),
    q: QUALITY[d.quality?.type] ?? 1,
    c: d.item_class?.id ?? -1,
    cn: en(d.item_class?.name),
    sn: en(d.item_subclass?.name),
    sp: d.sell_price ?? 0,
    pp: Math.round((d.purchase_price ?? 0) / (d.purchase_quantity || 1)),
    l: d.level ?? 0,
    rl: d.required_level ?? 0,
    st: d.is_stackable ? 1 : 0,
    m: d.media?.id ?? d.id,
  };
}

export class Catalog {
  constructor(storeDir) {
    this.file = path.join(storeDir, 'catalog.json');
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.items = j.items || {};
      this.icons = j.icons || {};
    } catch { this.items = {}; this.icons = {}; }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ items: this.items, icons: this.icons }));
  }

  get(id) { return this.items[id] || null; }

  icon(id) {
    const it = this.items[id];
    const fid = it && this.icons[it.m];
    return fid || 134400; // question-mark icon
  }

  static iconUrl(fid) { return `https://render.worldofwarcraft.com/${'forever'}-${REGION()}/icons/56/${fid}.jpg`; }

  // Make sure every id in `ids` is known. Uses ranged search (1000 ids per call) for speed.
  async ensure(ids, log = console.log) {
    // Items cached before the buy price was recorded (no `pp`) are looked up again.
    const missing = [...new Set(ids)].filter(id => !(id in this.items) || (this.items[id].pp === undefined && !this.items[id].unknown));
    if (!missing.length) return;
    const buckets = [...new Set(missing.map(id => Math.floor(id / 1000)))];
    log(`catalog: looking up ${missing.length} new items in ${buckets.length} id ranges`);
    await pool(buckets, 8, async b => {
      const range = `[${b * 1000},${b * 1000 + 999}]`;
      const base = { namespace: STATIC(), locale: 'en_US', id: range, orderby: 'id', _pageSize: 1000 };
      for (let page = 1; ; page++) {
        const { data } = await api('/data/wow/search/item', { ...base, _page: page });
        for (const r of data.results || []) this.items[r.data.id] = slim(r.data);
        if (page >= (data.pageCount || 1)) break;
      }
      for (let page = 1; ; page++) {
        const { data } = await api('/data/wow/search/media', { ...base, tags: 'item', _page: page });
        for (const r of data.results || []) {
          const icon = r.data.assets?.find(a => a.key === 'icon');
          if (icon) this.icons[r.data.id] = icon.file_data_id;
        }
        if (page >= (data.pageCount || 1)) break;
      }
    });
    // A few AH items are missing from the Forever item tables; fall back to the single-item endpoints.
    const still = missing.filter(id => !(id in this.items));
    if (still.length) log(`catalog: ${still.length} items not in search, trying direct lookup`);
    await pool(still, 10, async id => {
      for (const ns of [STATIC(), `static-classic1x-${REGION()}`]) {
        try {
          const { data } = await api(`/data/wow/item/${id}`, { namespace: ns, locale: 'en_US' });
          this.items[id] = slim(data);
          return;
        } catch { /* try next */ }
      }
      this.items[id] = { n: `Item #${id}`, q: 1, c: -1, cn: '', sn: '', sp: 0, pp: 0, l: 0, rl: 0, st: 0, m: id, unknown: 1 };
    });
    this.save();
  }
}
