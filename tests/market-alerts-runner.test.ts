import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AlertRunner } from "../dist/alerts/runner.js";
import { alertsChannel } from "../dist/fluxer/config.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { FluxerRest } from "../dist/fluxer/rest.js";
import { stripAnsi } from "../dist/market-analytics/display.js";
import { MarketAnalytics } from "../dist/market-analytics/service.js";
import { marketConfig } from "../dist/market-data/config.js";
import { marketHour } from "../dist/market-data/model.js";
import { MarketStore } from "../dist/market-data/store.js";
import { HOUR } from "../dist/shared.js";
import { removeAlertTables, restoreLegacyChaseEntries } from "./fixtures/market-schema.mjs";

const target = {instance: "https://fluxer.example/api", guild: "100", channel: "101"};
const bot = "102";
const chaseLink = "https://fluxer.example/channels/100/103/104";
const signal = new AbortController().signal;
const currency = {type: "Currency", family: "exchange"};
const runes = {type: "Runes", family: "exchange"};

function health(endpoint, family, at, status = "changed") {
  return {endpoint, family, status, hour: marketHour(at), checkedAt: at,
    lastSuccessAt: at, lastChangedAt: at, fingerprint: String(at), etag: null,
    httpDate: null, cacheAgeSeconds: null, nextRequestAt: null, error: null};
}

function discover(store, id, at, expected = store.currentLeague()) {
  return store.recordDiscovery(expected, {id, name: id}, null, health("leagues", "discovery", at));
}

function save(store, league, source, at, rows) {
  const isCurrency = source === currency;
  const lines = rows.map(([id, price, activity = 500]) => ({
    item: {key: id, source: source.type, family: source.family, sourceId: id,
      name: id === "divine" ? "Divine Orb" : id, variant: null, corrupted: null, category: null,
      group: isCurrency ? "core_currency" : "socketables", mechanics: [], iconUrl: null, detailsId: null},
    price, activity,
  }));
  store.recordOverview(league, health(source.type, source.family, at), {
    source, primary: isCurrency ? "exalted" : "divine",
    rates: isCurrency ? {divine: 0.01, exalted: 1} : {divine: 1, exalted: 100}, lines,
  });
}

function remote(id, at, payload) {
  return {id, channel_id: target.channel, guild_id: target.guild, author: {id: bot, bot: true},
    type: 0, content: payload.content ?? "", timestamp: new Date(at).toISOString(),
    embeds: payload.embeds, pinned: false, attachments: [], mentions: [], mention_roles: [], mention_everyone: false};
}

test("price publication is enabled by an explicit, validated Alerts channel", () => {
  assert.equal(alertsChannel({}), null);
  assert.equal(alertsChannel({FLUXER_ALERTS_CHANNEL_ID: "101"}), "101");
  assert.throws(() => alertsChannel({FLUXER_ALERTS_CHANNEL_ID: "general"}), /FLUXER_ALERTS_CHANNEL_ID/);
});

test("unchanged polls can be alert baselines but cannot confirm or duplicate delivery", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const now = Date.UTC(2026, 11, 2, 10, 5);
  const at = hour => now + hour * HOUR;
  let clock = now;
  let posts = 0;
  const league = discover(store, "Trade", at(-8));
  const config = marketConfig({ league_warmup: { skip_for_league_id: "Trade" } });
  const rest = new FluxerRest(target.instance, "test-secret", { now: () => clock, fetch: async (_, init) => {
    assert.equal(init.method, "POST");
    posts++;
    return Response.json(remote("1001", clock, JSON.parse(init.body)));
  } });
  const runner = new AlertRunner(store, new MarketAnalytics(store, config), config, target,
    async () => new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, null, () => clock),
    () => {}, undefined, () => clock);
  const sample = (hour, price) => save(store, league, runes, at(hour), [["Rune", price]]);
  const validate = hour => {
    const previous = store.sourceHealth(runes.type, runes.family);
    store.recordOverview(league, { ...health(runes.type, runes.family, at(hour), "unchanged"),
      lastChangedAt: previous.lastChangedAt, fingerprint: previous.fingerprint });
  };
  const tick = async hour => {
    clock = at(hour);
    await runner.evaluate(marketHour(clock), signal);
  };

  sample(-8, 1);
  for (let hour = -7; hour <= -3; hour++) validate(hour);
  sample(0, 3);
  await tick(0);
  assert.equal(new MarketAnalytics(store, config).item("Rune", clock).change6h.reference.timeBasis, "revalidated");
  validate(1);
  await tick(1);
  sample(2, 4);
  await tick(2);
  assert.equal(posts, 0);
  sample(3, 5);
  await tick(3);
  assert.equal(posts, 1);
  await tick(3);
  validate(4);
  await tick(4);
  assert.equal(posts, 1);
});

