import { marketDataLink } from "../market-data/attribution.js";
import { messageLimits } from "../fluxer/message.js";
import type { Message, RichEmbed } from "../fluxer/message.js";
import { formatShortTime } from "../market-analytics/display.js";
import type { PriceHistory } from "../market-analytics/prices.js";
import type { ItemAnalysis, PriceStatus } from "../market-analytics/service.js";
import type { CurrentLeague, MarketItem } from "../market-data/model.js";
import { buildItemCard, changeLabel, label, quotedPrice, statusLabel } from "../market-commands/item-card.js";
import type { CardOptions } from "../market-commands/item-card.js";
import { itemLabel } from "../market-commands/search.js";
import type { ChaseEntry } from "./store.js";

const trackingStatus: Record<PriceStatus, string> = {
  ...statusLabel,
  fresh: "Tracking active",
  missing_from_latest: "Unavailable",
};

export function buildChaseCard(
  entry: ChaseEntry, item: ItemAnalysis, history: PriceHistory | null, now: number, options: CardOptions,
  retainedCoverage?: string,
): Message {
  const baselines = { divine: entry.baselineDivine, exalted: entry.baselineExalted };
  const displayQuote = item.displayQuote;
  const alternate = displayQuote === "divine" ? "exalted" : "divine";
  const quote = baselines[displayQuote] === null && baselines[alternate] !== null ? alternate : displayQuote;
  const baseline = baselines[quote];
  const current = item.lastKnown?.[quote] ?? null;
  const absolute = current === null || baseline === null ? null : current - baseline;
  const percent = absolute === null || baseline === null || baseline === 0 ? null : absolute / baseline * 100;
  return buildItemCard(
    item,
    history,
    "7d",
    now,
    { ...options, showChaosEquivalent: true },
    retainedCoverage,
    label(itemLabel(item.item), 115),
    {
      baselineAt: entry.baselineAt,
      baseline,
      quote,
      percent: percent !== null && Number.isFinite(percent) ? percent : null,
      absolute: absolute !== null && Number.isFinite(absolute) ? absolute : null,
      ...(item.displayStatus === "fresh" ? { activeLabel: "Tracking active" } : {}),
    },
  );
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
    text: `${league ? `${label(league.name, 100)} · ` : ""}Updated ${formatShortTime(now, timezone)}`,
  };
  const head: RichEmbed = { title, footer, timestamp: new Date(now).toISOString(), ...(indexLink ? {url: indexLink} : {}) };
  if (!items.length) return { embeds: [{ ...head, description: "The shared watchlist is empty. In the Market channel, use " +
    "`!poe chase add <name>` to track an item, `!poe chase remove <name>` to stop tracking it, " +
    `or \`!poe chase list\` to view the list.\n\n-# ${marketDataLink}` }] };

  const rows = items.map(({ analysis: item, link }) => {
    const state = item.displayStatus === "fresh" ? "" : ` · ${trackingStatus[item.displayStatus]}`;
    const priceText = quotedPrice(item, item.lastKnown);
    return {
      item: item.item,
      link,
      tail: ` · **${priceText}** · ${changeLabel(item.displayChange24h)}${state}` +
        (link ? "" : " · Card pending"),
    };
  });
  const attributionLine = `-# ${league ? `${label(league.name, 100)} · ` : ""}${marketDataLink}`;
  // Reserve space for the ownership marker and split unusually long rows across embeds in the same index message.
  const fixed = title.length + footer.text.length + attributionLine.length + 120 +
    rows.reduce((total, row) => total + row.tail.length + (row.link?.length ?? 0) + 10, 0);
  const nameLimit = Math.max(12, Math.min(115, Math.floor((messageLimits.embedTextTotal - fixed) / (rows.length * 2))));
  const descriptions: string[] = [];
  let page = "";
  for (const { item, link, tail } of rows) {
    const itemTitle = indexLabel(item, nameLimit);
    const row = `${link ? `[${itemTitle}](${link})` : `**${itemTitle}**`}${tail}`;
    const extra = descriptions.length === 0 ? attributionLine.length + 2 : 0;
    if (page && page.length + row.length + 1 + extra > messageLimits.description) {
      descriptions.push(page);
      page = "";
    }
    page += `${page ? "\n" : ""}${row}`;
  }
  if (page) descriptions.push(page);
  const lastIndex = descriptions.length - 1;
  if (lastIndex >= 0 && descriptions[lastIndex]!.length + attributionLine.length + 2 <= messageLimits.description) {
    descriptions[lastIndex] = `${descriptions[lastIndex]}\n\n${attributionLine}`;
  } else {
    descriptions.push(attributionLine);
  }
  return { embeds: descriptions.map((description, index) => index ? { description } : { ...head, description }) };
}
