import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HOUR } from "../dist/shared.js";
import { marketConfig } from "../dist/market-data/config.js";
import { publicationGroup } from "../dist/market-data/taxonomy.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { buildPriceAlertMessage } from "../dist/alerts/presentation.js";
import { evaluatePriceSignals, rankPriceSignals } from "../dist/alerts/signals.js";
import { MarketStore } from "../dist/market-data/store.js";

const now = Date.UTC(2026, 10, 30, 14);
const hour = (at) => Math.floor(at / HOUR);
const at = (hours) => now + hours * HOUR;
const currency = { type: "Currency", family: "exchange" };
const runes = { type: "Runes", family: "exchange" };
const fragments = { type: "Fragments", family: "exchange" };

function item(source, id, group = publicationGroup(source.type, id)) {
  return {
    source: source.type, family: source.family, sourceId: id, name: id, variant: null,
    corrupted: null, key: JSON.stringify([source.family, source.type, id, null, null]), group,
    category: null, mechanics: [], iconUrl: null, detailsId: null,
  };
}

function health(source, time, status = "changed") {
  return { endpoint: source.type, family: source.family, hour: hour(time), checkedAt: time,
    lastSuccessAt: time, lastChangedAt: time, status, fingerprint: String(time), error: null,
    etag: null, httpDate: time, cacheAgeSeconds: null, nextRequestAt: null };
}

function save(store, league, source, time, rows, { primary = "divine", rates = { divine: 1, exalted: 400 } } = {}) {
  store.recordOverview(league, health(source, time), { source, primary, rates,
    lines: rows.map(([id, price, activity, group]) => ({ item: item(source, id, group), price, activity })) });
}

async function setup(t, config = marketConfig(), selectedAt = at(-200)) {
  const dir = await mkdtemp(join(tmpdir(), "reporter-alerts-"));
  const store = new MarketStore(join(dir, "market.sqlite"));
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, selectedAt,
    { ...health({ type: "leagues", family: "discovery" }, selectedAt), endpoint: "leagues" });
  return { store, league, analytics: new MarketAnalytics(store, config) };
}

test("alert config defaults and validation keep item eligibility separate from movement gates", () => {
  const config = marketConfig();
  assert.deepEqual(config.alerts.dailyBudgets, { currencyRate: 3, itemPrice: 5, mechanicActivity: 2 });
  assert.deepEqual(config.alerts.colors, { rise: 0x22c55e, fall: 0xef4444, info: 0x64748b });
  assert.equal(config.alerts.enabled, true);
  assert.equal(config.alerts.bossFragmentsLimit, 5);
  assert.deepEqual(config.alerts.groups.socketables, { minPercent: 25, minAbsolute: 0.5, cooldownMs: 12 * HOUR });
  assert.throws(() => marketConfig({ alerts: { groups: { currency_rate: { min_change_divine: 1 } } } }), /not applicable/);
  assert.throws(() => marketConfig({ alerts: { daily_budgets: { item_price: 1.5 } } }), /item_price/);
});

test("signals cover both price directions, inherit activity and price floors, and use effective phase gates", async (t) => {
  const config = marketConfig();
  const { store, league, analytics } = await setup(t, config);
  save(store, league, runes, at(-6), [["rise", 2, 100], ["fall", 3, 100], ["inactive", 2, 99],
    ["cheap", 0.2, 5000], ["below-alert-absolute", 0.5, 100]]);
  save(store, league, runes, now, [["rise", 3, 100], ["fall", 2, 100], ["inactive", 3, 99],
    ["cheap", 0.4, 5000], ["below-alert-absolute", 0.7, 100]]);
  const snapshot = analytics.alertSnapshot(now);
  const signals = evaluatePriceSignals(snapshot, config, hour(now));
  assert.deepEqual(signals.map(({ item: subject, direction }) => [subject.sourceId, direction]), [["rise", 1], ["fall", -1]]);
  assert.equal(evaluatePriceSignals(snapshot, config, hour(now) - 1).length, 0);

  const launch = marketConfig();
  const { store: launchStore, league: launchLeague, analytics: launchAnalytics } =
    await setup(t, launch, at(-20));
  save(launchStore, launchLeague, runes, at(-6), [["launch", 2, 100]]);
  save(launchStore, launchLeague, runes, now, [["launch", 4, 100]]);
  assert.equal(evaluatePriceSignals(launchAnalytics.alertSnapshot(now), launch, hour(now)).length, 0);
});

test("price-alert thresholds are inclusive in both directions for every category", async t => {
  const config = marketConfig();
  const cases = [
    ["core_currency", currency, 10, 10, null, ["divine", "chaos", "annul"], "exalted"],
    ["currency_movers", currency, 0.4, 0.1, 1000],
    ["socketables", runes, 2, 0.5, 100],
    ["crafting", {type: "Essences", family: "exchange"}, 0.4, 0.1, 250],
    ["lineage_supports", {type: "LineageSupportGems", family: "exchange"}, 5, 1, 100],
    ["popular_uniques", {type: "UniqueWeapons", family: "stash"}, 10, 2, 50],
    ["boss_fragments", fragments, 2.5, 0.5, 0],
  ];
  for (const [group, source, baseline, absolute, activity, ids = ["rise", "fall", "below"], primary = "divine"] of cases) {
    await t.test(group, async sub => {
      const {store, league, analytics} = await setup(sub, config);
      const reference = group === "core_currency" ? 100 : baseline;
      save(store, league, source, at(-6), ids.map(id => [id, reference, activity, group]), {primary});
      const current = [reference + absolute, reference - absolute, reference + absolute * 0.999];
      save(store, league, source, now, ids.map((id, i) => [id, current[i], activity, group]), {primary});
      const signals = evaluatePriceSignals(analytics.alertSnapshot(now), config, hour(now));
      assert.deepEqual(signals.map(signal => [signal.item.sourceId, signal.direction]), [[ids[0], 1], [ids[1], -1]]);
    });
  }
});

