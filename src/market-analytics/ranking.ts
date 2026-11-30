import type { MarketGroup, MarketItem } from "../market-data/model.js";
import type { AnalyticsConfig, DailyThresholds, Eligibility, MovementGroup, MovementThresholds, Weights } from "./config.js";
import type { Activity, PriceChange, ValuedObservation } from "./prices.js";

export interface Movement {
  item: MarketItem;
  change: PriceChange;
  activity: Activity;
}

export type RankedMovement = Movement & { score: number };
export interface MovementRanking {
  gainers: RankedMovement[];
  losers: RankedMovement[];
}

type ItemPriceGroup = Exclude<MarketGroup, "core_currency">;

const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const atLeast = (value: number, minimum: number, scale = value) =>
  value >= minimum || minimum - value <= Number.EPSILON * scale;

export function eligibility(item: MarketItem, config: AnalyticsConfig): DailyThresholds | null {
  const group = item.group;
  if (group === "socketables")
    return config.socketableOverrides.get(item.source) ?? config.movers.socketables;
  if (group === null || group === "core_currency" || group === "boss_fragments") return null;
  return config.movers[group];
}

export function eligibleActivity(group: ItemPriceGroup, activity: Activity, minimum: number): boolean {
  const listings = group === "popular_uniques";
  return activity.kind === (listings ? "listings" : "turnover") &&
    (listings ? Number.isSafeInteger(activity.value) : Number.isFinite(activity.value)) &&
    activity.value >= 0 && atLeast(activity.value, minimum);
}

export function eligiblePrice(
  current: number, reference: number, threshold: Eligibility,
): boolean {
  return atLeast(Math.max(current, reference), threshold.minPrice);
}

function passesMovement(change: PriceChange, thresholds: MovementThresholds): boolean {
  const { current, reference, absolute } = change;
  const required = Math.max(thresholds.minAbsolute, reference.price * (thresholds.minPercent / 100));
  return absolute !== 0 && Number.isFinite(required) &&
    atLeast(Math.abs(absolute), required, Math.max(current.price, reference.price));
}

export function midranks(values: readonly number[]): number[] {
  if (values.length <= 1) return values.map(() => 0.5);
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const ranks = new Array<number>(order.length);
  for (let start = 0; start < order.length;) {
    let end = start + 1;
    while (end < order.length && order[end]!.value === order[start]!.value) end++;
    const percentile = (start + end - 1) / (2 * (order.length - 1));
    for (let i = start; i < end; i++) ranks[order[i]!.index] = percentile;
    start = end;
  }
  return ranks;
}

function scoreMovements(moves: readonly Movement[], weights: Weights): RankedMovement[] {
  const percent = midranks(moves.map(({ change }) => Math.abs(change.percent)));
  const absolute = midranks(moves.map(({ change }) => Math.abs(change.absolute)));
  const activity = midranks(moves.map(({ activity }) => activity.value));
  return moves.map((move, i) => ({
    ...move, score: 100 * (weights.percent * percent[i]! +
      weights.absolute * absolute[i]! + weights.activity * activity[i]!),
  })).sort((a, b) => b.score - a.score ||
    Math.abs(b.change.percent) - Math.abs(a.change.percent) ||
    Math.abs(b.change.absolute) - Math.abs(a.change.absolute) ||
    b.activity.value - a.activity.value || lexical(a.item.key, b.item.key));
}

export function rankEligibleMovements(
  group: ItemPriceGroup, candidates: Iterable<Movement>, weights: Weights,
): MovementRanking {
  const gains: Movement[] = [], losses: Movement[] = [];
  let league: { leagueId: string; leagueGeneration: number } | undefined;
  for (const candidate of candidates) {
    const { item, change, activity } = candidate;
    if (item.group !== group || change.current.quote !== "divine" ||
        change.current.observation.key !== item.key || !Number.isFinite(change.percent) ||
        !Number.isFinite(change.absolute) || change.absolute === 0 ||
        !eligibleActivity(group, activity, 0))
      continue;
    const { observation } = change.current;
    league ??= observation;
    if (observation.leagueId !== league.leagueId || observation.leagueGeneration !== league.leagueGeneration)
      throw Error("Cannot rank movements from different league generations");
    (change.absolute > 0 ? gains : losses).push(candidate);
  }
  return { gainers: scoreMovements(gains, weights), losers: scoreMovements(losses, weights) };
}

export function rankDailyMovers(
  group: MovementGroup, candidates: Iterable<Movement>, config: AnalyticsConfig,
): MovementRanking {
  const selected: Movement[] = [];
  for (const candidate of candidates) {
    const { item, change, activity } = candidate;
    const thresholds = eligibility(item, config);
    if (item.group === group && thresholds && eligibleActivity(group, activity, thresholds.minActivity) &&
        eligiblePrice(change.current.price, change.reference.price, thresholds) &&
        passesMovement(change, thresholds))
      selected.push(candidate);
  }
  const { gainers, losers } = rankEligibleMovements(group, selected, config.weights);
  const limit = config.movers[group].limit;
  return { gainers: gainers.slice(0, limit), losers: losers.slice(0, limit) };
}

export interface BossFragment {
  item: MarketItem;
  current: ValuedObservation;
  change24h: PriceChange | null;
  turnoverDivine: number;
}

export function rankBossFragments(candidates: readonly BossFragment[], limit: number): BossFragment[] {
  const first = candidates[0]?.current.observation;
  if (first && candidates.some(({ current: { observation } }) =>
    observation.leagueId !== first.leagueId || observation.leagueGeneration !== first.leagueGeneration,
  )) throw Error("Cannot rank boss fragments from different league generations");
  return [...candidates].sort((a, b) =>
    b.turnoverDivine - a.turnoverDivine || lexical(a.item.key, b.item.key),
  ).slice(0, limit);
}

// The least-exceeded applicable gate is the comparable priority across different groups.
export function alertThresholdExceedance(
  change: PriceChange, thresholds: MovementThresholds, percentMultiplier = 1,
): number | null {
  const multipliedPercent = thresholds.minPercent * percentMultiplier;
  if (!Number.isFinite(multipliedPercent) || !Number.isFinite(thresholds.minAbsolute) ||
      multipliedPercent < 0 || thresholds.minAbsolute < 0 || !(percentMultiplier > 0) ||
      !passesMovement(change, { ...thresholds, minPercent: multipliedPercent }))
    return null;
  const ratios = [];
  if (multipliedPercent > 0) ratios.push(Math.abs(change.percent) / multipliedPercent);
  if (thresholds.minAbsolute > 0) ratios.push(Math.abs(change.absolute) / thresholds.minAbsolute);
  if (!ratios.length) return null;
  const ratio = Math.min(...ratios);
  return Number.isFinite(ratio) ? Math.max(1, ratio) : null;
}

export function compareAlertPriority(
  a: { group: string; direction: number; key: string; priority: number; score: number },
  b: { group: string; direction: number; key: string; priority: number; score: number },
): number {
  // Score has meaning only within the same eligible group and direction.
  return b.priority - a.priority || lexical(a.group, b.group) ||
    a.direction - b.direction || b.score - a.score || lexical(a.key, b.key);
}
