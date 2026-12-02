import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { HOUR } from "../dist/shared.js";
import { marketSources } from "../dist/market-data/model.js";
import { MarketStore } from "../dist/market-data/store.js";

const days = Number(process.argv[2] ?? 120);
const items = Number(process.argv[3] ?? 5000);
if (!Number.isInteger(days) || days < 1 || days > 365 ||
    !Number.isInteger(items) || items < marketSources.length || items > 10_000)
  throw Error("Usage: node scripts/benchmark-market.mjs [days: 1–365] [items: 23–10000]");

// Original 2026-11-30 capture row counts, retained only as static workload
// weights. Benchmark records themselves are generated below and do not replay
// source observations or depend on captured provider data.
const sourceWeights = {
  Abyss: 15, Breach: 28, Currency: 51, Delirium: 26, Essences: 50,
  Expedition: 16, Fragments: 25, Idols: 34, LineageSupportGems: 74,
  PrecursorTablets: 23, Ritual: 39, Runes: 122, SoulCores: 47,
  UncutGems: 4, UniqueAccessories: 87, UniqueArmours: 438,
  UniqueCharms: 12, UniqueFlasks: 6, UniqueJewels: 14,
  UniqueSanctumRelics: 5, UniqueTablets: 9, UniqueWeapons: 148,
  Verisium: 21,
};
const sourceSizes = marketSources.map(({ type }) => {
  const weight = sourceWeights[type];
  if (!weight) throw Error(`Missing benchmark workload weight for ${type}`);
  return weight;
});
const totalWeight = sourceSizes.reduce((a, b) => a + b, 0);
let allocated = 0;
const overviews = marketSources.map((source, i) => {
  const size = i === marketSources.length - 1
    ? items - allocated : 1 + Math.floor((items - marketSources.length) * sourceSizes[i] / totalWeight);
  const lines = Array.from({ length: size }, (_, n) => {
    const sourceId = `benchmark-item-${n}`;
    const key = JSON.stringify([source.family, source.type, sourceId, null, null]);
    return {
      item: { key, source: source.type, family: source.family, sourceId, name: `Benchmark item ${n}`,
        variant: null, corrupted: null, category: source.type, group: null, mechanics: [],
        iconUrl: null, detailsId: null },
      price: null, activity: null,
    };
  });
  allocated += size;
  return { source, lines, primary: "divine", rates: { divine: 1, exalted: 400.5, chaos: 13.22 } };
});
const firstHour = 480_000;
const hours = days * 24;
const lastHour = firstHour + hours - 1;

const dir = mkdtempSync(join(tmpdir(), "reporter-market-benchmark-"));
const path = join(dir, "market.sqlite");
let store;
const bytes = (file) => {
  try {
    return statSync(file).size;
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }
};
function poll(endpoint, family, hour) {
  const now = hour * HOUR;
  return {
    endpoint, family, hour, checkedAt: now, lastSuccessAt: now, lastChangedAt: now,
    status: "changed", fingerprint: `synthetic-${hour}`, etag: null, httpDate: null,
    cacheAgeSeconds: null, nextRequestAt: null, error: null,
  };
}

function measure(read) {
  let rows;
  const durations = [];
  for (let run = 0; run < 7; run++) {
    const start = performance.now();
    rows = [...read()].length;
    durations.push(performance.now() - start);
  }
  durations.sort((a, b) => a - b);
  return { rows, medianMs: +durations[3].toFixed(2) };
}

try {
  store = new MarketStore(path);
  const league = store.recordDiscovery(null, { id: "Benchmark", name: "Benchmark" }, null,
    poll("leagues", "discovery", firstHour));
  const start = performance.now();
  let peakObservedWal = 0;
  for (let hour = firstHour; hour <= lastHour; hour++) {
    for (const overview of overviews) {
      for (const [n, line] of overview.lines.entries()) {
        line.price = 0.00314159 * ((n % 49) + 1) * (5761 + hour - firstHour);
        line.activity = overview.source.family === "stash"
          ? (n * 49 + hour) % 20_000 : 0.0215 * ((n % 83) + 1) * (hour % 961);
      }
      const { type, family } = overview.source;
      store.recordOverview(league, poll(type, family, hour), overview);
      peakObservedWal = Math.max(peakObservedWal, bytes(path + "-wal"));
    }
  }
  const loadMs = performance.now() - start;
  const walBeforeCheckpoint = bytes(path + "-wal");
  const checkpoint = store.checkpoint();
  const dbBytes = bytes(path);
  const firstItem = overviews[0].lines[0].item.key;
  const hourQuery = measure(() => store.observationsAt(league, lastHour));
  const historyQuery = measure(() => store.history(league, firstItem));

  const inspect = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = inspect.prepare("SELECT count(*) AS n FROM observations").get().n;
    if (rows !== items * hours || hourQuery.rows !== items || historyQuery.rows !== hours)
      throw Error("Unexpected workload or query row count");

    const resetStart = performance.now();
    store.recordDiscovery(league, { id: "Next Benchmark", name: "Next Benchmark" }, null,
      poll("leagues", "discovery", lastHour + 1));
    const resetMs = performance.now() - resetStart;
    const walAfterReset = bytes(path + "-wal");
    const resetCheckpoint = store.truncateWalAfterRollover();
    const walAfterCheckpoint = bytes(path + "-wal");
    const databaseAfterReset = bytes(path);
    const freePages = inspect.prepare("PRAGMA freelist_count").get().freelist_count;
    const pages = inspect.prepare("PRAGMA page_count").get().page_count;
    const remaining = inspect.prepare("SELECT count(*) AS n FROM observations").get().n;
    if (remaining !== 0) throw Error("Rollover did not clear the observations");
    const next = store.currentLeague();
    for (const overview of overviews) {
      const { type, family } = overview.source;
      store.recordOverview(next, poll(type, family, lastHour + 1), overview);
    }
    store.checkpoint();
    const databaseAfterRefill = bytes(path);
    const refillPages = inspect.prepare("PRAGMA freelist_count").get().freelist_count;
    if (databaseAfterRefill > databaseAfterReset || refillPages >= freePages)
      throw Error("Next league data did not reuse the previous league's allocated SQLite pages");

    console.log(JSON.stringify({
      days, items, hours, observations: rows, loadSeconds: +(loadMs / 1000).toFixed(1),
      databaseBytes: dbBytes, walBeforeCheckpoint, peakObservedWal, checkpoint,
      hourlyQuery: hourQuery, fullItemHistoryQuery: historyQuery,
      rollover: { seconds: +(resetMs / 1000).toFixed(2), freePages, pages, walAfterReset,
        resetCheckpoint, walAfterCheckpoint, databaseAfterReset, databaseAfterRefill, refillPages },
    }, null, 2));
  } finally {
    inspect.close();
  }
} finally {
  store?.close();
  rmSync(dir, { recursive: true, force: true });
}
