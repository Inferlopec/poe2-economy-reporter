export interface RetentionConfig {
  dailyHours: number;
  alertsHours: number;
  marketHours: number;
  cleanupIntervalMinutes: number;
}

export const defaultRetentionConfig: Readonly<RetentionConfig> = Object.freeze({
  dailyHours: 72,
  alertsHours: 72,
  marketHours: 24,
  cleanupIntervalMinutes: 60,
});

function integer(value: unknown, key: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw Error(`Invalid retention setting: ${key}`);
  return value;
}

/** Validate the `retention` config section. Unknown keys are rejected to catch misspellings. */
export function retentionConfigSchema(value: unknown = {}): RetentionConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid retention settings");
  const raw = value as Record<string, unknown>;
  const accepted = new Set([
    "daily_hours", "alerts_hours", "market_hours", "cleanup_interval_minutes",
  ]);
  for (const key of Object.keys(raw)) if (!accepted.has(key)) throw Error(`Unknown retention setting: ${key}`);
  return {
    dailyHours: integer(raw.daily_hours, "daily_hours", defaultRetentionConfig.dailyHours, 1, 8760),
    alertsHours: integer(raw.alerts_hours, "alerts_hours", defaultRetentionConfig.alertsHours, 1, 8760),
    marketHours: integer(raw.market_hours, "market_hours", defaultRetentionConfig.marketHours, 1, 8760),
    cleanupIntervalMinutes: integer(raw.cleanup_interval_minutes, "cleanup_interval_minutes",
      defaultRetentionConfig.cleanupIntervalMinutes, 1, 1440),
  };
}