test("Warmup skip still requires history and confirmation, with durable hourly alert delivery", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reporter-alert-runner-"));
  const path = join(dir, "market.sqlite");
  let store = new MarketStore(path);
  t.after(async () => { store.close(); await rm(dir, {recursive: true, force: true}); });

  const now = Date.UTC(2026, 11, 1, 10, 5);
  let clock = now;
  const calls = [];
  const history = [];
  const rest = new FluxerRest(target.instance, "test-secret", {now: () => clock, fetch: async (url, init) => {
    assert.equal(new URL(String(url)).pathname, "/api/v1/channels/101/messages");
    if (init.method === "GET") return Response.json(history);
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    calls.push(body);
    const message = remote(String(1000 + calls.length), clock, body);
    history.push(message);
    if (calls.length === 1) throw Error("connection lost after storing message");
    return Response.json(message);
  }});
  const config = marketConfig({league_warmup: {skip_for_league_id: "Trade"}});
  const logs = [];
  const runnerFor = () => new AlertRunner(store, new MarketAnalytics(store, config), config, target,
    async () => new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, null, () => clock),
    log => logs.push(log), async key => {
      if (key === "Tracked Rune") return chaseLink;
      throw Error("card lookup failed");
    }, () => clock);
  const league = discover(store, "Trade", now - 8 * HOUR);
  for (const at of [now - 6 * HOUR, now - 5 * HOUR, now - 4 * HOUR]) {
    save(store, league, currency, at, [["divine", 100, null]]);
    save(store, league, runes, at, [["Tracked Rune", 2], ["Falling Rune", 4], ["Low Turnover", 2, 1]]);
  }
  const current = at => {
    save(store, league, currency, at, [["divine", 150, null]]);
    save(store, league, runes, at, [["Tracked Rune", 4, 600], ["Falling Rune", 2, 400], ["Low Turnover", 10, 1]]);
  };
  let runner = runnerFor();
  clock = now - 3 * HOUR;
  current(clock);
  await runner.evaluate(marketHour(clock), signal);
  assert.equal(calls.length, 0);
  assert.ok(logs.some(log => log.status === "evaluated" && log.phase === "skipped" && log.qualifying === 0));

  clock = now;
  current(now);
  await runner.evaluate(marketHour(now), signal);
  assert.equal(calls.length, 0);

  clock = now + HOUR;
  current(clock);
  await runner.evaluate(marketHour(clock), signal);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].embeds[0].title, "▲ Divine Orb");
  const itemAlerts = new Map(calls[1].embeds.map(embed => [embed.title, embed]));
  assert.deepEqual([...itemAlerts.keys()].sort(), ["▲ Tracked Rune", "▼ Falling Rune"]);
  const rise = itemAlerts.get("▲ Tracked Rune");
  const fall = itemAlerts.get("▼ Falling Rune");
  assert.equal(rise.color, 0x22c55e);
  assert.equal(fall.color, 0xef4444);
  const risePlain = stripAnsi(rise.description);
  const fallPlain = stripAnsi(fall.description);
  assert.match(risePlain, /### 2 → 4 Div/);
  assert.match(risePlain, /Prev\s+2 Div/);
  assert.match(risePlain, /6h\s+\+100%\s+\(\+2 Div\)/);
  assert.match(risePlain, /Turnover\s+600 Div\s+\+20%/);
  assert.match(fallPlain, /Turnover\s+400 Div\s+-20%/);
  assert.match(risePlain, /Confirmed: 2× snapshots/);
  assert.match(risePlain, /\/channels\/100\/103\/104/);
  assert.doesNotMatch(fallPlain, /\/channels\/100\/103\/104/);
  assert.match(rise.description, /Market data: poe\.ninja/);
  assert.match(calls[1].embeds[0].footer.text, /Reporter delivery [a-f0-9]{32}$/);
  for (const call of calls) assert.deepEqual(call.allowed_mentions,
    {parse: [], users: [], roles: [], replied_user: false});

  const attempt = logs.find(log => log.type === "currency_rate" && log.status === "unknown");
  assert.ok(attempt);
  const attemptHour = marketHour(now + HOUR);
  assert.equal(store.delivery.get(target.instance, bot, attempt.key).state, "unknown");
  assert.equal(
    store.alerts.outcomes(league.generation, attemptHour, attemptHour)?.find(r => r.type === "currency_rate")?.outcome,
    "unknown",
  );
  store.close();
  store = new MarketStore(path);
  runner = runnerFor();
  clock += 61_000;
  await runner.evaluate(marketHour(clock), signal);
  assert.equal(store.delivery.get(target.instance, bot, attempt.key).state, "sent");
  assert.equal(
    store.alerts.outcomes(league.generation, attemptHour, attemptHour)?.find(r => r.type === "currency_rate")?.outcome,
    "sent",
  );
  assert.equal(calls.length, 2);

  clock = now + 2 * HOUR;
  current(clock);
  await runner.evaluate(marketHour(clock), signal);
  assert.equal(calls.length, 2);
  assert.ok(logs.some(log => log.status === "cooldown" && log.count === 3));
});

