# Goldsmith

Gold making for **WoW Forever, US**. Every hour it reads every listing on every auction house through
Blizzard's Game Data API and works out what to craft, what to farm, what to flip and when to sell:

The site has five sections: **Home** (the best move in each section, fitted to your character), **Craft**,
**Farm** (Mobs, Gathering, Find an item), **Flip** (under market, under vendor, ending bids, between houses, in
one list) and **Sell** (selling above usual, Timing, Watchlist). Your character (level, faction, professions,
saved in the browser) keeps suggestions to what you can do, on your houses and out of enemy zones.

- **Under vendor**: buyouts (and bids ending soon) below what a vendor pays. Guaranteed profit.
- **Under market**: listings at least 30% below the going rate. The reference is the lowest of the same
  house without that listing, the median of the other areas, and the house's own 7-day history,
  so profit (after the 5% or 15% AH cut) is on the cautious side.
- **Ending bids**: auctions with under 2h left where the next bid is well under market.
- **House gaps**: the same item cheaper on one house in your area than another (Alliance, Horde,
  Blackwater). Sell price undercuts the cheapest listing there and quantity is capped at what that
  house already lists.
- **Crafting**: every profession recipe from the API, priced per house. Materials cost the cheapest of
  the AH, a vendor, or crafting them yourself (cooldown crafts such as transmutes and Mooncloth are
  never assumed); the result sells just under the cheapest listing, capped at 120% of the other areas'
  price, or to a vendor if that pays more.
- **Farming**: herbs, ore, leather, cloth, meat, elemental and enchanting mats ranked by gold traded a day.
- **Mobs**: steady gold per kill for every mob players have recorded, at your level: coins plus each drop of 1% or
  more at its lowest going rate on your ruleset (grey items at vendor price, gear at 60%), with skinning if
  you have it. Rarer drops are shown apart. Each mob has its level, zone and the busiest kill spot.
- **Where it drops**: every item panel and the Farm tab list the mobs that actually drop it, nearest your level.
- **Loot finder**: every item mobs drop, with the best mob to farm it (by gold an hour), searchable by item or mob
  and filterable by level, zone, recorded kills and chance. Click any mob for its full drop table, gold per
  kill and per hour (at your kills-an-hour setting), and the Skinning skill it needs.
- **Sold a day** on every deal: each snapshot is compared with the last. An auction that disappears with
  2h or more left was bought (or cancelled), and a shrunk stack was partly bought. It's a floor, best used
  to compare items.
- **When to sell**: gold spent per hour and per weekday in your area, plus items whose price depends on
  the day (needs about two weeks of history).
- **Price movers**: items far off their own 7-day typical price (fills in after about 12 hours of history).
- **Item lookup** with every listing and a price-history chart, and a **watchlist** with target prices
  (saved in your browser).

## How the API is shaped for WoW Forever

WoW Forever has no realms. The API exposes `ruleset/{id}/auctions` in the `dynamic-forever-us`
namespace instead of connected realms. Every ruleset lists the same 15 auction houses, in
5 sets of Alliance, Horde and Blackwater, and returns the same data for each. Each set is one ruleset's
economy: by Alliance house id, 110 PvP, 111 Normal, 112 Hardcore (empty until it opens), 119 RP and
123 RP-PvP. That mapping comes from the community, not the API. The site defaults to PvP and remembers
your choice.

## Hosting: GitHub Pages plus a scheduled GitHub Action

There's no server. `.github/workflows/update.yml` checks every 10 minutes whether Blizzard has published a
new snapshot (they do about once an hour), and only then:

1. restores the item catalog, recipes, price and sales history and the previous snapshot's auction ids
   from the `data` branch,
2. runs `scripts/build.mjs` (about 330 MB of auction JSON per run, crunched in under a minute),
3. force-pushes the updated history back to `data` (one commit, so the repo doesn't grow),
4. deploys `site/` (HTML plus the generated JSON) to GitHub Pages.

Setup once:

1. Create a Blizzard API client at https://develop.battle.net/access/clients.
2. In the GitHub repo, go to Settings, then Secrets and variables, then Actions, and add
   `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET`.
3. In Settings, then Pages, set Source to **GitHub Actions**.
4. Run the workflow once from the Actions tab (or push to `main`).

A Cloudflare Worker isn't a good fit here: each refresh parses about 330 MB of JSON, well past a
Worker's 128 MB memory limit.

## Run locally

Needs Node 20 or newer. No npm install.

```sh
cp .env.example .env    # add BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET (or a BLIZZARD_TOKEN)
npm run build           # writes site/data/ and store/
npm run serve           # http://localhost:5173
```

The first build takes about two minutes, because it looks up every item's name, vendor price and icon
once and caches them in `store/catalog.json`. After that it takes about ten seconds.

## Drop data and licence

Mob drops, levels and kill spots come from [Drop Tables](https://github.com/valcheffnet/DropTables), a WoW Forever
addon whose players pool what they loot. Its database is shared under CC BY-SA 4.0 ("Drop Tables contributors"),
so the files built from it (`site/data/sources.json` and each ruleset's `mobs.json`) are CC BY-SA 4.0 too.
Zone names come from WoW Forever's own UiMap table via [wago.tools](https://wago.tools).

## Caveats

- Data is up to an hour old; the best snipes may already be gone.
- About 280 items listed on the AH (mostly new Forever items) aren't in the item API yet and show as
  `Item #id`.
- Random-enchant gear is priced per enchant, but the API doesn't give the enchant's name.
- Listing deposits aren't included in profit figures.
- The vendor-sold reagent list (thread, vials, flux, dyes, spices) is kept by hand in
  `scripts/lib/recipes.mjs`, because the API gives every item a buy price but not whether a vendor sells it.
- Profession skill requirements aren't in the recipe API, so the crafting tab can list recipes you can't make yet.

## Timed updates (Cloudflare Worker)

GitHub's own schedule barely fires on this repo, so `worker/` is a Cloudflare Worker that starts
the update workflow every 10 minutes. Its runs skip when Blizzard's snapshot hasn't changed.

1. On GitHub (as tommyb86): Settings, Developer settings, Fine-grained tokens. Repository access:
   only `tommyb86/goldsmith`. Permissions: Actions, read and write. Nothing else.
2. In `worker/`: `npx wrangler login`, then `npx wrangler deploy`, then
   `npx wrangler secret put GITHUB_TOKEN` and paste the token.

Check it under the Worker's logs in the Cloudflare dashboard, or in the repo's Actions tab
(runs show as "workflow_dispatch").
