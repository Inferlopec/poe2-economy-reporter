import { HOUR } from "../shared.js";

export const standardFirstDiscovery = "First league is ineligible for trade collection: Standard";

export const exchange = [
  "Currency",
  "Fragments",
  "Runes",
  "SoulCores",
  "Idols",
  "LineageSupportGems",
  "Essences",
  "Ritual",
  "Breach",
  "Delirium",
  "Abyss",
  "Verisium",
  "UncutGems",
  "Expedition",
  "Forgemarks",
] as const;

export const stash = [
  "UniqueWeapons",
  "UniqueArmours",
  "UniqueAccessories",
  "UniqueFlasks",
  "UniqueCharms",
  "UniqueJewels",
  "UniqueSanctumRelics",
  "UniqueTablets",
  "PrecursorTablets",
] as const;

export const marketHour = (time: number) => Math.floor(time / HOUR);

export type Source = string;
export type MarketFamily = "exchange" | "stash";

export interface MarketSource {
  type: Source;
  family: MarketFamily;
}

export const marketSources: readonly MarketSource[] = [
  ...exchange.map((type) => ({ type, family: "exchange" as const })),
  ...stash.map((type) => ({ type, family: "stash" as const })),
];

export type MarketGroup =
  | "core_currency"
  | "currency_movers"
  | "socketables"
  | "crafting"
  | "lineage_supports"
  | "popular_uniques"
  | "boss_fragments";

export type Mechanic =
  | "abyss" | "bossing" | "breach" | "delirium" | "essence" | "expedition" | "ritual";

export interface League {
  id: string;
  name: string;
}

export interface CurrentLeague extends League {
  generation: number;
  selectedAt: number;
  startAt: number | null;
}

export interface MarketItem {
  key: string;
  source: Source;
  family: MarketFamily;
  sourceId: string;
  name: string;
  variant: string | null;
  corrupted: boolean | null;
  category: string | null;
  group: MarketGroup | null;
  mechanics: readonly Mechanic[];
  iconUrl: string | null;
  detailsId: string | null;
}

export interface MarketLine {
  item: MarketItem;
  price: number | null;
  activity: number | null;
}

export interface MarketOverview {
  source: MarketSource;
  primary: string | null;
  rates: Record<string, number>;
  lines: MarketLine[];
}

export type ActivityKind = "turnover" | "listings";

export interface ResponseMetadata {
  etag: string | null;
  discardValidator?: boolean;
  httpDate: number | null;
  cacheAgeSeconds: number | null;
  nextRequestAt: number | null;
}

export type HealthStatus = "changed" | "unchanged" | "stale" | "unavailable";

export interface SourceHealth extends ResponseMetadata {
  endpoint: string;
  family: MarketFamily | "discovery";
  hour: number;
  checkedAt: number;
  lastSuccessAt: number | null;
  lastChangedAt: number | null;
  status: HealthStatus;
  fingerprint: string | null;
  error: string | null;
}