test("Riga midnight after the autumn DST transition resets quota without replaying suppressed signals", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const now = Date.UTC(2026, 9, 25, 19, 5);
  let clock = now;
  const sent = [];
  const logs = [];
  const league = discover(store, "Trade", now - 240 * HOUR);
  for (const at of [now - 6 * HOUR, now - 5 * HOUR, now - 4 * HOUR, now - 3 * HOUR])
    save(store, league, runes, at, [["First", 1], ["Suppressed", 1], ["Next", 1]]);
  const config = marketConfig({alerts: {daily_budgets: {item_price: 1}}});
  const rest = new FluxerRest(target.instance, "test-secret", {now: () => clock, fetch: async (_, init) => {
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    sent.push(body.embeds.map(embed => embed.title));
    return Response.json(remote(String(1000 + sent.length), clock, body));
  }});
  const runner = new AlertRunner(store, new MarketAnalytics(store, config), config, target,
    async () => new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, null, () => clock),
    log => logs.push(log), undefined, () => clock);
  for (const [offset, second, next] of [[0, 1, 1], [1, 2, 1], [2, 2, 2], [3, 1, 2]]) {
    clock = now + offset * HOUR;
    save(store, league, runes, clock, [["First", 2], ["Suppressed", second], ["Next", next]]);
    await runner.evaluate(marketHour(clock), signal);
  }
  assert.deepEqual(sent, [["▲ First"], ["▲ Next"]]);
  assert.ok(logs.some(log => log.status === "quota" && log.day === "2026-10-25"));
  assert.deepEqual(logs.filter(log => log.status === "sent").map(log => log.day), ["2026-10-25", "2026-10-26"]);
});

