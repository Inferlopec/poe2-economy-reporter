import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { removeCollectionCycleTables } from "./fixtures/market-schema.mjs";
import { AlertRunner } from "../dist/alerts/runner.js";
import type { AlertOutcomeRow } from "../dist/alerts/store.js";
import { buildCalibrationReport } from "../dist/calibration/report.js";
import type { CalibrationReplayOutcome } from "../dist/calibration/report.js";
import { main } from "../dist/cli.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { FluxerRest } from "../dist/fluxer/rest.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { marketConfig } from "../dist/market-data/config.js";
import { marketHour } from "../dist/market-data/model.js";
import { MarketStore, databaseName } from "../dist/market-data/store.js";
import { publicationGroup } from "../dist/market-data/taxonomy.js";
import { HOUR } from "../dist/shared.js";

const currency = { type: "Currency", family: "exchange" as const };
const runes = { type: "Runes", family: "exchange" as const };
const essence = { type: "Essences", family: "exchange" as const };
const fragments = { type: "Fragments", family: "exchange" as const };
const target = { instance: "https://fluxer.example/api", guild: "100", channel: "101" };
const bot = "102";

function remoteMessage(id: string, at: number, payload: { content?: string; embeds?: unknown[] }) {
  return {
    id,
    channel_id: target.channel,
    guild_id: target.guild,
    author: { id: bot, bot: true },
    type: 0,
    content: payload.content ?? "",
    timestamp: new Date(at).toISOString(),
    embeds: payload.embeds ?? [],
    pinned: false,
    attachments: [],
    mentions: [],
    mention_roles: [],
    mention_everyone: false,
  };
}

function makeAlertHarness(
  store: MarketStore,
  config: ReturnType<typeof marketConfig>,
  clockRef: { now: number },
  shouldFailPost?: (callIndex: number) => boolean,
  beforeReservation?: () => void,
) {
  let posts = 0;
  const deliveredKeys: Array<{ type: string; day: string; key: string }> = [];
  const rest = new FluxerRest(target.instance, "test-secret", {
    now: () => clockRef.now,
    fetch: async (_url, init) => {
      if (init.method === "GET") return Response.json([]);
      posts++;
      if (shouldFailPost?.(posts)) throw Error("network drop");
      const body = JSON.parse(String(init.body));
      return Response.json(remoteMessage(String(5000 + posts), clockRef.now, body));
    },
  });
  const runner = new AlertRunner(
    store,
    new MarketAnalytics(store, config),
    config,
    target,
    async () => new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, null, () => clockRef.now),
    entry => {
      if ((entry.status === "sent" || entry.status === "unknown") && typeof entry.key === "string") {
        deliveredKeys.push({ type: String(entry.type), day: String(entry.day), key: entry.key });
      }
    },
    beforeReservation && (async () => {
      beforeReservation();
      return null;
    }),
    () => clockRef.now,
  );
  return { runner, deliveredKeys, getPosts: () => posts };
}

function traceBaseReplay() {
  const decisions: CalibrationReplayOutcome[] = [];
  type SignalOutcome = Pick<AlertOutcomeRow, "hour" | "signalKey" | "outcome">;
  return {
    onReplayOutcome(decision: CalibrationReplayOutcome) {
      if (decision.scale === 1) decisions.push(decision);
    },
    assertMatches(actual: readonly SignalOutcome[]) {
      const sorted = (rows: readonly {hour: number; signalKey: string; outcome: string}[]) =>
        rows.map(({hour, signalKey, outcome}) => ({hour, signalKey, outcome}))
          .sort((a, b) => a.hour - b.hour || a.signalKey.localeCompare(b.signalKey));
      assert.deepEqual(sorted(decisions), sorted(actual));
    },
  };
}

function item(source: { type: string; family: "exchange" | "stash" }, id: string, name = id) {
  return {
    source: source.type,
    family: source.family,
    sourceId: id,
    name,
    variant: null,
    corrupted: null,
    key: JSON.stringify([source.family, source.type, id, null, null]),
    group: publicationGroup(source.type, id),
    category: null,
    mechanics: [],
    iconUrl: null,
    detailsId: null,
  };
}

function health(endpoint: string, family: "exchange" | "stash" | "discovery", at: number, status = "changed" as const) {
  return {
    endpoint,
    family,
    hour: marketHour(at),
    checkedAt: at,
    lastSuccessAt: status === "unavailable" || status === "stale" ? null : at,
    lastChangedAt: status === "changed" ? at : null,
    status,
    fingerprint: status === "changed" ? String(at) : null,
    etag: null,
    httpDate: null,
    cacheAgeSeconds: null,
    nextRequestAt: null,
    error: status === "unavailable" ? "boom" : null,
  };
}

function save(
  store: MarketStore,
  league: ReturnType<MarketStore["currentLeague"]>,
  source: { type: string; family: "exchange" | "stash" },
  at: number,
  rows: readonly [string, number, number | null, string?][],
  { primary = "divine", rates = { divine: 1, exalted: 400 } } = {},
) {
  store.recordOverview(league!, health(source.type, source.family, at), {
    source,
    primary,
    rates,
    lines: rows.map(([id, price, activity, name]) => ({
      item: item(source, id, name ?? id),
      price,
      activity,
    })),
  });
}

