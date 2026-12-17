import type { DailyAnalysis } from "../../src/market-analytics/service.js";
import type { MovementGroup } from "../../src/market-analytics/config.js";
import type { Movement } from "../../src/market-analytics/ranking.js";
import type { MarketGroup } from "../../src/market-data/model.js";

const groups: MovementGroup[] = ["currency_movers", "socketables", "crafting", "lineage_supports", "popular_uniques"];
const namesByGroup: Record<MovementGroup, readonly string[]> = {
  currency_movers: ["Fracturing Orb", "Perfect Jeweller's Orb", "Greater Chaos Orb",
    "Greater Jeweller's Orb", "Orb of Chance", "Vaal Orb", "Perfect Regal Orb", "Greater Exalted Orb"],
  socketables: [
    "Aldur's Legacy",
    "Ancient Rune of Detonation",
    "Ancient Rune of Retaliation",
    "Ancient Rune of Splinters",
    "Ancient Rune of the Titan",
    "Astrid's Creativity",
    "Betrayal of Aldur",
    "Body Rune",
    "Breath of Aldur",
    "Cadigan's Epiphany",
    "Ancient Rune of Shattering",
    "Ancient Rune of Witchcraft",
  ],
  crafting: [
    "Essence of Delirium",
    "Essence of Electricity",
    "Essence of the Breach",
    "Greater Essence of Alacrity",
    "Greater Essence of Command",
    "Greater Essence of Enhancement",
    "Greater Essence of Grounding",
    "Greater Essence of Insulation",
    "Greater Essence of Opulence",
    "Greater Essence of Ruin",
    "Greater Essence of Sorcery",
    "Lesser Essence of Ice",
  ],
  lineage_supports: [
    "Ahn's Citadel",
    "Ailith's Chimes",
    "Amanamu's Tithe",
    "Arbiter's Reach",
    "Arjun's Medal",
    "Atalui's Bloodletting",
    "Atziri's Allure",
    "Atziri's Impatience",
    "Breachlord's Amalgam",
    "Breachlord's Rift",
    "Catha's Brilliance",
    "Arakaali's Lust",
  ],
  popular_uniques: [
    "Temporalis",
    "Morior Invictus",
    "Skin of the Loyal",
    "Death Articulated",
    "Pragmatism",
    "Silks of Veneration",
    "Solus Ipse",
    "Rathpith Globe",
    "Tabula Rasa",
    "Sine Aequo",
    "Alpha's Howl",
    "Nightfall",
  ],
};
const bossNames = ["Ancient Crisis Fragment", "Faded Crisis Fragment", "Weathered Crisis Fragment",
  "An Audience with the King", "Kulemak's Invitation"];
const sourceNames = ["Currency", "Fragments", "Runes", "SoulCores", "Idols", "LineageSupportGems", "Essences",
  "Ritual", "Breach", "Delirium", "Abyss", "Verisium", "UncutGems", "Expedition", "UniqueWeapons",
  "UniqueArmours", "UniqueAccessories", "UniqueFlasks", "UniqueCharms", "UniqueJewels", "UniqueSanctumRelics",
  "UniqueTablets", "PrecursorTablets"];
const allGroups: MarketGroup[] = ["core_currency", "currency_movers", "socketables", "crafting", "lineage_supports",
  "popular_uniques", "boss_fragments"];
const coreCurrencies = [
  { id: "divine", name: "Divine Orb", quote: "exalted" }, { id: "chaos", name: "Chaos Orb", quote: "exalted" },
  { id: "perfect-chaos-orb", name: "Perfect Chaos Orb", quote: "exalted" },
  { id: "perfect-exalted-orb", name: "Perfect Exalted Orb", quote: "exalted" },
  { id: "annul", name: "Orb of Annulment", quote: "exalted" }, { id: "mirror", name: "Mirror of Kalandra", quote: "divine" },
] as const;

function movement(group: MovementGroup, index: number, direction: 1 | -1, now: number, longNames: boolean): Movement {
  const name = longNames ? `A very long synthetic market item ${"name ".repeat(25)}${index}`
    : namesByGroup[group][index] ?? `Sample item ${index + 1}`;
  const price = [2.4, 1.8, 12.75, 4.1, 0.87][index % 5];
  const percent = direction * (33.3 - index % 5 * 4.6);
  const key = JSON.stringify(["exchange", group, name]);
  const current = { observation: { key, leagueId: "Synthetic Test League", leagueGeneration: 1,
    hour: Math.floor(now / 3_600_000), fetchedAt: now, sampleId: 1 }, at: now, timeBasis: "source" as const,
    quote: "divine" as const, price };
  const reference = { ...current, at: now - 86_400_000, price: price / (1 + percent / 100) };
  const item = { key, source: group === "popular_uniques" ? "UniqueWeapons" : "Runes",
    family: group === "popular_uniques" ? "stash" as const : "exchange" as const,
    sourceId: `${group}-${index}`, name, variant: index % 2 ? "Variant II" : null, corrupted: null,
    category: null, group, mechanics: [], iconUrl: null, detailsId: null };
  return { item, score: 50, activity: { kind: "turnover", value: 500 }, change: {
    current, reference, percent, absolute: current.price - reference.price,
  } };
}

