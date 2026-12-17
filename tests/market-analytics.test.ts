import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HOUR } from "../dist/shared.js";
import { marketConfig } from "../dist/market-data/config.js";
import { standardFirstDiscovery } from "../dist/market-data/model.js";
import { normalizeOverview, validateLeagueList } from "../dist/market-data/provider.js";
import { MarketStore } from "../dist/market-data/store.js";
import { coreCurrencies, publicationGroup } from "../dist/market-data/taxonomy.js";
import { change, point, referenceChange, summarizeHistory, valueObservation } from "../dist/market-analytics/prices.js";
import { alertThresholdExceedance, compareAlertPriority, midranks, rankDailyMovers, rankEligibleMovements } from "../dist/market-analytics/ranking.js";
import { currentLeagueWarmup, MarketAnalytics } from "../dist/market-analytics/service.js";
import { leagueWarmup } from "../dist/market-analytics/warmup.js";
import { marketCategory } from "../dist/market-commands/categories.js";
import { searchMarketItems } from "../dist/market-commands/search.js";

const now = Date.UTC(2026, 10, 30, 14);
const at = (h) => now + h * HOUR;
const hour = (time) => Math.floor(time / HOUR);
const currency = { type: "Currency", family: "exchange" };
const runes = { type: "Runes", family: "exchange" };
const idols = { type: "Idols", family: "exchange" };
const uniques = { type: "UniqueWeapons", family: "stash" };
const fragments = { type: "Fragments", family: "exchange" };

function health(endpoint, family, time, extra = {}) {
  return {
    endpoint, family, hour: hour(time), checkedAt: time, lastSuccessAt: time, lastChangedAt: time,
    status: "changed", fingerprint: String(time), error: null,
    etag: null, httpDate: null, cacheAgeSeconds: null, nextRequestAt: null,
    ...extra,
  };
}

function item(source, id, group = publicationGroup(source.type, id)) {
  const variant = null;
  const corrupted = source.family === "stash" ? false : null;
  return {
    source: source.type, family: source.family, sourceId: id, name: id, variant, corrupted,
    key: JSON.stringify([source.family, source.type, id, variant, corrupted]),
    group, category: null, mechanics: [], iconUrl: null, detailsId: null,
  };
}

function observation(time, price, extra = {}) {
  return {
    ...item(runes, "one"), leagueId: "Trade", leagueGeneration: 1, hour: hour(time), sampleId: hour(time),
    fetchedAt: time, sourceObservedAt: null, httpDate: time - HOUR, cacheAgeSeconds: null, etag: null,
    snapshotFingerprint: String(time), price, priceUnit: "divine",
    activity: 100, activityKind: "turnover", activityUnit: "divine", ...extra,
  };
}

function priced(time, price, extra = {}) {
  return point(valueObservation(observation(time, price, extra), new Map(), 2 * HOUR), "divine");
}

async function storeFor(t, config = marketConfig()) {
  const dir = await mkdtemp(join(tmpdir(), "reporter-analytics-"));
  const store = new MarketStore(join(dir, "market.sqlite"));
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, at(-800),
    health("leagues", "discovery", at(-800)));
  return { store, league, market: new MarketAnalytics(store, config) };
}

function save(store, league, source, time, rows, overrides = {}) {
  const lines = rows.map(([id, price, activity, group]) => ({ item: item(source, id, group), price, activity }));
  const { primary = "divine", rates = { divine: 1, exalted: 400 }, poll = {} } = overrides;
  store.recordOverview(league, health(source.type, source.family, time, poll), { source, lines, primary, rates });
}

test("Forgemarks and Bloodmarks share the Crafting Currency rankings and preserve existing history", async (t) => {
  const { store, league, market } = await storeFor(t);
  const source = { type: "Forgemarks", family: "exchange" };
  const data = JSON.parse(await readFile(new URL("./fixtures/Forgemarks.json", import.meta.url), "utf8"));
  const ids = ["bloodvial-of-komaki", "crimson-iron"];

  assert.ok(market.daily(at(-25)).groupStatus.crafting.unavailableSources.includes(source.type));
  save(store, league, source, at(-24), [["crimson-iron", 0.25, 300, null], ["bloodvial-of-komaki", 1, 500, null]]);
  store.recordOverview(league, health(source.type, source.family, now), normalizeOverview(data, source));

  const daily = market.daily(now);
  assert.ok(daily.groupStatus.crafting.sources.includes(source.type));
  assert.deepEqual(daily.movers.crafting.gainers.map(({ item }) => item.sourceId), ids);
  const craft = marketCategory("craft");
  assert.deepEqual(market.top(craft.matches, 10, now).entries.map(({ item }) => item.sourceId), ids);
  assert.equal(searchMarketItems(market.catalog(now).items, "Crimson Iron")[0].group, "crafting");
  assert.deepEqual(market.alertSnapshot(now).observations.map(({ item }) => item.sourceId).sort(), ids);
});

