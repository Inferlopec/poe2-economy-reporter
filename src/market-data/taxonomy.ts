import { bossIds, craftingIds } from "./catalog.js";
import { stash } from "./model.js";
import type { MarketGroup, Mechanic, Source } from "./model.js";

export const coreCurrencies = [
  { id: "divine", name: "Divine Orb", quote: "exalted" },
  { id: "chaos", name: "Chaos Orb", quote: "exalted" },
  { id: "perfect-chaos-orb", name: "Perfect Chaos Orb", quote: "exalted" },
  { id: "perfect-exalted-orb", name: "Perfect Exalted Orb", quote: "exalted" },
  { id: "annul", name: "Orb of Annulment", quote: "exalted" },
  { id: "mirror", name: "Mirror of Kalandra", quote: "divine" },
] as const;

const ordinaryCurrency = new Set([
  "alch", "exalted", "artificers", "aug", "chance", "fracturing-orb",
  "greater-chaos-orb", "greater-exalted-orb", "greater-jewellers-orb",
  "greater-orb-of-augmentation", "greater-orb-of-transmutation", "greater-regal-orb",
  "lesser-jewellers-orb", "perfect-jewellers-orb", "perfect-orb-of-augmentation",
  "perfect-orb-of-transmutation", "perfect-regal-orb", "regal", "transmute", "vaal",
]);

const additionalBossIds: Partial<Record<Source, readonly string[]>> = {
  Fragments: ["shattered-triskelion", "the-triskelion-reforged"],
  Ritual: ["head-of-the-king"],
  Expedition: ["medveds-saga", "olroths-saga", "uhtreds-saga", "voranas-saga"],
};

const abyssalBones = new Set([
  "altered-collarbone", "ancient-collarbone", "ancient-jawbone", "ancient-rib",
  "gnawed-collarbone", "gnawed-jawbone", "gnawed-rib", "preserved-collarbone",
  "preserved-cranium", "preserved-jawbone", "preserved-rib",
]);

const isStash = (source: Source): boolean =>
  stash.some((category) => category === source);

const dailyGroups = new Map<Source, readonly MarketGroup[]>([
  ["Currency", ["core_currency", "currency_movers"]],
  ["Runes", ["socketables"]], ["SoulCores", ["socketables"]], ["Idols", ["socketables"]],
  ["LineageSupportGems", ["lineage_supports"]],
  ...["Essences", "Ritual", "Breach", "Delirium", "Abyss", "Verisium", "Expedition", "Forgemarks"]
    .map((source): [Source, readonly MarketGroup[]] => [source, ["crafting"]]),
]);

// Expose source coverage even when an outage has prevented catalog discovery.
export function dailyGroupsForSource(source: Source): readonly MarketGroup[] {
  const groups = dailyGroups.get(source) ??
    (isStash(source) && source !== "PrecursorTablets" ? ["popular_uniques"] : []);
  return Object.hasOwn(bossIds, source) || Object.hasOwn(additionalBossIds, source)
    ? [...groups, "boss_fragments"] : groups;
}

export function includeItem(source: Source, id: string): boolean {
  const isUncut = source === "UncutGems" || /^uncut-(skill|spirit|support)-gem(?:-|$)/.test(id);
  return !isUncut || /^uncut-(skill|spirit)-gem-(19|20)$/.test(id);
}

function isBossAccess(source: Source, id: string): boolean {
  return (Object.hasOwn(bossIds, source) && bossIds[source]!.includes(id)) ||
    (Object.hasOwn(additionalBossIds, source) && additionalBossIds[source]!.includes(id));
}

export function publicationGroup(source: Source, id: string): MarketGroup | null {
  if (isBossAccess(source, id)) return "boss_fragments";
  switch (source) {
    case "Currency":
      if (coreCurrencies.some((item) => item.id === id)) return "core_currency";
      return ordinaryCurrency.has(id) ? "currency_movers" : null;
    case "Runes":
    case "SoulCores":
    case "Idols":
      return "socketables";
    case "LineageSupportGems":
      return "lineage_supports";
    case "Essences":
    case "Forgemarks":
      return "crafting";
    case "Ritual":
    case "Breach":
    case "Delirium":
      return craftingIds[source]?.includes(id) ||
        (source === "Ritual" && id.startsWith("omen-of-")) ||
        (source === "Breach" && id.endsWith("-catalyst")) ||
        (source === "Delirium" && /^(?:(?:ancient|concentrated|diluted|potent)-)*liquid-/.test(id))
        ? "crafting"
        : null;
    case "Abyss":
      return abyssalBones.has(id) ? "crafting" : null;
    case "Verisium":
      return id === "verisium" || id === "liquid-verisium" ||
        id === "exceptional-verisium" || id.endsWith("-alloy")
        ? "crafting"
        : null;
    case "Expedition":
      return /^(?:(?:blazing|chilling|crackling|void|perfect)-flux|thaumaturgic-flux-\d+)$/.test(id)
        ? "crafting"
        : null;
    default:
      return isStash(source) && source !== "PrecursorTablets" ? "popular_uniques" : null;
  }
}

const sourceMechanic: Partial<Record<Source, Mechanic>> = {
  Abyss: "abyss",
  Breach: "breach",
  Delirium: "delirium",
  Essences: "essence",
  Expedition: "expedition",
  Ritual: "ritual",
  Verisium: "expedition",
};

const fragmentMechanic: Record<string, Mechanic> = {
  "breachlord-sac": "breach",
  "call-of-the-shadows": "ritual",
  "kulemaks-invitation": "abyss",
  "ravens-reflection": "delirium",
  simulacrum: "delirium",
  "simulacrum-splinter": "delirium",
  "shattered-triskelion": "expedition",
  "the-triskelion-reforged": "expedition",
};

export function mechanicMembership(source: Source, id: string): Mechanic[] {
  const memberships: Mechanic[] = [];
  const membership = source === "Fragments"
    ? (Object.hasOwn(fragmentMechanic, id) ? fragmentMechanic[id] : undefined)
    : (Object.hasOwn(sourceMechanic, source) ? sourceMechanic[source] : undefined);
  if (membership) memberships.push(membership);
  if (isBossAccess(source, id)) memberships.push("bossing");
  return memberships;
}
