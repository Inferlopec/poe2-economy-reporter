import assert from "node:assert/strict";
import { removeAlertTables } from "./fixtures/market-schema.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { DailyRunner } from "../dist/daily/runner.js";
import { DailySchedule } from "../dist/daily/schedule.js";
import { dailyChannel } from "../dist/fluxer/config.js";
import { OwnedMessages } from "../dist/fluxer/delivery.js";
import { FluxerRest, FluxerError } from "../dist/fluxer/rest.js";
import { marketConfig } from "../dist/market-data/config.js";
import { marketHour, standardFirstDiscovery } from "../dist/market-data/model.js";
import { MarketStore } from "../dist/market-data/store.js";

const target = {instance: "https://fluxer.example/api", guild: "100", channel: "101"};
const bot = "102";
const minute = 60_000;
const date = "2026-11-30";
const start = Date.parse(date + "T07:00:00Z");
const config = marketConfig().daily;
const signal = new AbortController().signal;
const messages = ["Currency Overview", "Crafting & Upgrades", "Equipment & Bossing"]
  .map(title => ({embeds: [{title, description: "Original data"}]}));

test("validated schedule and destination settings preserve agreed defaults", () => {
  assert.deepEqual([config.enabled, config.time, config.timezone, config.catchUpMinutes], [true, "09:00", "Europe/Riga", 180]);
  assert.equal(config.colors.socketables, 0x8b5cf6);
  assert.deepEqual(marketConfig({market: {timezone: "UTC"}, daily: {
    time: "22:01", catch_up_minutes: 20, enabled: false, colors: {socketables: "#00AAAA"},
  }}).daily, {...config, timezone: "UTC", time: "22:01", catchUpMinutes: 20, enabled: false,
    colors: {...config.colors, socketables: 0x00aaaa}});
  for (const [input, matcher] of [
    [{market: {timezone: "Riga"}}, /market.timezone/],
    [{market: {timezone: "+02:00"}}, /market.timezone/],
    [{daily: {time: "24:00"}}, /daily.time/],
    [{daily: {catch_up_minutes: 361}}, /daily.catch_up_minutes/],
    [{daily: {enabled: "no"}}, /daily.enabled/],
    [{daily: {colors: {socketables: "green"}}}, /daily.colors.socketables/],
    [{daily: {colors: {example: "#123456"}}}, /daily.colors.example/],
  ] as const) assert.throws(() => marketConfig(input), matcher);
  assert.equal(dailyChannel({FLUXER_DAILY_CHANNEL_ID: "103"}), "103");
  assert.throws(() => dailyChannel({}), /FLUXER_DAILY_CHANNEL_ID/);
});

test("Riga schedules 09:00 in both offsets and resolves skipped and repeated local minutes", () => {
  const schedule = new DailySchedule(config);
  for (const instant of ["2026-03-28T07:00:00Z", "2026-03-29T06:00:00Z",
    "2026-10-24T06:00:00Z", "2026-10-25T07:00:00Z"]) {
    const scheduledAt = Date.parse(instant);
    assert.deepEqual(schedule.current(scheduledAt - 1), {day: instant.slice(0, 10), scheduledAt,
      eligibleUntil: scheduledAt + 180 * minute});
  }
  const transition = new DailySchedule({...config, time: "03:30"});
  assert.equal(transition.current(Date.parse("2026-03-29T00:00:00Z")).scheduledAt, Date.parse("2026-03-29T01:00:00Z"));
  assert.equal(transition.current(Date.parse("2026-10-25T00:00:00Z")).scheduledAt, Date.parse("2026-10-25T00:30:00Z"));
  const late = new DailySchedule({...config, time: "23:55"});
  assert.equal(late.current(start).eligibleUntil, Date.parse(date + "T22:00:00Z"));
});