test("calibration-report returns valid JSON when no league is selected", () => {
  const store = new MarketStore(":memory:");
  try {
    const report = buildCalibrationReport(store, marketConfig(), Date.UTC(2026, 11, 2, 12));
    assert.equal(report.reportSchemaVersion, 1);
    assert.equal(report.league, null);
    assert.equal(report.storage.schemaVersion, 10);
  } finally {
    store.close();
  }
});

test("v7 and v8 databases open read-only and upgrade without inventing collection completion", async t => {
  for (const version of [7, 8]) {
    await t.test(`schema v${version}`, async t => {
      const dir = await mkdtemp(join(tmpdir(), "reporter-cal-mig-"));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const path = join(dir, "market.sqlite");
      const now = Date.UTC(2026, 11, 2, 12, 5);

      let store = new MarketStore(path);
      const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", now - 48 * HOUR));
      save(store, league, runes, now, [["rune-a", 2, 500]]);
      store.close();

      const db = new DatabaseSync(path);
      removeCollectionCycleTables(db);
      if (version === 7) db.exec("DROP TABLE alert_outcomes;");
      db.exec(`PRAGMA user_version = ${version};`);
      db.close();

      const ro = new MarketStore(path, true);
      try {
        const report = buildCalibrationReport(ro, marketConfig(), now);
        assert.equal(report.storage.schemaVersion, version);
        assert.equal(report.actualAlertOutcomes?.available, version === 8);
        assert.equal(report.alertSimulation?.cycleTrackingFromHour, null);
      } finally {
        ro.close();
      }

      store = new MarketStore(path);
      try {
        assert.equal(store.status(now).schemaVersion, 10);
        const report = buildCalibrationReport(store, marketConfig(), now);
        assert.equal(report.actualAlertOutcomes?.available, true);
        assert.equal(report.alertSimulation?.cycleTrackingFromHour, null);
        assert.equal([...store.observationsAt(league!, marketHour(now))].length, 1);
      } finally {
        store.close();
      }
    });
  }
});

