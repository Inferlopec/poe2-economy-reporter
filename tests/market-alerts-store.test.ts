import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AlertStore, alertOutcomesSchema, alertSchema } from "../dist/alerts/store.js";
import type { AlertOutcomeKind } from "../dist/alerts/store.js";
import { deliverySchema, DeliveryJournal } from "../dist/fluxer/journal.js";

const target = {instance: "https://fluxer.example/api", bot: "100", guild: "101", channel: "102"};
const day = "2026-12-01";
const signal = (key = "currency/divine", direction = 1, observedAt = 10) => ({key, direction, observedAt});

async function fixture(work) {
  const dir = await mkdtemp(join(tmpdir(), "market-alerts-"));
  const path = join(dir, "alerts.sqlite");
  try { await work(path); } finally { await rm(dir, {recursive: true, force: true}); }
}

function open(path = ":memory:", initialize = true) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (initialize) db.exec(`CREATE TABLE current_league (singleton INTEGER PRIMARY KEY, id TEXT NOT NULL, generation INTEGER NOT NULL);
    INSERT INTO current_league VALUES (1, 'league', 1); ${deliverySchema} ${alertSchema}`);
  return {db, store: new AlertStore(db), journal: new DeliveryJournal(db)};
}

function confirm(store, key = "currency/divine", firstHour = 10, phase = "Established") {
  store.evaluate(1, firstHour, phase, [signal(key, 1, firstHour * 100)]);
  return store.evaluate(1, firstHour + 1, phase, [signal(key, 1, (firstHour + 1) * 100)]);
}

function reserve(store, hour = 11, type = "currency_rate", keys = ["currency/divine"], now = 1000, limit = 3) {
  return store.reserve({generation: 1, hour, type, day, now, eligibleUntil: now + 60_000, limit, target,
    signals: keys.map(key => ({key, cooldownMs: 6 * 60 * 60_000}))});
}

function journalAttempt(journal, key, now, state = "unknown") {
  journal.reserve(target.instance, target.bot, {key, guild: target.guild, channel: target.channel,
    digest: "digest", nonce: `nonce-${key}`, eligibleUntil: now + 60_000, requestedAt: now});
  journal.claim(target.instance, target.bot, key, now, null);
  if (state === "sent") journal.sent(target.instance, target.bot, key, `message-${key}`, now + 100);
}

test("confirmation requires the previous hourly tick, same phase and direction, and a newer observation", () => {
  const {db, store} = open();
  try {
    assert.deepEqual(store.evaluate(1, 10, "Launch", [signal("a", 1, 100)]), []);
    assert.equal(store.evaluate(1, 10, "Launch", [signal("a", 1, 101)]), null);
    assert.deepEqual(store.evaluate(1, 11, "Launch", [signal("a", 1, 100)]), []);
    assert.deepEqual(store.evaluate(1, 12, "Launch", [signal("a", 1, 102)]), []);
    assert.deepEqual(store.evaluate(1, 13, "Launch", [signal("a", 1, 103)]), [signal("a", 1, 103)]);
    assert.deepEqual(store.evaluate(1, 14, "Early Economy", [signal("a", 1, 104)]), []);
    assert.deepEqual(store.evaluate(1, 15, "Early Economy", [signal("a", -1, 105)]), []);
    assert.deepEqual(store.evaluate(1, 16, "Early Economy", [signal("a", -1, 106)]), [signal("a", -1, 106)]);
    store.evaluate(1, 17, "Early Economy", [signal("a", -1, 106)]);
    assert.deepEqual(store.evaluate(1, 18, "Early Economy", [signal("a", -1, 107)]), []);
    assert.deepEqual(store.evaluate(1, 19, "Early Economy", [signal("a", -1, 108)]), [signal("a", -1, 108)]);
    store.evaluate(1, 20, "Early Economy", [signal("a", -1, 104)]);
    assert.deepEqual(store.evaluate(1, 21, "Early Economy", [signal("a", -1, 109)]), []);
    store.evaluate(1, 70, "Early Economy", [signal("a", -1, 110)]);
    assert.equal(store.evaluate(1, 21, "Early Economy", [signal("a", -1, 111)]), null);
    assert.deepEqual(store.evaluate(2, 16, "Early Economy", [signal()]), null);
  } finally { db.close(); }
});