test("Standard first pauses alerts across discovery failures while market reads continue", async t => {
  const { store, league, market } = await storeFor(t);
  const standard = { id: "Standard", name: "Standard" };
  assert.throws(() => validateLeagueList([standard, league]), { message: standardFirstDiscovery });
  assert.throws(() => validateLeagueList([standard, standard]), /Ambiguous league list/);

  const recordDiscovery = (time, error) => store.recordDiscovery(league, null, null,
    health("leagues", "discovery", time, { status: "unavailable", error }));
  recordDiscovery(at(-2), "Provider connection failed");
  save(store, league, runes, at(-2), [["one", 2, 100]]);
  assert.equal(market.alertSnapshot(at(-2)).observations.length, 1);

  recordDiscovery(at(-1), standardFirstDiscovery);
  recordDiscovery(now, "Provider connection failed");
  save(store, league, runes, now, [["one", 3, 100]]);
  assert.equal(store.currentLeague().generation, league.generation);
  assert.equal(market.alertSnapshot(now).observations.length, 0);
  assert.equal(market.item(item(runes, "one").key, now).current.divine, 3);
  assert.equal(market.daily(now).sourceFreshness.find(({ source }) => source.type === "Runes").status, "fresh");

  const next = store.recordDiscovery(league, { id: "Next", name: "Next" }, null,
    health("leagues", "discovery", at(1)));
  save(store, next, runes, at(1), [["one", 3, 100]]);
  assert.equal(next.generation, league.generation + 1);
  assert.equal(store.isBetweenLeagues(at(1)), false);
  assert.equal(market.alertSnapshot(at(1)).observations.length, 1);
});

test("valuations preserve each snapshot's quotes, currency activity and time provenance", () => {
  const raw = observation(now, 400, { priceUnit: "exalted", activityUnit: "exalted", activity: 40,
    cacheAgeSeconds: 1800 });
  const value = valueObservation(raw, new Map([["divine", 0.0025]]), 2 * HOUR);
  assert.equal(value.divine, 1);
  assert.equal(value.exalted, 400);
  assert.deepEqual(value.activity, { kind: "turnover", value: 0.1 });
  assert.equal(value.at, now - HOUR / 2);
  assert.equal(value.timeBasis, "cache_age");
  assert.equal(valueObservation({ ...raw, cacheAgeSeconds: 7201 }, new Map(), 2 * HOUR), null);
  assert.equal(valueObservation({ ...raw, sourceObservedAt: now + 1 }, new Map(), 2 * HOUR), null);
  assert.equal(valueObservation({ ...raw, sourceObservedAt: now - 10 }, new Map(), 2 * HOUR).timeBasis, "source");
  assert.equal(valueObservation(raw, new Map([["divine", 0]]), 2 * HOUR).divine, null);
  assert.equal(valueObservation(raw, new Map([["divine", Infinity]]), 2 * HOUR).activity, null);
  assert.equal(valueObservation({ ...raw, price: Infinity }, new Map(), 2 * HOUR).exalted, null);
  const listings = valueObservation({ ...raw, activityKind: "listings", activityUnit: "count",
    activity: 0 }, new Map(), 2 * HOUR);
  assert.deepEqual(listings.activity, { kind: "listings", value: 0 });
});