function transport(clock: () => number) {
  const remote: Record<string, unknown>[] = [];
  const posts: string[] = [];
  const mock = {
    failPart: "",
    loseResponse: "",
    historyVisible: true,
    onPost: () => {},
    remote, posts,
  };
  const rest = new FluxerRest(target.instance, "test-secret", {now: clock, fetch: async (url, init) => {
    assert.equal(new URL(String(url)).pathname, "/api/v1/channels/101/messages");
    if (init?.method === "GET") return Response.json(mock.historyVisible ? remote : []);
    const payload = JSON.parse(String(init?.body));
    const title = payload.embeds[0].title;
    mock.onPost();
    posts.push(title);
    if (title === mock.failPart) return Response.json({code: "MISSING_PERMISSIONS"}, {status: 403});
    const result = {id: String(200 + remote.length), channel_id: target.channel, author: {id: bot},
      content: "", timestamp: new Date(clock()).toISOString(), pinned: false, mentions: [], mention_roles: [],
      mention_everyone: false, embeds: payload.embeds};
    remote.unshift(result);
    if (title === mock.loseResponse) throw Error("POST response lost after commit");
    return Response.json(result);
  }});
  return {remote, posts, mock, own: (store: MarketStore) => new OwnedMessages(
    store.delivery, rest, bot, target.guild, target.channel, null, clock)};
}

test("restart continues the original payload after one part fails and rapid ticks serialize", async () => {
  const dir = await mkdtemp(join(tmpdir(), "daily-restart-"));
  const path = join(dir, "market.sqlite");
  let store = new MarketStore(path);
  try {
    let now = start - 1;
    const clock = () => now;
    const {own, mock, posts, remote} = transport(clock);
    let analyses = 0;
    const runner = () => new DailyRunner(store.daily, config, target, () => {
      analyses++;
      return messages.map(part => ({embeds: [{...part.embeds[0], description: analyses === 1 ? "Original data" : "Recovered source"}]}));
    }, async () => own(store), () => {}, clock);
    await runner().tick(signal);
    assert.deepEqual(posts, []);
    assert.equal(store.daily.latest(), null);
    store.close();
    store = new MarketStore(path);
    now = start;
    mock.failPart = "Crafting & Upgrades";
    const active = runner();
    await Promise.all([active.tick(signal), active.tick(signal)]);
    assert.deepEqual(posts, ["Currency Overview", "Crafting & Upgrades", "Equipment & Bossing"]);
    assert.equal(store.delivery.get(target.instance, bot, `daily/${date}/2`)?.state, "pending");
    store.close();
    store = new MarketStore(path);
    now += minute;
    mock.failPart = "";
    const restarted = runner();
    await restarted.tick(signal);
    await restarted.tick(signal);
    assert.deepEqual(posts, ["Currency Overview", "Crafting & Upgrades", "Equipment & Bossing", "Crafting & Upgrades"]);
    assert.equal(analyses, 1);
    assert.equal(remote.length, 3);
    for (const row of remote) assert.equal((row.embeds as {description: string}[])[0].description, "Original data");
    assert.equal(store.daily.status()?.deliveries.filter(row => row.state === "sent").length, 3);
  } finally {
    store.close();
    await rm(dir, {recursive: true, force: true});
  }
});

test("all-outage notice is captured through Fluxer outage and is not rebuilt upon source recovery", async () => {
  const store = new MarketStore(":memory:");
  try {
    let now = start;
    let available = false;
    let sourceRecovered = false;
    const {own, posts} = transport(() => now);
    const runner = new DailyRunner(store.daily, config, target,
      () => sourceRecovered ? messages : [{embeds: [{title: "All sources unavailable"}]}], async () => {
        if (!available) throw new FluxerError(null, "timeout");
        return own(store);
      }, () => {}, () => now);
    await runner.tick(signal);
    assert.equal(store.daily.latest()?.capturedAt, start);
    sourceRecovered = available = true;
    now += 45 * minute;
    await runner.tick(signal);
    await runner.tick(signal);
    assert.deepEqual(posts, ["All sources unavailable"]);
  } finally { store.close(); }
});

