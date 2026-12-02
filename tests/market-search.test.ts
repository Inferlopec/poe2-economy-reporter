import { test } from "node:test";
import assert from "node:assert/strict";
import type { MarketItem } from "../dist/market-data/model.js";
import { itemLabel, MarketSelections, searchMarketItems } from "../dist/market-commands/search.js";

const item = (key: string, name: string, extra: Partial<MarketItem> = {}): MarketItem => ({
  key,
  source: "Currency",
  family: "exchange",
  sourceId: key,
  name,
  variant: null,
  corrupted: null,
  category: null,
  group: null,
  mechanics: [],
  iconUrl: null,
  detailsId: null,
  ...extra,
});

const catalog = [
  item("divine", "Divine Orb"),
  item("exalted", "Exalted Orb"),
  item("lock-of-wisdom", "Lock of Wisdom"),
  item("precursor-normal", "Precursor Tablet", { source: "PrecursorTablets", family: "stash", variant: "Normal" }),
  item("precursor-rare", "Precursor Tablet", { source: "PrecursorTablets", family: "stash", variant: "Rare" }),
  item("charm-plain", "Stone Charm", { source: "UniqueCharms", family: "stash", corrupted: false }),
  item("charm-corrupt", "Stone Charm", { source: "UniqueCharms", family: "stash", corrupted: true }),
  item("uncut-skill-gem-18", "Uncut Skill Gem (Level 18)"),
];

test("search handles exact, verified aliases, partial, fuzzy and no-match queries", () => {
  assert.deepEqual(searchMarketItems(catalog, "DIVINE ORB").map(({ key }) => key), ["divine"]);
  assert.deepEqual(searchMarketItems(catalog, "div").map(({ key }) => key), ["divine"]);
  assert.deepEqual(searchMarketItems(catalog, "ex").map(({ key }) => key), ["exalted"]);
  assert.deepEqual(searchMarketItems(catalog, "tablet").map(({ key }) => key), ["precursor-normal", "precursor-rare"]);
  assert.deepEqual(searchMarketItems(catalog, "Divnie Orb").map(({ key }) => key), ["divine"]);
  assert.deepEqual(searchMarketItems(catalog, "not an item"), []);
  assert.deepEqual(searchMarketItems(catalog, "lock").map(({ key }) => key), ["lock-of-wisdom"]);
  assert.deepEqual(searchMarketItems(catalog, "level 18"), []);
});

test("exact match on untracked item or sourceId does not fall back to partial tracked match", () => {
  const currencies = [
    item("chaos", "Chaos Orb"),
    item("perfect-chaos-orb", "Perfect Chaos Orb"),
    ...catalog,
  ];
  assert.deepEqual(searchMarketItems(currencies, "chaos").map(({ key }) => key), ["chaos"]);
  const tracked = new Set(["perfect-chaos-orb", "charm-plain"]);
  assert.deepEqual(searchMarketItems(currencies, "chaos", tracked), []);
  assert.deepEqual(searchMarketItems(currencies, "Chaos Orb", tracked), []);
  assert.deepEqual(searchMarketItems(currencies, "Stone Charm (Corrupted)", tracked), []);
  assert.deepEqual(searchMarketItems(currencies, "perfect chaos", tracked).map(({ key }) => key), ["perfect-chaos-orb"]);
});

test("ambiguous variants and corruption identities stay explicit", () => {
  assert.deepEqual(searchMarketItems(catalog, "Precursor Tablet").map(({ key }) => key), ["precursor-normal", "precursor-rare"]);
  assert.equal(itemLabel(catalog[3]!), "Precursor Tablet (Normal)");
  assert.equal(itemLabel(catalog[4]!), "Precursor Tablet (Rare)");
  assert.equal(itemLabel(catalog[5]!), "Stone Charm (Uncorrupted)");
  assert.equal(itemLabel(catalog[6]!), "Stone Charm (Corrupted)");
});

test("selection is scoped, retryable after invalid input, single-use and expires after five minutes", () => {
  const selections = new MarketSelections<{ command: string }>();
  const operation = { command: "price query" };
  selections.set("u1", "c1", 4, operation, ["one", "two"], 10_000);

  assert.equal(selections.select("u2", "c1", 4, 1, 10_001), null);
  assert.equal(selections.select("u1", "c2", 4, 1, 10_001), null);
  assert.equal(selections.select("u1", "c1", 5, 1, 10_001), null);
  assert.equal(selections.select("u1", "c1", 4, 0, 10_001), null);
  assert.deepEqual(selections.select("u1", "c1", 4, 2, 10_001), { operation, key: "two" });
  assert.equal(selections.select("u1", "c1", 4, 1, 10_002), null);

  selections.set("u1", "c1", 4, operation, ["again"], 20_000);
  assert.equal(selections.select("u1", "c1", 4, 1, 319_999)?.key, "again");
  selections.set("u1", "c1", 4, operation, ["expired"], 20_000);
  assert.equal(selections.select("u1", "c1", 4, 1, 320_000), null);
});

test("a new query replaces its scope and clear removes only that scope", () => {
  const selections = new MarketSelections<string>();
  selections.set("u", "c", 1, "old", ["old-key"], 0);
  selections.set("u", "c", 1, "new", ["new-key"], 1);
  selections.set("other", "c", 1, "other", ["other-key"], 1);
  selections.clear("u", "c");
  assert.equal(selections.select("u", "c", 1, 1, 2), null);
  assert.deepEqual(selections.select("other", "c", 1, 1, 2), { operation: "other", key: "other-key" });
});