test("confirmation and journal outcome survive reopening; sent cooldown uses deliveredAt", async () => {
  await fixture(path => {
    const first = open(path);
    assert.deepEqual(confirm(first.store), [signal("currency/divine", 1, 1100)]);
    const result = reserve(first.store);
    assert.equal(result.state, "reserved");
    if (result.state === "reserved") journalAttempt(first.journal, result.key, 1000, "sent");
    first.db.close();

    const reopened = open(path, false);
    try {
      assert.equal(reopened.store.available(1, 1500, [{...signal(), cooldownMs: 6 * 60 * 60_000}]).length, 0);
      assert.equal(reopened.store.available(1, 1100 + 6 * 60 * 60_000,
        [{...signal(), cooldownMs: 6 * 60 * 60_000}]).length, 1);
      assert.equal(reopened.store.status().sent, 1);
    } finally { reopened.db.close(); }
  });
});

test("tick evaluation accepts ranked candidate pools larger than one Fluxer message", () => {
  const {db, store} = open();
  try {
    const evidence = Array.from({length: 25}, (_, index) => signal(`item-${index}`, 1, 100));
    assert.deepEqual(store.evaluate(1, 10, "Established", evidence), []);
    assert.equal(store.evaluate(1, 11, "Established", evidence.map(item => ({...item, observedAt: 101})))?.length, 25);
    assert.throws(() => reserve(store, 11, "item_price", evidence.slice(0, 11).map(({key}) => key)),
      /Invalid alert reservation/);
  } finally { db.close(); }
});

test("definite rejection releases unattempted intent and local-day type budget", () => {
  const {db, store} = open();
  try {
    confirm(store);
    const intent = reserve(store);
    assert.equal(intent.state, "reserved");
    if (intent.state !== "reserved") return;
    store.release(intent.key);
    assert.equal(reserve(store).state, "reserved");
  } finally { db.close(); }
});

test("unknown send holds quota for its local day and signal through attempt cooldown", () => {
  const {db, store, journal} = open();
  try {
    confirm(store);
    const intent = reserve(store, 11, "currency_rate", ["currency/divine"], 1000, 1);
    assert.equal(intent.state, "reserved");
    if (intent.state !== "reserved") return;
    journalAttempt(journal, intent.key, 1100);
    const cooldown = 6 * 60 * 60_000;
    assert.equal(store.available(1, 1100 + 500, [{...signal(), cooldownMs: cooldown}]).length, 0);
    assert.equal(store.available(1, 1100 + cooldown, [{...signal(), cooldownMs: cooldown}]).length, 1);
    store.evaluate(1, 12, "Established", [signal("currency/divine", 1, 1200)]);
    assert.deepEqual(store.evaluate(1, 13, "Established", [signal("currency/divine", 1, 1300)]),
      [signal("currency/divine", 1, 1300)]);
    assert.equal(reserve(store, 13, "currency_rate", ["currency/divine"], 1100 + cooldown + 1, 1).state, "quota");
    assert.equal(store.status().unknown, 1);
  } finally { db.close(); }
});

test("reconciliation switches cooldown origin from attempt time to confirmed delivery time", () => {
  const {db, store, journal} = open();
  try {
    confirm(store);
    const intent = reserve(store);
    assert.equal(intent.state, "reserved");
    if (intent.state !== "reserved") return;
    journalAttempt(journal, intent.key, 1100);
    journal.sent(target.instance, target.bot, intent.key, "reconciled-message", 5000);
    const cooldown = 6 * 60 * 60_000;
    assert.equal(store.available(1, 1100 + cooldown + 1, [{...signal(), cooldownMs: cooldown}]).length, 0);
    assert.equal(store.available(1, 5000 + cooldown, [{...signal(), cooldownMs: cooldown}]).length, 1);
    assert.equal(store.status().sent, 1);
  } finally { db.close(); }
});

test("active cooldown survives quota-day pruning across midnight", () => {
  const {db, store, journal} = open();
  try {
    confirm(store);
    const intent = store.reserve({generation: 1, hour: 11, type: "currency_rate", day,
      now: 1000, eligibleUntil: 10_000_000, limit: 3, target,
      signals: [{key: "currency/divine", cooldownMs: 6 * 60 * 60_000}]});
    assert.equal(intent.state, "reserved");
    if (intent.state !== "reserved") return;
    journalAttempt(journal, intent.key, 1100);
    store.evaluate(1, 12, "Established", [signal("currency/divine", 1, 1200)]);
    store.evaluate(1, 13, "Established", [signal("currency/divine", 1, 1300)]);
    const nextDay = store.reserve({generation: 1, hour: 13, type: "currency_rate", day: "2026-12-02",
      now: 2000, eligibleUntil: 62_000, limit: 3, target,
      signals: [{key: "currency/divine", cooldownMs: 6 * 60 * 60_000}]});
    assert.equal(nextDay.state, "unavailable");
    assert.equal(store.available(1, 2000, [{...signal(), cooldownMs: 1}]).length, 0);
  } finally { db.close(); }
});

