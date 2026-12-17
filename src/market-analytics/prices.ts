import { HOUR, positive } from "../shared.js";
import { observationTime, sampleFreshnessAt } from "../market-data/evidence.js";
import { marketHour } from "../market-data/model.js";
import type { ActivityKind } from "../market-data/model.js";
import { toQuote } from "../market-data/quotes.js";
import type { PriceCurrency } from "../market-data/quotes.js";
import type { StoredObservation } from "../market-data/store.js";

export type Activity = { kind: ActivityKind; value: number };
export type TimeBasis = "source" | "cache_age" | "first_retrieval";
export type PricePoint = {
  observation: StoredObservation;
  at: number;
  timeBasis: TimeBasis | "revalidated";
  quote: PriceCurrency;
  price: number;
  divine?: number | null;
};

export interface ValuedObservation {
  observation: StoredObservation;
  at: number;
  timeBasis: TimeBasis;
  validatedAt?: number;
  divine: number | null;
  exalted: number | null;
  chaos: number | null;
  activity: Activity | null;
}

export interface PriceChange {
  current: PricePoint;
  reference: PricePoint;
  percent: number;
  absolute: number;
}

export const referenceToleranceMs = HOUR;

export function valueObservation(
  observation: StoredObservation, rates: ReadonlyMap<string, number>, maxAgeMs: number, validatedAt?: number,
): ValuedObservation | null {
  const { sourceObservedAt, cacheAgeSeconds, fetchedAt, price, priceUnit, activity, activityKind, activityUnit } = observation;
  if (!Number.isFinite(fetchedAt)) return null;
  const cacheAge = typeof cacheAgeSeconds === "number" && Number.isSafeInteger(cacheAgeSeconds) &&
    cacheAgeSeconds >= 0 ? cacheAgeSeconds : null;
  const at = observationTime({ sourceObservedAt, fetchedAt, cacheAgeSeconds: cacheAge });
  if (!Number.isFinite(at) || at < 0 || at > fetchedAt ||
      (validatedAt === undefined && fetchedAt - sampleFreshnessAt(observation) > maxAgeMs))
    return null;

  const timeBasis = sourceObservedAt !== null ? "source" : cacheAge !== null ? "cache_age" : "first_retrieval";
  let normalizedActivity: Activity | null = null;
  if (activityKind === "listings" && activityUnit === "count" &&
      activity !== null && Number.isSafeInteger(activity) && activity >= 0)
    normalizedActivity = { kind: activityKind, value: activity };
  if (activityKind === "turnover" && activityUnit === priceUnit) {
    const turnover = toQuote(activity, activityUnit, "divine", rates.get("divine"));
    if (turnover !== null) normalizedActivity = { kind: activityKind, value: turnover };
  }
  return {
    observation, at, timeBasis, ...(validatedAt === undefined ? {} : { validatedAt }), activity: normalizedActivity,
    divine: positive(price) ? toQuote(price, priceUnit, "divine", rates.get("divine")) : null,
    exalted: positive(price) ? toQuote(price, priceUnit, "exalted", rates.get("exalted")) : null,
    chaos: positive(price) ? toQuote(price, priceUnit, "chaos", rates.get("chaos")) : null,
  };
}

export function point(value: ValuedObservation | null, quote: PriceCurrency): PricePoint | null {
  const price = value?.[quote];
  if (!value || !positive(price)) return null;
  const { observation, at, timeBasis, validatedAt, divine } = value;
  return {
    observation,
    at: validatedAt ?? at,
    timeBasis: validatedAt === undefined ? timeBasis : "revalidated",
    quote,
    price,
    ...(quote === "exalted" && divine !== null ? { divine } : {}),
  };
}

function sameSeries(a: PricePoint, b: PricePoint): boolean {
  return a.quote === b.quote && a.observation.key === b.observation.key &&
    a.observation.leagueId === b.observation.leagueId &&
    a.observation.leagueGeneration === b.observation.leagueGeneration;
}

export function change(current: PricePoint, reference: PricePoint): PriceChange | null {
  if (!sameSeries(current, reference) || !Number.isFinite(current.at) || !Number.isFinite(reference.at) ||
      current.at <= reference.at || !positive(current.price) || !positive(reference.price))
    return null;
  const absolute = current.price - reference.price;
  const percent = absolute / reference.price * 100;
  return Number.isFinite(percent) ? { current, reference, absolute, percent } : null;
}

export function referenceChange(
  current: PricePoint, history: Iterable<PricePoint>, windowMs: number,
): PriceChange | null {
  if (!positive(windowMs) || !Number.isFinite(current.at) || !positive(current.price)) return null;
  const target = current.at - windowMs;
  let best: PricePoint | null = null;
  let distance = referenceToleranceMs;
  for (const candidate of history) {
    if (!sameSeries(candidate, current) ||
        !positive(candidate.price) || !Number.isFinite(candidate.at) || candidate.at >= current.at)
      continue;
    const delta = Math.abs(candidate.at - target);
    if (delta > distance) continue;
    if (!best || delta < distance || candidate.at < best.at ||
        (candidate.at === best.at && candidate.observation.hour < best.observation.hour)) {
      best = candidate;
      distance = delta;
    }
  }
  return best ? change(current, best) : null;
}

export interface Gap {
  fromHour: number;
  toHour: number;
}

export interface PriceHistory {
  quote: PriceCurrency;
  fromHour: number;
  toHour: number;
  points: PricePoint[];
  gaps: Gap[];
  coverage: { firstAt: number; lastAt: number; count: number } | null;
  min: number | null;
  max: number | null;
}

export function historyPointHour(point: PricePoint): number {
  // validatedHistory admits unchanged evidence only in the hour of its poll.
  return point.timeBasis === "revalidated" ? marketHour(point.at) : point.observation.hour;
}

export function summarizeHistory(
  points: Iterable<PricePoint>, quote: PriceCurrency, fromHour: number, toHour: number,
): PriceHistory {
  const history = [...points].filter((p) => {
    const hour = historyPointHour(p);
    return p.quote === quote && positive(p.price) && hour >= fromHour && hour <= toHour;
  }).sort((a, b) => historyPointHour(a) - historyPointHour(b) || a.at - b.at);
  const first = history[0];
  if (first && history.some((p) => !sameSeries(first, p)))
    throw Error("Cannot combine incompatible price series");
  const gaps: Gap[] = [];
  let nextHour = fromHour;
  let min = Infinity, max = -Infinity, firstAt = Infinity, lastAt = -Infinity;
  for (const point of history) {
    const hour = historyPointHour(point);
    if (hour > nextHour) gaps.push({ fromHour: nextHour, toHour: hour - 1 });
    nextHour = hour + 1;
    min = Math.min(min, point.price);
    max = Math.max(max, point.price);
    firstAt = Math.min(firstAt, point.at);
    lastAt = Math.max(lastAt, point.at);
  }
  if (nextHour <= toHour) gaps.push({ fromHour: nextHour, toHour });
  return {
    quote, fromHour, toHour, points: history, gaps,
    coverage: history.length ? { firstAt, lastAt, count: history.length } : null,
    min: history.length ? min : null,
    max: history.length ? max : null,
  };
}