test("calibration-report simulates 6h grid, 24h blind-spot with anti-echo, Daily near-misses, Boss churn, and health", () => {
  const store = new MarketStore(":memory:");
  try {
    const start = Date.UTC(2026, 11, 1, 0, 0); // 00:00 UTC; Daily 09:00 Riga = 07:00 UTC (h=7, h=31)
    const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } });
    const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", start - 200 * HOUR));

    // Simulate 36 hours: [0..35] relative to `start`.
    // 1. `gradual-drift`: +9% every 6h -> +9% 6h (never triggers 25% 6h), +41.16% over 24h (triggers 1.5x = 37.5% 24h blind-spot!).
    // 2. `spike-echo`: jumps +40% at hour 8 and hour 9 (confirms 6h at hour 9!), then stays flat through hour 35 -> anti-echo suppresses 24h for 25h!
    // 3. `near-price` / `near-activity` / `near-percent` / `near-abs` / `daily-gainer` for Daily at 09:00 Europe/Riga (07:00 UTC in Dec).
    const totalHours = 36;
    let prevRunesChangedAt = start;
    let prevRunesFp = "";
    for (let h = 0; h <= totalHours; h++) {
      const at = start + h * HOUR;
      const driftPrice = 2 * 1.09 ** (h / 6);
      const spikePrice = h < 8 ? 2 : 2.8;
      // Daily slot is at 07:00 UTC -> h=7 and h=31 (24h later).
      const gainerPrice = h < 31 ? 2 : 3; // +50%, +1 Div at h=31
      const nearPrice = h < 31 ? 0.2 : 0.45; // +125%, +0.25 Div, fails minPrice 0.5
      const nearActivity = h < 31 ? 2 : 3; // fails minActivity 100 (activity = 50)
      const nearPercent = h < 31 ? 10 : 10.5; // +5%, +0.5 Div, fails minPercent 10%
      const nearAbs = h < 31 ? 0.5 : 0.6; // +20%, +0.1 Div, fails minAbsolute 0.2 Div

      if (h === 18) {
        // Record unchanged poll for Runes pointing to h=17 changed sample.
        store.recordOverview(league, {
          ...health("Runes", "exchange", at, "unchanged"),
          lastSuccessAt: at,
          lastChangedAt: prevRunesChangedAt,
          fingerprint: prevRunesFp,
        });
      } else if (h === 19) {
        store.recordOverview(league, health("Runes", "exchange", at, "stale"));
      } else if (h === 20) {
        store.recordOverview(league, health("Runes", "exchange", at, "unavailable"));
      } else {
        prevRunesChangedAt = at;
        prevRunesFp = String(at);
        save(store, league, runes, at, [
          ["gradual-drift", driftPrice, 500, "Gradual Drift Rune"],
          ["spike-echo", spikePrice, 500, "Spike Echo Rune"],
          ["daily-gainer", gainerPrice, 500, "Daily Gainer Rune"],
          ["near-price", nearPrice, 500, "Near Price Rune"],
          ["near-activity", nearActivity, 50, "Near Activity Rune"],
          ["near-percent", nearPercent, 500, "Near Percent Rune"],
          ["near-abs", nearAbs, 500, "Near Abs Rune"],
        ]);
      }

      // Boss fragments: swap #1/#5 leader on odd/even hours to create churn.
      save(store, league, fragments, at, [
        ["ancient-crisis-fragment", 2, h % 2 === 0 ? 1000 : 100, "Ancient Crisis Fragment"],
        ["faded-crisis-fragment", 2, 900, "Faded Crisis Fragment"],
        ["weathered-crisis-fragment", 2, 800, "Weathered Crisis Fragment"],
        ["cowardly-fate", 2, 700, "Cowardly Fate"],
        ["deadly-fate", 2, 600, "Deadly Fate"],
        ["victorious-fate", 2, h % 2 === 0 ? 100 : 1000, "Victorious Fate"],
      ]);
    }

    // Record one actual outcome in alert_outcomes to verify summary + bounds.
    const outcomeDay = "2026-12-01";
    store.alerts.recordOutcomes(league!.generation, marketHour(start + 9 * HOUR), outcomeDay, "skipped", start + 9 * HOUR, [{
      type: "item_price",
      marketGroup: "socketables",
      signalKey: item(runes, "spike-echo").key,
      itemName: "Spike Echo Rune",
      variant: null,
      direction: 1,
      quote: "divine",
      prevPrice: 2,
      currPrice: 2.8,
      percent: 40,
      absolute: 0.8,
      activityKind: "turnover",
      activityValue: 500,
      outcome: "sent",
    }]);

    const now = start + totalHours * HOUR;
    const report = buildCalibrationReport(store, config, now);

    // Health summary
    const runeHealth = report.collectionHealth!.find(s => s.source === "Runes")!;
    assert.equal(runeHealth.unchanged, 1);
    assert.equal(runeHealth.stale, 1);
    assert.equal(runeHealth.unavailable, 1);
    assert.ok(runeHealth.changed > 20);

    // Actual outcomes summary
    assert.equal(report.actualAlertOutcomes!.available, true);
    assert.equal(report.actualAlertOutcomes!.totalConfirmed, 1);
    assert.equal(report.actualAlertOutcomes!.recentSamples.length, 1);
    assert.equal(report.actualAlertOutcomes!.recentSamples[0]!.itemName, "Spike Echo Rune");

    // 6h grid monotonicity: softer thresholds fire >= stricter thresholds.
    const grid = report.alertSimulation!.grid6h;
    assert.deepEqual(grid.map(g => g.scale), [0.75, 1, 1.25, 1.5, 2]);
    for (let i = 1; i < grid.length; i++) {
      assert.ok(grid[i - 1]!.totalConfirmed >= grid[i]!.totalConfirmed);
    }
    const base6h = grid.find(g => g.scale === 1)!;
    assert.ok(base6h.topExamples.some(e => e.itemName === "Spike Echo Rune"));
    assert.ok(!base6h.topExamples.some(e => e.itemName === "Gradual Drift Rune"));

    // 24h blind-spot catches gradual-drift at 1.5x (37.5%), and suppresses spike-echo via 25h anti-echo!
    const blind15 = report.alertSimulation!.blindSpot24h.find(b => b.scaleOf6hThreshold === 1.5)!;
    assert.ok(blind15.totalFired >= 1);
    const driftExample = blind15.topExamples.find(e => e.itemName === "Gradual Drift Rune");
    assert.ok(driftExample);
    assert.ok(driftExample.max6hInLast24h !== null && driftExample.max6hInLast24h < 25);
    assert.ok(!blind15.topExamples.some(e => e.itemName === "Spike Echo Rune"));

    // Daily calibration: day 2 (h=31) has 3 gainers (gradual-drift, spike-echo, daily-gainer) and 4 single-gate near misses.
    const socketDaily = report.dailyCalibration!.byGroup.socketables;
    assert.equal(socketDaily.gainersPerDay.max, 3);
    assert.deepEqual(socketDaily.nearMissSingleGate, {
      onlyPrice: 1,
      onlyActivity: 1,
      onlyPercent: 1,
      onlyAbsolute: 1,
    });

    // Boss fragments churn > 0 due to alternating top-5 leader
    assert.ok(report.bossFragments!.hoursEvaluated > 20);
    assert.ok(report.bossFragments!.top5ChurnRate > 0.5);
  } finally {
    store.close();
  }
});

test("calibration-report bounds arrays and CLI supports --days validation", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reporter-cal-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  t.after(() => {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
  });

  const missingDatabaseOutput: string[] = [];
  await assert.rejects(() => main(["calibration-report"], text => missingDatabaseOutput.push(text)),
    /unable to open database file/i);
  assert.deepEqual(missingDatabaseOutput, []);

  const store = new MarketStore(join(dir, databaseName));
  const now = Date.UTC(2026, 11, 2, 12, 5);
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", now - 240 * HOUR));
  for (let i = 0; i < 60; i++) {
    const h = now - (10 + i) * HOUR;
    store.alerts.recordOutcomes(league!.generation, marketHour(h), "2026-12-01", "established", h, [{
      type: "currency_rate",
      marketGroup: "core_currency",
      signalKey: `currency-${i}`,
      itemName: `Currency ${i}`,
      variant: null,
      direction: 1,
      quote: "exalted",
      prevPrice: 100,
      currPrice: 120,
      percent: 20,
      absolute: 20,
      activityKind: null,
      activityValue: null,
      outcome: "sent",
    }]);
  }
  save(store, league, currency, now, [["divine", 400, null]], { primary: "exalted", rates: { divine: 1 / 400, exalted: 1 } });
  store.close();

  const outFull: string[] = [];
  await main(["calibration-report"], text => outFull.push(text));
  const parsedFull = JSON.parse(outFull.join(""));
  assert.equal(parsedFull.actualAlertOutcomes.recentSamples.length, 50);
  assert.equal(parsedFull.window.daysRequested, null);

  const outDays: string[] = [];
  await main(["calibration-report", "--days", "7"], text => outDays.push(text));
  assert.equal(JSON.parse(outDays.join("")).window.daysRequested, 7);

  const outEq: string[] = [];
  await main(["calibration-report", "--days=3"], text => outEq.push(text));
  assert.equal(JSON.parse(outEq.join("")).window.daysRequested, 3);

  await assert.rejects(() => main(["calibration-report", "--days", "0"]), /--days/);
  await assert.rejects(() => main(["calibration-report", "--days", "abc"]), /--days/);
  await assert.rejects(() => main(["calibration-report", "--unknown"]), /Usage:/);
});