test("references use nearest valid real observations within one hour and reject incompatible series", () => {
  const current = priced(now, 2);
  const candidates = [
    priced(at(-25), 1), priced(at(-23), 1.5), priced(at(-24), 100, { leagueGeneration: 2 }),
    priced(at(-24), 99, { key: "different" }), priced(at(-24), 88, { leagueId: "Other" }),
  ];
  const movement = referenceChange(current, candidates, 24 * HOUR);
  assert.equal(movement.reference.at, at(-25));
  assert.equal(movement.absolute, 1);
  assert.equal(movement.percent, 100);
  assert.equal(referenceChange(current, [priced(at(-26), 1)], 24 * HOUR), null);
  assert.equal(referenceChange(current, [priced(now, 1)], 24 * HOUR), null);
  assert.equal(change(current, { ...priced(at(-24), 1), quote: "exalted" }), null);
  assert.equal(change(current, { ...priced(at(-24), 1), price: 0 }), null);
  assert.equal(change(current, priced(at(-24), 2)).percent, 0);
  assert.equal(change(priced(now, Number.MAX_VALUE), priced(at(-24), 1)), null);
});

test("market history preserves real coverage and explicit missing hour ranges", () => {
  const withGap = summarizeHistory([priced(at(-5), 3), priced(at(-2), 1), priced(now, 2)],
    "divine", hour(at(-6)), hour(now));
  assert.deepEqual(withGap.gaps, [
    { fromHour: hour(at(-6)), toHour: hour(at(-6)) },
    { fromHour: hour(at(-4)), toHour: hour(at(-3)) },
    { fromHour: hour(at(-1)), toHour: hour(at(-1)) },
  ]);
  assert.deepEqual(withGap.coverage, { firstAt: at(-5), lastAt: now, count: 3 });
  assert.equal(withGap.min, 1);
  assert.equal(withGap.max, 3);
  assert.throws(() => summarizeHistory([priced(at(-5), 3), priced(now, 2, { leagueGeneration: 2 })],
    "divine", hour(at(-6)), hour(now)), /incompatible/);
});

test("M2 config validates units, weights, limits and socketable overrides", () => {
  const defaults = marketConfig().analytics;
  assert.equal(defaults.maxAgeMs, 2 * HOUR);
  assert.deepEqual(Object.values(defaults.movers), [
    { minPrice: 0, minPercent: 0, minAbsolute: 0, minActivity: 1000, limit: 3 },
    { minPrice: 0.5, minPercent: 10, minAbsolute: 0.2, minActivity: 100, limit: 5 },
    { minPrice: 0.1, minPercent: 10, minAbsolute: 0.05, minActivity: 250, limit: 5 },
    { minPrice: 1, minPercent: 10, minAbsolute: 0.5, minActivity: 100, limit: 5 },
    { minPrice: 1, minPercent: 10, minAbsolute: 0.5, minActivity: 50, limit: 5 },
  ]);
  assert.equal(defaults.bossFragmentsLimit, 5);
  const config = marketConfig({
    market: { max_age_hours: 3 },
    daily: { movers: { socketables: { min_price_divine: 2, limit: 4 } },
      socketable_overrides: { Runes: { min_turnover_divine: 75 } }, boss_fragments_limit: 2 },
    ranking: { weights: { percent: 4, absolute: 3.5, activity: 2.5 } },
  }).analytics;
  assert.equal(config.maxAgeMs, 3 * HOUR);
  assert.equal(config.socketableOverrides.get("Runes").minPrice, 2);
  assert.equal(config.socketableOverrides.get("Runes").limit, 4);
  assert.equal(config.socketableOverrides.get("Runes").minActivity, 75);
  assert.deepEqual(config.weights, defaults.weights);
  for (const [input, expected] of [
    [{ market: { max_age_hours: 0 } }, /max_age_hours/],
    [{ daily: { movers: { socketables: { limit: 101 } } } }, /limit/],
    [{ daily: { movers: { popular_uniques: { min_listings: 1.5 } } } }, /min_listings/],
    [{ daily: { movers: { popular_uniques: { min_turnover_divine: 1 } } } }, /min_turnover/],
    [{ daily: { socketable_overrides: { Runes: { limit: 5 } } } }, /limit/],
    [{ ranking: { weights: { percent: 0, absolute: 0, activity: 0 } } }, /positive weight/],
    [{ ranking: { weights: { percent: -0.1 } } }, /percent/],
    [{ league_warmup: { launch_hours: 96 } }, /boundaries/],
    [{ league_warmup: { skip_for_league_id: "" } }, /skip_for_league_id/],
    [{ league_warmup: { skip_for_league_id: " Trade" } }, /skip_for_league_id/],
    [{ league_warmup: { skip_for_league_id: "Trade " } }, /skip_for_league_id/],
    [{ league_warmup: { skip_for_league_id: 42 } }, /skip_for_league_id/],
  ]) assert.throws(() => marketConfig(input), expected);
});

