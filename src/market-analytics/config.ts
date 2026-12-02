import { HOUR, record } from "../shared.js";
import type { MarketGroup } from "../market-data/model.js";

export const movementGroups = [
  "currency_movers", "socketables", "crafting", "lineage_supports", "popular_uniques",
] as const satisfies readonly MarketGroup[];
export type MovementGroup = (typeof movementGroups)[number];

export const socketableSources = ["Runes", "SoulCores", "Idols"] as const;
export type SocketableSource = (typeof socketableSources)[number];

export interface Eligibility {
  minPrice: number;
  minActivity: number;
}

export interface MovementThresholds {
  minPercent: number;
  minAbsolute: number;
}

export interface DailyThresholds extends Eligibility, MovementThresholds {
  limit: number;
}

export interface Weights {
  percent: number;
  absolute: number;
  activity: number;
}

export type WarmupPhase = "launch" | "early" | "stabilization" | "established";

export interface WarmupSettings {
  enabled: boolean;
  skipForLeagueId: string | null;
  launchHours: number;
  earlyUntilHours: number;
  stabilizationUntilHours: number;
  multipliers: Readonly<Record<WarmupPhase, number>>;
}

export interface AnalyticsConfig {
  maxAgeMs: number;
  movers: Readonly<Record<MovementGroup, DailyThresholds>>;
  socketableOverrides: ReadonlyMap<string, DailyThresholds>;
  bossFragmentsLimit: number;
  weights: Weights;
  warmup: WarmupSettings;
}

const defaults: Record<MovementGroup, DailyThresholds> = {
  currency_movers: { minPrice: 0, minPercent: 0, minAbsolute: 0, minActivity: 1000, limit: 3 },
  socketables: { minPrice: 0.5, minPercent: 10, minAbsolute: 0.2, minActivity: 100, limit: 5 },
  crafting: { minPrice: 0.1, minPercent: 10, minAbsolute: 0.05, minActivity: 250, limit: 5 },
  lineage_supports: { minPrice: 1, minPercent: 10, minAbsolute: 0.5, minActivity: 100, limit: 5 },
  popular_uniques: { minPrice: 1, minPercent: 10, minAbsolute: 0.5, minActivity: 50, limit: 5 },
};

export function settings(value: unknown, path: string, keys: readonly string[]) {
  let obj: Record<string, unknown>;
  try {
    obj = value === undefined ? {} : record(value);
  } catch {
    throw Error(`Expected a mapping for ${path || "configuration"}`);
  }
  for (const key of Object.keys(obj))
    if (!keys.includes(key)) throw Error(`Unknown setting: ${path ? path + "." : ""}${key}`);
  return obj;
}

function numberSetting(input: Record<string, unknown>, key: string, fallback: number, path: string,
  valid: (n: number) => boolean = (n) => n >= 0,
) {
  const value = input[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || !valid(value))
    throw Error(`Invalid value for ${path}.${key}`);
  return value;
}

const validLimit = (n: number) => Number.isInteger(n) && n >= 0 && n <= 100;
const positive = (n: number) => n > 0;
const hours = (n: number) => n >= 1 / HOUR && n * HOUR <= Number.MAX_SAFE_INTEGER;

function thresholds(value: unknown, path: string, base: DailyThresholds, listings: boolean, withLimit: boolean) {
  const activity = listings ? "min_listings" : "min_turnover_divine";
  const raw = settings(value, path, ["min_price_divine", "min_change_percent", "min_change_divine",
    activity, ...(withLimit ? ["limit"] : [])]);
  return {
    minPrice: numberSetting(raw, "min_price_divine", base.minPrice, path),
    minPercent: numberSetting(raw, "min_change_percent", base.minPercent, path),
    minAbsolute: numberSetting(raw, "min_change_divine", base.minAbsolute, path),
    minActivity: numberSetting(raw, activity, base.minActivity, path,
      listings ? (n) => Number.isSafeInteger(n) && n >= 0 : undefined),
    limit: numberSetting(raw, "limit", base.limit, path, validLimit),
  };
}

