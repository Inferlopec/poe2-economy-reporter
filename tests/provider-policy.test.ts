import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AlertRunner } from "../dist/alerts/runner.js";
import { buildDailyReport } from "../dist/daily/report.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { MarketCommands } from "../dist/market-commands/commands.js";
import { MarketCollector, nextEligibleCollectionAt } from "../dist/market-data/collector.js";
import { marketCommand } from "../dist/market-data/command.js";
import { marketConfig } from "../dist/market-data/config.js";
import { marketHour } from "../dist/market-data/model.js";
import { PoeNinja } from "../dist/market-data/provider.js";
import { collectHours } from "../dist/market-data/schedule.js";
import { removeCollectionCycleTables } from "./fixtures/market-schema.mjs";
import { MarketStore } from "../dist/market-data/store.js";
import { HOUR } from "../dist/shared.js";

const start = Date.UTC(2026, 11, 2, 10);
const currency = {type: "Currency", family: "exchange"} as const;
const fragments = {type: "Fragments", family: "exchange"} as const;
const sources = [currency, fragments];
const league = {id: "Test Trade", name: "Test Trade"};
const response = (status: number, headers?: HeadersInit) => new Response(null, {status, headers});
const quote = (price = 2, headers?: HeadersInit) => Response.json({
  core: {primary: "divine", rates: {exalted: 100}},
  lines: [{id: "example-orb", primaryValue: price, volumePrimaryValue: 40}],
  items: [{id: "example-orb", name: "Example Orb"}],
}, {headers});

