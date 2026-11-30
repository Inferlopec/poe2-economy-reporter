import { settings } from "../market-analytics/config.js";
import type { MarketGroup } from "../market-data/model.js";

const dailyColors = {
  core_currency: 0xd4af37,
  currency_movers: 0x64748b,
  socketables: 0x8b5cf6,
  crafting: 0x3b82f6,
  lineage_supports: 0x14b8a6,
  popular_uniques: 0xea8a35,
  boss_fragments: 0xbe185d,
} satisfies Record<MarketGroup, number>;

export interface DailyConfig {
  enabled: boolean;
  timezone: string;
  time: string;
  catchUpMinutes: number;
  colors: Readonly<Record<MarketGroup, number>>;
}

export function dailyConfig(daily: Record<string, unknown>, market: Record<string, unknown>): DailyConfig {
  const { enabled = true, time = "09:00", catch_up_minutes: catchUpMinutes = 180 } = daily;
  const { timezone = "Europe/Riga" } = market;
  if (typeof enabled !== "boolean") throw Error("daily.enabled must be a boolean");
  if (typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw Error("daily.time must use 24-hour HH:MM");
  if (typeof catchUpMinutes !== "number" || !Number.isInteger(catchUpMinutes) ||
      catchUpMinutes < 1 || catchUpMinutes > 360)
    throw Error("daily.catch_up_minutes must be an integer from 1 to 360");
  if (typeof timezone !== "string" || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timezone))
    throw Error("market.timezone must be an IANA timezone");
  try { new Intl.DateTimeFormat("en", {timeZone: timezone}); }
  catch { throw Error("market.timezone must be an IANA timezone"); }

  const overrides = settings(daily.colors, "daily.colors", Object.keys(dailyColors));
  const colors = { ...dailyColors };
  for (const [group, value] of Object.entries(overrides)) {
    if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value))
      throw Error(`daily.colors.${group} must use #RRGGBB`);
    colors[group as MarketGroup] = Number.parseInt(value.slice(1), 16);
  }
  return { enabled, timezone, time, catchUpMinutes, colors };
}
