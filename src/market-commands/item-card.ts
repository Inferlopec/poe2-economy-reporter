import { marketDataLink } from "../market-data/attribution.js";
import { categoryColors, safeText } from "../fluxer/message.js";
import type { Message, RichEmbed } from "../fluxer/message.js";
import type { AnalyticsConfig } from "../market-analytics/config.js";
import {
  ANSI, ansiBlock, ansiSigned, formatAmount, formatDateSpan, formatDayMonth,
  formatNumber, formatPercent, formatShortTime, formatSignedAmount, meetsDivineThreshold, quoteUnit,
} from "../market-analytics/display.js";
import type { PriceChange, PriceHistory, ValuedObservation } from "../market-analytics/prices.js";
import { eligibility } from "../market-analytics/ranking.js";
import type { HistoryPeriod, ItemAnalysis, PriceStatus } from "../market-analytics/service.js";
import type { MarketGroup } from "../market-data/model.js";
import type { PriceCurrency } from "../market-data/quotes.js";
import { renderMarketChart } from "./chart.js";
import type { MarketChartOptions } from "./chart.js";
import { itemLabel } from "./search.js";

export interface CardOptions {
  timezone: string;
  colors: Readonly<Record<MarketGroup, number>>;
  analytics: AnalyticsConfig;
  showChaosEquivalent?: boolean;
}

export interface ChaseTrackingInfo {
  baselineAt: number | null;
  baseline: number | null;
  quote: PriceCurrency;
  percent: number | null;
  absolute: number | null;
  activeLabel?: string;
}

export const statusLabel: Record<PriceStatus, string> = {
  fresh: "",
  stale: "Stale data",
  source_unavailable: "Source unavailable",
  missing_from_latest: "Item unavailable in the latest catalog",
  no_observation: "No market observation",
  no_price: "Insufficient market data",
  missing_rate: "Missing exchange rate",
};

export function label(value: string, limit: number): string {
  const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\p{Surrogate}/gu, "")
    .replace(/\s+/gu, " ").trim() || "Unknown";
  return clean.length <= limit ? safeText(clean)
    : safeText(clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…");
}

export function amount(value: number | null | undefined, quote: PriceCurrency): string {
  return formatAmount(value, quote);
}

export function changeLabel(change: PriceChange | null): string {
  if (!change) return "N/A";
  const { percent } = change;
  return `${percent > 0 ? "▲ " : percent < 0 ? "▼ " : ""}${formatPercent(percent)}`;
}

export function quotedPrice(analysis: ItemAnalysis<PriceCurrency>, value: ValuedObservation | null): string {
  const quote = analysis.displayQuote;
  return formatAmount(value?.[quote], quote);
}

export function chaosEquivalent(analysis: ItemAnalysis<PriceCurrency>, value: ValuedObservation | null): string | null {
  if (!value || value.chaos == null || !Number.isFinite(value.chaos) || value.chaos <= 0) return null;
  if (analysis.displayQuote === "chaos") return null;
  const displayed = value[analysis.displayQuote];
  if (displayed == null || !Number.isFinite(displayed) || displayed <= 0) return null;
  const { item } = analysis;
  if (item.group === "core_currency" && item.sourceId === "chaos") return null;
  const isDivineOrb = item.group === "core_currency" && item.sourceId === "divine";
  const isExaltedOrb = item.group === "currency_movers" && item.sourceId === "exalted";
  const isSubDivineExalted = analysis.displayQuote === "exalted" &&
    !(value.divine !== null && meetsDivineThreshold(value.divine));
  return isDivineOrb || isExaltedOrb || isSubDivineExalted ? formatAmount(value.chaos, "chaos") : null;
}

function safeThumbnail(url: string | null): RichEmbed["thumbnail"] {
  if (!url || url.length > 2048) return;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password &&
        parsed.href.length <= 2048) return { url: parsed.href };
  } catch {
    // Invalid provider metadata can be omitted without affecting the price.
  }
}

function timeBasis(value: ValuedObservation): string {
  if (value.timeBasis === "source") return "Observed";
  return value.timeBasis === "cache_age" ? "Estimated observation" : "First retrieved";
}

function formatRangeText(series: PriceHistory | null): string {
  if (!series || series.min === null || series.max === null) return "N/A";
  return `${formatNumber(series.min)} – ${formatNumber(series.max)} ${quoteUnit(series.quote)}`;
}

function changeRow(horizon: string, change: PriceChange | null): string {
  const key = `${ANSI.dim}${horizon.padEnd(5)}${ANSI.reset}`;
  if (!change || !Number.isFinite(change.percent) || !Number.isFinite(change.absolute)) {
    return `${key} ${ANSI.dim}N/A${ANSI.reset}`;
  }
  const pct = formatPercent(change.percent).padEnd(8);
  const abs = `(${formatSignedAmount(change.absolute, change.current.quote)})`;
  return `${key} ${ansiSigned(`${pct} ${abs}`, change.percent)}`;
}