async function isolated(t) {
  const dir = await mkdtemp(join(tmpdir(), "reporter-provider-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return join(dir, "market.sqlite");
}

function rig(store: MarketStore, now: number,
  replies: (endpoint: string, at: number, options?: RequestInit) => Response | Promise<Response>) {
  const calls: {endpoint: string; at: number}[] = [];
  const clock = () => now;
  const pause = async (ms: number) => { now += ms; };
  const make = (store: MarketStore) => {
    const client = new PoeNinja(async (raw, options) => {
      const url = new URL(String(raw));
      assert.equal(options?.redirect, "manual");
      const endpoint = url.searchParams.get("type") ?? "leagues";
      calls.push({endpoint, at: now});
      return replies(endpoint, now, options);
    }, clock, pause, store);
    return {client, collector: new MarketCollector(store, client, new Map(), sources, clock, () => {})};
  };
  return {calls, clock, pause, make, ...make(store)};
}

test("all requests are sequential and paced, network and 5xx failures retry only once", async () => {
  const store = new MarketStore(":memory:");
  try {
    let count = 0;
    let active = 0;
    const harness = rig(store, start, async endpoint => {
      assert.equal(++active, 1);
      await Promise.resolve();
      active--;
      if (endpoint === "leagues") return Response.json([league]);
      if (endpoint === "Fragments") return response(503);
      if (++count === 1) throw new TypeError("disconnected");
      return quote();
    });
    const signal = new AbortController().signal;
    const {client} = harness;
    const results = await Promise.allSettled([
      client.discover(null, signal),
      client.overview(league, currency, null, signal),
      client.overview(league, fragments, null, signal),
    ]);
    assert.deepEqual(results.map(({status}) => status), ["fulfilled", "fulfilled", "rejected"]);
    assert.deepEqual(harness.calls.map(({at}) => at - start), [0, 2_000, 7_000, 9_000, 14_000]);
    assert.deepEqual({...store.providerRequests(harness.clock())},
      {requests: 5, retries: 2, http200: 2, http304: 0, http403: 0, http429: 0, otherFailures: 3});
  } finally { store.close(); }
});

test("jitter applies only at startup and a live loop resumes eligible same-hour sources", async () => {
  const store = new MarketStore(":memory:");
  try {
    let limited = false;
    const harness = rig(store, start, endpoint => {
      if (endpoint === "leagues") return Response.json([league]);
      if (endpoint === "Fragments" && !limited) {
        limited = true;
        return response(429, {"Retry-After": "9"});
      }
      return quote();
    });
    const controller = new AbortController();
    const completed: number[] = [];
    await collectHours(store, harness.collector, false, controller.signal, hour => {
      assert.equal(store.collectionCycleCoverage(hour, hour, harness.clock()).completedByHour.get(hour), harness.clock());
      completed.push(hour);
      controller.abort();
    }, harness.clock, harness.pause, () => 0.999999);
    assert.deepEqual(harness.calls.map(({endpoint, at}) => [endpoint, at - start]),
      [["leagues", 60_000], ["Currency", 62_000], ["Fragments", 64_000], ["Fragments", 73_000]]);
    assert.deepEqual(completed, [marketHour(start)]);
    assert.equal([...store.observationsAt(store.currentLeague(), completed[0])].length, 2);
    assert.equal(store.providerRequests(harness.clock()).http429, 1);
  } finally { store.close(); }
});

test("429 survives restart across UTC hours without duplicate observations or Alert ticks", async t => {
  const path = await isolated(t);
  let store = new MarketStore(path);
  const oldHour = marketHour(start);
  let rateLimited = false;
  const harness = rig(store, start + HOUR - 10_000, (endpoint, at) => {
    if (endpoint === "leagues") return Response.json([league]);
    if (endpoint === "Fragments" && !rateLimited) {
      rateLimited = true;
      return response(429, {"Retry-After": new Date(start + HOUR + 10_000).toUTCString()});
    }
    return quote(at >= start + HOUR ? 3 : 2);
  });
  const first = new AbortController();
  await collectHours(store, harness.collector, true, first.signal,
    () => assert.fail("one-shot completion"), harness.clock, harness.pause, () => 0);
  assert.deepEqual(harness.calls.map(call => call.endpoint), ["leagues", "Currency", "Fragments"]);
  store.close();

  store = new MarketStore(path);
  try {
    const {collector} = harness.make(store);
    const blockedRun = new AbortController();
    await collectHours(store, collector, true, blockedRun.signal, () => assert.fail("premature completion"),
      harness.clock, harness.pause, () => 0);
    assert.equal(harness.calls.length, 3);
    assert.equal(nextEligibleCollectionAt(store, sources, harness.clock()), start + HOUR + 10_000);
    assert.equal(store.providerState().stop?.endpoint, "Fragments");

    const resumed = new AbortController();
    const completed: number[] = [];
    const config = marketConfig();
    const runner = new AlertRunner(store, new MarketAnalytics(store, config), config,
      {instance: "https://fluxer.invalid/api", guild: "1", channel: "2"},
      async () => ({reconcile: async () => 0}), () => {}, undefined, harness.clock);
    await collectHours(store, collector, false, resumed.signal, hour => {
      completed.push(hour);
      resumed.abort();
    }, harness.clock, harness.pause, () => 0.1);
    assert.deepEqual(completed, [oldHour + 1]);
    await runner.evaluate(completed[0], new AbortController().signal);
    await runner.evaluate(completed[0], new AbortController().signal);
    assert.deepEqual(harness.calls.slice(3).map(call => call.at),
      [start + HOUR + 10_000, start + HOUR + 12_000, start + HOUR + 14_000]);
    const current = store.currentLeague();
    assert.deepEqual([...store.observationsAt(current, oldHour)].map(row => row.source), ["Currency"]);
    assert.equal([...store.observationsAt(current, oldHour + 1)].length, 2);
    const coverage = store.collectionCycleCoverage(oldHour, oldHour + 1, harness.clock());
    assert.equal(coverage.trackedFromHour, oldHour);
    assert.deepEqual([...coverage.completedByHour], [[oldHour + 1, harness.clock()]]);
    const db = new DatabaseSync(path, {readOnly: true});
    try { assert.deepEqual(db.prepare("SELECT hour FROM alert_ticks").all().map(row => row.hour), [oldHour + 1]); }
    finally { db.close(); }
  } finally { store.close(); }
});

test("missing or malformed Retry-After uses 300 seconds; 403 requires recovery and survives migration and restart", async t => {
  const path = await isolated(t);
  const initial = new MarketStore(path);
  initial.close();
  const old = new DatabaseSync(path);
  removeCollectionCycleTables(old);
  old.exec("DROP TABLE alert_outcomes; DROP TABLE provider_requests; DROP TABLE provider_state; PRAGMA user_version = 6");
  old.close();
  const legacyView = new MarketStore(path, true);
  assert.equal(legacyView.providerRequests(start), null);
  legacyView.close();

  let store = new MarketStore(path);
  let phase = 0;
  const harness = rig(store, start, endpoint => {
    assert.equal(endpoint, "leagues");
    if (phase === 0) return response(429);
    if (phase === 1) return response(429, {"Retry-After": "1.5"});
    return phase === 2 ? response(403) : Response.json([league]);
  });
  const signal = new AbortController().signal;
  let collector = harness.collector;
  for (; phase < 2; phase++) {
    assert.equal(await collector.collect(marketHour(start), signal), "paused");
    const deadline = harness.clock() + 300_000;
    assert.equal(store.providerState().stop?.retryAt, deadline);
    if (phase === 0) {
      store.close();
      store = new MarketStore(path);
      collector = harness.make(store).collector;
      assert.equal(await collector.collect(marketHour(start), signal), "paused");
      assert.equal(harness.calls.length, 1);
      assert.equal(store.providerState().stop?.retryAt, deadline);
    }
    assert.equal(store.clearProviderBlock(), false);
    await harness.pause(300_000);
  }
  assert.equal(await collector.collect(marketHour(start), signal), "paused");
  assert.equal(store.status().schemaVersion, 10);
  store.close();

  store = new MarketStore(path);
  try {
    await harness.pause(25 * HOUR);
    const {client, collector} = harness.make(store);
    assert.equal(await collector.collect(marketHour(harness.clock()), signal), "paused");
    await assert.rejects(client.overview(league, currency, null, signal), /HTTP 403/);
    assert.equal(nextEligibleCollectionAt(store, sources, harness.clock()), null);
    assert.equal(harness.calls.length, 3);
    await collectHours(store, collector, true, signal, () => assert.fail("403 must still block"), harness.clock, harness.pause);
    assert.equal(store.providerRequests(harness.clock()).requests, 0);
    const db = new DatabaseSync(path, {readOnly: true});
    try { assert.equal(db.prepare("SELECT count(*) AS n FROM provider_requests").get().n, 0); }
    finally { db.close(); }
    assert.equal(store.clearProviderBlock(), true);
    assert.equal(store.clearProviderBlock(), false);
    phase = 3;
    assert.equal((await client.discover(null, signal)).status, "ok");
    assert.equal(harness.calls.length, 4);
  } finally { store.close(); }
});

test("cache defers requests, 304 refreshes its validator, and market views do no upstream polling", async t => {
  const store = new MarketStore(":memory:");
  try {
    let cycle = 0;
    const harness = rig(store, start, (endpoint, _at, options) => {
      if (endpoint === "leagues") return Response.json([league]);
      if (endpoint === "Fragments") return quote();
      const headers = new Headers(options?.headers);
      assert.equal(headers.has("cache-control"), false);
      if (cycle === 0) return quote(2, {ETag: '"first"', "Cache-Control": 'public, max-age="4500"', Age: "300"});
      if (cycle === 2) {
        assert.equal(headers.get("If-None-Match"), '"first"');
        return response(304, {ETag: 'W/"first"'});
      }
      assert.equal(headers.get("If-None-Match"), cycle < 5 ? 'W/"first"' : null);
      if (cycle === 3) return quote(4, {"Cache-Control": "public, max-age=60", Age: "90"});
      return cycle === 4 ? response(304, {"Cache-Control": "no-store, max-age=7200", ETag: '"first"'})
        : quote(5, {"Cache-Control": "no-store", ETag: '"discard-again"'});
    });
    const signal = new AbortController().signal;
    const poll = () => harness.collector.collect(marketHour(harness.clock()), signal);
    await poll();
    await harness.pause(HOUR);
    cycle = 1;
    await poll();
    assert.equal(harness.calls.filter(call => call.endpoint === "Currency").length, 1);
    await harness.pause(HOUR);
    cycle = 2;
    await poll();
    assert.equal(store.sourceHealth("Currency", "exchange").etag, 'W/"first"');
    await harness.pause(HOUR);
    cycle = 3;
    await poll();
    assert.equal(store.sourceHealth("Currency", "exchange").status, "stale");
    assert.equal(store.providerRequests(harness.clock()).http304, 1);
    for (cycle = 4; cycle <= 5; cycle++) {
      await harness.pause(HOUR);
      await poll();
      assert.equal(store.sourceHealth("Currency", "exchange").etag, null);
    }

    const now = harness.clock();
    const config = marketConfig();
    const analytics = new MarketAnalytics(store, config);
    const commands = new MarketCommands(analytics, {...config.daily, analytics: config.analytics});
    const before = store.providerRequests(now).requests;
    t.mock.method(globalThis, "fetch", () => assert.fail("a market view tried to fetch upstream"));
    for (const [command, query] of [["rates", ""], ["price", "example orb"], ["top", "currency"]])
      assert.match(JSON.stringify(commands.run(command, query, {now, user: "1", channel: "2"})), /Market data: poe\.ninja/);
    assert.match(JSON.stringify(buildDailyReport(analytics.daily(now), now, config.daily)), /Market data: poe\.ninja/);
    analytics.alertSnapshot(now);
    assert.equal(store.providerRequests(now).requests, before);
  } finally { store.close(); }
});

test("positive cache lifetime uses elapsed Date age for expiry and suppresses upstream polls", async () => {
  const store = new MarketStore(":memory:");
  try {
    let currencyPolls = 0;
    const harness = rig(store, start, (endpoint, at) => {
      if (endpoint === "leagues") return Response.json([league]);
      if (endpoint === "Fragments") return quote();
      currencyPolls++;
      if (currencyPolls === 1) return quote(2, {
        Age: "60", "Cache-Control": "max-age=10000",
        Date: new Date(at - 5_000_000).toUTCString(),
      });
      return quote(3, {
        Age: "60", "Cache-Control": "max-age=10000",
        Date: new Date(at - 11_000_000).toUTCString(),
      });
    });
    const signal = new AbortController().signal;
    const poll = () => harness.collector.collect(marketHour(harness.clock()), signal);

    await poll();
    const initialHealth = store.sourceHealth("Currency", "exchange");
    assert.equal(initialHealth.nextRequestAt, start + 2_000 + 5_000_000);

    await harness.pause(HOUR);
    await poll();
    assert.equal(currencyPolls, 1, "elapsed Date must delay a poll even when Age is smaller");

    await harness.pause(HOUR);
    await poll();
    assert.equal(currencyPolls, 2);
    assert.equal(store.sourceHealth("Currency", "exchange").status, "stale",
      "elapsed Date beyond the lifetime must classify the cached response as stale");
  } finally { store.close(); }
});

test("a response received in the next hour cannot backfill the expired hour", async () => {
  const store = new MarketStore(":memory:");
  try {
    const harness = rig(store, start + HOUR - 3_000, async endpoint => {
      if (endpoint === "leagues") return Response.json([league]);
      await harness.pause(2_000);
      return quote();
    });
    const signal = new AbortController().signal;
    assert.equal(await harness.collector.collect(marketHour(start), signal), "window_closed");
    assert.equal(store.sourceHealth("Currency", "exchange"), null);
    assert.deepEqual([...store.observationsAt(store.currentLeague(), marketHour(start))], []);
    assert.equal(store.providerRequests(harness.clock()).http200, 2);
    assert.equal(await harness.collector.collect(marketHour(harness.clock()), signal), "complete");
    assert.equal([...store.observationsAt(store.currentLeague(), marketHour(start) + 1)].length, 2);
  } finally { store.close(); }
});

test("market-status exposes the persisted block and clears only through the explicit local option", async t => {
  const path = await isolated(t);
  const oldDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dirname(path);
  try {
    const store = new MarketStore(path);
    try {
      const now = Date.now();
      const request = store.beginProviderRequest(now, false);
      store.finishProviderRequest(request, 403, {status: 403, endpoint: "Currency", receivedAt: now, retryAt: null});
    } finally { store.close(); }
    const output: string[] = [];
    const run = (...args: string[]) => marketCommand("market-status", args, text => output.push(text));
    await run("--health");
    assert.equal(output.length, 0);
    await run();
    const status = JSON.parse(output.pop()!);
    assert.equal(status.provider.blocked.endpoint, "Currency");
    assert.equal(status.provider.last24Hours.http403, 1);
    assert.equal(status.provider.nextEligibleCollectionAt, null);
    assert.deepEqual(status.fluxerAttachmentReclamation, {
      chaseChartLayout: "ordinary_attachment",
      runtimeVerification: "not_checked_at_runtime",
    });
    await run("--clear-provider-block");
    assert.equal(JSON.parse(output.pop()!).blockCleared, true);
    await run();
    assert.equal(JSON.parse(output.pop()!).provider.blocked, null);
  } finally {
    if (oldDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = oldDir;
  }
});