test("calibration-report preserves 6h history across long unchanged streaks (parity with AlertRunner)", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const start = Date.UTC(2026, 11, 1, 0, 5);
  const clockRef = { now: start };
  const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", start - 200 * HOUR));
  const { runner, getPosts } = makeAlertHarness(store, config, clockRef);
  const signal = new AbortController().signal;

  // Hour 0: changed snapshot at 2 Div.
  save(store, league, runes, start, [["rune-unchanged", 2, 500, "Unchanged Streak Rune"]]);
  const changedAt = start;
  const fp = String(start);
  await runner.evaluate(marketHour(start), signal);

  // Hours 1..35: 35 consecutive unchanged polls pointing back to hour 0 (> LOOKBACK_HOURS).
  for (let h = 1; h <= 35; h++) {
    const at = start + h * HOUR;
    clockRef.now = at;
    store.recordOverview(league, {
      ...health("Runes", "exchange", at, "unchanged"),
      lastSuccessAt: at,
      lastChangedAt: changedAt,
      fingerprint: fp,
    });
    await runner.evaluate(marketHour(at), signal);
  }

  // Hours 36 and 37: two independent changed spikes at 3 Div (+50%).
  for (const h of [36, 37]) {
    const at = start + h * HOUR;
    clockRef.now = at;
    save(store, league, runes, at, [["rune-unchanged", 3, 500, "Unchanged Streak Rune"]]);
    await runner.evaluate(marketHour(at), signal);
  }

  assert.equal(getPosts(), 1);
  const actualOutcomes = store.alerts.outcomes(league!.generation, marketHour(start), marketHour(clockRef.now))!;
  assert.equal(actualOutcomes.filter(r => r.outcome === "sent").length, 1);

  const report = buildCalibrationReport(store, config, clockRef.now);
  const base6h = report.alertSimulation!.grid6h.find(g => g.scale === 1)!;
  assert.equal(base6h.totalConfirmed, 1);
  assert.equal(base6h.totalFired, 1);
  assert.equal(base6h.totalMessages, 1);
  assert.equal(base6h.topExamples[0]!.itemName, "Unchanged Streak Rune");
});

test("calibration-report counts quota pressure in delivery messages rather than individual signals", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const start = Date.UTC(2026, 11, 1, 0, 5);
  const clockRef = { now: start };
  const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", start));
  let failPost = false;
  const { runner, deliveredKeys } = makeAlertHarness(store, config, clockRef, () => failPost);
  const signal = new AbortController().signal;

  // Day 1 (2026-12-01 UTC / Riga): 5 items confirm together in hour 7 -> 1 batched item_price message.
  for (let h = 0; h <= 7; h++) {
    const at = start + h * HOUR;
    clockRef.now = at;
    const price = h < 6 ? 2 : 3;
    save(
      store,
      league,
      runes,
      at,
      Array.from({ length: 5 }, (_, i) => [`batch-rune-${i + 1}`, price, 500, `Batch Rune ${i + 1}`]),
    );
    await runner.evaluate(marketHour(at), signal);
  }

  // Day 2 (2026-12-02): 5 distinct hours each confirm 1 item (4 sent + 1 unknown) -> 5 messages (hits item budget = 5).
  const day2 = start + 24 * HOUR;
  for (let h = -6; h <= 7; h++) {
    const at = day2 + h * HOUR;
    clockRef.now = at;
    failPost = h === 7;
    const rows: Array<[string, number, number, string]> = [];
    for (let slot = 0; slot < 5; slot++) {
      const price = h >= 2 + slot ? 3 : 2;
      rows.push([`spread-rune-${slot + 1}`, price, 500, `Spread Rune ${slot + 1}`]);
    }
    save(store, league, runes, at, rows);
    await runner.evaluate(marketHour(at), signal);
  }

  assert.equal(deliveredKeys.length, 6);
  const report = buildCalibrationReport(store, config, clockRef.now);
  const actualDay = report.actualAlertOutcomes!.byLocalDay!;
  assert.equal(actualDay.daysWithConfirmed, 2);
  assert.equal(actualDay.itemMessagesPerDay.min, 1);
  assert.equal(actualDay.itemMessagesPerDay.max, 5);
  assert.equal(actualDay.itemDaysAtQuota, 1);

  const base6h = report.alertSimulation!.grid6h.find(g => g.scale === 1)!;
  assert.equal(base6h.totalConfirmed, 20);
  assert.equal(base6h.totalFired, 10);
  assert.equal(base6h.totalMessages, 6);
  assert.equal(base6h.quotaPressure.daysEvaluated, 2);
  assert.equal(base6h.quotaPressure.itemMessagesPerDay.min, 1);
  assert.equal(base6h.quotaPressure.itemMessagesPerDay.max, 5);
  assert.equal(base6h.quotaPressure.itemDaysOverBudget, 0);

  // If budget were tightened to 4, Day 2 (5 messages) exceeds budget while Day 1 (5 signals in 1 message) does not.
  const tightConfig = marketConfig({
    league_warmup: { skip_for_league_id: "Trade" },
    alerts: { daily_budgets: { item_price: 4 } },
  });
  const tightReport = buildCalibrationReport(store, tightConfig, clockRef.now);
  const tightBase = tightReport.alertSimulation!.grid6h.find(g => g.scale === 1)!;
  assert.equal(tightBase.quotaPressure.itemDaysOverBudget, 1);
});

