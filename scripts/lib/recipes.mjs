// Profession recipes (reagents in, item out) from the Game Data API, cached in store/recipes.json.
// The cache is refetched when Blizzard bumps the static namespace (a game patch).
import fs from 'node:fs';
import path from 'node:path';
import { api, pool, en, STATIC } from './blizzard.mjs';

// Reagents sold by vendors in unlimited supply. The API gives every item a buy price, but not
// whether anyone sells it, so this list is kept by hand. Cost = purchase price / purchase quantity.
export const VENDOR_REAGENTS = new Set([
  159, 1179, 2320, 2321, 2324, 2325, 2604, 2605, 2678, 2692, 2880, 3371, 3372, 3466, 3713, 3857,
  4289, 4291, 4340, 4341, 4342, 4399, 4400, 4470, 6217, 6260, 6261, 8343, 8925, 10290, 11291,
  14341, 17194, 17196, 18256,
]);

// Crafts on a daily cooldown (transmutes, Mooncloth) can't be repeated at will, so their output
// is never priced as "craft it yourself" when it's someone else's reagent.
export const isCooldown = r => /^Transmute/i.test(r.n) || r.c === 14342;

export async function loadRecipes(storeDir, log = console.log) {
  const file = path.join(storeDir, 'recipes.json');
  let cached = null;
  try { cached = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }

  const { data: idx } = await api('/data/wow/profession/index', { namespace: STATIC(), locale: 'en_US' });
  const ns = (idx._links?.self?.href || '').match(/namespace=([^&]+)/)?.[1] || STATIC();
  if (cached?.ns === ns && cached.recipes?.length) return cached.recipes;

  log(`recipes: fetching every profession for ${ns}`);
  const refs = [];
  await pool(idx.professions || [], 4, async p => {
    const { data: prof } = await api(`/data/wow/profession/${p.id}`, { namespace: STATIC(), locale: 'en_US' });
    for (const tier of prof.skill_tiers || []) {
      const { data: t } = await api(`/data/wow/profession/${p.id}/skill-tier/${tier.id}`, { namespace: STATIC(), locale: 'en_US' });
      for (const cat of t.categories || []) {
        for (const r of cat.recipes || []) refs.push({ id: r.id, p: en(prof.name), cat: en(cat.name) });
      }
    }
  });
  log(`recipes: ${refs.length} recipes, fetching details`);

  const recipes = (await pool(refs, 10, async ref => {
    try {
      const { data: r } = await api(`/data/wow/recipe/${ref.id}`, { namespace: STATIC(), locale: 'en_US' });
      const made = r.crafted_item || r.alliance_crafted_item || r.horde_crafted_item;
      if (!made || !r.reagents?.length) return null; // enchants and the like make no item
      const cq = r.crafted_quantity || {};
      return {
        id: r.id, n: en(r.name), p: ref.p, cat: ref.cat,
        c: made.id, cq: cq.value ?? ((cq.minimum ?? 1) + (cq.maximum ?? cq.minimum ?? 1)) / 2,
        r: r.reagents.map(x => [x.reagent.id, x.quantity]),
      };
    } catch { return null; }
  })).filter(Boolean);

  fs.mkdirSync(storeDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ns, recipes }));
  log(`recipes: ${recipes.length} make an item`);
  return recipes;
}
