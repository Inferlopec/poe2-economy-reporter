import { setTimeout as sleep } from "node:timers/promises";
import type { OwnedMessages } from "../fluxer/delivery.js";
import type { FluxerLog } from "../fluxer/gateway.js";
import { FluxerError, fluxerFailure } from "../fluxer/rest.js";
import { currentLeagueWarmup } from "../market-analytics/service.js";
import type { MarketAnalytics } from "../market-analytics/service.js";
import type { Warmup } from "../market-analytics/warmup.js";
import type { MarketConfig } from "../market-data/config.js";
import { marketHour } from "../market-data/model.js";
import type { MarketStore } from "../market-data/store.js";
import { HOUR } from "../shared.js";
import { buildPriceAlertMessage } from "./presentation.js";
import { evaluatePriceSignals, rankPriceSignals } from "./signals.js";
import type { AlertSignal } from "./signals.js";
import type { AlertOutcomeInput, AlertOutcomeKind, AlertTarget } from "./store.js";

type AlertTransport = Pick<OwnedMessages, "bot" | "get" | "send" | "reconcile">;
type VerifyCard = (key: string, generation: number, bot: string, signal: AbortSignal) => Promise<string | null>;

const sendWindowMs = 120_000;
const chaseLookupMs = 2_000;
const priceTypes = ["currency_rate", "item_price"] as const;
const phaseOf = (warmup: Warmup) => warmup.phase ?? warmup.state;

function toOutcomeInput(signal: AlertSignal, outcome: AlertOutcomeKind): AlertOutcomeInput {
  const { change, activity } = signal;
  const { quote } = change.current;
  if (quote === "chaos") throw Error("Unexpected Chaos alert quote");
  return {
    type: signal.type,
    marketGroup: signal.group,
    signalKey: signal.key,
    itemName: signal.item.name,
    variant: signal.item.variant,
    direction: signal.direction,
    quote,
    prevPrice: change.reference.price,
    currPrice: change.current.price,
    percent: change.percent,
    absolute: change.absolute,
    activityKind: activity?.kind ?? null,
    activityValue: activity?.value ?? null,
    outcome,
  };
}

export class AlertRunner {
  private readonly calendar: Intl.DateTimeFormat;
  private transport: AlertTransport | undefined;
  private latestHour: number | undefined;
  private wake: AbortController | undefined;

