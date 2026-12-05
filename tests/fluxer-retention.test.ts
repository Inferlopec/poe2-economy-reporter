import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { commandCleanupSchema } from "../dist/fluxer/command-cleanup.js";
import { deliverySchema, DeliveryJournal, retentionSchema, retentionKindForKey } from "../dist/fluxer/journal.js";
import { alertSchema } from "../dist/alerts/store.js";
import { DeliveryRetention } from "../dist/fluxer/retention.js";
import { defaultRetentionConfig, retentionConfigSchema } from "../dist/fluxer/retention-config.js";
import { FluxerRest } from "../dist/fluxer/rest.js";

const api = "https://fluxer.example/api";
const guild = "100";
const channel = "101";
const bot = "102";
const messageId = "103";
const start = Date.UTC(2026, 11, 1);
const quiet = () => {};
const success = (data?: unknown, status = 200) => status === 204 ? new Response(null, {status})
  : Response.json(data, {status});

function fixture(ttl = {dailyHours: 72, alertsHours: 72, marketHours: 24}) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE current_league (singleton INTEGER PRIMARY KEY, generation INTEGER, selectedAt INTEGER);
    ${deliverySchema} ${retentionSchema} ${alertSchema} ${commandCleanupSchema}`);
  const journal = new DeliveryJournal(db, ttl);
  journal.migrateRetention(2, start - 1000, start);
  let serial = 0;
  const insert = (key: string, channelId = channel, deliveredAt = start) => {
    const nonce = `nonce-${++serial}`;
    journal.reserve(api, bot, {key, guild, channel: channelId, digest: "digest", nonce,
      eligibleUntil: deliveredAt + 7 * 24 * 60 * 60_000, requestedAt: deliveredAt - 1000});
    assert.equal(journal.claim(api, bot, key, deliveredAt - 500, null), true);
    journal.sent(api, bot, key, `${messageId}${serial}`, deliveredAt);
    return key;
  };
  return {db, journal, insert};
}

test("retention settings validate approved keys, defaults, and bounds", () => {
  assert.deepEqual(retentionConfigSchema(), defaultRetentionConfig);
  assert.equal(retentionConfigSchema().dailyHours, 24);
  assert.equal(retentionConfigSchema().alertsHours, 24);
  assert.deepEqual(retentionConfigSchema({daily_hours: 48, alerts_hours: 96, market_hours: 12,
    cleanup_interval_minutes: 15}), {dailyHours: 48, alertsHours: 96, marketHours: 12,
    cleanupIntervalMinutes: 15});
  assert.throws(() => retentionConfigSchema({daily_hours: 0}), /daily_hours/);
  assert.throws(() => retentionConfigSchema({cleanup_interval_minutes: 1441}), /cleanup_interval_minutes/);
  assert.throws(() => retentionConfigSchema({daily_hour: 72}), /Unknown retention setting/);
});

test("exact app identities get TTL; lookalikes, Chase, and unrelated keys are protected", () => {
  assert.equal(retentionKindForKey("daily/2026-12-01/1"), "daily");
  assert.equal(retentionKindForKey("alert/12/123/currency_rate"), "alert");
  assert.equal(retentionKindForKey("market/101/999/2"), "market");
  assert.equal(retentionKindForKey("help/101/999"), "market");
  for (const key of ["daily/2026-12-01/1-extra", "daily/2026-02-30/1", "alert/1/2/nope",
    "market/101/999/1", "chase/card/abc", "other/101/999"]) assert.equal(retentionKindForKey(key), null, key);

  const {db, journal, insert} = fixture({dailyHours: 1, alertsHours: 2, marketHours: 3});
  try {
    insert("daily/2026-12-01/1");
    insert("alert/2/567/currency_rate");
    insert("help/101/789");
    insert("chase/card/999");
    insert("daily/2026-12-01/1-extra");
    assert.equal(journal.get(api, bot, "daily/2026-12-01/1")?.expiresAt, start + 60 * 60_000);
    assert.equal(journal.get(api, bot, "alert/2/567/currency_rate")?.expiresAt, start + 2 * 60 * 60_000);
    assert.equal(journal.get(api, bot, "help/101/789")?.expiresAt, start + 3 * 60 * 60_000);
    assert.equal(journal.get(api, bot, "chase/card/999")?.expiresAt, null);
    assert.equal(journal.get(api, bot, "daily/2026-12-01/1-extra")?.expiresAt, null);
    assert.deepEqual(journal.retentionStatus(start + 60 * 60_000 - 1), {expired: 0, pending: 0, unresolved: 0, rollover: 0});
    assert.equal(journal.retentionDestinations(api, bot, guild, start + 60 * 60_000, start, 20).length, 1);
  } finally { db.close(); }
});

test("v5 migration backfills expiry from delivery time and flags only prior-generation evidence", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE current_league (singleton INTEGER PRIMARY KEY, generation INTEGER, selectedAt INTEGER);
    ${deliverySchema}`);
  const keys = ["alert/2/50/currency_rate", "alert/3/51/item_price", "daily/2026-11-30/1", "daily/2026-12-01/1-extra"];
  const put = db.prepare(`INSERT INTO fluxer_delivery
    (instance, bot, key, guild, channel, digest, nonce, eligibleUntil, requestedAt, attemptedAt,
      retryVersion, checkedAt, state, message, deliveredAt)
    VALUES (?, ?, ?, ?, ?, 'd', ?, ?, ?, ?, NULL, ?, 'sent', ?, ?)`);
  keys.forEach((key, index) => {
    put.run(api, bot, key, guild, channel, `legacy-${index}`,
      start + 7 * 24 * 60 * 60_000, index === 2 ? start - 10_000 : start,
      start - 5_000, start, `old-message-${index}`, start - 1000);
  });
  try {
    const journal = new DeliveryJournal(db, {dailyHours: 24, alertsHours: 48, marketHours: 12});
    journal.migrateRetention(3, start, start + 1);
    const priorAlert = journal.get(api, bot, keys[0]!);
    const currentAlert = journal.get(api, bot, keys[1]!);
    const priorDaily = journal.get(api, bot, keys[2]!);
    const unrelated = journal.get(api, bot, keys[3]!);
    assert.equal(priorAlert?.expiresAt, start - 1000 + 48 * 60 * 60_000);
    assert.equal(priorAlert?.rolloverRequested, 1);
    assert.equal(currentAlert?.rolloverRequested, 0);
    assert.equal(priorDaily?.rolloverRequested, 1);
    assert.equal(unrelated?.retentionKind, null);
    assert.equal(unrelated?.expiresAt, null);
    db.close();
  } catch (error) {
    db.close();
    throw error;
  }
});