test("calibration-report Daily excludes items missing from the latest snapshot and stale/unavailable sources (parity with MarketAnalytics)", t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  // 2026-12-01 07:00 UTC = 09:00 Europe/Riga (Daily slot).
  const slotAt = Date.UTC(2026, 11, 2, 7, 0);
  const refAt = slotAt - 24 * HOUR;
  const config = marketConfig();
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", refAt));

  // Runes: present at refAt (2 Div) and at slotAt - 1h (4 Div, +100%), then vanishes from the changed snapshot at slotAt!
  save(store, league, runes, refAt, [["vanishing-rune", 2, 500, "Vanishing Rune"]]);
  save(store, league, runes, slotAt - HOUR, [["vanishing-rune", 4, 500, "Vanishing Rune"]]);
  save(store, league, runes, slotAt, [["steady-rune", 2, 500, "Steady Rune"]]);

  // Essences: eligible +100% gainer at slotAt - 1h, then source poll at slotAt is 'stale'.
  save(store, league, essence, refAt, [["stale-essence", 2, 500, "Stale Essence"]]);
  save(store, league, essence, slotAt - HOUR, [["stale-essence", 4, 500, "Stale Essence"]]);
  store.recordOverview(league, health("Essences", "exchange", slotAt, "stale"));

  const analyticsDaily = new MarketAnalytics(store, config).daily(slotAt)!;
  assert.equal(analyticsDaily.movers.socketables.gainers.length, 0);
  assert.equal(analyticsDaily.movers.crafting.gainers.length, 0);

  const report = buildCalibrationReport(store, config, slotAt + 5 * 60_000, { days: 1 });
  assert.equal(report.dailyCalibration!.daysEvaluated, 1);
  assert.equal(report.dailyCalibration!.byGroup.socketables.gainersPerDay.max, 0);
  assert.equal(report.dailyCalibration!.byGroup.crafting.gainersPerDay.max, 0);
});

test("calibration-report 1.0x matches live AlertRunner and MarketAnalytics.daily on a multi-day fixture", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const start = Date.UTC(2026, 11, 1, 0, 5); // 00:05 UTC -> Daily slots at 07:00 UTC (h=7, h=31)
  const clockRef = { now: start };
  const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", start));
  const { runner, deliveredKeys } = makeAlertHarness(store, config, clockRef);
  const signal = new AbortController().signal;

  const dailySnapshots = new Map<number, ReturnType<MarketAnalytics["daily"]>>();
  let prevFragChangedAt = start;
  let prevFragFp = "";

  for (let h = 0; h <= 36; h++) {
    const at = start + h * HOUR;
    clockRef.now = at;
    // Currency: divine rate jumps +30% at h=8..9 (confirms at h=9, cooldown 12h), then flat.
    const divineEx = h < 8 ? 100 : 130;
    save(store, league, currency, at, [["divine", divineEx, null, "Divine Orb"]], {
      primary: "exalted",
      rates: { divine: 1 / divineEx, exalted: 1 },
    });

    // Socketables: 2 items spike at h=12..13 (batched into 1 message), then cooldown; 1 item rises steadily for Daily at h=31.
    const batchPrice = h < 12 ? 2 : 3;
    const dailyPrice = h < 31 ? 2 : 3;
    save(store, league, runes, at, [
      ["pair-a", batchPrice, 500, "Pair A"],
      ["pair-b", batchPrice, 500, "Pair B"],
      ["daily-steady", dailyPrice, 500, "Daily Steady"],
    ]);

    // Boss fragments: unchanged at h=20, top-5 fragment spikes at h=22..23.
    const bossSpike = h < 22 ? 2 : 3;
    if (h === 20) {
      store.recordOverview(league, {
        ...health("Fragments", "exchange", at, "unchanged"),
        lastSuccessAt: at,
        lastChangedAt: prevFragChangedAt,
        fingerprint: prevFragFp,
      });
    } else {
      prevFragChangedAt = at;
      prevFragFp = String(at);
      save(store, league, fragments, at, [
        ["ancient-crisis-fragment", bossSpike, 1000, "Ancient Crisis Fragment"],
        ["faded-crisis-fragment", 2, 900, "Faded Crisis Fragment"],
      ]);
    }

    await runner.evaluate(marketHour(at), signal);

    // Check live Daily at 07:00 UTC (h=7 and h=31).
    if (h === 7 || h === 31) {
      dailySnapshots.set(h, new MarketAnalytics(store, config).daily(at - 5 * 60_000));
    }
  }

  const report = buildCalibrationReport(store, config, clockRef.now);
  const actualRows = store.alerts.outcomes(league!.generation, marketHour(start), marketHour(clockRef.now))!;
  const base6h = report.alertSimulation!.grid6h.find(g => g.scale === 1)!;

  assert.equal(base6h.totalConfirmed, actualRows.length);
  assert.equal(base6h.totalFired, actualRows.filter(r => r.outcome === "sent").length);
  assert.equal(base6h.totalMessages, deliveredKeys.length);

  // Verify live Daily gainers count matches calibration-report across both Daily slots.
  const liveSocketGainers = [...dailySnapshots.values()].map(d => d!.movers.socketables.gainers.length);
  assert.equal(report.dailyCalibration!.daysEvaluated, liveSocketGainers.length);
  assert.equal(report.dailyCalibration!.byGroup.socketables.gainersPerDay.max, Math.max(...liveSocketGainers));
  assert.equal(report.dailyCalibration!.byGroup.socketables.gainersPerDay.min, Math.min(...liveSocketGainers));
});