test("Warmup uses elapsed hours across DST and rejects missing, mismatched and future starts", () => {
  const settings = marketConfig().analytics.warmup;
  const start = { leagueId: "Trade", at: Date.UTC(2026, 9, 24, 12) };
  for (const [age, phase, day, percent, items, mechanics] of [
    [0, "launch", 1, 2, false, false],
    [47.999, "launch", 2, 2, false, false],
    [48, "early", 3, 2, true, false],
    [96 - 1 / HOUR, "early", 4, 2, true, false],
    [96, "stabilization", 5, 1.5, true, false],
    [168 - 1 / HOUR, "stabilization", 7, 1.5, true, false],
    [168, "established", 8, 1, true, true],
  ]) {
    const result = leagueWarmup("Trade", start, start.at + age * HOUR, settings);
    assert.deepEqual(result, { state: "known", phase, leagueDay: day, percentMultiplier: percent,
      coreAllowed: true, itemsAllowed: items, mechanicsAllowed: mechanics });
  }
  for (const invalid of [null, { ...start, leagueId: "trade" }, { ...start, at: now + 1 }]) {
    const result = leagueWarmup("Trade", invalid, now, settings);
    assert.equal(result.state, "unknown");
    assert.equal(result.coreAllowed, false);
    assert.equal(result.itemsAllowed, false);
  }
  const disabled = leagueWarmup("Trade", null, now, { ...settings, enabled: false });
  assert.equal(disabled.state, "disabled");
  assert.equal(disabled.percentMultiplier, 1);
  assert.equal(disabled.itemsAllowed, true);
  assert.equal(disabled.mechanicsAllowed, false);
  const skippedSettings = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } }).analytics.warmup;
  const skipped = leagueWarmup("Trade", start, start.at, skippedSettings);
  assert.deepEqual(skipped, { state: "skipped", phase: null, leagueDay: null, percentMultiplier: 1,
    coreAllowed: true, itemsAllowed: true, mechanicsAllowed: false });
  assert.equal(leagueWarmup("trade", { ...start, leagueId: "trade" }, start.at, skippedSettings).phase, "launch");
  assert.equal(leagueWarmup("Trade", start, start.at, { ...skippedSettings, enabled: false }).state, "disabled");
  const delayedMechanics = { ...skippedSettings, stabilizationUntilHours: 240 };
  assert.equal(leagueWarmup("Trade", start, start.at + 168 * HOUR, delayedMechanics).mechanicsAllowed, false);
  assert.equal(leagueWarmup("Trade", start, start.at + 240 * HOUR, delayedMechanics).mechanicsAllowed, true);
  const shorter = { ...settings, launchHours: 12, earlyUntilHours: 24, stabilizationUntilHours: 48 };
  assert.equal(leagueWarmup("Trade", start, start.at + 48 * HOUR, shorter).mechanicsAllowed, false);
  assert.equal(leagueWarmup("Trade", start, start.at + 168 * HOUR, shorter).mechanicsAllowed, true);
});

test("Warmup league skip survives database reopen and stops matching after verified rollover", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reporter-warmup-skip-"));
  const path = join(dir, "market.sqlite");
  const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } }).analytics;
  t.after(async () => await rm(dir, { recursive: true, force: true }));
  let store = new MarketStore(path);
  try {
    const initial = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null,
      health("leagues", "discovery", now));
    assert.ok(initial);
    assert.equal(currentLeagueWarmup(initial, now, config).state, "skipped");
  } finally {
    store.close();
  }

  store = new MarketStore(path);
  try {
    const reopened = store.currentLeague();
    assert.equal(reopened?.id, "Trade");
    assert.equal(currentLeagueWarmup(reopened, now, config).state, "skipped");
    const next = store.recordDiscovery(reopened, { id: "Next Trade", name: "Next Trade" }, null,
      health("leagues", "discovery", now + HOUR));
    assert.ok(next);
    assert.equal(currentLeagueWarmup(next, now + HOUR, config).phase, "launch");
    assert.equal(currentLeagueWarmup(next, now + HOUR, config).itemsAllowed, false);
  } finally {
    store.close();
  }
});