test("core rates use native quotes and Launch allows only qualifying rate signals", async (t) => {
  const config = marketConfig();
  const { store, league, analytics } = await setup(t, config, at(-20));
  save(store, league, currency, at(-6), [["chaos", 400, null, "core_currency"], ["divine", 400, null, "core_currency"]],
    { primary: "exalted" });
  save(store, league, currency, now, [["chaos", 500, null, "core_currency"], ["divine", 600, null, "core_currency"]],
    { primary: "exalted" });
  const snapshot = analytics.alertSnapshot(now);
  const signals = evaluatePriceSignals(snapshot, config, hour(now));
  assert.equal(signals.length, 2);
  assert.ok(signals.every(({ type, change: movement, activity }) =>
    type === "currency_rate" && movement.current.quote === "exalted" && activity === null));
  assert.deepEqual(rankPriceSignals(signals, config.analytics.weights).map(({ key }) => key),
    [item(currency, "divine", "core_currency").key, item(currency, "chaos", "core_currency").key]);
});

test("boss alerts rank the current top-five turnover cohort before checking acquisition hour", async (t) => {
  const config = marketConfig({ alerts: { boss_fragments_limit: 2 } });
  const { store, league, analytics } = await setup(t, config);
  const ids = ["ancient-crisis-fragment", "faded-crisis-fragment", "weathered-crisis-fragment",
    "cowardly-fate", "deadly-fate", "victorious-fate"];
  const oldRows = ids.map((id, index) => [id, 1, 1000 - index * 100]);
  const currentRows = ids.map((id, index) => [id, index < 2 ? 1.6 : 5, 1000 - index * 100]);
  save(store, league, fragments, at(-6), oldRows);
  save(store, league, fragments, now, currentRows);
  const snapshot = analytics.alertSnapshot(now);
  const signals = evaluatePriceSignals(snapshot, config, hour(now));
  assert.deepEqual(signals.map(({ item: subject }) => subject.sourceId), ids.slice(0, 2));
});

test("partial source failures and stale cached acquisitions do not confirm; ranking is stable", async (t) => {
  const config = marketConfig();
  const { store, league, analytics } = await setup(t, config);
  save(store, league, runes, at(-6), [["signal", 1, 100]]);
  save(store, league, currency, at(-5), [["divine", 100, null, "core_currency"]], {primary: "exalted"});
  save(store, league, runes, now, [["signal", 2, 100]]);
  const snapshot = analytics.alertSnapshot(now);
  const signals = evaluatePriceSignals(snapshot, config, hour(now));
  assert.equal(rankPriceSignals(signals, config.analytics.weights)[0].key, signals[0].key);
  const replayed = { ...snapshot, observations: snapshot.observations.map((observation) => ({
    ...observation, current: { ...observation.current,
      observation: { ...observation.current.observation, hour: hour(now) - 1 } },
  })) };
  assert.deepEqual(evaluatePriceSignals(replayed, config, hour(now)), []);

  store.recordOverview(league, { ...health(runes, at(1)), hour: hour(at(1)), status: "unavailable", error: "probe" }, null);
  save(store, league, currency, at(1), [["divine", 150, null, "core_currency"]], {primary: "exalted"});
  const healthy = evaluatePriceSignals(analytics.alertSnapshot(at(1)), config, hour(at(1)));
  assert.deepEqual(healthy.map(({type}) => type), ["currency_rate"]);
});

test("core-currency alerts display observation-time Div equivalents at >= 1 Div while keeping 6h change in Ex", async t => {
  const config = marketConfig();
  const { store, league, analytics } = await setup(t, config);
  save(store, league, currency, at(-6), [
    ["divine", 400, null, "core_currency"],
    ["perfect-exalted-orb", 400, null, "core_currency"],
    ["perfect-chaos-orb", 300, null, "core_currency"],
  ], { primary: "exalted", rates: { divine: 1 / 400, exalted: 1 } });
  save(store, league, currency, now, [
    ["divine", 500, null, "core_currency"],
    ["perfect-exalted-orb", 600, null, "core_currency"],
    ["perfect-chaos-orb", 450, null, "core_currency"],
  ], { primary: "exalted", rates: { divine: 1 / 300, exalted: 1 } });

  const signals = evaluatePriceSignals(analytics.alertSnapshot(now), config, hour(now));
  const { message } = buildPriceAlertMessage(signals, league, { timezone: config.daily.timezone, colors: config.alerts.colors });
  assert.equal(message.embeds.length, 3);
  const byTitle = new Map(message.embeds.map(embed => [embed.title.replace(/\\/g, ""), embed]));
  const fields = (title: string) => new Map(byTitle.get(title)!.fields.map(field => [field.name, field.value]));

  const perfectEx = fields("perfect-exalted-orb");
  assert.equal(perfectEx.get("Previous"), "400 Ex (1 Div)");
  assert.equal(perfectEx.get("Current"), "600 Ex (2 Div)");
  assert.equal(perfectEx.get("6h change"), "↑ +50% · +200 Ex");

  const perfectChaos = fields("perfect-chaos-orb");
  assert.equal(perfectChaos.get("Previous"), "300 Ex");
  assert.equal(perfectChaos.get("Current"), "450 Ex (1.5 Div)");
  assert.equal(perfectChaos.get("6h change"), "↑ +50% · +150 Ex");

  const divine = fields("divine");
  assert.equal(divine.get("Previous"), "400 Ex");
  assert.equal(divine.get("Current"), "500 Ex");
});