test("calibration-report reflects reconciled delivery states (sent and deleted) on a read-only database", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reporter-cal-reconcile-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "market.sqlite");
  const now = Date.UTC(2026, 11, 2, 12, 5);
  const hour1 = marketHour(now - 2 * HOUR);
  const hour2 = marketHour(now);

  const store = new MarketStore(path);
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", now - 48 * HOUR));
  save(store, league, runes, now - 2 * HOUR, [["rune-a", 2, 500], ["rune-b", 2, 500]]);

  for (const [hour, keyId] of [[hour1, "rune-a"], [hour2, "rune-b"]] as const) {
    const at = hour * HOUR;
    store.alerts.evaluate(league!.generation, hour - 1, "established", [{ key: keyId, direction: 1, observedAt: at - HOUR }]);
    store.alerts.evaluate(league!.generation, hour, "established", [{ key: keyId, direction: 1, observedAt: at }]);
    const res = store.alerts.reserve({
      generation: league!.generation,
      hour,
      type: "item_price",
      day: "2026-12-02",
      now: at,
      eligibleUntil: at + 60_000,
      limit: 5,
      target: { ...target, bot },
      signals: [{ key: keyId, cooldownMs: 6 * HOUR }],
    });
    assert.equal(res.state, "reserved");
    if (res.state !== "reserved") continue;
    store.delivery.reserve(target.instance, bot, {
      key: res.key,
      guild: target.guild,
      channel: target.channel,
      digest: `digest-${hour}`,
      nonce: `nonce-${hour}`,
      eligibleUntil: at + 60_000,
      requestedAt: at,
    });
    store.delivery.claim(target.instance, bot, res.key, at, null);
    store.alerts.recordOutcomes(league!.generation, hour, "2026-12-02", "established", at, [{
      type: "item_price",
      marketGroup: "socketables",
      signalKey: keyId,
      itemName: keyId,
      variant: null,
      direction: 1,
      quote: "divine",
      prevPrice: 2,
      currPrice: 4,
      percent: 100,
      absolute: 2,
      activityKind: "turnover",
      activityValue: 500,
      outcome: "unknown",
    }]);
    // Reconcile directly in fluxer_delivery without rewriting alert_outcomes (simulating retention/bot reconcile).
    store.delivery.sent(target.instance, bot, res.key, `msg-${hour}`, at + 5_000);
    if (hour === hour2) store.delivery.deleted(target.instance, bot, res.key);
  }
  store.close();

  const ro = new MarketStore(path, true);
  try {
    const report = buildCalibrationReport(ro, marketConfig(), now);
    const outcomes = report.actualAlertOutcomes!;
    assert.equal(outcomes.totalConfirmed, 2);
    assert.equal(outcomes.byPhaseAndGroup[0]!.counts.sent, 2);
    assert.equal(outcomes.byPhaseAndGroup[0]!.counts.unknown, undefined);
    assert.ok(outcomes.recentSamples.every(s => s.outcome === "sent"));
  } finally {
    ro.close();
  }
});

test("calibration-report does not start cooldown on quota-rejected signals (parity with AlertRunner across midnight)", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  // 2026-12-01 13:05 UTC = 15:05 Europe/Riga. h=7 is 22:05 Riga, h=8 is 23:05 Riga, h=9 is 00:05 Riga (2026-12-02).
  const start = Date.UTC(2026, 11, 1, 13, 5);
  const clockRef = { now: start };
  const config = marketConfig({
    league_warmup: { skip_for_league_id: "Trade" },
    alerts: { daily_budgets: { item_price: 1 } },
  });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", start));
  const { runner, deliveredKeys } = makeAlertHarness(store, config, clockRef);
  const signal = new AbortController().signal;

  for (let h = 0; h <= 9; h++) {
    const at = start + h * HOUR;
    clockRef.now = at;
    const priceA = h >= 6 ? 3 : 2;
    const priceB = h >= 7 ? 3 : 2;
    save(store, league, runes, at, [
      ["item-a", priceA, 500, "Item A"],
      ["item-b", priceB, 500, "Item B"],
    ]);
    await runner.evaluate(marketHour(at), signal);
  }

  assert.deepEqual(deliveredKeys.map(d => d.day), ["2026-12-01", "2026-12-02"]);
  const actualRows = store.alerts.outcomes(league!.generation, marketHour(start), marketHour(clockRef.now))!;
  assert.equal(actualRows.filter(r => r.outcome === "sent").length, 2);
  assert.equal(actualRows.filter(r => r.outcome === "quota").length, 1);

  const replay = traceBaseReplay();
  const report = buildCalibrationReport(store, config, clockRef.now, replay);
  replay.assertMatches(actualRows);
  const base6h = report.alertSimulation!.grid6h.find(g => g.scale === 1)!;
  assert.equal(base6h.totalConfirmed, actualRows.length);
  assert.equal(base6h.totalFired, 2);
  assert.equal(base6h.totalMessages, 2);
  assert.equal(base6h.quotaPressure.daysEvaluated, 2);
  assert.equal(base6h.quotaPressure.itemMessagesPerDay.min, 1);
  assert.equal(base6h.quotaPressure.itemMessagesPerDay.max, 1);
  assert.equal(base6h.quotaPressure.itemDaysOverBudget, 1);
  assert.deepEqual(
    base6h.topExamples.map(e => [e.itemName, e.localDay]).sort(),
    [["Item A", "2026-12-01"], ["Item B", "2026-12-02"]],
  );
});