function candidate(id, old, latest, activity, group = "socketables", kind = "turnover", source = runes) {
  const subject = item(source, id, group);
  return { item: subject, change: change(priced(now, latest, { key: subject.key }),
    priced(at(-24), old, { key: subject.key })), activity: { kind, value: activity } };
}

test("Daily filters first, keeps inclusive thresholds and ranks gains/losses independently", () => {
  const config = marketConfig().analytics;
  const moves = [
    candidate("gain", 0.3, 0.5, 100),
    candidate("fall", 0.5, 0.3, 100),
    candidate("percent-boundary", 2, 2.2, 100),
    candidate("too-cheap", 0.08, 0.4, 5000),
    candidate("too-small", 1, 1.1, 5000),
    candidate("inactive", 2, 3, 99),
    candidate("wrong-units", 2, 3, 5000, "socketables", "listings"),
    candidate("wrong-group", 2, 3, 5000, "currency_movers"),
  ];
  const ranking = rankDailyMovers("socketables", moves, config);
  assert.deepEqual(new Set(ranking.gainers.map(({ item }) => item.sourceId)),
    new Set(["gain", "percent-boundary"]));
  assert.deepEqual(ranking.losers.map(({ item, score }) => [item.sourceId, score]), [["fall", 50]]);
  assert.deepEqual(rankDailyMovers("socketables", [...moves].reverse(), config), ranking);
  const override = marketConfig({ daily: { socketable_overrides: { Runes: { min_turnover_divine: 50 } } } }).analytics;
  const same = [candidate("rune", 1, 2, 60), candidate("idol", 1, 2, 60, "socketables", "turnover", idols)];
  assert.deepEqual(rankDailyMovers("socketables", same, override).gainers.map(({ item }) => item.sourceId), ["rune"]);
  const currencyMoves = [
    candidate("any-positive", 0.001, 0.0011, 1000, "currency_movers"),
    candidate("no-move", 2, 2, 9000, "currency_movers"),
    candidate("below-turnover", 0.01, 10, 999, "currency_movers"),
  ];
  assert.deepEqual(rankDailyMovers("currency_movers", currencyMoves, config).gainers.map(({ item }) => item.sourceId),
    ["any-positive"]);
});

test("midranks stay stable with outliers, ties and small groups, and alert priority stays comparable", () => {
  assert.deepEqual(midranks([]), []);
  assert.deepEqual(midranks([999]), [0.5]);
  assert.deepEqual(midranks([1, 5, 1e200]), [0, 0.5, 1]);
  assert.deepEqual(midranks([1, 5, 5, 9]), [0, 0.5, 0.5, 1]);
  assert.deepEqual(midranks([5, 5, 5]), [0.5, 0.5, 0.5]);
  const config = marketConfig({ daily: { movers: { socketables: { limit: 1 } } } }).analytics;
  const rows = [candidate("z", 1, 2, 100), candidate("a", 1, 2, 100)];
  assert.deepEqual(rankDailyMovers("socketables", rows, config).gainers.map(({ item, score }) =>
    [item.sourceId, score]), [["a", 50]]);
  assert.equal(rankEligibleMovements("boss_fragments", [
    candidate("boss", 1, 2, 10, "boss_fragments", "turnover", fragments),
  ], config.weights).gainers[0].score, 50);
  const movement = rows[0].change;
  assert.equal(alertThresholdExceedance(movement, { minPercent: 25, minAbsolute: 0.5 }, 2), 2);
  assert.equal(alertThresholdExceedance(movement, { minPercent: 25, minAbsolute: 1.1 }, 1), null);
  const a = { group: "crafting", direction: 1, key: "a", priority: 2, score: 0 };
  const b = { group: "socketables", direction: 1, key: "b", priority: 2, score: 100 };
  assert.ok(compareAlertPriority(a, b) < 0);
  assert.ok(compareAlertPriority({ ...a, priority: 1.5 }, b) > 0);
});

