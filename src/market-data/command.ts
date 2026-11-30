import { stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { HOUR } from "../model.js";
import { currentLeagueWarmup } from "../market-analytics/service.js";
import { lock } from "../storage.js";
import { VERSION } from "../version.js";
import { MarketCollector, marketHour } from "./collector.js";
import { loadMarketConfig } from "./config.js";
import { PoeNinja } from "./provider.js";
import { databaseName, MarketStore } from "./store.js";

async function fileSize(path: string) {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

export async function marketCommand(
  command: string, args: string[], output: (text: string) => void,
): Promise<void> {
  const expectedFlag = command === "collect" ? "--once" : "--health";
  if (args.length > 1 || (args.length === 1 && args[0] !== expectedFlag))
    throw Error("Usage: collect [--once] | market-status [--health]");
  const dir = process.env.DATA_DIR || join("data", "market");
  const path = join(dir, databaseName);
  if (command === "market-status") {
    const store = new MarketStore(path, true);
    try {
      if (args[0] === "--health") {
        store.currentLeague();
        return;
      }
      const config = await loadMarketConfig();
      const status = store.status();
      output(JSON.stringify({ version: VERSION, ...status,
        warmup: status.league ? currentLeagueWarmup(status.league, Date.now(), config.analytics) : null,
        configuredSources: config.sources,
        databaseBytes: await fileSize(path), walBytes: await fileSize(path + "-wal") }, null, 2));
      return;
    } finally {
      store.close();
    }
  }

  const config = await loadMarketConfig();
  // A full-league synchronous reset can block the writer's lock heartbeat.
  const release = await lock(dir, 5 * 60_000);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const store = new MarketStore(path);
    try {
      const collector = new MarketCollector(store, new PoeNinja(), config.leagueStartById,
        config.sources, Date.now, (entry) => output(JSON.stringify(entry)));
      while (!controller.signal.aborted) {
        const hour = marketHour(Date.now());
        await collector.collect(hour, controller.signal);
        if (args[0] === "--once" || controller.signal.aborted) break;
        await sleep(Math.max(0, (hour + 1) * HOUR - Date.now()), undefined,
          { signal: controller.signal }).catch((error) => {
          if (!controller.signal.aborted) throw error;
        });
      }
    } finally {
      store.close();
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await release();
  }
}