test("calibration-report --days preserves long active cooldowns from earlier league history", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const start = Date.UTC(2026, 11, 1, 0, 5);
  const clockRef = { now: start };
  const config = marketConfig({
    league_warmup: { skip_for_league_id: "Trade" },
    alerts: { groups: { socketables: { cooldown_hours: 72 } } },
  });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", start));
  const { runner, getPosts } = makeAlertHarness(store, config, clockRef);
  const signal = new AbortController().signal;

  for (let h = 0; h <= 75; h++) {
    const at = start + h * HOUR;
    clockRef.now = at;
    // Fires at h=8 (starts 72h cooldown until h=80), then spikes again at h=70..71 inside --days 1 (h=52..75).
    const price = h < 7 ? 2 : h < 70 ? 3 : 5;
    save(store, league, runes, at, [["long-cd-rune", price, 500, "Long Cooldown Rune"]]);
    await runner.evaluate(marketHour(at), signal);
  }

  assert.equal(getPosts(), 1);
  const report = buildCalibrationReport(store, config, clockRef.now, { days: 1 });
  const actualLastDay = store.alerts.outcomes(league!.generation, report.window!.fromHour, report.window!.toHour)!;
  assert.equal(actualLastDay.length, 5);
  assert.ok(actualLastDay.every(r => r.outcome === "cooldown"));

  const base6h = report.alertSimulation!.grid6h.find(g => g.scale === 1)!;
  assert.equal(base6h.totalConfirmed, actualLastDay.length);
  assert.equal(base6h.totalFired, 0);
  assert.equal(base6h.totalMessages, 0);
});

test("calibration-report replays message_limit overflow across hours with AlertRunner parity", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const start = Date.UTC(2026, 11, 1, 0, 5);
  const clockRef = { now: start };
  const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", start));
  const { runner, deliveredKeys } = makeAlertHarness(store, config, clockRef);
  const signal = new AbortController().signal;
  const names = Array.from({ length: 12 }, (_, i) => [`overflow-${i + 1}`, `Overflow ${String(i + 1).padStart(2, "0")}`] as const);

  for (let h = 0; h <= 8; h++) {
    const at = start + h * HOUR;
    clockRef.now = at;
    const price = h < 6 ? 2 : 3;
    save(store, league, runes, at, names.map(([id, label]) => [id, price, 500, label]));
    await runner.evaluate(marketHour(at), signal);
  }

  const actualRows = store.alerts.outcomes(league!.generation, marketHour(start), marketHour(clockRef.now))!;
  assert.equal(deliveredKeys.length, 2);
  assert.equal(actualRows.filter(r => r.outcome === "sent").length, 12);
  assert.equal(actualRows.filter(r => r.outcome === "message_limit").length, 2);
  assert.equal(actualRows.filter(r => r.outcome === "cooldown").length, 10);

  const replay = traceBaseReplay();
  const report = buildCalibrationReport(store, config, clockRef.now, replay);
  replay.assertMatches(actualRows);
  const base6h = report.alertSimulation!.grid6h.find(g => g.scale === 1)!;
  assert.equal(base6h.totalConfirmed, actualRows.length);
  assert.equal(base6h.totalFired, 12);
  assert.equal(base6h.totalMessages, 2);
});

