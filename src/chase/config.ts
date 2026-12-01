import { settings } from "../market-analytics/config.js";

export interface ChaseConfig {
  maxItems: number;
}

export function chaseConfig(input: unknown): ChaseConfig {
  const raw = settings(input, "chase", ["max_items"]);
  const maxItems = raw.max_items === undefined ? 10 : raw.max_items;
  if (typeof maxItems !== "number" || !Number.isInteger(maxItems) || maxItems < 1 || maxItems > 12)
    throw Error("chase.max_items must be an integer from 1 to 12");
  return { maxItems };
}