test("Early Economy skips a Launch rise and sends one bounded message for a newly confirmed Early rise", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const early = Date.UTC(2026, 11, 1, 10, 5);
  let clock = early - HOUR;
  const logs = [];
  const sent = [];
  const league = discover(store, "Trade", early - 48 * HOUR);
  const names = Array.from({length: 12}, (_, i) => `Rune ${String(i + 1).padStart(2, "0")}`);
  for (const offset of [-7, -6, -5])
    save(store, league, runes, early + offset * HOUR, names.map(name => [name, 1]));
  const config = marketConfig();
  const rest = new FluxerRest(target.instance, "test-secret", {now: () => clock, fetch: async (_, init) => {
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    sent.push(body);
    return Response.json(remote("1001", clock, body));
  }});
  const runner = new AlertRunner(store, new MarketAnalytics(store, config), config, target,
    async () => new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, null, () => clock),
    log => logs.push(log), undefined, () => clock);
  for (const offset of [-1, 0, 1, 5, 6]) {
    clock = early + offset * HOUR;
    save(store, league, runes, clock, names.map((name, i) => [name, offset < 5 ? 2 : i + 4]));
    await runner.evaluate(marketHour(clock), signal);
    assert.equal(sent.length, offset === 6 ? 1 : 0);
  }
  assert.deepEqual(sent[0].embeds.map(({title}) => title), names.slice(2).reverse().map(name => `▲ ${name}`));
  assert.ok(logs.some(log => log.status === "message_limit" && log.count === 2));
  assert.deepEqual(logs.filter(log => log.status === "evaluated").map(log => [log.phase, log.qualifying, log.confirmed]),
    [["launch", 0, 0], ["early", 0, 0], ["early", 0, 0], ["early", 12, 0], ["early", 12, 12]]);
});

test("schema v4 keeps selected league, Chase and delivery ownership when upgraded to v10", async () => {
  const dir = await mkdtemp(join(tmpdir(), "reporter-alert-schema-"));
  const path = join(dir, "market.sqlite");
  const now = Date.UTC(2026, 11, 1);
  try {
    let store = new MarketStore(path);
    const league = discover(store, "Trade", now);
    const tracked = store.chase.add({generation: league.generation, itemKey: "Rune", addedAt: now,
      baselineAt: now, baselineDivine: 1, baselineExalted: null}, 10);
    store.delivery.reserve(target.instance, bot, {key: "chase/card/old", guild: target.guild, channel: target.channel,
      digest: "digest", nonce: "marker", requestedAt: now, eligibleUntil: now + HOUR});
    store.close();
    const previous = new DatabaseSync(path);
    removeAlertTables(previous);
    restoreLegacyChaseEntries(previous);
    previous.exec("DROP TABLE IF EXISTS alert_outcomes; DROP TABLE provider_requests; DROP TABLE provider_state; PRAGMA user_version = 4");
    previous.close();

    store = new MarketStore(path, true);
    assert.equal(store.status().alerts, null);
    store.close();
    store = new MarketStore(path);
    try {
      assert.equal(store.status().schemaVersion, 10);
      assert.deepEqual(store.currentLeague(), league);
      assert.deepEqual(store.chase.list().map(entry => ({...entry})),
        [{...tracked.entry, baselineAt: null, baselineDivine: null}]);
      assert.equal(store.delivery.get(target.instance, bot, "chase/card/old")?.state, "pending");
      assert.ok(store.status().alerts);
    } finally { store.close(); }
  } finally { await rm(dir, {recursive: true, force: true}); }
});

test("a known 429 followed by rollover during retry releases the old attempt and prevents its POST", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const now = Date.UTC(2026, 11, 1, 10, 5);
  let clock = now;
  let posts = 0;
  const logs = [];
  const league = discover(store, "Trade", now - 240 * HOUR);
  const config = marketConfig();
  const rest = new FluxerRest(target.instance, "test-secret", {now: () => clock,
    fetch: async (_, init) => {
      assert.equal(init.method, "POST");
      posts++;
      return Response.json({code: "RATE_LIMITED", retry_after: 1}, {status: 429});
    }, wait: async delay => {
      clock += delay;
      discover(store, "New Trade", clock);
    }});
  const runner = new AlertRunner(store, new MarketAnalytics(store, config), config, target,
    async () => new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, null, () => clock),
    log => logs.push(log), undefined, () => clock);
  for (const at of [now - 6 * HOUR, now - 5 * HOUR]) save(store, league, runes, at, [["Rune", 1]]);
  for (const at of [now, now + HOUR]) {
    clock = at;
    save(store, league, runes, clock, [["Rune", 2]]);
    await runner.evaluate(marketHour(clock), signal);
  }
  assert.equal(posts, 1);
  assert.equal(store.currentLeague()?.id, "New Trade");
  const rejected = logs.find(log => log.key && log.status === "pending");
  assert.ok(rejected);
  assert.notEqual(store.delivery.get(target.instance, bot, rejected.key)?.state, "unknown");
});

