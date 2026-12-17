import type { MarketGroup } from "../market-data/model.js";
import type { PriceCurrency, PriceQuote } from "../market-data/quotes.js";

const secondaryDivineThreshold = 1;

export function meetsDivineThreshold(value: number): boolean {
  return value >= secondaryDivineThreshold || secondaryDivineThreshold - value <= Number.EPSILON;
}

export const ANSI = {
  reset: "\u001b[0m",
  dim: "\u001b[2;37m",
  white: "\u001b[1;37m",
  green: "\u001b[1;32m",
  red: "\u001b[1;31m",
} as const;

const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");

export function stripAnsi(value: string): string {
  return value.replace(ansiPattern, "");
}

export function ansiBlock(lines: readonly string[]): string {
  return `\`\`\`ansi\n${lines.join("\n")}\n\`\`\``;
}

export function ansiSigned(text: string, value: number | null | undefined, padEndWidth = 0): string {
  const padded = padEndWidth > 0 ? text.padEnd(padEndWidth) : text;
  if (value == null || !Number.isFinite(value) || value === 0) return `${ANSI.dim}${padded}${ANSI.reset}`;
  return `${value > 0 ? ANSI.green : ANSI.red}${padded}${ANSI.reset}`;
}

export function adaptiveDigits(value: number): number {
  const abs = Math.abs(value);
  if (abs >= 1000) return 0;
  if (abs >= 100) return 1;
  if (abs >= 1) return 2;
  return 3;
}

function addGrouping(raw: string): string {
  const [intPart = "", fracPart] = raw.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracPart !== undefined ? `${grouped}.${fracPart}` : grouped;
}

export function display(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  return value !== 0 && Math.abs(value) < 0.5 * 10 ** -digits
    ? value.toExponential(2) : value.toFixed(digits).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

export function formatNumber(value: number | null | undefined, digits?: number): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  const resolved = digits ?? adaptiveDigits(value);
  if (value !== 0 && Math.abs(value) < 0.5 * 10 ** -resolved) return value.toExponential(2);
  const fixed = value.toFixed(resolved).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
  const normalized = fixed === "-0" ? "0" : fixed;
  const negative = normalized.startsWith("-");
  const body = negative ? normalized.slice(1) : normalized;
  return `${negative ? "-" : ""}${addGrouping(body)}`;
}

export function formatSigned(value: number | null | undefined, digits?: number): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  const formatted = formatNumber(value, digits);
  return value > 0 && formatted !== "0" ? `+${formatted}` : formatted;
}

export function quoteUnit(quote: PriceCurrency): "Div" | "Ex" | "Chaos" {
  return quote === "chaos" ? "Chaos" : quote === "divine" ? "Div" : "Ex";
}

export function formatAmount(value: number | null | undefined, quote: PriceCurrency, digits?: number): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  return `${formatNumber(value, digits)} ${quoteUnit(quote)}`;
}

export function formatSignedAmount(value: number | null | undefined, quote: PriceCurrency, digits?: number): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  return `${formatSigned(value, digits)} ${quoteUnit(quote)}`;
}

export function formatPercent(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  return `${formatSigned(value, digits)}%`;
}

export function resolveDisplayQuote(
  sourceId: string,
  group: MarketGroup | null,
  canonicalQuote: PriceQuote,
  value: { divine: number | null; exalted: number | null } | null | undefined,
): PriceQuote {
  if (group === "currency_movers" && sourceId === "exalted") return "divine";
  if (group === "core_currency" && sourceId === "divine") return "exalted";
  if (group === "core_currency" && sourceId === "mirror") return "divine";
  const hasDiv = value?.divine != null && Number.isFinite(value.divine);
  const hasEx = value?.exalted != null && Number.isFinite(value.exalted);
  if (hasDiv) {
    if (meetsDivineThreshold(value!.divine!)) return "divine";
    return hasEx ? "exalted" : "divine";
  }
  if (hasEx) return "exalted";
  return canonicalQuote;
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();
const shortTimeFormatters = new Map<string, Intl.DateTimeFormat>();
const dayMonthFormatters = new Map<string, Intl.DateTimeFormat>();

export function formatTime(time: number, timezone: string): string {
  let formatter = timeFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "short", day: "2-digit",
      hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
    timeFormatters.set(timezone, formatter);
  }
  return formatter.format(time);
}

export function formatShortTime(time: number, timezone: string): string {
  let formatter = shortTimeFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, month: "short", day: "2-digit",
      hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
    shortTimeFormatters.set(timezone, formatter);
  }
  return formatter.format(time);
}

export function formatDayMonth(time: number, timezone: string): string {
  let formatter = dayMonthFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, month: "short", day: "2-digit" });
    dayMonthFormatters.set(timezone, formatter);
  }
  return formatter.format(time);
}

export function formatDateSpan(firstAt: number, lastAt: number, timezone: string): string {
  const start = formatDayMonth(firstAt, timezone);
  const end = formatDayMonth(lastAt, timezone);
  if (start === end) return start;
  const [startDay, startMonth] = start.split(" ");
  const [endDay, endMonth] = end.split(" ");
  if (startDay && endDay && startMonth && startMonth === endMonth) {
    return `${startDay}–${endDay} ${endMonth}`;
  }
  return `${start} – ${end}`;
}