test("SQLite item analysis uses dated quotes and supports 24h, 7d, 30d and full-league history", async (t) => {
  const { store, league, market } = await storeFor(t);
  const quote = (divine, exalted) => ({ divine, exalted });
  save(store, league, runes, at(-750), [["manual", 3, null]]);
  save(store, league, runes, at(-200), [["manual", 5, null]]);
  save(store, league, runes, at(-168), [["manual", 200, null]], { primary: "exalted", rates: { ...quote(0.005, 1), chaos: 0.1 } });
  save(store, league, runes, at(-24), [["manual", 600, null]], { primary: "exalted", rates: { ...quote(0.0025, 1), chaos: 0.04 } });
  save(store, league, runes, at(-6), [["manual", 1, null]], { rates: quote(1, 300) });
  save(store, league, runes, now, [["manual", 2, null]], { rates: { ...quote(1, 500), chaos: 30 } });

  const key = item(runes, "manual").key;
  const result = market.item(key, now);
  assert.equal(result.status, "fresh");
  assert.equal(result.current.exalted, 1000);
  assert.equal(result.current.chaos, 60);
  assert.equal(result.change6h.percent, 100);
  assert.equal(result.change24h.reference.price, 1.5);
  assert.equal(result.change7d.reference.price, 1);
  assert.equal(result.range7d.min, 1);
  assert.equal(result.range7d.max, 2);
  assert.ok(result.range7d.gaps.length > 0);
  const inChaos = market.item(key, now, "chaos");
  assert.equal(inChaos.displayQuote, "chaos");
  assert.equal(inChaos.displayStatus, "fresh");
  assert.equal(inChaos.displayChange6h, null);
  assert.equal(inChaos.displayChange24h.percent, 150);
  assert.equal(inChaos.displayChange7d.percent, 200);
  assert.deepEqual(inChaos.displayRange7d.points.map(({ price }) => price), [20, 24, 60]);
  assert.deepEqual(market.history(key, "league", now, "chaos").points.map(({ price }) => price), [20, 24, 60]);
  assert.deepEqual(["24h", "7d", "30d", "league"].map((p) => market.history(key, p, now).points.length), [3, 4, 5, 6]);
  assert.equal(market.history("not-present", "league", now), null);
  assert.equal(market.daily(now).movers.socketables.gainers.length, 0);
});

test("89 consecutive collection hours stay connected when cache age crosses hour boundaries", async (t) => {
  const { store, league, market } = await storeFor(t);
  const offsets = [0, 900, 0, 3900];
  for (let h = -88; h <= 0; h++) {
    const time = at(h) + 60_000;
    save(store, league, runes, time, [["cached", 100 + h, null]], {
      poll: { cacheAgeSeconds: offsets[(h + 88) % offsets.length] },
    });
  }
  const key = item(runes, "cached").key;
  const history = market.history(key, "league", now + 60_000);
  assert.equal(history.points.length, 89);
  assert.equal(history.fromHour, hour(at(-88)));
  assert.deepEqual(history.gaps, []);
  assert.equal(history.points[1].at, at(-87) + 60_000 - 900_000);
  const dailyWindow = market.history(key, "24h", now + 60_000);
  assert.equal(dailyWindow.points.length, 25);
  assert.deepEqual(dailyWindow.gaps, []);
});

test("unchanged polls with a mismatched fingerprint cannot refresh a snapshot, and outages preserve last-known prices", async (t) => {
  const { store, league, market } = await storeFor(t);
  save(store, league, runes, at(-25), [["a", 0.5, 100]]);
  save(store, league, runes, at(-1), [["a", 0.8, 100]], { poll: { cacheAgeSeconds: 900 } });
  store.recordOverview(league, health("Runes", "exchange", now, {
    status: "unchanged", lastChangedAt: at(-1),
  }));
  const key = item(runes, "a").key;
  const edge = now + 45 * 60_000;
  assert.equal(market.item(key, edge).status, "fresh");
  const stale = market.item(key, edge + 1);
  assert.equal(stale.status, "stale");
  assert.equal(stale.current, null);
  assert.equal(stale.change24h, null);
  assert.equal(stale.lastKnown.divine, 0.8);
  assert.deepEqual(stale.range7d.points.map(({ price }) => price), [0.5, 0.8]);
  assert.equal(market.daily(edge + 1).sourceFreshness.find(({ source }) => source.type === "Runes").status, "stale",
    "an unrelated poll must not make an old observation fresh again");
  assert.equal(market.daily(edge + 1).sourceFreshness.find(({ source }) => source.type === "Runes").ageMs,
    2 * HOUR + 1);

  store.recordOverview(league, health("Runes", "exchange", at(1), { status: "unavailable" }));
  assert.equal(market.item(key, at(1)).status, "source_unavailable");
  save(store, league, runes, at(2), [["another", 1, 100]]);
  const omitted = market.item(key, at(2));
  assert.equal(omitted.status, "missing_from_latest");
  assert.equal(omitted.lastKnown.divine, 0.8);

  save(store, league, runes, at(3), [["a", 10, 20]], { primary: "exalted", rates: { exalted: 1 } });
  const noRate = market.item(key, at(3));
  assert.equal(noRate.status, "missing_rate");
  assert.equal(noRate.current.exalted, 10);
  assert.equal(noRate.change24h, null);
});

