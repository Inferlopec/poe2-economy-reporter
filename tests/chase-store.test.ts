import assert from "node:assert/strict";
import { removeAlertTables } from "./fixtures/market-schema.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { chaseIndexSlot } from "../dist/chase/store.js";
import { MarketStore } from "../dist/market-data/store.js";

const destination = { instance: "https://fluxer.example/api", bot: "bot", guild: "guild", channel: "chase" };
const health = (checkedAt: number) => ({
  endpoint: "leagues", family: "discovery" as const, hour: checkedAt, checkedAt,
  lastSuccessAt: checkedAt, lastChangedAt: checkedAt, status: "changed" as const,
  fingerprint: "fingerprint", etag: null, httpDate: null, cacheAgeSeconds: null,
  nextRequestAt: null, error: null,
});

test("Chase add is generation checked, exact-key unique, and preserves existing baseline at capacity", () => {
  const store = new MarketStore(":memory:");
  try {
    store.recordDiscovery(null, { id: "league", name: "League" }, null, health(100));
    const league = store.currentLeague()!;
    const item = (itemKey: string, baseline: number | null) => ({
      generation: league.generation, itemKey, addedAt: 200, baselineAt: 200,
      baselineDivine: baseline, baselineExalted: null,
    });
    const first = store.chase.add(item("unique:variant-a", 4.5), 1);
    assert.equal(first.state, "added");
    const duplicate = store.chase.add(item("unique:variant-a", 9), 1);
    assert.equal(duplicate.state, "existing");
    if (duplicate.state === "existing") assert.equal(duplicate.entry.baselineDivine, 4.5);
    assert.equal(store.chase.add(item("unique:variant-b", null), 1).state, "full");
    assert.equal(store.chase.add({ ...item("late", null), generation: league.generation + 1 }, 10).state, "changed");
    assert.equal(store.chase.list().length, 1);
  } finally { store.close(); }
});

test("Chase projections rotate, retire fairly, clear payloads on removal, and reuse the index at rollover", () => {
  const store = new MarketStore(":memory:");
  try {
    store.recordDiscovery(null, { id: "league-a", name: "League A" }, null, health(100));
    const league = store.currentLeague()!;
    const index = store.chase.ensure(chaseIndexSlot, destination)!;
    const added = store.chase.add({ generation: league.generation, itemKey: "item:variant", addedAt: 101,
      baselineAt: 101, baselineDivine: null, baselineExalted: null }, 10);
    assert.equal(added.state, "added");
    if (added.state !== "added") return;
    const card = store.chase.ensure(added.entry.id, destination)!;
    store.chase.setPayload(card.key, "pending card");
    store.chase.setApplied(card.key, "message-1");
    assert.equal(store.chase.remove(league.generation, "item:variant"), true);
    assert.equal(store.chase.active(card.key), false);
    const removed = store.chase.retired(destination, 1);
    assert.equal(removed.length, 1);
    assert.equal(removed[0]?.key, card.key);
    store.chase.forget(card.key);
    assert.deepEqual(store.chase.retired(destination, 10), []);

    const readded = store.chase.add({ generation: league.generation, itemKey: "item:variant", addedAt: 102,
      baselineAt: 102, baselineDivine: 5, baselineExalted: null }, 10);
    assert.equal(readded.state, "added");
    if (readded.state !== "added") return;
    const newCard = store.chase.ensure(readded.entry.id, destination)!;
    store.chase.setPayload(newCard.key, "pending old-league card");
    store.recordDiscovery(league, { id: "league-b", name: "League B" }, null, health(200));
    assert.deepEqual(store.chase.list(), []);
    assert.equal(store.chase.active(newCard.key), false);
    assert.equal(store.chase.projection(chaseIndexSlot)?.key, index.key);
    assert.equal(store.chase.projection(chaseIndexSlot)?.payload, null);
    const destinationB = { ...destination, channel: "new-chase" };
    assert.equal(store.chase.ensure(chaseIndexSlot, destinationB)?.channel, destination.channel);
    assert.equal(store.chase.ensure(readded.entry.id, destinationB), null);
  } finally { store.close(); }
});

test("schema v3 is read-only compatible and upgrades transactionally with Chase", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chase-schema-"));
  const path = join(dir, "market.sqlite");
  try {
    let store = new MarketStore(path);
    store.delivery.reserve(destination.instance, destination.bot, {
      key: "help/1/1", guild: destination.guild, channel: destination.channel,
      digest: "digest", nonce: "nonce", requestedAt: 10, eligibleUntil: 20,
    });
    store.close();
    const previous = new DatabaseSync(path);
    removeAlertTables(previous);
    previous.exec(`DROP INDEX chase_active_slot; DROP INDEX chase_retired_order;
      DROP TABLE chase_cleanup_cursor; DROP TABLE chase_projections; DROP TABLE chase_entries;
      DROP TABLE provider_requests; DROP TABLE provider_state; PRAGMA user_version = 3;`);
    previous.close();

    store = new MarketStore(path, true);
    assert.equal(store.status().schemaVersion, 3);
    store.close();
    store = new MarketStore(path);
    try {
      assert.equal(store.status().schemaVersion, 10);
      assert.equal(store.delivery.get(destination.instance, destination.bot, "help/1/1")?.state, "pending");
      assert.deepEqual(store.chase.list(), []);
    } finally { store.close(); }
    const db = new DatabaseSync(path, { readOnly: true });
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 10);
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'chase_projections'").get());
    db.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
