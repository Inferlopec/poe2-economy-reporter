import type { MovementGroup } from "../market-analytics/config.js";
import type { MarketGroup, MarketItem } from "../market-data/model.js";

interface Category {
  title: string;
  aliases: readonly string[];
  group: MarketGroup;
  movementGroup?: MovementGroup;
  source?: string;
}

const categories: Category[] = [
  { title: "Currency", aliases: ["currency"], group: "currency_movers", movementGroup: "currency_movers",
    source: "Currency" },
  { title: "Socketables", aliases: ["socket", "socketables"], group: "socketables", movementGroup: "socketables" },
  { title: "Runes", aliases: ["rune", "runes"], group: "socketables", movementGroup: "socketables", source: "Runes" },
  { title: "Soul Cores", aliases: ["soul core", "soul cores", "soulcore", "soulcores"],
    group: "socketables", movementGroup: "socketables", source: "SoulCores" },
  { title: "Idols", aliases: ["idol", "idols"], group: "socketables", movementGroup: "socketables", source: "Idols" },
  { title: "Crafting Currency", aliases: ["craft", "crafting"], group: "crafting", movementGroup: "crafting" },
  { title: "Forgemarks & Bloodmarks", aliases: ["forgemarks", "bloodmarks"],
    group: "crafting", movementGroup: "crafting", source: "Forgemarks" },
  { title: "Lineage Supports", aliases: ["lineage"], group: "lineage_supports", movementGroup: "lineage_supports" },
  { title: "Uniques", aliases: ["unique", "uniques"], group: "popular_uniques", movementGroup: "popular_uniques" },
  { title: "Boss Fragments", aliases: ["boss", "fragments"], group: "boss_fragments" },
];

export const categoryHelp = categories.map(({ aliases, movementGroup }) =>
  `${aliases.join(" / ")}${movementGroup ? "" : " (top only)"}`).join(" · ");

export function marketCategory(alias: string) {
  const category = categories.find(({ aliases }) => aliases.includes(alias.toLowerCase()));
  if (!category) return null;
  const { group, source } = category;
  return { ...category, matches: (item: MarketItem) => source ? item.source === source : item.group === group };
}
