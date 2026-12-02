import { stat } from "node:fs/promises";
import { join } from "node:path";
import { AlertRunner } from "../alerts/runner.js";
import { buildCalibrationReport } from "../calibration/report.js";
import { ChaseService } from "../chase/service.js";
import { runFluxer } from "../fluxer/bot.js";
import { alertsChannel, chaseChannel, dailyChannel, fluxerConfig, object } from "../fluxer/config.js";
import { OwnedMessages } from "../fluxer/delivery.js";
import { DeliveryRetention } from "../fluxer/retention.js";
import { FluxerError, FluxerRest } from "../fluxer/rest.js";
import { DailyRunner } from "../daily/runner.js";
import { buildDailyReport } from "../daily/report.js";
import { currentLeagueWarmup, MarketAnalytics } from "../market-analytics/service.js";
import { MarketCommands } from "../market-commands/commands.js";
import { lock } from "./lock.js";
import { VERSION } from "../version.js";
import { MarketCollector, nextEligibleCollectionAt } from "./collector.js";
import { loadMarketConfig } from "./config.js";
import { PoeNinja } from "./provider.js";
import { collectionIntervalMs, requestSpacingMs } from "./request-policy.js";
import { collectHours } from "./schedule.js";
import { databaseName, MarketStore } from "./store.js";