test("current-league replay reservation survives day pruning and rollover releases the old generation", () => {
  const {db, store, journal} = open();
  db.exec(alertOutcomesSchema);
  try {
    confirm(store);
    const intent = reserve(store);
    assert.equal(intent.state, "reserved");
    journalAttempt(journal, intent.key, 1100, "sent");
    store.recordOutcomes(1, 11, day, "Established", 1200, [{
      type: "currency_rate", marketGroup: "core_currency", signalKey: "currency/divine",
      itemName: "Divine Orb", variant: null, direction: 1, quote: "exalted",
      prevPrice: 400, currPrice: 500, percent: 25, absolute: 100,
      activityKind: null, activityValue: null, outcome: "sent",
    }]);
    const settledAt = 1200 + 6 * 60 * 60_000;
    store.expireReservations(settledAt, day);
    assert.equal(db.prepare("SELECT count(*) AS count FROM alert_reservations").get().count, 1);
    store.expireReservations(settledAt, "2026-12-02");
    assert.equal(db.prepare("SELECT count(*) AS count FROM alert_reservations").get().count, 1);
    assert.equal(journal.get(target.instance, target.bot, intent.key)?.state, "sent");
    assert.deepEqual(store.replayDeliveries(1, 11, 11), [{hour: 11, type: "currency_rate", state: "sent",
      attemptedAt: 1100, deliveredAt: 1100 + 100, signalKeys: ["currency/divine"]}]);
    db.prepare("UPDATE current_league SET generation = 2").run();
    store.expireReservations(settledAt, "2026-12-03");
    assert.equal(db.prepare("SELECT count(*) AS count FROM alert_reservations").get().count, 0);
    assert.equal(journal.get(target.instance, target.bot, intent.key)?.state, "sent");
  } finally { db.close(); }
});

test("independent type budgets may use ten slots when configured", () => {
  const {db, store, journal} = open();
  try {
    const currencyKeys = Array.from({length: 5}, (_, i) => `currency-${i}`);
    const itemKeys = Array.from({length: 5}, (_, i) => `item-${i}`);
    const evidence = [...currencyKeys, ...itemKeys].map(key => signal(key, 1, 1));
    store.evaluate(1, 0, "Established", evidence);
    let reservations = 0;
    for (let hour = 1; hour <= 5; hour++) {
      const current = [...currencyKeys, ...itemKeys].map(key => signal(key, 1, hour * 100));
      const confirmed = store.evaluate(1, hour, "Established", current);
      assert.equal(confirmed?.length, 10);
      const now = hour * 60_000;
      for (const [type, keys] of [["currency_rate", currencyKeys], ["item_price", itemKeys]]) {
        const result = store.reserve({generation: 1, hour, type, day, now, eligibleUntil: now + 1000,
          limit: 5, target, signals: keys.map(key => ({key, cooldownMs: 1}))});
        assert.equal(result.state, "reserved");
        if (result.state !== "reserved") continue;
        journalAttempt(journal, result.key, now, "sent");
        reservations++;
      }
    }
    assert.equal(reservations, 10);
    const sixth = store.evaluate(1, 6, "Established", [...currencyKeys, ...itemKeys]
      .map(key => signal(key, 1, 600)));
    assert.equal(sixth?.length, 10);
    const blocked = store.reserve({generation: 1, hour: 6, type: "currency_rate", day, now: 360_000,
      eligibleUntil: 361_000, limit: 5, target, signals: currencyKeys.map(key => ({key, cooldownMs: 1}))});
    assert.equal(blocked.state, "quota");
  } finally { db.close(); }
});

test("league rollover keeps attempted quota reservations and delivery ownership", () => {
  const {db, store, journal} = open();
  try {
    confirm(store);
    const first = reserve(store, 11, "currency_rate");
    assert.equal(first.state, "reserved");
    if (first.state !== "reserved") return;
    journalAttempt(journal, first.key, 1000);
    db.prepare("UPDATE current_league SET generation = 2").run();
    db.exec("BEGIN IMMEDIATE");
    store.reset();
    db.exec("COMMIT");
    assert.equal(store.status().unknown, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM fluxer_delivery WHERE key = ?").get(first.key)?.count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM alert_ticks").get()?.count, 0);
  } finally { db.close(); }
});