test("ambiguous create reconciles without resending the successful remote part", async () => {
  const store = new MarketStore(":memory:");
  try {
    let now = start;
    const {own, mock, posts} = transport(() => now);
    mock.loseResponse = "Currency Overview";
    const runner = () => new DailyRunner(store.daily, config, target, () => messages,
      async () => own(store), () => {}, () => now);
    await runner().tick(signal);
    assert.equal(store.delivery.get(target.instance, bot, `daily/${date}/1`)?.state, "unknown");
    mock.historyVisible = false;
    now += minute;
    const restarted = runner();
    await restarted.tick(signal);
    assert.equal(store.delivery.get(target.instance, bot, `daily/${date}/1`)?.state, "unknown");
    mock.historyVisible = true;
    now += minute;
    await restarted.tick(signal);
    assert.equal(store.delivery.get(target.instance, bot, `daily/${date}/1`)?.state, "sent");
    assert.deepEqual(posts, ["Currency Overview", "Crafting & Upgrades", "Equipment & Bossing"]);
  } finally { store.close(); }
});

test("first startup catches up only within the current local day's window", async () => {
  const store = new MarketStore(":memory:");
  try {
    let now = start + 180 * minute;
    const {own, posts} = transport(() => now);
    const runner = new DailyRunner(store.daily, config, target, () => messages,
      async () => own(store), () => {}, () => now);
    await runner.tick(signal);
    assert.equal(store.daily.latest(), null);
    now = start + 24 * 60 * minute + 70 * minute;
    await runner.tick(signal);
    assert.equal(store.daily.latest()?.day, "2026-12-01");
    assert.equal(store.daily.latest()?.capturedAt, now);
    assert.equal(posts.length, 3);
  } finally { store.close(); }
});

test("a stored run cannot be redirected or delivered after its deadline", async () => {
  const store = new MarketStore(":memory:");
  try {
    let now = start;
    const {own, posts} = transport(() => now);
    const offline = new DailyRunner(store.daily, config, target, () => messages, async () => {
      throw new FluxerError(null, "timeout");
    }, () => {}, () => now);
    await offline.tick(signal);
    const run = store.daily.latest();
    assert.equal(run?.eligibleUntil, start + 180 * minute);

    const moved = new DailyRunner(store.daily, config, {...target, channel: "103"},
      () => assert.fail("Should keep the captured run"), async () => assert.fail("Should not connect"),
      () => {}, () => now);
    await moved.tick(signal);
    const restarted = new DailyRunner(store.daily, {...config, catchUpMinutes: 360}, target,
      () => assert.fail("Should keep the captured run"), async () => own(store), () => {}, () => now);
    now = run!.eligibleUntil;
    await restarted.tick(signal);
    assert.deepEqual(posts, []);
    assert.equal(store.daily.latest()?.eligibleUntil, run?.eligibleUntil);
  } finally { store.close(); }
});

function selectLeague(store: MarketStore, id: string, at: number) {
  return store.recordDiscovery(store.currentLeague(), {id, name: id}, null, {
    endpoint: "leagues", family: "discovery", hour: marketHour(at), checkedAt: at,
    lastSuccessAt: at, lastChangedAt: at, status: "changed", fingerprint: id,
    etag: null, httpDate: null, cacheAgeSeconds: null, nextRequestAt: null, error: null,
  });
}

function rejectDiscovery(store: MarketStore, at: number, error: string) {
  store.recordDiscovery(store.currentLeague(), null, null, {
    endpoint: "leagues", family: "discovery", hour: marketHour(at), checkedAt: at,
    lastSuccessAt: null, lastChangedAt: null, status: "unavailable", fingerprint: null,
    etag: null, httpDate: null, cacheAgeSeconds: null, nextRequestAt: null, error,
  });
}

test("Daily waits through Standard and discovery failure, then catches up on the new league", async () => {
  const store = new MarketStore(":memory:");
  try {
    let now = start;
    const clock = () => now;
    selectLeague(store, "old", start - 120 * minute);
    rejectDiscovery(store, start - 60 * minute, standardFirstDiscovery);
    rejectDiscovery(store, start, "Provider connection failed");
    const {own, posts} = transport(clock);
    const runner = new DailyRunner(store.daily, config, target, () => {
      assert.equal(store.currentLeague()?.id, "new");
      return messages;
    }, async () => own(store), () => {}, clock, at => store.isBetweenLeagues(at));
    await runner.tick(signal);
    assert.equal(store.daily.latest(), null);
    assert.deepEqual(posts, []);

    now += 60 * minute;
    selectLeague(store, "new", now);
    await runner.tick(signal);
    assert.equal(store.daily.latest()?.capturedAt, now);
    assert.equal(posts.length, 3);
  } finally { store.close(); }
});