test("a fresh validation of an old cached sample remains a last-known price during an outage", async t => {
  const { store, league, market } = await storeFor(t);
  const key = item(runes, "a").key;
  save(store, league, runes, at(-1), [["a", 0.8, 100]], { poll: { cacheAgeSeconds: 10800 } });
  assert.equal(market.item(key, at(-1)).lastKnown, null);
  store.recordOverview(league, health(runes.type, runes.family, now, {
    status: "unchanged", lastChangedAt: at(-1), fingerprint: String(at(-1)),
  }));
  assert.equal(market.item(key, now).status, "fresh");
  store.recordOverview(league, health(runes.type, runes.family, at(1), { status: "unavailable" }));
  const duringOutage = market.item(key, at(1));
  assert.equal(duringOutage.status, "source_unavailable");
  assert.equal(duringOutage.lastKnown.divine, 0.8);
  assert.equal(duringOutage.lastKnown.at, at(-4));
  assert.equal(duringOutage.lastKnown.validatedAt, now);
});

test("Daily ranks boss fragments by current Div turnover, keeps fixed core rows and healthy partial rankings", async (t) => {
  const config = marketConfig({ market: { additional_sources: { exchange: ["constructor"] } },
    daily: { boss_fragments_limit: 2 } });
  const { store, league, market } = await storeFor(t, config);
  save(store, league, fragments, at(-24), [["ancient-crisis-fragment", 1, 10]]);
  save(store, league, fragments, now, [
    ["ancient-crisis-fragment", 800, 600], ["faded-crisis-fragment", 400, 1000],
    ["weathered-crisis-fragment", 1800, 100], ["simulacrum-splinter", 20, 100000],
  ], { primary: "exalted", rates: { exalted: 1, divine: 0.0025 } });
  save(store, league, uniques, at(-24), [["weapon", 1, 20]]);
  save(store, league, uniques, now, [["weapon", 1.5, 50]]);
  store.recordOverview(league, health("Runes", "exchange", now, { status: "unavailable" }));
  store.recordOverview(league, health("Delirium", "exchange", now, { status: "stale" }));

  const data = JSON.parse(await readFile(new URL("./fixtures/market-data/Currency.json", import.meta.url), "utf8"));
  const initial = normalizeOverview(data, currency);
  store.recordOverview(league, health("Currency", "exchange", at(-24)), initial);
  const updated = structuredClone(data);
  updated.core.rates.exalted = 500;
  updated.lines = updated.lines.filter(({ id }) => id !== "annul");
  store.recordOverview(league, health("Currency", "exchange", now), normalizeOverview(updated, currency));

  const daily = market.daily(now);
  assert.deepEqual(daily.coreRates.map(({ id }) => id), coreCurrencies.map(({ id }) => id));
  assert.equal(daily.divineChaosRate.id, "divine-chaos");
  assert.equal(daily.divineChaosRate.displayQuote, "chaos");
  assert.equal(daily.divineChaosRate.displayRate, data.core.rates.chaos);
  const exchange = market.exchangeRates(now);
  assert.equal(exchange.rates.length, 7);
  assert.deepEqual(exchange.rates.slice(0, 2).map(({ id }) => id), ["divine", "divine-chaos"]);
  assert.equal(daily.coreRates.find(({ id }) => id === "divine").change24h.reference.price, data.core.rates.exalted);
  assert.equal(daily.coreRates.find(({ id }) => id === "divine").rate, 500);
  assert.equal(daily.coreRates.find(({ id }) => id === "mirror").change24h.percent, 0);
  assert.equal(daily.coreRates.find(({ id }) => id === "annul").rate, null);
  assert.deepEqual(daily.bossFragments.map(({ item, turnoverDivine }) => [item.sourceId, turnoverDivine]), [
    ["faded-crisis-fragment", 2.5], ["ancient-crisis-fragment", 1.5],
  ]);
  assert.equal(daily.bossFragments[0].change24h, null);
  assert.equal(daily.bossFragments[1].change24h.percent, 100);
  assert.equal(daily.movers.popular_uniques.gainers[0].item.sourceId, "weapon");
  assert.equal(daily.sources.find(({ type }) => type === "Runes").health.status, "unavailable");
  assert.ok(daily.groupStatus.socketables.unavailableSources.includes("Runes"));
  assert.ok(daily.groupStatus.crafting.staleSources.includes("Delirium"));
  assert.ok(!daily.groupStatus.boss_fragments.sources.includes("Delirium"));
  assert.ok(daily.groupStatus.boss_fragments.sources.includes("Expedition"));
  assert.ok(daily.groupStatus.popular_uniques.latestObservationAt <= now);
  assert.equal(daily.sourceFreshness.find(({ source }) => source.type === "Currency").status, "fresh");

  const priorGeneration = league.generation;
  const next = store.recordDiscovery(league, { id: "Next", name: "Next" }, null,
    health("leagues", "discovery", at(1)));
  assert.notEqual(priorGeneration, next.generation);
  assert.equal(market.history(item(uniques, "weapon").key, "league", at(1)), null);
  assert.equal(market.daily(at(1)).warmup.phase, "launch");
});

