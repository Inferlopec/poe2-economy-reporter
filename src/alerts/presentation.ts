import { marketDataLink } from "../market-data/attribution.js";
import { validateMessage, withMarker } from "../fluxer/message.js";
import type { Message, RichEmbed } from "../fluxer/message.js";
import {
  ANSI, ansiBlock, ansiSigned, display, formatAmount, formatNumber, formatPercent,
  formatShortTime, formatSignedAmount, quoteUnit,
} from "../market-analytics/display.js";
import type { Activity } from "../market-analytics/prices.js";
import { label } from "../market-commands/item-card.js";
import { itemLabel } from "../market-commands/search.js";
import type { CurrentLeague, MarketGroup } from "../market-data/model.js";
import type { AlertSignal } from "./signals.js";

const categories: Record<MarketGroup, string> = {
  core_currency: "Core Currency",
  currency_movers: "Currency Movers",
  socketables: "Socketables",
  crafting: "Crafting Currency",
  lineage_supports: "Lineage Supports",
  popular_uniques: "Popular Uniques",
  boss_fragments: "Boss Fragments",
};

interface FormatOptions {
  timezone: string;
  colors: Readonly<{rise: number; fall: number}>;
}

function activityChangePercent(current: Activity | null, reference: Activity | null | undefined): number | null {
  if (!current || !reference || current.kind !== reference.kind) return null;
  if (!Number.isFinite(current.value) || !Number.isFinite(reference.value) || reference.value <= 0) return null;
  const pct = (current.value - reference.value) / reference.value * 100;
  return Number.isFinite(pct) ? pct : null;
}

function priceAlert(
  signal: AlertSignal, league: CurrentLeague, options: FormatOptions, link?: string, includeAttribution = true,
): RichEmbed {
  const { change, activity, referenceActivity, direction } = signal;
  const { current, reference, absolute } = change;
  const quote = current.quote;
  const unit = quoteUnit(quote);
  const type = signal.type === "currency_rate" ? "Currency Rate" : "Item Price";
  const showDivNote = signal.group === "core_currency" && quote === "exalted" && signal.item.sourceId !== "divine" &&
    current.divine != null && Number.isFinite(current.divine) && current.divine >= 1 - Number.EPSILON;

  const heroMove = `### ${formatNumber(reference.price)} → ${formatNumber(current.price)} ${unit}` +
    (showDivNote ? ` (${formatAmount(current.divine, "divine")})` : "");

  const showRefDivNote = signal.group === "core_currency" && quote === "exalted" && signal.item.sourceId !== "divine" &&
    reference.divine != null && Number.isFinite(reference.divine) && reference.divine >= 1 - Number.EPSILON;

  const prevLine = `${ANSI.dim}Prev     ${ANSI.reset} ${ANSI.dim}${formatAmount(reference.price, quote)}` +
    (showRefDivNote ? ` (${formatAmount(reference.divine, "divine")})` : "") + ANSI.reset;

  const pctText = formatPercent(change.percent);
  const absText = `(${formatSignedAmount(absolute, quote)})`;
  const deltaLine = `${ANSI.dim}6h       ${ANSI.reset} ${ansiSigned(`${pctText.padEnd(8)} ${absText}`, change.percent)}`;

  const activityKindLabel = activity?.kind === "listings" ? "Listings" : "Turnover";
  const activityValueText = activity?.kind === "turnover" ? formatAmount(activity.value, "divine")
    : activity ? formatNumber(activity.value, 0) : "N/A";
  const actPct = activityChangePercent(activity, referenceActivity);
  const actDelta = actPct === null ? "" : `  ${ansiSigned(formatPercent(actPct, 1), actPct)}`;
  const activityLine = `${ANSI.dim}${activityKindLabel.padEnd(9)}${ANSI.reset} ` +
    `${activity ? `${ANSI.white}${activityValueText}${ANSI.reset}` : `${ANSI.dim}N/A${ANSI.reset}`}${actDelta}`;

  const reason = [
    ...(signal.minPercent > 0 ? [`≥${display(signal.minPercent)}%`] : []),
    ...(signal.minAbsolute > 0 ? [`≥${formatAmount(signal.minAbsolute, quote)}`] : []),
  ].join(", ");

  const observed = current.timeBasis === "source" ? "Observed"
    : current.timeBasis === "cache_age" ? "Estimated observation" : "First retrieved";

  const refUnix = Math.floor(reference.at / 1000);
  const metaParts = [
    `Confirmed: 2× snapshots${reason ? ` (${reason})` : ""}`,
    `Ref ${formatShortTime(reference.at, options.timezone)} (<t:${refUnix}:R>)`,
    ...(link ? [`[Open tracked card](${link})`] : []),
    ...(includeAttribution ? [marketDataLink] : []),
  ];

  return {
    title: `${direction > 0 ? "▲" : "▼"} ${label(itemLabel(signal.item), 110)}`,
    color: options.colors[direction > 0 ? "rise" : "fall"],
    description: [
      `-# ${type} · ${categories[signal.group]} · ${label(league.name, 65)}`,
      heroMove,
      ansiBlock([prevLine, deltaLine, activityLine]),
      `-# ${metaParts.join(" · ")}`,
    ].join("\n"),
    footer: { text: observed },
    timestamp: new Date(current.at).toISOString(),
  };
}

export function buildPriceAlertMessage(
  signals: readonly AlertSignal[], league: CurrentLeague, options: FormatOptions,
  links: ReadonlyMap<string, string> = new Map(),
) {
  const embeds: RichEmbed[] = [];
  const included: AlertSignal[] = [];
  for (const signal of signals) {
    const embed = priceAlert(signal, league, options, links.get(signal.key), embeds.length === 0);
    try {
      validateMessage(withMarker({embeds: [...embeds, embed]}, "Reporter delivery " + "0".repeat(32)));
    } catch (error) {
      if (!embeds.length) throw error;
      break;
    }
    embeds.push(embed);
    included.push(signal);
  }
  return {message: {embeds} satisfies Message, included};
}