async function fileSize(path: string) {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

const commandUsage = "Usage: start | collect [--once] | market-status [--health | --clear-provider-block] | calibration-report [--days <N>]";

function parseCalibrationDays(args: string[]): number | undefined {
  if (!args.length) return undefined;
  let raw: string | undefined;
  if (args.length === 1 && args[0]!.startsWith("--days=")) raw = args[0]!.slice("--days=".length);
  else if (args.length === 2 && args[0] === "--days") raw = args[1]!;
  else throw Error(commandUsage);
  if (!/^\d+$/.test(raw)) throw Error("calibration-report --days must be an integer from 1 to 365");
  const days = Number(raw);
  if (!Number.isSafeInteger(days) || days < 1 || days > 365)
    throw Error("calibration-report --days must be an integer from 1 to 365");
  return days;
}

export async function marketCommand(
  command: string, args: string[], output: (text: string) => void,
): Promise<void> {
  const dir = process.env.DATA_DIR || join("data", "market");
  const path = join(dir, databaseName);
  if (command === "calibration-report") {
    const days = parseCalibrationDays(args);
    const store = new MarketStore(path, true);
    try {
      const config = await loadMarketConfig();
      const [databaseBytes, walBytes] = await Promise.all([fileSize(path), fileSize(path + "-wal")]);
      output(JSON.stringify(buildCalibrationReport(store, config, Date.now(), {
        ...(days === undefined ? {} : { days }), databaseBytes, walBytes,
      }), null, 2));
      return;
    } finally {
      store.close();
    }
  }
  const flags = command === "collect" ? ["--once"]
    : command === "market-status" ? ["--health", "--clear-provider-block"] : [];
  if (args.length > 1 || (args.length === 1 && !flags.includes(args[0]!)))
    throw Error(commandUsage);
  if (args[0] === "--clear-provider-block") {
    const release = await lock(dir, 5 * 60_000);
    try {
      // Check the existing database first so an incorrect DATA_DIR cannot create a new one.
      const existing = new MarketStore(path, true);
      existing.close();
      const store = new MarketStore(path);
      try {
        output(JSON.stringify({provider: "poe.ninja", blockCleared: store.clearProviderBlock()}));
      } finally {
        store.close();
      }
    } finally {
      await release();
    }
    return;
  }
  if (command === "market-status") {
    const store = new MarketStore(path, true);
    try {
      if (args[0] === "--health") {
        store.currentLeague();
        return;
      }
      const config = await loadMarketConfig();
      const now = Date.now();
      const status = store.status(now);
      const {stop} = store.providerState();
      output(JSON.stringify({ version: VERSION, ...status,
        provider: {
          name: "poe.ninja", collectionIntervalSeconds: collectionIntervalMs / 1000,
          maximumConcurrency: 1, minimumRequestSpacingSeconds: requestSpacingMs / 1000,
          last24Hours: store.providerRequests(now),
          cooldown: stop?.status === 429 && stop.retryAt > now ? stop : null,
          blocked: stop?.status === 403 ? stop : null,
          nextEligibleCollectionAt: nextEligibleCollectionAt(store, config.sources, now),
        },
        warmup: status.league ? currentLeagueWarmup(status.league, now, config.analytics) : null,
        configuredSources: config.sources,
        retentionConfig: config.retention,
        fluxerAttachmentReclamation: {
          chaseChartLayout: "ordinary_attachment",
          runtimeVerification: "not_checked_at_runtime",
        },
        databaseBytes: await fileSize(path), walBytes: await fileSize(path + "-wal") }, null, 2));
      return;
    } finally {
      store.close();
    }
  }

  const fluxer = command === "start" ? fluxerConfig() : null;
  const config = await loadMarketConfig();
  const channel = fluxer && config.daily.enabled ? dailyChannel() : null;
  const chaseDestination = fluxer ? chaseChannel() : null;
  const alertsDestination = fluxer && config.alerts.enabled ? alertsChannel() : null;
  // A full-league synchronous reset can block the writer's lock heartbeat.
  const release = await lock(dir, 5 * 60_000);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const store = new MarketStore(path, false, config.retention);
    try {
      const log = (entry: Record<string, unknown>) => output(JSON.stringify(entry));
      const localCalendar = new Intl.DateTimeFormat("sv-SE", {timeZone: config.daily.timezone,
        calendar: "iso8601", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit"});
      const expireReservations = () => {
        const now = Date.now();
        store.alerts.expireReservations(now, localCalendar.format(now));
      };
      expireReservations();
      const rest = fluxer ? new FluxerRest(fluxer.apiURL, fluxer.token) : undefined;
      const retention = fluxer && rest
        ? new DeliveryRetention(store.delivery, rest, fluxer.guild, config.retention, log)
        : undefined;
      const analytics = new MarketAnalytics(store, config);
      const cardOptions = { ...config.daily, analytics: config.analytics };
      const chase = fluxer && rest && chaseDestination
        ? new ChaseService(store, analytics, { ...cardOptions, ...config.chase }, {
          instance: fluxer.apiURL, webURL: fluxer.webURL, guild: fluxer.guild, channel: chaseDestination,
        }, async signal => {
          const [bot, {data}] = await Promise.all([
            rest.botId(signal), rest.request("GET", `/channels/${chaseDestination}`, signal, {channel: chaseDestination}),
          ]);
          const channel = object(data);
          if (channel.id !== chaseDestination || channel.guild_id !== fluxer.guild || channel.type !== 0)
            throw new FluxerError(null, "invalid_chase_destination");
          return new OwnedMessages(store.delivery, rest, bot, fluxer.guild, chaseDestination, fluxer.nonceVersion ?? null);
        }, log)
        : undefined;
      const market = new MarketCommands(analytics, cardOptions, chase);
      const collector = new MarketCollector(store, new PoeNinja(fetch, Date.now, undefined, store), config.leagueStartById,
        config.sources, Date.now, entry => output(JSON.stringify(entry)), () => {
          chase?.leagueChanged();
          retention?.wake();
        });
      const daily = fluxer && rest && channel
        ? new DailyRunner(store.daily, config.daily, {instance: fluxer.apiURL, guild: fluxer.guild, channel},
          now => buildDailyReport(analytics.daily(now), now, config.daily),
          async signal => new OwnedMessages(store.delivery, rest, await rest.botId(signal), fluxer.guild, channel,
            fluxer.nonceVersion ?? null), log)
        : null;
      const alerts = fluxer && rest && alertsDestination
        ? new AlertRunner(store, analytics, config, {instance: fluxer.apiURL, guild: fluxer.guild, channel: alertsDestination},
          async signal => {
            const [bot, {data}] = await Promise.all([
              rest.botId(signal), rest.request("GET", `/channels/${alertsDestination}`, signal, {channel: alertsDestination}),
            ]);
            const channel = object(data);
            if (channel.id !== alertsDestination || channel.guild_id !== fluxer.guild || channel.type !== 0)
              throw new FluxerError(null, "invalid_alerts_destination");
            return new OwnedMessages(store.delivery, rest, bot, fluxer.guild, alertsDestination);
          }, log, chase?.verifiedCardLink.bind(chase))
        : undefined;
      await runServices(controller, () => collectHours(store, collector, args[0] === "--once", controller.signal,
        hour => {
          expireReservations();
          chase?.collected(hour);
          alerts?.collected(hour);
        }),
        fluxer && rest ? () => runFluxer(fluxer, store.delivery, log, controller.signal, rest, {
          market, commandCleanup: store.commandCleanup, leagueGeneration: () => store.currentLeague()?.generation ?? null,
          welcome: {chaseAvailable: Boolean(chase)},
        }) : undefined,
        daily ? () => daily.run(controller.signal) : undefined,
        chase ? () => chase.run(controller.signal) : undefined,
        alerts ? () => alerts.run(controller.signal) : undefined,
        retention ? () => retention.run(controller.signal) : undefined);
    } finally {
      store.close();
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await release();
  }
}

export async function runServices(
  controller: AbortController, ...jobs: ((() => Promise<void>) | undefined)[]
): Promise<void> {
  const outcomes = await Promise.allSettled(jobs.map(async job => {
    try { await job?.(); }
    catch (error) {
      controller.abort();
      throw error;
    }
  }));
  const failure = outcomes.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
}
