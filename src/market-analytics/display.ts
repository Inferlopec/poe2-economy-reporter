import type { PriceQuote } from "../market-data/quotes.js";

const secondaryDivineThreshold = 1;

export function display(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  return value !== 0 && Math.abs(value) < 0.5 * 10 ** -digits
    ? value.toExponential(2) : value.toFixed(digits).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

export function formatCoreRate(
  sourceId: string,
  quote: PriceQuote,
  price: number | null | undefined,
  divine: number | null | undefined,
  digits = 2,
): string {
  if (price == null || !Number.isFinite(price)) return "N/A";
  const unit = quote === "divine" ? "Div" : "Ex";
  const primary = `${display(price, digits)} ${unit}`;
  if (
    quote === "exalted" &&
    sourceId !== "divine" &&
    divine != null &&
    Number.isFinite(divine) &&
    (divine >= secondaryDivineThreshold || secondaryDivineThreshold - divine <= Number.EPSILON)
  ) {
    return `${primary} (${display(divine, 2)} Div)`;
  }
  return primary;
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();

export function formatTime(time: number, timezone: string): string {
  let formatter = timeFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "short", day: "2-digit",
      hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
    timeFormatters.set(timezone, formatter);
  }
  return formatter.format(time);
}