/** Populated deterministic Daily example for snapshots and disposable live rendering probes. */
export function dailyExample(now: number, options: { rowsPerSide?: number; longNames?: boolean; allDown?: boolean } = {}): DailyAnalysis {
  const rowsPerSide = options.rowsPerSide ?? 5;
  const currencyRows = options.rowsPerSide === undefined ? 3 : rowsPerSide;
  const movers = Object.fromEntries(groups.map((group) => [group, {
    gainers: Array.from({ length: group === "currency_movers" ? currencyRows : rowsPerSide }, (_, i) =>
      movement(group, i, 1, now, options.longNames ?? false)),
    losers: Array.from({ length: group === "currency_movers" ? currencyRows : rowsPerSide }, (_, i) =>
      movement(group, i + rowsPerSide, -1, now, options.longNames ?? false)),
  }])) as DailyAnalysis["movers"];
  const sourceFreshness = sourceNames.map((type) => ({ source: { type, family: type.startsWith("Unique") ? "stash" as const : "exchange" as const },
    health: null, latestObservationAt: options.allDown ? null : now - 30_000,
    ageMs: options.allDown ? null : 30_000, status: options.allDown ? "unavailable" as const : "fresh" as const }));
  const groupStatus = Object.fromEntries(allGroups.map((group) => [group, {
    sources: [], unavailableSources: options.allDown ? ["sample-source"] : [], staleSources: [], missingHistory: 0,
    missingRates: 0, latestObservationAt: options.allDown ? null : now - 30_000,
  }])) as DailyAnalysis["groupStatus"];
  return {
    league: { id: "Synthetic Test League", name: "Synthetic Test League", generation: 1, selectedAt: now - 100_000, startAt: now - 2 * 86_400_000 },
    warmup: { state: "known", phase: "early", leagueDay: 3, percentMultiplier: 2,
      coreAllowed: true, itemsAllowed: true, mechanicsAllowed: false },
    coreRates: coreCurrencies.map((currency, index) => {
      const current = { observation: { key: currency.id, leagueId: "Synthetic Test League", leagueGeneration: 1,
        hour: Math.floor(now / 3_600_000), fetchedAt: now, sampleId: 1 }, at: now, timeBasis: "source" as const,
        quote: currency.quote, price: 12 + index };
      const reference = { ...current, at: now - 86_400_000, price: 10 + index };
      return { id: currency.id, name: currency.name, quote: currency.quote, status: "fresh" as const, current,
        lastKnown: current, rate: current.price, change24h: { current, reference, absolute: 2, percent: 20 },
        displayQuote: currency.quote as "divine" | "exalted", displayStatus: "fresh" as const,
        displayRate: current.price, displayChanges: { change6h: null,
          change24h: { current, reference, absolute: 2, percent: 20 },
          change7d: { current, reference: { ...reference, at: now - 7 * 86_400_000 }, absolute: 1, percent: 10 } },
        change6h: null, change7d: { current, reference: { ...reference, at: now - 7 * 86_400_000 }, absolute: 1,
          percent: 10 } };
    }),
    divineChaosRate: (() => {
      const current = { observation: { key: "divine", leagueId: "Synthetic Test League", leagueGeneration: 1,
        hour: Math.floor(now / 3_600_000), fetchedAt: now, sampleId: 1 }, at: now, timeBasis: "source" as const,
        quote: "chaos" as const, price: 20 };
      const reference24 = { ...current, at: now - 86_400_000, price: 18 };
      const reference7 = { ...current, at: now - 7 * 86_400_000, price: 16 };
      return {
        id: "divine-chaos", name: "Divine Orb (Chaos)", status: "fresh" as const,
        displayQuote: "chaos" as const, displayStatus: "fresh" as const, displayRate: 20,
        displayChanges: {
          change6h: null,
          change24h: { current, reference: reference24, absolute: 2, percent: 2 / 18 * 100 },
          change7d: { current, reference: reference7, absolute: 4, percent: 25 },
        },
      };
    })(),
    movers, bossFragments: Array.from({ length: 5 }, (_, i) => {
      const base = movement("crafting", i, 1, now, false);
      return { item: { ...base.item, name: bossNames[i], variant: null,
        group: "boss_fragments", source: "Fragments", family: "exchange" as const },
        current: { observation: base.change.current.observation, at: now, timeBasis: "source" as const,
          divine: 5 - i, exalted: null, activity: { kind: "turnover" as const, value: 1000 - i * 10 } },
        turnoverDivine: 1000 - i * 10, change24h: base.change };
    }),
    sources: sourceFreshness.map(({ source, health }) => ({ ...source, health })), sourceFreshness, groupStatus,
  };
}
