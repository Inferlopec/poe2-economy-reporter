import { stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { HOUR } from "../model.js";
import { runFluxer } from "../fluxer/bot.js";
import { fluxerConfig } from "../fluxer/config.js";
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
  if ((command === "start" && args.length > 0) || args.length > 1 || (args.length === 1 && args[0] !== expectedFlag))
    throw Error("Usage: start | collect [--once] | market-status [--health]");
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

  const fluxer = command === "start" ? fluxerConfig() : null;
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
      const log = (entry: Record<string, unknown>) => output(JSON.stringify(entry));
      await runServices(controller, () => collectHours(collector, args[0] === "--once", controller.signal),
        fluxer ? () => runFluxer(fluxer, store.delivery, log, controller.signal) : undefined);
    } finally {
      store.close();
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await release();
  }
}

async function collectHours(collector: MarketCollector, once: boolean, signal: AbortSignal) {
  while (!signal.aborted) {
    const hour = marketHour(Date.now());
    await collector.collect(hour, signal);
    if (once || signal.aborted) break;
    await sleep(Math.max(0, (hour + 1) * HOUR - Date.now()), undefined, {signal}).catch(error => {
      if (!signal.aborted) throw error;
    });
  }
}

export async function runServices(
  controller: AbortController, collect: () => Promise<void>, fluxer?: () => Promise<void>,
): Promise<void> {
  const jobs = fluxer ? [collect, fluxer] : [collect];
  const outcomes = await Promise.allSettled(jobs.map(async job => {
    try { await job(); }
    catch (error) {
      controller.abort();
      throw error;
    }
  }));
  const failure = outcomes.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
}