test("expired unattempted reservations and stale generations are safely pruned", () => {
  const {db, store} = open();
  try {
    confirm(store);
    const intent = reserve(store, 11, "currency_rate", ["currency/divine"], 1000, 1);
    assert.equal(intent.state, "reserved");
    assert.equal(store.available(1, 62_000, [{...signal(), cooldownMs: 1000}]).length, 1);
    db.prepare("UPDATE current_league SET generation = 2").run();
    assert.deepEqual(store.available(1, 63_000, [{...signal(), cooldownMs: 1000}]), []);
  } finally { db.close(); }
});

test("alert_outcomes records, updates idempotently on conflict, queries windows, and resets on rollover", () => {
  const {db, store} = open(":memory:", false);
  db.exec(`CREATE TABLE current_league (singleton INTEGER PRIMARY KEY, id TEXT NOT NULL, generation INTEGER NOT NULL);
    INSERT INTO current_league VALUES (1, 'league', 1); ${deliverySchema} ${alertSchema} ${alertOutcomesSchema}`);
  try {
    const entry = {
      type: "currency_rate" as const, marketGroup: "core_currency", signalKey: "currency/divine",
      itemName: "Divine Orb", variant: null, direction: 1 as const, quote: "exalted" as const,
      prevPrice: 400, currPrice: 500, percent: 25, absolute: 100,
      activityKind: null, activityValue: null, outcome: "unknown" as const,
    };
    store.recordOutcomes(1, 10, day, "established", 1000, [entry]);
    store.recordOutcomes(1, 10, day, "established", 2000, [{...entry, outcome: "sent"}]);
    store.recordOutcomes(2, 11, day, "established", 3000, [{...entry, outcome: "sent"}]);
    const rows = store.outcomes(1, 10, 12);
    assert.equal(rows?.length, 1);
    assert.equal(rows?.[0]?.outcome, "sent");
    assert.equal(rows?.[0]?.recordedAt, 2000);
    assert.deepEqual(store.outcomes(1, 11, 12), []);

    db.prepare("UPDATE current_league SET generation = 2").run();
    db.exec("BEGIN IMMEDIATE");
    store.reset();
    db.exec("COMMIT");
    assert.deepEqual(store.outcomes(1, 0, 100), []);
  } finally { db.close(); }
});

test("AlertStore.outcomes and syncReconciledOutcomes reflect reconciled sent and deleted deliveries without altering sibling outcomes", () => {
  const {db, store, journal} = open(":memory:", false);
  db.exec(`CREATE TABLE current_league (singleton INTEGER PRIMARY KEY, id TEXT NOT NULL, generation INTEGER NOT NULL);
    INSERT INTO current_league VALUES (1, 'league', 1); ${deliverySchema} ${alertSchema} ${alertOutcomesSchema}`);
  try {
    confirm(store, "item-a", 10, "established");
    const r1 = reserve(store, 11, "item_price", ["item-a"], 1000, 5);
    assert.equal(r1.state, "reserved");
    if (r1.state !== "reserved") return;
    journalAttempt(journal, r1.key, 1000);

    const itemOutcome = {
      type: "item_price" as const, marketGroup: "socketables", signalKey: "item-a",
      itemName: "Item A", variant: null, direction: 1 as const, quote: "divine" as const,
      prevPrice: 2, currPrice: 4, percent: 100, absolute: 2,
      activityKind: "turnover" as const, activityValue: 500, outcome: "unknown" as const,
    };
    const overflowOutcome = {
      ...itemOutcome, signalKey: "item-overflow", itemName: "Item Overflow", outcome: "message_limit" as const,
    };
    store.recordOutcomes(1, 11, day, "established", 1500, [itemOutcome, overflowOutcome]);

    // Reconcile delivery to sent -> read-only outcomes() immediately shows 'sent' for unknown only.
    journal.sent(target.instance, target.bot, r1.key, "msg-11", 2000);
    const afterReconcile = store.outcomes(1, 11, 11)!;
    assert.equal(afterReconcile.find(r => r.signalKey === "item-a")?.outcome, "sent");
    assert.equal(afterReconcile.find(r => r.signalKey === "item-overflow")?.outcome, "message_limit");

    // syncReconciledOutcomes persists 'sent' and updates recordedAt on unknown rows only.
    assert.equal(store.syncReconciledOutcomes(2500), 1);
    assert.equal(store.syncReconciledOutcomes(2600), 0);
    const persisted = db.prepare("SELECT signalKey, outcome, recordedAt FROM alert_outcomes ORDER BY signalKey")
      .all() as Array<{ signalKey: string; outcome: string; recordedAt: number }>;
    assert.deepEqual(persisted.map(r => ({...r})), [
      { signalKey: "item-a", outcome: "sent", recordedAt: 2500 },
      { signalKey: "item-overflow", outcome: "message_limit", recordedAt: 1500 },
    ]);

    // Retention deletion ('deleted' in fluxer_delivery) also resolves 'unknown' outcomes to 'sent'.
    confirm(store, "currency/divine", 12, "established");
    const r2 = reserve(store, 13, "currency_rate", ["currency/divine"], 3000, 5);
    assert.equal(r2.state, "reserved");
    if (r2.state !== "reserved") return;
    journalAttempt(journal, r2.key, 3000, "sent");
    journal.deleted(target.instance, target.bot, r2.key);
    store.recordOutcomes(1, 13, day, "established", 3500, [{
      type: "currency_rate", marketGroup: "core_currency", signalKey: "currency/divine",
      itemName: "Divine Orb", variant: null, direction: 1, quote: "exalted",
      prevPrice: 400, currPrice: 500, percent: 25, absolute: 100,
      activityKind: null, activityValue: null, outcome: "unknown",
    }]);
    assert.equal(store.outcomes(1, 13, 13)?.[0]?.outcome, "sent");
  } finally { db.close(); }
});