test("calibration-report matches live alert status and cooldown with delayed collection and delivery", async t => {
  for (const timing of ["collection", "delivery", "attempt"] as const) {
    await t.test(timing, async t => {
      const store = new MarketStore(":memory:");
      t.after(() => store.close());
      const base = Date.UTC(2026, 11, 1, 10, 0);
      const clockRef = { now: base };
      const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } });
      const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null,
        health("leagues", "discovery", base - 10 * HOUR))!;
      const { runner, deliveredKeys } = makeAlertHarness(store, config, clockRef, post => {
        if (timing === "delivery" && post === 1) clockRef.now += 90_000;
        return timing === "attempt";
      }, timing === "attempt" ? () => { clockRef.now += 90_000; } : undefined);
      const signal = new AbortController().signal;

      store.startCollectionCycleTracking(marketHour(base - 7 * HOUR));
      for (let h = -7; h <= 7; h++) {
        const hourStart = base + h * HOUR;
        const divineEx = h < 0 ? 100 : h < 6 ? 150 : 200;
        const currencyAt = hourStart + 5 * 60_000;
        const runesAt = hourStart + 10 * 60_000;

        save(store, league, currency, currencyAt, [["divine", divineEx, null, "Divine Orb"]], {
          primary: "exalted",
          rates: { divine: 1 / divineEx, exalted: 1 },
        });
        save(store, league, runes, runesAt, [["steady-rune", 2, 500, "Steady Rune"]]);

        clockRef.now = timing === "collection" && h === 1 ? hourStart + 25 * 60_000 : runesAt;
        store.recordCompletedCollectionCycle(marketHour(hourStart), clockRef.now);
        await runner.evaluate(marketHour(hourStart), signal);
      }

      const actual = store.alerts.outcomes(league.generation, marketHour(base - 7 * HOUR), marketHour(clockRef.now))!;
      assert.equal(deliveredKeys.length, 1);
      assert.equal(actual[0]?.outcome, timing === "attempt" ? "unknown" : "sent");
      assert.equal(actual.find(r => r.hour === marketHour(base + 7 * HOUR))?.outcome, "cooldown");

      const replay = traceBaseReplay();
      const report = buildCalibrationReport(store, config, clockRef.now, replay);
      replay.assertMatches(actual);
      const base6h = report.alertSimulation!.grid6h.find(g => g.scale === 1)!;
      assert.equal(base6h.totalConfirmed, actual.length);
      assert.equal(base6h.totalFired, 1);
      assert.equal(base6h.totalMessages, 1);
      assert.deepEqual(base6h.cooldownTiming, timing === "attempt"
        ? {delivered: 0, attempted: 1, estimated: 0}
        : {delivered: 1, attempted: 0, estimated: 0});
      const sensitivity = report.alertSimulation!.grid6h.find(g => g.scale === 0.75)!;
      assert.equal(sensitivity.cooldownTiming.estimated, sensitivity.totalMessages);
    });
  }
});

test("calibration-report uses interrupted cycles as price history only", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const start = Date.UTC(2026, 11, 1, 0, 5);
  const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", start))!;
  const clockRef = { now: start };
  const { runner, deliveredKeys } = makeAlertHarness(store, config, clockRef);
  const signal = new AbortController().signal;
  const startHour = marketHour(start);
  store.startCollectionCycleTracking(startHour);

  for (let h = 0; h <= 13; h++) {
    const at = start + h * HOUR;
    const hour = marketHour(at);
    clockRef.now = at;
    const rows: Array<[string, number, number]> = [["continuous", h < 6 ? 2 : 3, 500]];
    if (h === 6 || h >= 12) rows.push(["partial-baseline", h === 6 ? 2 : 4, 500]);
    save(store, league, runes, at, rows);
    if (h === 6) continue;
    store.recordCompletedCollectionCycle(hour, at);
    await runner.evaluate(hour, signal);
  }

  const report = buildCalibrationReport(store, config, clockRef.now);
  assert.equal(report.alertSimulation?.cycleTrackingFromHour, startHour);
  const base6h = report.alertSimulation!.grid6h.find(g => g.scale === 1)!;
  const replayed = base6h.topExamples.map(example => [example.itemName, marketHour(Date.parse(example.at))]).sort();
  assert.deepEqual(replayed, [["continuous", startHour + 8], ["partial-baseline", startHour + 13]]);
  assert.deepEqual(deliveredKeys.map(({ key }) => Number(key.split("/")[2])), [startHour + 8, startHour + 13]);

  const rolledAt = clockRef.now + HOUR;
  const next = store.recordDiscovery(league, { id: "Next", name: "Next" }, null, health("leagues", "discovery", rolledAt));
  assert.equal(next?.id, "Next");
  assert.deepEqual(store.collectionCycleCoverage(startHour, marketHour(rolledAt), rolledAt), {
    trackedFromHour: startHour,
    completedByHour: new Map(),
  });
});

test("calibration-report --days 1 matches AlertRunner on the trailing day of a multi-day high-movement fixture", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const start = Date.UTC(2026, 11, 1, 0, 5);
  const clockRef = { now: start };
  const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } });
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", start));
  const { runner } = makeAlertHarness(store, config, clockRef);
  const signal = new AbortController().signal;

  for (let h = 0; h <= 47; h++) {
    const at = start + h * HOUR;
    clockRef.now = at;
    const divineEx = h < 12 ? 100 : h < 34 ? 130 : 170;
    const runeA = h < 14 ? 2 : h < 38 ? 3 : 5;
    const runeB = h < 42 ? 2 : 4;
    save(store, league, currency, at, [["divine", divineEx, null, "Divine Orb"]], {
      primary: "exalted",
      rates: { divine: 1 / divineEx, exalted: 1 },
    });
    save(store, league, runes, at, [
      ["multi-a", runeA, 500, "Multi A"],
      ["multi-b", runeB, 500, "Multi B"],
    ]);
    await runner.evaluate(marketHour(at), signal);
  }

  const replay = traceBaseReplay();
  const report = buildCalibrationReport(store, config, clockRef.now, { days: 1, ...replay });
  const trailingActual = store.alerts.outcomes(league!.generation, report.window!.fromHour, report.window!.toHour)!;
  replay.assertMatches(trailingActual);
  const trailingMessages = new Set(
    trailingActual.filter(r => r.outcome === "sent").map(r => `alert/${r.generation}/${r.hour}/${r.type}`),
  );
  const base6h = report.alertSimulation!.grid6h.find(g => g.scale === 1)!;
  assert.equal(base6h.totalConfirmed, trailingActual.length);
  assert.equal(base6h.totalFired, trailingActual.filter(r => r.outcome === "sent").length);
  assert.equal(base6h.totalMessages, trailingMessages.size);
});
