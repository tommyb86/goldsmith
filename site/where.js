// Where to farm the main gathered materials: classic (vanilla) zones, kept by hand because
// Blizzard's API has no loot or gathering data. WoW Forever has changed and added zones, so these
// are a starting point; Wowhead's Forever item page has the full drop and gather lists.
// Keyed by item name in lower case.

const LEATHER = {
  light: 'Elwynn Forest, Dun Morogh, Durotar, Mulgore, Teldrassil, Tirisfal Glades (beasts level 5 to 15)',
  medium: 'The Barrens, Loch Modan, Westfall, Silverpine Forest, Darkshore (beasts 15 to 25)',
  heavy: 'Hillsbrad Foothills, Arathi Highlands, Thousand Needles, northern Stranglethorn Vale, Desolace (beasts 25 to 35)',
  thick: 'southern Stranglethorn Vale, Badlands, Swamp of Sorrows, Dustwallow Marsh, Feralas, The Hinterlands (beasts 35 to 45)',
  rugged: "Un'Goro Crater, Winterspring, Burning Steppes, Eastern Plaguelands, Silithus (beasts 48 to 60)",
};
const ORE = {
  copper: 'Durotar, Elwynn Forest, Dun Morogh, Westfall, The Barrens, Loch Modan, Darkshore',
  tin: 'Wetlands, Redridge Mountains, Hillsbrad Foothills, Ashenvale, Stonetalon Mountains, The Barrens',
  iron: 'Arathi Highlands, Stranglethorn Vale, Desolace, Thousand Needles, Alterac Mountains, Badlands',
  mithril: 'Badlands, Searing Gorge, The Hinterlands, Tanaris, Felwood, Azshara',
  thorium: "Un'Goro Crater, Winterspring, Burning Steppes, Eastern Plaguelands, Silithus",
};
const CLOTH = {
  linen: 'Humanoids level 5 to 15: Defias in Elwynn Forest and Westfall, quilboar in Durotar and The Barrens',
  wool: 'Humanoids level 15 to 25: Defias in Westfall, gnolls in Redridge Mountains, quilboar in The Barrens, Hillsbrad Foothills',
  silk: 'Humanoids level 25 to 35: Syndicate in Hillsbrad Foothills and Arathi Highlands, trolls in northern Stranglethorn Vale, centaurs in Desolace',
  mageweave: 'Humanoids level 35 to 50: pirates in southern Stranglethorn Vale, Tanaris, Badlands, trolls in The Hinterlands, Feralas',
  runecloth: 'Humanoids level 50 to 60: Felwood furbolgs, Winterspring, Eastern and Western Plaguelands, Silithus, Blackrock Spire, Dire Maul',
};

export const WHERE = {
  'light leather': LEATHER.light, 'light hide': LEATHER.light, 'ruined leather scraps': LEATHER.light,
  'medium leather': LEATHER.medium, 'medium hide': LEATHER.medium,
  'heavy leather': LEATHER.heavy, 'heavy hide': LEATHER.heavy,
  'thick leather': LEATHER.thick, 'thick hide': LEATHER.thick,
  'rugged leather': LEATHER.rugged, 'rugged hide': LEATHER.rugged,

  'copper ore': ORE.copper, 'rough stone': ORE.copper,
  'tin ore': ORE.tin, 'coarse stone': ORE.tin, 'silver ore': `Rare, from the same zones as tin: ${ORE.tin}`,
  'iron ore': ORE.iron, 'heavy stone': ORE.iron, 'gold ore': `Rare, from the same zones as iron and mithril: ${ORE.iron}`,
  'mithril ore': ORE.mithril, 'solid stone': ORE.mithril, 'truesilver ore': `Rare, from the same zones as mithril: ${ORE.mithril}`,
  'thorium ore': ORE.thorium, 'dense stone': ORE.thorium,

  'linen cloth': CLOTH.linen, 'wool cloth': CLOTH.wool, 'silk cloth': CLOTH.silk,
  'mageweave cloth': CLOTH.mageweave, 'runecloth': CLOTH.runecloth,

  peacebloom: 'Starting zones, The Barrens, Westfall, Loch Modan',
  silverleaf: 'Starting zones, The Barrens, Westfall, Loch Modan',
  earthroot: 'Starting zones, The Barrens, Westfall, Loch Modan',
  mageroyal: 'The Barrens, Westfall, Darkshore, Silverpine Forest, Loch Modan',
  briarthorn: 'The Barrens, Westfall, Darkshore, Silverpine Forest, Loch Modan',
  bruiseweed: 'The Barrens, Redridge Mountains, Wetlands, Ashenvale, Stonetalon Mountains',
  swiftthistle: 'Found alongside Mageroyal and Briarthorn: The Barrens, Westfall, Darkshore, Silverpine Forest',
  'wild steelbloom': 'Arathi Highlands, Thousand Needles, Stonetalon Mountains, Badlands',
  'grave moss': 'Duskwood graveyards, the Kodo Graveyard in Desolace, Western Plaguelands',
  kingsblood: 'Hillsbrad Foothills, Arathi Highlands, Wetlands, Stranglethorn Vale, Swamp of Sorrows',
  liferoot: 'Hillsbrad Foothills, Arathi Highlands, Wetlands, Stranglethorn Vale, Swamp of Sorrows',
  fadeleaf: 'Stranglethorn Vale, Arathi Highlands, Swamp of Sorrows, Dustwallow Marsh, The Hinterlands',
  goldthorn: 'Stranglethorn Vale, Arathi Highlands, Swamp of Sorrows, Dustwallow Marsh, The Hinterlands',
  "khadgar's whisker": 'Stranglethorn Vale, Arathi Highlands, Swamp of Sorrows, Dustwallow Marsh, The Hinterlands',
  wintersbite: 'Alterac Mountains',
  firebloom: 'Searing Gorge, Badlands, Tanaris, Blasted Lands',
  'purple lotus': 'Tanaris, Feralas, The Hinterlands, Azshara, Stranglethorn Vale',
  "arthas' tears": 'Felwood, Western and Eastern Plaguelands',
  sungrass: "Feralas, The Hinterlands, Un'Goro Crater, Silithus, Azshara",
  blindweed: "Swamp of Sorrows, Un'Goro Crater",
  gromsblood: 'Felwood, Desolace, Blasted Lands, Ashenvale',
  'golden sansam': "Feralas, The Hinterlands, Swamp of Sorrows, Un'Goro Crater, Azshara",
  dreamfoil: "Un'Goro Crater, Felwood, Azshara, Silithus, Western Plaguelands",
  'mountain silversage': "Un'Goro Crater, Winterspring, Felwood, Burning Steppes, Azshara",
  plaguebloom: 'Felwood, Eastern and Western Plaguelands',
  icecap: 'Winterspring',
  'black lotus': 'Rare: Burning Steppes, Winterspring, Silithus, Eastern Plaguelands',
};

export const wowheadUrl = id => `https://www.wowhead.com/forever/item=${id}`;