test("currency-filtered lastKnown and history skip missing-rate snapshots in SQLite without scanning sample_rates", async (t) => {
  const { store, league, market } = await storeFor(t);
  for (let h = -299; h <= 0; h++) {
    save(store, league, runes, at(h), [["no-chaos", 1 + (h + 300) * 0.01, 10]], {
      primary: "divine",
      rates: { divine: 1, exalted: 400 },
    });
  }
  const key = item(runes, "no-chaos").key;
  assert.equal([...store.itemObservationsNewestFirst(league, key, now, "chaos")].length, 0);

  let rateReads = 0;
  const originalSampleRates = store.sampleRates.bind(store);
  store.sampleRates = (...args) => {
    rateReads++;
    return originalSampleRates(...args);
  };

  const missingHistory = market.history(key, "league", now, "chaos");
  assert.equal(missingHistory.points.length, 0);
  assert.equal(rateReads, 0);

  const missingItem = market.item(key, now, "chaos");
  assert.equal(missingItem.displayStatus, "missing_rate");
  assert.equal(missingItem.lastKnown, null);
  // Only the canonical 7d window + tolerance (`-170..0`, 171 hours) reads rates; `lastKnown` skips all 300 hours in SQL.
  assert.equal(rateReads, 171);

  // Older Chaos snapshot followed by an unchanged validation and later Div/Ex-only snapshots keeps validated Chaos lastKnown.
  const baseAt = at(-50);
  const validatedAt = at(-49);
  const fp = "chaos-fp";
  save(store, league, idols, baseAt, [["with-chaos", 2, 10]], {
    primary: "divine",
    rates: { divine: 1, exalted: 400, chaos: 20 },
    poll: { fingerprint: fp, lastChangedAt: baseAt },
  });
  store.recordOverview(league, health("Idols", "exchange", validatedAt, {
    status: "unchanged",
    lastChangedAt: baseAt,
    fingerprint: fp,
  }));
  for (let h = -48; h <= 0; h++) {
    save(store, league, idols, at(h), [["with-chaos", 3, 10]], {
      primary: "divine",
      rates: { divine: 1, exalted: 400 },
    });
  }

  rateReads = 0;
  const chaosKey = item(idols, "with-chaos").key;
  assert.equal([...store.itemObservationsNewestFirst(league, chaosKey, now, "chaos")].length, 1);
  const recovered = market.item(chaosKey, now, "chaos");
  assert.equal(recovered.displayStatus, "missing_rate");
  assert.equal(recovered.lastKnown?.chaos, 40);
  assert.equal(recovered.lastKnown?.validatedAt, validatedAt);
});
