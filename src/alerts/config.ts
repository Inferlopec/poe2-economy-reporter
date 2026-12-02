import { HOUR } from "../shared.js";
import type { MovementGroup } from "../market-analytics/config.js";
import { settings } from "../market-analytics/config.js";

export type AlertPriceGroup = "currency_rate" | "currency_movers" | MovementGroup | "boss_fragments";

export interface AlertMovementSettings {
  minPercent: number;
  minAbsolute: number;
  cooldownMs: number;
}

export interface AlertConfig {
  enabled: boolean;
  dailyBudgets: Readonly<{ currencyRate: number; itemPrice: number; mechanicActivity: number }>;
  colors: Readonly<{ rise: number; fall: number; info: number }>;
  bossFragmentsLimit: number;
  groups: Readonly<Record<AlertPriceGroup, AlertMovementSettings>>;
  socketableOverrides: ReadonlyMap<string, AlertMovementSettings>;
}

const groupNames: readonly AlertPriceGroup[] = [
  "currency_rate", "currency_movers", "socketables", "crafting", "lineage_supports", "popular_uniques", "boss_fragments",
];
const socketableNames = ["Runes", "SoulCores", "Idols"] as const;
const defaults: Record<AlertPriceGroup, AlertMovementSettings> = {
  currency_rate: { minPercent: 10, minAbsolute: 0, cooldownMs: 6 * HOUR },
  currency_movers: { minPercent: 25, minAbsolute: 0.1, cooldownMs: 12 * HOUR },
  socketables: { minPercent: 25, minAbsolute: 0.5, cooldownMs: 12 * HOUR },
  crafting: { minPercent: 25, minAbsolute: 0.1, cooldownMs: 12 * HOUR },
  lineage_supports: { minPercent: 20, minAbsolute: 1, cooldownMs: 12 * HOUR },
  popular_uniques: { minPercent: 20, minAbsolute: 2, cooldownMs: 12 * HOUR },
  boss_fragments: { minPercent: 20, minAbsolute: 0.5, cooldownMs: 12 * HOUR },
};

function finite(raw: Record<string, unknown>, key: string, fallback: number, path: string,
  valid: (value: number) => boolean = (value) => value >= 0): number {
  const value = raw[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || !valid(value))
    throw Error(`Invalid value for ${path}.${key}`);
  return value;
}

function movementSettings(value: unknown, path: string, base: AlertMovementSettings, core = false): AlertMovementSettings {
  const raw = settings(value, path, ["min_change_percent", "min_change_divine", "cooldown_hours"]);
  if (core && raw.min_change_divine !== undefined)
    throw Error(`${path}.min_change_divine is not applicable to native-quote currency rates`);
  const cooldownHours = finite(raw, "cooldown_hours", base.cooldownMs / HOUR, path,
    (value) => value > 0 && Number.isSafeInteger(value * HOUR) && value * HOUR <= 8760 * HOUR);
  const minPercent = finite(raw, "min_change_percent", base.minPercent, path);
  const minAbsolute = core ? 0 : finite(raw, "min_change_divine", base.minAbsolute, path);
  if (minPercent === 0 && minAbsolute === 0)
    throw Error(`${path} must have a positive movement threshold`);
  return {
    minPercent, minAbsolute,
    cooldownMs: cooldownHours * HOUR,
  };
}

const count = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= 100;

export function alertConfig(value: unknown): AlertConfig {
  const raw = settings(value, "alerts", ["enabled", "daily_budgets", "colors", "boss_fragments_limit", "groups", "socketable_overrides"]);
  const enabled = raw.enabled === undefined ? true : raw.enabled;
  if (typeof enabled !== "boolean") throw Error("alerts.enabled must be a boolean");

  const budgetRaw = settings(raw.daily_budgets, "alerts.daily_budgets",
    ["currency_rate", "item_price", "mechanic_activity"]);
  const dailyBudgets = {
    currencyRate: finite(budgetRaw, "currency_rate", 3, "alerts.daily_budgets", count),
    itemPrice: finite(budgetRaw, "item_price", 5, "alerts.daily_budgets", count),
    mechanicActivity: finite(budgetRaw, "mechanic_activity", 2, "alerts.daily_budgets", count),
  };

  const colorsRaw = settings(raw.colors, "alerts.colors", ["rise", "fall", "info"]);
  const color = (key: string, fallback: string) => {
    const candidate = colorsRaw[key];
    if (candidate === undefined) return Number.parseInt(fallback.slice(1), 16);
    if (typeof candidate !== "string" || !/^#[0-9a-fA-F]{6}$/.test(candidate))
      throw Error(`Invalid value for alerts.colors.${key}`);
    return Number.parseInt(candidate.slice(1), 16);
  };

  const groupRaw = settings(raw.groups, "alerts.groups", groupNames);
  const groups = Object.fromEntries(groupNames.map((name) =>
    [name, movementSettings(groupRaw[name], `alerts.groups.${name}`, defaults[name], name === "currency_rate")],
  )) as Record<AlertPriceGroup, AlertMovementSettings>;
  const overrideRaw = settings(raw.socketable_overrides, "alerts.socketable_overrides", socketableNames);
  const socketableOverrides = new Map<string, AlertMovementSettings>();
  for (const name of socketableNames) if (Object.hasOwn(overrideRaw, name))
    socketableOverrides.set(name, movementSettings(overrideRaw[name], `alerts.socketable_overrides.${name}`,
      groups.socketables));

  return {
    enabled, dailyBudgets,
    colors: { rise: color("rise", "#22C55E"), fall: color("fall", "#EF4444"), info: color("info", "#64748B") },
    bossFragmentsLimit: finite(raw, "boss_fragments_limit", 5, "alerts", count),
    groups, socketableOverrides,
  };
}