export function buildItemCard(
  analysis: ItemAnalysis<PriceCurrency>, history: PriceHistory | null, period: HistoryPeriod, now: number, options: CardOptions,
  retainedCoverage?: string, chartTitle?: string, chase?: ChaseTrackingInfo,
): Message {
  const { item, current, lastKnown: value, displayStatus } = analysis;
  const lastKnown = value !== null && value !== current;
  const activity = (current ?? value)?.activity;
  const validatedAt = (current ?? value)?.validatedAt;
  const minimum = eligibility(item, options.analytics)?.minActivity;
  const warning: string[] = [];
  if (displayStatus !== "fresh") warning.push(statusLabel[displayStatus]);
  if (activity && minimum !== undefined && activity.value < minimum)
    warning.push(activity.kind === "listings" ? "Low listing count behind this estimate" : "Low trading volume");
  const color = item.group ? options.colors[item.group] : categoryColors.currency_movers;
  const thumbnail = safeThumbnail(item.iconUrl);

  const chartOptions: MarketChartOptions = {};
  if (history) {
    const heroValue = value?.[history.quote];
    if (heroValue != null && Number.isFinite(heroValue)) {
      chartOptions.headerPrice = formatAmount(heroValue, history.quote);
    }
    if (chase && chase.quote === history.quote && chase.baseline !== null && Number.isFinite(chase.baseline)) {
      chartOptions.baseline = chase.baseline;
      if (chase.percent !== null && Number.isFinite(chase.percent)) {
        chartOptions.headerDelta = {
          text: formatPercent(chase.percent, 1),
          positive: chase.percent >= 0,
        };
      }
    }
  }
  const file = history && retainedCoverage === undefined
    ? renderMarketChart(history, options.timezone, color, chartTitle, chartOptions) : null;
  const coverage = history?.coverage;
  const validations = history?.points.filter(({ timeBasis }) => timeBasis === "revalidated").length ?? 0;

  const category = [item.source, item.category].filter((part, index, entries) => part && entries.indexOf(part) === index)
    .map(part => label(part!, 80)).join(" · ");
  const subtitleParts = [category, label(analysis.league.name, 100), ...(chase?.activeLabel ? [chase.activeLabel] : [])];

  const basePrice = quotedPrice(analysis, value);
  const chaosEq = options.showChaosEquivalent ? chaosEquivalent(analysis, value) : null;
  const heroPriceText = chaosEq ? `${basePrice} (≈${chaosEq})` : basePrice;
  const heroLine = `### ${heroPriceText}${lastKnown ? " (last known)" : ""}`;

  const perfLines = [
    changeRow("6h", analysis.displayChange6h),
    changeRow("24h", analysis.displayChange24h),
    changeRow("7d", analysis.displayChange7d),
  ];

  const rangeSeries = history ?? (period === "7d" ? analysis.displayRange7d : null);
  const rangeLabel = period === "7d" ? "7d Range" : `${period} Range`;
  const activityLabel = activity?.kind === "listings" || item.family === "stash" ? "Listings" : "Volume";
  const activityValue = activity?.kind === "listings"
    ? formatNumber(activity.value, 0) : formatAmount(activity?.value, "divine");

  const metaLines: string[] = [];
  const labelWidth = chase ? 13 : 10;
  if (chase) {
    const sinceLabel = chase.baselineAt === null ? "Since" : `Since ${formatDayMonth(chase.baselineAt, options.timezone)}`;
    const sinceValue = chase.percent === null || chase.absolute === null || !Number.isFinite(chase.percent)
      ? `${ANSI.dim}N/A${ANSI.reset}`
      : ansiSigned(
          `${formatPercent(chase.percent).padEnd(8)} (${formatSignedAmount(chase.absolute, chase.quote)})`,
          chase.percent,
        );
    metaLines.push(`${ANSI.dim}${sinceLabel.padEnd(labelWidth)}${ANSI.reset} ${sinceValue}`);
    const baseText = formatAmount(chase.baseline, chase.quote);
    metaLines.push(
      `${ANSI.dim}${"Baseline".padEnd(labelWidth)}${ANSI.reset} ` +
      `${chase.baseline !== null ? `${ANSI.white}${baseText}${ANSI.reset}` : `${ANSI.dim}N/A${ANSI.reset}`}`,
    );
  }
  const rangeText = formatRangeText(rangeSeries);
  metaLines.push(
    `${ANSI.dim}${rangeLabel.padEnd(labelWidth)}${ANSI.reset} ` +
    `${rangeText !== "N/A" ? `${ANSI.white}${rangeText}${ANSI.reset}` : `${ANSI.dim}N/A${ANSI.reset}`}`,
  );
  metaLines.push(
    `${ANSI.dim}${activityLabel.padEnd(labelWidth)}${ANSI.reset} ` +
    `${activityValue !== "N/A" ? `${ANSI.white}${activityValue}${ANSI.reset}` : `${ANSI.dim}N/A${ANSI.reset}`}`,
  );

  const coverageText = retainedCoverage ?? (file && coverage
    ? `${formatDateSpan(coverage.firstAt, coverage.lastAt, options.timezone)} ` +
      `(${coverage.count - validations} obs${validations ? `, ${validations} unchanged` : ""})`
    : "N/A (fewer than 2 observations)");

  const descriptionParts = [
    `-# ${subtitleParts.join(" · ")}`,
    heroLine,
    ansiBlock(perfLines),
    ansiBlock(metaLines),
    ...(warning.length ? [`> [!WARNING]\n> ${warning.join(" · ")}`] : []),
    `-# ${period} history: ${coverageText} · ${marketDataLink}`,
  ];

  const footerText = [
    value && `${lastKnown ? "Last known · " : ""}${timeBasis(value)}`,
    current && current !== value && `Current snapshot · ${timeBasis(current)}`,
    validatedAt !== undefined && `Confirmed unchanged ${formatShortTime(validatedAt, options.timezone)}`,
  ].filter(Boolean).join(" · ") || "No market observation";

  const embed: RichEmbed = {
    title: label(itemLabel(item), 115),
    color,
    ...(thumbnail ? { thumbnail } : {}),
    description: descriptionParts.join("\n"),
    footer: { text: footerText },
    timestamp: new Date(value?.at ?? now).toISOString(),
    ...(file ? { image: { url: `attachment://${file.filename}`,
      ...(file.description ? { description: file.description } : {}) } } : {}),
  };
  return { embeds: [embed], ...(file ? { files: [file] } : {}) };
}