  constructor(
    private readonly store: MarketStore,
    private readonly analytics: MarketAnalytics,
    private readonly config: MarketConfig,
    private readonly target: Omit<AlertTarget, "bot">,
    private readonly connect: (signal: AbortSignal) => Promise<AlertTransport>,
    private readonly log: FluxerLog,
    private readonly verifyCard?: VerifyCard,
    private readonly clock = Date.now,
  ) {
    this.calendar = new Intl.DateTimeFormat("sv-SE", {timeZone: config.daily.timezone,
      calendar: "iso8601", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit"});
  }

  collected(hour: number): void {
    this.latestHour = Math.max(this.latestHour ?? hour, hour);
    this.wake?.abort();
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const hour = this.latestHour;
      this.latestHour = undefined;
      if (hour !== undefined) {
        await this.evaluate(hour, signal);
        continue;
      }
      const wake = new AbortController();
      this.wake = wake;
      const wait = AbortSignal.any([signal, wake.signal]);
      try { await sleep(HOUR, undefined, {signal: wait}); }
      catch (error) { if (!wait.aborted) throw error; }
      finally { this.wake = undefined; }
    }
  }

  async evaluate(hour: number, signal: AbortSignal): Promise<void> {
    const now = this.clock();
    if (signal.aborted || hour !== marketHour(now)) return;
    const snapshot = this.analytics.alertSnapshot(now);
    if (!snapshot) return;
    const { league, warmup } = snapshot;
    const phase = phaseOf(warmup);
    const evidence = evaluatePriceSignals(snapshot, this.config, hour);
    const confirmed = this.store.alerts.evaluate(league.generation, hour, phase, evidence);
    const day = this.calendar.format(now);
    const log = (entry: Record<string, unknown>) => this.log({
      component: "market_alerts", channel: this.target.channel, league: league.id, hour, day, ...entry,
    });
    const record = (signals: readonly AlertSignal[], outcome: AlertOutcomeKind, at = this.clock()) => {
      if (signals.length)
        this.store.alerts.recordOutcomes(league.generation, hour, day, phase, at,
          signals.map(item => toOutcomeInput(item, outcome)));
    };
    if (confirmed) log({status: "evaluated", phase, qualifying: evidence.length, confirmed: confirmed.length});

    const eligibleUntil = Math.min(now + sendWindowMs, (hour + 1) * HOUR);
    const transportSignal = AbortSignal.any([signal, AbortSignal.timeout(eligibleUntil - now)]);
    try {
      this.transport ??= await this.connect(transportSignal);
    } catch (error) {
      if (confirmed?.length) record(confirmed, "send_failed");
      if (!signal.aborted) log({status: "connection_failed", reason: fluxerFailure(error)});
      return;
    }
    const transport = this.transport;
    try {
      const recovered = await transport.reconcile(transportSignal);
      if (recovered) {
        this.store.alerts.syncReconciledOutcomes(this.clock());
        log({status: "reconciled", recovered});
      }
    } catch (error) {
      if (!signal.aborted) log({status: "reconciliation_failed", reason: fluxerFailure(error)});
    }
    if (!confirmed?.length || transportSignal.aborted) {
      if (confirmed?.length && transportSignal.aborted) record(confirmed, "expired");
      return;
    }

    const fresh = ({ observedAt }: AlertSignal, at: number) =>
      observedAt <= at && at - observedAt <= this.config.analytics.maxAgeMs;
    const eligible = (at = this.clock()) => {
      const latest = this.store.currentLeague();
      return !transportSignal.aborted && at < eligibleUntil && marketHour(at) === hour &&
        this.calendar.format(at) === day && latest?.generation === league.generation &&
        phaseOf(currentLeagueWarmup(latest, at, this.config.analytics)) === phase;
    };
    const available = this.store.alerts.available(league.generation, this.clock(), confirmed);
    if (available.length < confirmed.length) {
      const availableKeys = new Set(available.map(({key}) => key));
      record(confirmed.filter(({key}) => !availableKeys.has(key)), "cooldown");
      log({status: "cooldown", count: confirmed.length - available.length});
    }
    for (const type of priceTypes) {
      const byType = available.filter(candidate => candidate.type === type);
      if (!byType.length) continue;
      const evaluatedAt = this.clock();
      const candidates = eligible(evaluatedAt) ? byType.filter(candidate => fresh(candidate, evaluatedAt)) : [];
      const staleOrIneligible = byType.filter(candidate => !candidates.includes(candidate));
      if (staleOrIneligible.length) record(staleOrIneligible, "expired", evaluatedAt);
      if (!candidates.length) continue;
      const ranked = rankPriceSignals(candidates, this.config.analytics.weights);
      const options = {timezone: this.config.daily.timezone, colors: this.config.alerts.colors};
      const shortlist = buildPriceAlertMessage(ranked, league, options).included;
      const links = await this.cardLinks(shortlist, league.generation, transport.bot, transportSignal);
      const reservedAt = this.clock();
      const current = eligible(reservedAt) ? ranked.filter(candidate => fresh(candidate, reservedAt)) : [];
      const expiredAfterLookup = ranked.filter(candidate => !current.includes(candidate));
      if (expiredAfterLookup.length) record(expiredAfterLookup, "expired", reservedAt);
      if (!current.length) {
        log({type, status: "expired", count: ranked.length});
        continue;
      }
      if (current.length < ranked.length) log({type, status: "expired", count: ranked.length - current.length});
      const { message, included } = buildPriceAlertMessage(current, league, options, links);
      const overflow = current.slice(included.length);
      const reservation = this.store.alerts.reserve({
        generation: league.generation, hour, type, day, now: reservedAt, eligibleUntil,
        limit: type === "currency_rate" ? this.config.alerts.dailyBudgets.currencyRate : this.config.alerts.dailyBudgets.itemPrice,
        target: {...this.target, bot: transport.bot}, signals: included,
      });
      if (reservation.state !== "reserved") {
        record(included, reservation.state, reservedAt);
        record(overflow, reservation.state === "quota" ? "quota" : "message_limit", reservedAt);
        log({type, status: reservation.state, count: included.length});
        continue;
      }
      const {key} = reservation;
      if (overflow.length) {
        record(overflow, "message_limit", reservedAt);
        log({type, status: "message_limit", count: current.length - included.length});
      }
      try {
        const row = await transport.send(key, message, eligibleUntil, transportSignal, () => {
          const at = this.clock();
          return eligible(at) && included.every(candidate => fresh(candidate, at));
        });
        const outcome: AlertOutcomeKind = row.state === "sent" || row.state === "deleted"
          ? "sent"
          : row.state === "unknown"
            ? "unknown"
            : "expired";
        record(included, outcome);
        log({type, key, status: row.state, included: included.length, message: row.message});
      } catch (error) {
        const state = transport.get(key)?.state;
        const outcome: AlertOutcomeKind = state === "sent" || state === "deleted"
          ? "sent"
          : state === "unknown"
            ? "unknown"
            : error instanceof FluxerError && error.code === "delivery_cancelled"
              ? "expired"
              : "send_failed";
        record(included, outcome);
        if (!signal.aborted) log({type, key, status: state ?? "send_failed",
          reason: fluxerFailure(error)});
      } finally {
        this.store.alerts.release(key);
      }
    }
  }

  private async cardLinks(
    signals: readonly AlertSignal[], generation: number, bot: string, signal: AbortSignal,
  ): Promise<ReadonlyMap<string, string>> {
    const links = new Map<string, string>();
    if (!this.verifyCard || signal.aborted) return links;
    const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(chaseLookupMs)]);
    for (const {key} of signals) {
      if (lookupSignal.aborted) break;
      try {
        const link = await this.verifyCard(key, generation, bot, lookupSignal);
        if (link) links.set(key, link);
      } catch {
        // A missing or unverifiable card cannot block a price signal.
      }
    }
    return links;
  }
}