test("AlertRunner persists confirmed alert outcomes for sent, unknown, cooldown, quota, message_limit, expired, and send_failed", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const base = Date.UTC(2026, 11, 1, 10, 5);
  let clock = base;
  let mode: "ok" | "unknown" = "ok";
  const league = discover(store, "Trade", base - 240 * HOUR);
  const config = marketConfig({ alerts: { daily_budgets: { currency_rate: 1, item_price: 1 } } });
  const rest = new FluxerRest(target.instance, "test-secret", {
    now: () => clock,
    fetch: async (_url, init) => {
      if (init.method === "GET") return Response.json([]);
      const body = JSON.parse(init.body);
      if (mode === "unknown") throw Error("network drop");
      return Response.json(remote("2001", clock, body));
    },
  });
  const runner = new AlertRunner(store, new MarketAnalytics(store, config), config, target,
    async () => new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, null, () => clock),
    () => {}, undefined, () => clock);

  const names = Array.from({ length: 12 }, (_, i) => `Rune ${String(i + 1).padStart(2, "0")}`);
  for (const offset of [-7, -6, -5]) {
    save(store, league, runes, base + offset * HOUR, names.map(name => [name, 1]));
    save(store, league, currency, base + offset * HOUR, [["divine", 100, null]]);
  }

  // Hour 0 + Hour 1: 12 runes confirm -> 10 sent, 2 message_limit. Divine confirms -> unknown.
  for (const offset of [0, 1]) {
    clock = base + offset * HOUR;
    mode = offset === 1 ? "unknown" : "ok";
    save(store, league, runes, clock, names.map((name, i) => [name, i + 3]));
    save(store, league, currency, clock, [["divine", 150, null]]);
    await runner.evaluate(marketHour(clock), signal);
  }
  const hour1Rows = store.alerts.outcomes(league.generation, marketHour(base + HOUR), marketHour(base + HOUR)) ?? [];
  assert.equal(hour1Rows.filter(r => r.outcome === "unknown").length, 11);
  assert.equal(hour1Rows.filter(r => r.outcome === "message_limit").length, 2);
  const replayBatches = store.alerts.replayDeliveries(league.generation,
    marketHour(base + HOUR), marketHour(base + HOUR));
  assert.equal(replayBatches.length, 2);
  assert.deepEqual(replayBatches.map(batch => [batch.type, batch.state, batch.signalKeys.length]), [
    ["currency_rate", "unknown", 1], ["item_price", "unknown", 10],
  ]);
  assert.ok(replayBatches.every(batch => batch.attemptedAt !== null && batch.deliveredAt === null));

  const nextDay = base + 24 * HOUR;
  for (const offset of [-6, -5]) {
    save(store, league, runes, nextDay + offset * HOUR, names.map(name => [name, 1]));
  }
  mode = "ok";
  for (const offset of [0, 1]) {
    clock = nextDay + offset * HOUR;
    save(store, league, runes, clock, names.map((name, i) => [name, i + 4]));
    await runner.evaluate(marketHour(clock), signal);
  }
  const sentHourRows = store.alerts.outcomes(league.generation, marketHour(nextDay + HOUR), marketHour(nextDay + HOUR)) ?? [];
  assert.equal(sentHourRows.filter(r => r.outcome === "sent").length, 10);
  assert.equal(sentHourRows.filter(r => r.outcome === "message_limit").length, 2);

  // Hour 2 on next day: 10 sent runes are in cooldown; remaining 2 runes hit daily quota (limit = 1).
  clock = nextDay + 2 * HOUR;
  save(store, league, runes, clock, names.map((name, i) => [name, i + 6]));
  await runner.evaluate(marketHour(clock), signal);
  const quotaCooldownRows = store.alerts.outcomes(league.generation, marketHour(clock), marketHour(clock)) ?? [];
  assert.equal(quotaCooldownRows.filter(r => r.outcome === "cooldown").length, 10);
  assert.equal(quotaCooldownRows.filter(r => r.outcome === "quota").length, 2);

  // Day 3: connect failure records send_failed.
  const day3 = nextDay + 24 * HOUR;
  for (const offset of [-6, -5]) save(store, league, currency, day3 + offset * HOUR, [["divine", 100, null]]);
  save(store, league, currency, day3, [["divine", 150, null]]);
  clock = day3;
  await runner.evaluate(marketHour(day3), signal);
  save(store, league, currency, day3 + HOUR, [["divine", 160, null]]);
  const failRunner = new AlertRunner(store, new MarketAnalytics(store, config), config, target,
    async () => { throw Error("connect down"); }, () => {}, undefined, () => day3 + HOUR);
  await failRunner.evaluate(marketHour(day3 + HOUR), signal);
  const failRows = store.alerts.outcomes(league.generation, marketHour(day3 + HOUR), marketHour(day3 + HOUR)) ?? [];
  assert.equal(failRows.filter(r => r.outcome === "send_failed").length, 1);

  // Day 4: observation older than maxAgeMs at evaluation time records expired.
  const day4 = day3 + 24 * HOUR;
  for (const offset of [-6, -5]) save(store, league, currency, day4 + offset * HOUR, [["divine", 100, null]]);
  save(store, league, currency, day4, [["divine", 150, null]]);
  clock = day4;
  await runner.evaluate(marketHour(day4), signal);
  const tightConfig = marketConfig({ market: { max_age_hours: 0.5 } });
  const tightNow = day4 + HOUR;
  save(store, league, currency, tightNow, [["divine", 160, null]]);
  let tightClock = tightNow;
  const tightRunner = new AlertRunner(store, new MarketAnalytics(store, tightConfig), tightConfig, target,
    async () => new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, null, () => tightClock),
    () => {}, undefined, () => {
      const value = tightClock;
      tightClock = tightNow + 40 * 60_000;
      return value;
    });
  await tightRunner.evaluate(marketHour(tightNow), signal);
  const expiredRows = store.alerts.outcomes(league.generation, marketHour(tightNow), marketHour(tightNow)) ?? [];
  assert.equal(expiredRows.filter(r => r.outcome === "expired").length, 1);
});

