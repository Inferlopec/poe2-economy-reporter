import { marketDataLink } from "../market-data/attribution.js";
import { validateMessage, withMarker } from "../fluxer/message.js";
import type { Message, RichEmbed } from "../fluxer/message.js";
import { display, formatCoreRate, formatTime } from "../market-analytics/display.js";
import type { PricePoint } from "../market-analytics/prices.js";
import { amount, changeLabel, label } from "../market-commands/item-card.js";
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

function priceAlert(signal: AlertSignal, league: CurrentLeague, options: FormatOptions, link?: string): RichEmbed {
  const { change, activity, direction } = signal;
  const { current, reference, absolute } = change;
  const quote = current.quote;
  const type = signal.type === "currency_rate" ? "Currency Rate" : "Item Price";
  const activityLabel = activity?.kind === "turnover" ? `Turnover · ${amount(activity.value, "divine")}`
    : activity ? `${display(activity.value)} listings` : "N/A";
  const delta = `${changeLabel(change)} · ${absolute > 0 ? "+" : ""}${amount(absolute, quote)}`;
  const reason = [
    ...(signal.minPercent > 0 ? [`≥${display(signal.minPercent)}% absolute change`] : []),
    ...(signal.minAbsolute > 0 ? [`≥${amount(signal.minAbsolute, quote)} movement`] : []),
  ].join(" and ");
  const date = (at: number) => formatTime(at, options.timezone);
  const observed = current.timeBasis === "source" ? "Observed"
    : current.timeBasis === "cache_age" ? "Estimated observation" : "First retrieved";
  const formatPrice = (point: PricePoint) => signal.group === "core_currency"
    ? formatCoreRate(signal.item.sourceId, point.quote, point.price, point.divine)
    : amount(point.price, point.quote);
  return {
    title: label(itemLabel(signal.item), 115),
    color: options.colors[direction > 0 ? "rise" : "fall"],
    description: `${type} · ${categories[signal.group]} · ${label(league.name, 65)}`,
    fields: [
      {name: "Previous", value: formatPrice(reference), inline: true},
      {name: "Current", value: formatPrice(current), inline: true},
      {name: "6h change", value: delta, inline: true},
      {name: "Activity", value: activityLabel, inline: true},
      {name: "Confirmation", value: `Two independent qualifying snapshots · ${reason}`},
      {name: "Reference observation", value: date(reference.at), inline: true},
      ...(link ? [{name: "Chase", value: `[Open tracked card](${link})`, inline: true}] : []),
    ],
    footer: {text: `${observed} ${date(current.at)}`},
  };
}

export function buildPriceAlertMessage(
  signals: readonly AlertSignal[], league: CurrentLeague, options: FormatOptions,
  links: ReadonlyMap<string, string> = new Map(),
) {
  const embeds: RichEmbed[] = [];
  const included: AlertSignal[] = [];
  for (const signal of signals) {
    const embed = priceAlert(signal, league, options, links.get(signal.key));
    if (!embeds.length) embed.description += `\n${marketDataLink}`;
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
