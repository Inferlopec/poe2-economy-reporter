import { marketDataLink } from "../market-data/attribution.js";
import { categoryColors, safeText } from "../fluxer/message.js";
import type { Message, RichEmbed } from "../fluxer/message.js";
import type { AnalyticsConfig } from "../market-analytics/config.js";
import { display, formatCoreRate, formatTime } from "../market-analytics/display.js";
import type { PriceChange, PriceHistory, ValuedObservation } from "../market-analytics/prices.js";
import { eligibility } from "../market-analytics/ranking.js";
import type { HistoryPeriod, ItemAnalysis, PriceStatus } from "../market-analytics/service.js";
import type { MarketGroup } from "../market-data/model.js";
import type { PriceQuote } from "../market-data/quotes.js";
import { renderMarketChart } from "./chart.js";
import { itemLabel } from "./search.js";

export interface CardOptions {
  timezone: string;
  colors: Readonly<Record<MarketGroup, number>>;
  analytics: AnalyticsConfig;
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
  const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\p{Surrogate}/gu, "�")
    .replace(/\s+/gu, " ").trim() || "Unknown";
  return clean.length <= limit ? safeText(clean)
    : safeText(clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…");
}

export function amount(value: number | null | undefined, quote: PriceQuote): string {
  return value == null ? "N/A" : `${display(value)} ${quote === "divine" ? "Div" : "Ex"}`;
}

export function changeLabel(change: PriceChange | null): string {
  if (!change) return "N/A";
  const { percent } = change;
  return `${percent > 0 ? "↑ +" : percent < 0 ? "↓ " : ""}${display(percent)}%`;
}

export function quotedPrice(analysis: ItemAnalysis, value: ValuedObservation | null): string {
  if (!value || (value.divine === null && value.exalted === null)) return "N/A";
  if (analysis.item.group === "core_currency" && value[analysis.quote] !== null)
    return formatCoreRate(analysis.item.sourceId, analysis.quote, value[analysis.quote], value.divine);
  return `${amount(value.divine, "divine")} / ${amount(value.exalted, "exalted")}`;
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

export function buildItemCard(
  analysis: ItemAnalysis, history: PriceHistory | null, period: HistoryPeriod, now: number, options: CardOptions,
  retainedCoverage?: string, chartTitle?: string,
): Message {
  const { item, quote, current, lastKnown: value, range7d, status } = analysis;
  const lastKnown = value !== null && value !== current;
  const activity = (current ?? value)?.activity;
  const validatedAt = (current ?? value)?.validatedAt;
  const minimum = eligibility(item, options.analytics)?.minActivity;
  const warning = [];
  if (status !== "fresh") warning.push(statusLabel[status]);
  if (activity && minimum !== undefined && activity.value < minimum)
    warning.push(activity.kind === "listings" ? "Low listing count behind this estimate" : "Low trading volume");
  const color = item.group ? options.colors[item.group] : categoryColors.currency_movers;
  const thumbnail = safeThumbnail(item.iconUrl);
  const file = history && retainedCoverage === undefined ? renderMarketChart(history, options.timezone, color, chartTitle) : null;
  const coverage = history?.coverage;
  const validations = history?.points.filter(({ timeBasis }) => timeBasis === "revalidated").length ?? 0;
  const date = (time: number) => formatTime(time, options.timezone);
  const range = (series: PriceHistory | null) =>
    `${amount(series?.min, quote)} / ${amount(series?.max, quote)}`;
  const category = [item.source, item.category].filter((part, index, entries) => part && entries.indexOf(part) === index)
    .map(part => label(part!, 80)).join(" · ");
  const embed: RichEmbed = {
    title: label(itemLabel(item), 115),
    color,
    ...(thumbnail ? { thumbnail } : {}),
    description: [category, marketDataLink,
      ...warning.map(text => `🟡 ${text}`)].join("\n"),
    fields: [
      { name: lastKnown ? "Last known price" : "Price", value: quotedPrice(analysis, value), inline: true },
      { name: activity?.kind === "listings" || item.family === "stash" ? "Listings" : "Trade Volume",
        value: activity?.kind === "listings" ? display(activity.value, 0) : amount(activity?.value, "divine"), inline: true },
      { name: "7d low / high", value: range(range7d), inline: true },
      { name: "6h", value: changeLabel(analysis.change6h), inline: true },
      { name: "24h", value: changeLabel(analysis.change24h), inline: true },
      { name: "7d", value: changeLabel(analysis.change7d), inline: true },
      { name: `History (${period})`, value: retainedCoverage ?? (file && coverage
        ? `${date(coverage.firstAt)} – ${date(coverage.lastAt)} · ${coverage.count - validations} observations` +
          (validations ? ` · ${validations} unchanged checks` : "") +
          (period === "7d" ? "" : `\nLow / high · ${range(history)}`)
        : "N/A · fewer than two distinct priced observation times") },
    ],
    footer: { text: [label(analysis.league.name, 100),
      value && `${lastKnown ? "Last known · " : ""}${timeBasis(value)} ${date(value.at)}`,
      current && current !== value && `Current snapshot · ${timeBasis(current)} ${date(current.at)}`,
      validatedAt !== undefined && `Confirmed unchanged ${date(validatedAt)}`,
      `Updated ${date(now)}`].filter(Boolean).join(" · ") },
    ...(file ? { image: { url: `attachment://${file.filename}`,
      ...(file.description ? { description: file.description } : {}) } } : {}),
  };
  return { embeds: [embed], ...(file ? { files: [file] } : {}) };
}
