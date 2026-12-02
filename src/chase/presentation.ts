import { marketDataLink } from "../market-data/attribution.js";
import { messageLimits } from "../fluxer/message.js";
import type { Message, RichEmbed } from "../fluxer/message.js";
import { display, formatCoreRate, formatTime } from "../market-analytics/display.js";
import type { PriceHistory } from "../market-analytics/prices.js";
import type { ItemAnalysis, PriceStatus } from "../market-analytics/service.js";
import type { CurrentLeague } from "../market-data/model.js";
import type { MarketItem } from "../market-data/model.js";
import { amount, buildItemCard, changeLabel, label, statusLabel } from "../market-commands/item-card.js";
import type { CardOptions } from "../market-commands/item-card.js";
import { itemLabel } from "../market-commands/search.js";
import type { ChaseEntry } from "./store.js";

const trackingStatus: Record<PriceStatus, string> = {
  ...statusLabel,
  fresh: "Tracking active",
  missing_from_latest: "Unavailable",
};

function signed(value: number): string {
  return `${value > 0 ? "+" : ""}${display(value)}`;
}

export function buildChaseCard(
  entry: ChaseEntry, item: ItemAnalysis, history: PriceHistory | null, now: number, options: CardOptions,
  retainedCoverage?: string,
): Message {
  const message = buildItemCard(item, history, "7d", now, options, retainedCoverage, label(itemLabel(item.item), 115));
  const embed = message.embeds![0]!;
  const { baseline, quote } = entry;
  const current = item.lastKnown?.[quote] ?? null;
  const absolute = current === null || baseline === null ? null : current - baseline;
  const percent = absolute === null || baseline === null ? null : absolute / baseline * 100;
  const movement = absolute === null || percent === null || !Number.isFinite(percent)
    ? "N/A"
    : `${signed(absolute)} ${quote === "divine" ? "Div" : "Ex"} · ${signed(percent)}%`;
  if (item.status === "fresh") embed.description = `${embed.description}\n**Tracking active**`;
  embed.fields!.splice(6, 0,
    { name: "Added", value: formatTime(entry.addedAt, options.timezone), inline: true },
    { name: "Price when added", value: amount(entry.baseline, entry.quote), inline: true },
    { name: "Since added", value: movement, inline: true });
  return message;
}

export interface ChaseIndexItem {
  analysis: ItemAnalysis;
  link: string | null;
}

function indexLabel(item: MarketItem, limit: number): string {
  const full = itemLabel(item);
  if (full.length <= limit || full === item.name) return label(full, limit);
  const variant = full.slice(item.name.length).trim();
  const variantLimit = Math.min(variant.length, Math.ceil(limit * 0.6));
  return `${label(item.name, limit - variantLimit - 1)} ${label(variant, variantLimit)}`;
}

export function buildChaseIndex(
  items: readonly ChaseIndexItem[], limit: number, league: CurrentLeague | null, now: number, timezone: string,
  indexLink?: string | null,
): Message {
  const title = `Chase Items · ${items.length}/${limit}`;
  const footer = {
    text: `${league ? `${label(league.name, 100)} · ` : ""}Updated ${formatTime(now, timezone)}`,
  };
  const head: RichEmbed = { title, footer, ...(indexLink ? {url: indexLink} : {}) };
  if (!items.length) return { embeds: [{ ...head, description: "The shared watchlist is empty. In the Market channel, use " +
    "`!poe chase add <name>` to track an item, `!poe chase remove <name>` to stop tracking it, " +
    `or \`!poe chase list\` to view the list.\n\n${marketDataLink}` }] };

  const rows = items.map(({ analysis: item, link }) => {
    const state = item.status === "fresh" ? "" : ` · ${trackingStatus[item.status]}`;
    const price = item.lastKnown?.[item.quote] ?? null;
    const priceText = item.item.group === "core_currency"
      ? formatCoreRate(item.item.sourceId, item.quote, price, item.lastKnown?.divine)
      : price === null ? amount(item.lastKnown?.exalted, "exalted") : amount(price, item.quote);
    return {
      item: item.item,
      link,
      tail: ` · ${priceText} · Δ24h ${changeLabel(item.change24h)}${state}` +
        (link ? "" : " · Card pending"),
    };
  });
  // Reserve space for the ownership marker and split unusually long rows across embeds in the same index message.
  const fixed = title.length + footer.text.length + marketDataLink.length + 100 +
    rows.reduce((total, row) => total + row.tail.length + (row.link?.length ?? 0) + 10, 0);
  const nameLimit = Math.max(12, Math.min(115, Math.floor((messageLimits.embedTextTotal - fixed) / (rows.length * 2))));
  const descriptions: string[] = [];
  let page = `${marketDataLink}\n`;
  for (const { item, link, tail } of rows) {
    const title = indexLabel(item, nameLimit);
    const row = `${link ? `[${title}](${link})` : `**${title}**`}${tail}`;
    if (page.length + row.length + 1 > messageLimits.description) {
      descriptions.push(page);
      page = "";
    }
    page += `${page ? "\n" : ""}${row}`;
  }
  descriptions.push(page);
  return { embeds: descriptions.map((description, index) => index ? { description } : { ...head, description }) };
}