test("Standard during Daily publication blocks the remaining parts", async () => {
  const store = new MarketStore(":memory:");
  try {
    selectLeague(store, "old", start - 60 * minute);
    const {own, mock, posts} = transport(() => start);
    mock.onPost = () => { rejectDiscovery(store, start, standardFirstDiscovery); };
    const runner = new DailyRunner(store.daily, config, target, () => messages,
      async () => own(store), () => {}, () => start, at => store.isBetweenLeagues(at));
    await runner.tick(signal);
    await runner.tick(signal);
    assert.deepEqual(posts, ["Currency Overview"]);
    assert.equal(store.daily.latest()?.day, date);
  } finally { store.close(); }
});

test("rollover during publication cancels the unsent parts and preserves ownership and the day", async () => {
  const store = new MarketStore(":memory:");
  try {
    selectLeague(store, "old", start - 60 * minute);
    const {own, mock, posts} = transport(() => start);
    mock.onPost = () => { selectLeague(store, "new", start); };
    const runner = new DailyRunner(store.daily, config, target, () => messages,
      async () => own(store), () => {}, () => start);
    await runner.tick(signal);
    await runner.tick(signal);
    assert.equal(store.currentLeague()?.id, "new");
    assert.equal(store.daily.latest()?.day, date);
    assert.equal(store.daily.latest()?.payload, null);
    assert.equal(store.delivery.get(target.instance, bot, `daily/${date}/1`)?.state, "sent");
    assert.deepEqual(posts, ["Currency Overview"]);
  } finally { store.close(); }
});

test("rollover during nonce version discovery prevents the old-league POST", async () => {
  const store = new MarketStore(":memory:");
  try {
    selectLeague(store, "old", start - 60 * minute);
    const version = "2026.1130.3209";
    const rest = new FluxerRest(target.instance, "test-secret", {now: () => start, fetch: async (url, init) => {
      assert.equal(init?.method, "GET");
      assert.equal(new URL(String(url)).pathname, "/api/v1/gateway/bot");
      selectLeague(store, "new", start);
      return Response.json({url: "wss://fluxer.example/gateway"}, {headers: {"x-fluxer-version": version}});
    }});
    const runner = new DailyRunner(store.daily, config, target, () => messages, async () =>
      new OwnedMessages(store.delivery, rest, bot, target.guild, target.channel, version, () => start),
      () => {}, () => start);
    await runner.tick(signal);
    assert.equal(store.currentLeague()?.id, "new");
    assert.equal(store.delivery.get(target.instance, bot, `daily/${date}/1`), null);
    assert.equal(store.delivery.get(target.instance, bot, `daily/${date}/2`), null);
    assert.equal(store.daily.latest()?.payload, null);
  } finally { store.close(); }
});

test("schema v2 upgrades without changing existing ownership rows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "daily-schema-"));
  const path = join(dir, "market.sqlite");
  try {
    let store = new MarketStore(path);
    store.delivery.reserve(target.instance, bot, {key: "help/100/120", guild: target.guild, channel: target.channel,
      digest: "digest", nonce: "nonce", requestedAt: start, eligibleUntil: start + minute});
    store.close();
    const previous = new DatabaseSync(path);
    removeAlertTables(previous);
    previous.exec(`DROP INDEX chase_active_slot; DROP INDEX chase_retired_order;
      DROP TABLE chase_cleanup_cursor; DROP TABLE chase_projections; DROP TABLE chase_entries;
      DROP TABLE daily_run; DROP TABLE provider_requests; DROP TABLE provider_state; PRAGMA user_version = 2;`);
    previous.close();
    store = new MarketStore(path, true);
    assert.equal(store.status().daily, null);
    store.close();
    store = new MarketStore(path);
    try {
      assert.equal(store.status().schemaVersion, 10);
      assert.equal(store.delivery.get(target.instance, bot, "help/100/120")?.state, "pending");
      assert.equal(store.daily.latest(), null);
    } finally { store.close(); }
  } finally { await rm(dir, {recursive: true, force: true}); }
});