function workerFixture(journal: DeliveryJournal, now: () => number,
  deleteResponse: (id: string) => Response = () => success(undefined, 204)) {
  const deletes: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/users/@me")) return success({id: bot, bot: true});
    if (path === `/api/v1/channels/${channel}`) return success({id: channel, guild_id: guild, type: 0,
      permission_overwrites: []});
    if (path.startsWith(`/api/v1/channels/${channel}/messages/`) && init?.method === "DELETE") {
      deletes.push(init.method);
      return deleteResponse(path.slice(path.lastIndexOf("/") + 1));
    }
    if (path.endsWith("/messages")) return success([]);
    if (path.startsWith(`/api/v1/channels/${channel}/messages/`)) return success({code: "UNKNOWN_MESSAGE"}, 404);
    if (path === `/api/v1/guilds/${guild}`) return success({id: guild, owner_id: bot});
    if (path === `/api/v1/guilds/${guild}/members/${bot}`) return success({user: {id: bot}, roles: []});
    return success({code: "UNKNOWN_ROUTE"}, 404);
  };
  const rest = new FluxerRest(api, "retention-test-token", {now, fetch: fetcher});
  const config = retentionConfigSchema({daily_hours: 1, alerts_hours: 1, market_hours: 1,
    cleanup_interval_minutes: 1});
  const worker = new DeliveryRetention(journal, rest, guild, config, quiet, now);
  return {worker, deletes};
}

test("cleanup confirms absence, retains transient failures, and resumes after restart", async () => {
  const {db, journal, insert} = fixture({dailyHours: 1, alertsHours: 1, marketHours: 1});
  let now = start + 2 * 60 * 60_000;
  try {
    insert("market/101/200");
    let fail = true;
    const first = workerFixture(journal, () => now, () => fail ? success({code: "TEMPORARY"}, 503)
      : success(undefined, 204));
    const result = await first.worker.step(new AbortController().signal);
    assert.equal(result.failed, 1);
    assert.equal(journal.get(api, bot, "market/101/200")?.state, "sent");
    now += 60 * 60_000;
    fail = false;
    const restarted = workerFixture(journal, () => now, () => success({code: "UNKNOWN_MESSAGE"}, 404));
    const recovered = await restarted.worker.step(new AbortController().signal);
    assert.equal(recovered.deleted, 1);
    assert.equal(journal.get(api, bot, "market/101/200")?.state, "deleted");
    assert.ok(restarted.deletes.length > 0);
  } finally { db.close(); }
});

