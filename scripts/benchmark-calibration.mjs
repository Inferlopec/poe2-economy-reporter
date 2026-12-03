import { createHash } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runCalibrationReport } from "../dist/calibration/run-report.js";
import { marketConfig } from "../dist/market-data/config.js";
import { databaseName, MarketStore } from "../dist/market-data/store.js";
import { coreCurrencies } from "../dist/market-data/taxonomy.js";
import { HOUR } from "../dist/shared.js";

const firstHour = Date.UTC(2026, 6, 1) / HOUR;
const hours = 120 * 24;
const items = 5_000;
const league = { id: "Benchmark", name: "Benchmark" };
const config = marketConfig();
const [mode, dir, trailingDays, ...extra] = process.argv.slice(2);
const days = trailingDays === undefined ? undefined : Number(trailingDays);
if (!dir || extra.length || (mode !== "seed" && mode !== "report") ||
    (mode === "seed" && trailingDays !== undefined) ||
    (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 365))) {
  throw Error("Usage: node scripts/benchmark-calibration.mjs seed <new-directory> | report <directory> [days]");
}
const path = join(dir, databaseName);

function poll(endpoint, family, hour, offset, changedHour = hour) {
  const at = hour * HOUR + offset;
  return {
    endpoint, family, hour, checkedAt: at, lastSuccessAt: at, lastChangedAt: changedHour * HOUR + offset,
    status: hour === changedHour ? "changed" : "unchanged",
    fingerprint: `synthetic-${changedHour}`, etag: null, httpDate: null, cacheAgeSeconds: null,
    nextRequestAt: null, error: null,
  };
}

function seed() {
  mkdirSync(dir);
  const start = performance.now();
  const exchangeGroups = new Map([
    ["Currency", "currency_movers"], ["Fragments", "boss_fragments"], ["LineageSupportGems", "lineage_supports"],
    ["Runes", "socketables"], ["SoulCores", "socketables"], ["Idols", "socketables"],
  ]);
  const standardSourceSize = 214;
  const overviews = config.sources.map((source, i) => {
    const count = i === 0 ? items - standardSourceSize * (config.sources.length - 1) : standardSourceSize;
    const group = source.family === "stash" ? "popular_uniques" : exchangeGroups.get(source.type) ?? "crafting";
    const lines = Array.from({length: count}, (_, j) => {
      const core = i === 0 ? coreCurrencies[j] : undefined;
      const sourceId = core?.id ?? `synthetic-${j}`;
      return {
        item: {
          key: JSON.stringify([source.family, source.type, sourceId, null, null]),
          source: source.type, family: source.family, sourceId, name: `Synthetic ${sourceId}`,
          variant: null, corrupted: null, category: source.type, group: core ? "core_currency" : group,
          mechanics: [], iconUrl: null, detailsId: null,
        },
        price: null,
        activity: null,
      };
    });
    return {source, lines, primary: "divine", rates: {divine: 1, exalted: 400, chaos: 15}};
  });
  const store = new MarketStore(path);
  try {
    const selected = store.recordDiscovery(null, league, null, poll("leagues", "discovery", firstHour, 1));
    store.startCollectionCycleTracking(firstHour);
    for (let k = 0; k < hours; k++) {
      const hour = firstHour + k;
      for (const [i, overview] of overviews.entries()) {
        const { type, family } = overview.source;
        const changed = (k + i) % 4 !== 3;
        if (changed) {
          for (const [j, line] of overview.lines.entries()) {
            line.price = 1 + (j % 29) / 5 + (Math.sin(k / 9 + j) + 1) * (j % 12 + 1) / 4;
            line.activity = family === "stash" ? 45 + (j % 15) : 64 + (j * 49 + k) % 72;
          }
        }
        store.recordOverview(selected, poll(type, family, hour, 1000 + 3000 * i, changed ? hour : hour - 1),
          changed ? overview : undefined);
      }
      store.recordCompletedCollectionCycle(hour, hour * HOUR + 90_000);
    }
    store.checkpoint();
  } finally {
    store.close();
  }
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    const observations = db.prepare("SELECT count(*) AS count FROM observations").get().count;
    if (observations !== items * hours * 0.75) throw Error("Unexpected calibration fixture size");
    console.log(JSON.stringify({hours, items, observations, databaseBytes: statSync(path).size,
      loadSeconds: +((performance.now() - start) / 1000).toFixed(2)}));
  } finally {
    db.close();
  }
}

async function report() {
  const store = new MarketStore(path, true);
  const lastHour = firstHour + hours - 1;
  const now = lastHour * HOUR + 180_000;
  try {
    const {completedByHour} = store.collectionCycleCoverage(firstHour, lastHour, now);
    if (completedByHour.size !== hours) throw Error("Incomplete calibration benchmark fixture");
  } finally {
    store.close();
  }
  const start = performance.now();
  const result = await runCalibrationReport({path, config, now, options: days === undefined ? {} : {days}});
  if (result.league?.id !== league.id || result.window?.totalHours !== Math.min(hours, (days ?? 120) * 24)) {
    throw Error("Calibration report does not match the benchmark fixture");
  }
  const json = JSON.stringify(result);
  console.log(JSON.stringify({days: days ?? 120, replaySeconds: +((performance.now() - start) / 1000).toFixed(2),
    peakRssMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(1), reportBytes: Buffer.byteLength(json),
    sha256: createHash("sha256").update(json).digest("hex")}));
}

if (mode === "seed") seed();
else await report();
