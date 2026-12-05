import type { MarketConfig } from "../market-data/config.js";
import type { MarketGroup, MarketItem } from "../market-data/model.js";
import { eligibility, eligibleActivity, eligiblePrice, alertThresholdExceedance,
  rankEligibleMovements } from "../market-analytics/ranking.js";
import type { Movement } from "../market-analytics/ranking.js";
import { warmupPhaseStart } from "../market-analytics/service.js";
import type { AlertObservation, AlertSnapshot } from "../market-analytics/service.js";
import type { Activity, PriceChange } from "../market-analytics/prices.js";
import type { AlertConfig, AlertMovementSettings } from "./config.js";

export type AlertSignalType = "currency_rate" | "item_price";

export interface AlertSignal {
  readonly key: string;
  readonly group: MarketGroup;
  readonly item: MarketItem;
  readonly change: PriceChange;
  readonly activity: Activity | null;
  readonly referenceActivity?: Activity | null;
  readonly direction: -1 | 1;
  readonly priority: number;
  readonly minPercent: number;
  readonly minAbsolute: number;
  readonly cooldownMs: number;
  readonly observedAt: number;
  readonly type: AlertSignalType;
}

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function movementSettings(config: AlertConfig, observation: AlertObservation): AlertMovementSettings {
  return observation.item.group === "socketables"
    ? config.socketableOverrides.get(observation.item.source) ?? config.groups.socketables
    : config.groups[observation.item.group as Exclude<MarketGroup, "core_currency">];
}

function acquiredInHour(observation: AlertObservation, collectedHour: number): boolean {
  return observation.current.validatedAt === undefined && observation.current.observation.hour === collectedHour;
}

function makeSignal(
  observation: AlertObservation, type: AlertSignalType, settings: AlertMovementSettings,
  percentMultiplier: number, priority: number,
): AlertSignal | null {
  const change = observation.change6h;
  if (!change || change.absolute === 0) return null;
  return {
    key: observation.item.key, group: observation.item.group!, item: observation.item,
    change, activity: observation.activity,
    ...(observation.referenceActivity !== undefined ? { referenceActivity: observation.referenceActivity } : {}),
    direction: change.absolute > 0 ? 1 : -1,
    priority, minPercent: settings.minPercent * percentMultiplier,
    minAbsolute: settings.minAbsolute, cooldownMs: settings.cooldownMs,
    observedAt: observation.current.at, type,
  };
}

function bossCohort(observations: readonly AlertObservation[], limit: number): AlertObservation[] {
  return observations.filter(({ item, current, activity }) => item.group === "boss_fragments" &&
    current.divine !== null && activity?.kind === "turnover" && Number.isFinite(activity.value) && activity.value >= 0)
    .sort((a, b) => b.activity!.value - a.activity!.value || lexical(a.item.key, b.item.key))
    .slice(0, limit);
}

/** Evaluate only independently acquired observations from the completed collector hour. */
export function evaluatePriceSignals(
  snapshot: AlertSnapshot, config: MarketConfig, collectedHour: number,
): AlertSignal[] {
  if (!Number.isSafeInteger(collectedHour) || collectedHour < 0)
    throw Error("Invalid completed collection hour");
  const alert = config.alerts;
  if (!alert.enabled) return [];
  const { analytics } = config;
  const thresholdStart = warmupPhaseStart(snapshot.league, snapshot.warmup, analytics);
  const multiplier = snapshot.warmup.percentMultiplier ?? 1;
  const current = snapshot.observations.filter((observation) =>
    acquiredInHour(observation, collectedHour) && observation.current.at >= thresholdStart);
  const bossTop = new Set(bossCohort(snapshot.observations, alert.bossFragmentsLimit).map(({ item }) => item.key));
  const signals: AlertSignal[] = [];

  for (const observation of current) {
    const group = observation.item.group;
    const change = observation.change6h;
    if (!group || !change) continue;
    if (group === "core_currency") {
      if (!snapshot.warmup.coreAllowed) continue;
      const settings = alert.groups.currency_rate;
      const priority = alertThresholdExceedance(change, settings, multiplier);
      if (priority === null) continue;
      const signal = makeSignal(observation, "currency_rate", settings, multiplier, priority);
      if (signal) signals.push(signal);
      continue;
    }

    if (!snapshot.warmup.itemsAllowed) continue;
    if (group === "boss_fragments" && !bossTop.has(observation.item.key)) continue;
    const inherited = eligibility(observation.item, analytics);
    if (group !== "boss_fragments" && (!inherited ||
        !eligiblePrice(change.current.price, change.reference.price, inherited) ||
        !observation.activity || !eligibleActivity(group, observation.activity, inherited.minActivity))) continue;
    // Boss eligibility is rank-only and deliberately has no minimum turnover or price floor.
    const settings = movementSettings(alert, observation);
    const priority = alertThresholdExceedance(change, settings, multiplier);
    if (priority === null) continue;
    const signal = makeSignal(observation, "item_price", settings, multiplier, priority);
    if (signal) signals.push(signal);
  }
  return signals;
}

/** Rank within group and direction, then merge cohort heads by relative threshold exceedance. */
export function rankPriceSignals(signals: readonly AlertSignal[], weights: MarketConfig["analytics"]["weights"]): AlertSignal[] {
  const cohorts = new Map<string, AlertSignal[]>();
  for (const signal of signals) {
    const cohort = `${signal.group}:${signal.direction}`;
    const values = cohorts.get(cohort) ?? [];
    values.push(signal);
    cohorts.set(cohort, values);
  }
  const rankedCohorts: AlertSignal[][] = [];
  for (const cohort of cohorts.values()) {
    const first = cohort[0]!;
    if (first.type === "currency_rate" || first.group === "core_currency") {
      rankedCohorts.push([...cohort].sort((a, b) => b.priority - a.priority || lexical(a.key, b.key)));
      continue;
    }
    const candidates: Movement[] = cohort.map(({ item, change, activity }) => ({ item, change, activity: activity! }));
    const ranked = rankEligibleMovements(first.group as Exclude<MarketGroup, "core_currency">, candidates, weights);
    const directions = first.direction === 1 ? ranked.gainers : ranked.losers;
    const byKey = new Map(cohort.map((signal) => [signal.item.key, signal]));
    rankedCohorts.push(directions.map(({ item }) => byKey.get(item.key)!).filter(Boolean));
  }
  const positions = rankedCohorts.map(() => 0);
  const ordered: AlertSignal[] = [];
  while (true) {
    let best = -1;
    for (let index = 0; index < rankedCohorts.length; index++) {
      const candidate = rankedCohorts[index]![positions[index]!];
      if (!candidate) continue;
      if (best < 0) { best = index; continue; }
      const current = rankedCohorts[best]![positions[best]!]!;
      const order = bFirstPriority(candidate, current);
      if (order < 0) best = index;
    }
    if (best < 0) break;
    ordered.push(rankedCohorts[best]![positions[best]!]!);
    positions[best] = positions[best]! + 1;
  }
  return ordered;
}

function bFirstPriority(a: AlertSignal, b: AlertSignal): number {
  return b.priority - a.priority || lexical(a.group, b.group) || a.direction - b.direction ||
    lexical(a.key, b.key) || lexical(a.type, b.type);
}
