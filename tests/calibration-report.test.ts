import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { buildCalibrationReport } from "../dist/calibration/report.js";
import { main } from "../dist/cli.js";
import { marketConfig } from "../dist/market-data/config.js";
import { marketHour } from "../dist/market-data/model.js";
import { MarketStore, databaseName } from "../dist/market-data/store.js";
import { publicationGroup } from "../dist/market-data/taxonomy.js";
import { HOUR } from "../dist/shared.js";

const currency = { type: "Currency", family: "exchange" as const };
const runes = { type: "Runes", family: "exchange" as const };
const fragments = { type: "Fragments", family: "exchange" as const };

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
    assert.equal(report.storage.schemaVersion, 8);
  } finally {
    store.close();
  }
});

test("v7 database opens read-only with actualAlertOutcomes.available=false and upgrades cleanly to v8", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reporter-cal-mig-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "market.sqlite");
  const now = Date.UTC(2026, 11, 2, 12, 5);

  let store = new MarketStore(path);
  const league = store.recordDiscovery(null, { id: "Trade", name: "Trade" }, null, health("leagues", "discovery", now - 48 * HOUR));
  save(store, league, runes, now, [["rune-a", 2, 500]]);
  store.close();

  const db = new DatabaseSync(path);
  db.exec("DROP TABLE alert_outcomes; PRAGMA user_version = 7;");
  db.close();

  const ro = new MarketStore(path, true);
  try {
    const v7Report = buildCalibrationReport(ro, marketConfig(), now);
    assert.equal(v7Report.storage.schemaVersion, 7);
    assert.equal(v7Report.actualAlertOutcomes?.available, false);
  } finally {
    ro.close();
  }

  store = new MarketStore(path);
  try {
    assert.equal(store.status(now).schemaVersion, 8);
    const v8Report = buildCalibrationReport(store, marketConfig(), now);
    assert.equal(v8Report.actualAlertOutcomes?.available, true);
  } finally {
    store.close();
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
