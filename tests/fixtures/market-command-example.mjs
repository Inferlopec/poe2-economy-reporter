import { HOUR } from "../../dist/shared.js";
import { marketHour } from "../../dist/market-data/model.js";
import { publicationGroup } from "../../dist/market-data/taxonomy.js";

export function poll(endpoint, family, time, status = "changed") {
  return { endpoint, family, hour: marketHour(time), checkedAt: time, status,
    lastSuccessAt: status === "unavailable" ? null : time, lastChangedAt: time,
    fingerprint: String(time), error: null, etag: null, httpDate: null, cacheAgeSeconds: null, nextRequestAt: null };
}

export function sample(store, league, type, family, time, entries, primary = "divine",
  rates = { divine: 1, exalted: 400 }) {
  const lines = entries.map(({ id, name, price, activity = null, variant = null,
    corrupted = family === "stash" ? false : null, iconUrl = null, detailsId = null }) => ({
    price, activity,
    item: { key: JSON.stringify([family, type, id, variant, corrupted]), source: type, family, sourceId: id,
      name, variant, corrupted, category: null, group: publicationGroup(type, id), mechanics: [], iconUrl, detailsId },
  }));
  store.recordOverview(league, poll(type, family, time), { source: { type, family }, primary, rates, lines });
}

export function seedMarketCommandExample(store, time) {
  const league = store.recordDiscovery(null, { id: "Market Sample", name: "Market Sample" }, null,
    poll("leagues", "discovery", time - 60 * HOUR));
  for (let age = 24; age >= 0; age--) {
    if (age >= 8 && age <= 12) continue;
    const at = time - age * HOUR;
    sample(store, league, "Runes", "exchange", at, [
      { id: "affordable-rune", name: "Affordable Rune", price: (48 - age) / 2400, activity: 3 },
      { id: "rising-rune", name: "Rising Rune", price: 2 - age / 24, activity: 200 },
      { id: "falling-rune", name: "Falling Rune", price: 1 + age / 24, activity: 200 },
      { id: "priceless-rune", name: "Unpriced Rune", price: null },
    ]);
    sample(store, league, "UniqueWeapons", "stash", at, [
      { id: "example-bow", name: "Example Bow", variant: "Two Sockets", price: 3 + age / 24, activity: 4,
        detailsId: "https://invalid.example/unverified", iconUrl: "file:///test.png" },
      { id: "example-bow", name: "Example Bow", variant: "Three Sockets", corrupted: true, price: 8, activity: 70 },
    ]);
  }
  sample(store, league, "Currency", "exchange", time, [
    { id: "divine", name: "Divine Orb", price: 1, activity: 8000 },
    { id: "exalted", name: "Exalted Orb", price: 0.0025, activity: 8000 },
    { id: "mirror", name: "Mirror of Kalandra", price: 800, activity: 10 },
  ]);
  return league;
}