test("replay deliveries return exact scoped batch timing and only recorded sent or unknown membership", () => {
  const {db, store, journal} = open(":memory:", false);
  db.exec(`CREATE TABLE current_league (singleton INTEGER PRIMARY KEY, id TEXT NOT NULL, generation INTEGER NOT NULL);
    INSERT INTO current_league VALUES (1, 'league', 1); ${deliverySchema} ${alertSchema} ${alertOutcomesSchema}`);
  try {
    confirm(store, "item-a", 10, "established");
    const result = reserve(store, 11, "item_price", ["item-a"], 1000, 5);
    assert.equal(result.state, "reserved");
    if (result.state !== "reserved") return;
    journalAttempt(journal, result.key, 1100);
    const outcome = (signalKey: string, value: AlertOutcomeKind) => ({
      type: "item_price" as const, marketGroup: "socketables", signalKey,
      itemName: signalKey, variant: null, direction: 1 as const, quote: "divine" as const,
      prevPrice: 2, currPrice: 4, percent: 100, absolute: 2,
      activityKind: null, activityValue: null, outcome: value,
    });
    store.recordOutcomes(1, 11, day, "established", 1200, [
      outcome("item-a", "unknown"), outcome("item-overflow", "message_limit"),
    ]);

    // A same-key delivery owned by another instance/bot cannot resolve this reservation.
    const other = {instance: "https://other.example/api", bot: "200", guild: "201", channel: "202"};
    journal.reserve(other.instance, other.bot, {key: result.key, guild: other.guild, channel: other.channel,
      digest: "other", nonce: "other-nonce", eligibleUntil: 61_000, requestedAt: 1000});
    journal.claim(other.instance, other.bot, result.key, 1000, null);
    journal.sent(other.instance, other.bot, result.key, "other-message", 9000);
    assert.equal(store.syncReconciledOutcomes(2000), 0);
    assert.equal(store.outcomes(1, 11, 11)?.find(row => row.signalKey === "item-a")?.outcome, "unknown");

    journal.sent(target.instance, target.bot, result.key, "message-11", 5000);
    assert.equal(store.syncReconciledOutcomes(6000), 1);
    assert.deepEqual(store.replayDeliveries(1, 11, 11), [{hour: 11, type: "item_price", state: "sent",
      attemptedAt: 1100, deliveredAt: 5000, signalKeys: ["item-a"]}]);
  } finally { db.close(); }
});

test("replay deliveries return no rows when the outcomes table is unavailable", () => {
  const {db, store} = open();
  try { assert.deepEqual(store.replayDeliveries(1, 0, 100), []); }
  finally { db.close(); }
});