function rankingWeights(raw: unknown): Weights {
  const ranking = settings(raw, "ranking", ["weights"]);
  const values = settings(ranking.weights, "ranking.weights", ["percent", "absolute", "activity"]);
  const percent = numberSetting(values, "percent", 0.4, "ranking.weights");
  const absolute = numberSetting(values, "absolute", 0.35, "ranking.weights");
  const activity = numberSetting(values, "activity", 0.25, "ranking.weights");
  const scale = Math.max(percent, absolute, activity);
  if (!scale) throw Error("ranking.weights must contain a positive weight");
  const sum = percent / scale + absolute / scale + activity / scale;
  return { percent: percent / scale / sum, absolute: absolute / scale / sum, activity: activity / scale / sum };
}

function warmupSettings(raw: unknown): WarmupSettings {
  const path = "league_warmup";
  const warmup = settings(raw, path,
    ["enabled", "skip_for_league_id", "launch_hours", "early_until_hours", "stabilization_until_hours", "multipliers"]);
  const enabled = warmup.enabled === undefined ? true : warmup.enabled;
  if (typeof enabled !== "boolean") throw Error("league_warmup.enabled must be a boolean");
  const skipForLeagueId = warmup.skip_for_league_id;
  if (skipForLeagueId !== undefined && (typeof skipForLeagueId !== "string" ||
      skipForLeagueId.length === 0 || skipForLeagueId.trim() !== skipForLeagueId))
    throw Error("league_warmup.skip_for_league_id must be a non-empty exact league ID without outer whitespace");
  const launchHours = numberSetting(warmup, "launch_hours", 48, path, hours);
  const earlyUntilHours = numberSetting(warmup, "early_until_hours", 96, path, hours);
  const stabilizationUntilHours = numberSetting(warmup, "stabilization_until_hours", 168, path, hours);
  if (launchHours >= earlyUntilHours || earlyUntilHours >= stabilizationUntilHours)
    throw Error("league_warmup phase boundaries must increase");
  const multipliers = settings(warmup.multipliers, path + ".multipliers",
    ["launch", "early", "stabilization", "established"]);
  return {
    enabled, skipForLeagueId: skipForLeagueId ?? null, launchHours, earlyUntilHours, stabilizationUntilHours,
    multipliers: {
      launch: numberSetting(multipliers, "launch", 2, path + ".multipliers", positive),
      early: numberSetting(multipliers, "early", 2, path + ".multipliers", positive),
      stabilization: numberSetting(multipliers, "stabilization", 1.5, path + ".multipliers", positive),
      established: numberSetting(multipliers, "established", 1, path + ".multipliers", positive),
    },
  };
}

export function analyticsConfig(root: Record<string, unknown>, market: Record<string, unknown>): AnalyticsConfig {
  const daily = settings(root.daily, "daily", ["movers", "boss_fragments_limit", "socketable_overrides",
    "enabled", "time", "catch_up_minutes", "colors"]);
  const moversRaw = settings(daily.movers, "daily.movers", movementGroups);
  const movers = { ...defaults };
  for (const group of movementGroups)
    movers[group] = thresholds(moversRaw[group], `daily.movers.${group}`, defaults[group],
      group === "popular_uniques", true);
  const overrides = settings(daily.socketable_overrides, "daily.socketable_overrides", socketableSources);
  const socketableOverrides = new Map<string, DailyThresholds>();
  for (const source of socketableSources)
    if (Object.hasOwn(overrides, source))
      socketableOverrides.set(source, thresholds(overrides[source], `daily.socketable_overrides.${source}`,
        movers.socketables, false, false));
  return {
    maxAgeMs: numberSetting(market, "max_age_hours", 2, "market", hours) * HOUR,
    movers, socketableOverrides,
    bossFragmentsLimit: numberSetting(daily, "boss_fragments_limit", 5, "daily", validLimit),
    weights: rankingWeights(root.ranking), warmup: warmupSettings(root.league_warmup),
  };
}