test("AlertRunner records expired (not sent) when OwnedMessages.send returns pending due to pre-POST loss of eligibility", async t => {
  const store = new MarketStore(":memory:");
  t.after(() => store.close());
  const now = Date.UTC(2026, 11, 1, 10, 5);
  let clock = now;
  let posts = 0;
  const league = discover(store, "Trade", now - 240 * HOUR);
  const config = marketConfig();
  const rest = new FluxerRest(target.instance, "test-secret", {
    now: () => clock,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/v1/gateway/bot") {
        // Advance clock past the 120s sendWindowMs before POST so isEligible() returns false.
        clock += 180_000;
        return Response.json({ url: "wss://fluxer.example/gw" });
      }
      if (init.method === "GET") return Response.json([]);
      posts++;
      throw Error("POST should not run after eligibility expires");
    },
  });
  const runner = new AlertRunner(store, new MarketAnalytics(store, config), config, target,
    async () => new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, "1", () => clock),
    () => {}, undefined, () => clock);

  for (const offset of [-6, -5]) save(store, league, runes, now + offset * HOUR, [["Rune", 1]]);
  save(store, league, runes, now, [["Rune", 2]]);
  await runner.evaluate(marketHour(now), signal);
  clock = now + HOUR;
  save(store, league, runes, clock, [["Rune", 3]]);
  await runner.evaluate(marketHour(clock), signal);

  assert.equal(posts, 0);
  const rows = store.alerts.outcomes(league.generation, marketHour(clock), marketHour(clock)) ?? [];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.outcome, "expired");
  assert.equal(store.delivery.get(target.instance, bot, `alert/${league.generation}/${marketHour(clock)}/item_price`), null);
});