test("journal pruning waits for replay eligibility, alert reservations, and in-flight command receipts", () => {
  const {db, journal, insert} = fixture({dailyHours: 1, alertsHours: 1, marketHours: 1});
  const marketKey = insert("market/101/201");
  const alertKey = insert("alert/2/567/currency_rate");
  try {
    db.prepare("UPDATE fluxer_delivery SET state = 'deleted', eligibleUntil = ? WHERE key = ?")
      .run(start - 1, marketKey);
    db.prepare("UPDATE fluxer_delivery SET state = 'deleted', eligibleUntil = ? WHERE key = ?")
      .run(start - 1, alertKey);
    db.prepare(`INSERT INTO alert_reservations
      (key, generation, hour, type, day, instance, bot, guild, channel, eligibleUntil, reservedAt)
      VALUES (?, 2, 567, 'currency_rate', '2026-12-01', ?, ?, ?, ?, ?, ?)`)
      .run(alertKey, api, bot, guild, channel, start + 10_000, start);
    db.prepare(`INSERT INTO fluxer_command_cleanup
      (instance, bot, guild, channel, base_key, request_id, author_id, command_digest, intended_parts,
        created_at, expires_at, cleanup_checked_at, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'in_flight')`)
      .run(api, bot, guild, channel, marketKey, "201", "202", "a".repeat(64), start - 60_000, start - 1, start);
    const now = start + 2 * 60 * 60_000;
    assert.equal(journal.pruneRetention(api, bot, now), 0);
    db.prepare("UPDATE fluxer_command_cleanup SET state = 'complete' WHERE base_key = ?").run(marketKey);
    assert.equal(journal.pruneRetention(api, bot, now), 1);
    assert.equal(journal.get(api, bot, marketKey), null);
    assert.equal(journal.get(api, bot, alertKey)?.state, "deleted");
    db.prepare("DELETE FROM alert_reservations WHERE key = ?").run(alertKey);
    assert.equal(journal.pruneRetention(api, bot, now), 1);
    assert.equal(journal.get(api, bot, alertKey), null);
  } finally { db.close(); }
});

test("rollover marks sent/unknown Daily and Alert rows, removes unattempted old rows, and deletes late sends", async () => {
  const {db, journal, insert} = fixture();
  try {
    const daily = insert("daily/2026-12-01/1");
    const alert = insert("alert/2/567/item_price");
    const chase = insert("chase/card/999");
    journal.reserve(api, bot, {key: "daily/2026-12-02/2", guild, channel, digest: "d", nonce: "pending-daily",
      eligibleUntil: start + 10_000, requestedAt: start});
    journal.reserve(api, bot, {key: "alert/2/568/currency_rate", guild, channel, digest: "d", nonce: "pending-alert",
      eligibleUntil: start + 10_000, requestedAt: start});
    journal.reserve(api, bot, {key: "daily/2026-12-03/1", guild, channel, digest: "d", nonce: "late-send",
      eligibleUntil: start + 10_000, requestedAt: start});
    assert.equal(journal.claim(api, bot, "daily/2026-12-03/1", start + 1, null), true);
    const affected = journal.requestLeagueRollover(start + 2);
    assert.equal(affected, 5);
    assert.equal(journal.get(api, bot, "daily/2026-12-02/2"), null);
    assert.equal(journal.get(api, bot, "alert/2/568/currency_rate"), null);
    assert.equal(journal.get(api, bot, daily)?.rolloverRequested, 1);
    assert.equal(journal.get(api, bot, alert)?.rolloverRequested, 1);
    assert.equal(journal.get(api, bot, chase)?.rolloverRequested, 0);
    journal.sent(api, bot, "daily/2026-12-03/1", "late-message", start + 3);
    assert.equal(journal.get(api, bot, "daily/2026-12-03/1")?.rolloverRequested, 1);
    assert.equal(journal.get(api, bot, "daily/2026-12-03/1")?.expiresAt, start + 3 + 72 * 60 * 60_000);
    assert.equal(journal.retentionDestinations(api, bot, guild, start + 4, start - 1, 20).length, 1);
    const now = start + 4;
    const cleanup = workerFixture(journal, () => now);
    const result = await cleanup.worker.step(new AbortController().signal);
    assert.equal(result.deleted, 3);
    assert.equal(journal.get(api, bot, "daily/2026-12-03/1")?.state, "deleted");
  } finally { db.close(); }
});
