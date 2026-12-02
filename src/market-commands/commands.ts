import { marketDataLink } from "../market-data/attribution.js";
import type { ChaseService } from "../chase/service.js";
import type { Message } from "../fluxer/message.js";
import { formatCoreRate, formatTime } from "../market-analytics/display.js";
import type { HistoryPeriod, MarketAnalytics } from "../market-analytics/service.js";
import type { CurrentLeague } from "../market-data/model.js";
import { categoryHelp, marketCategory } from "./categories.js";
import { amount, buildItemCard, changeLabel, label, quotedPrice, statusLabel } from "./item-card.js";
import type { CardOptions } from "./item-card.js";
import { itemLabel, MarketSelections, MAX_QUERY_LENGTH, searchMarketItems } from "./search.js";

interface Request {
  user: string;
  channel: string;
  now: number;
}

interface ItemOperation {
  command: "price" | "history" | "chase add" | "chase remove";
  period: HistoryPeriod;
}

type ChaseCommands = Pick<ChaseService, "add" | "remove" | "list" | "trackedKeys">;

const topLimit = 10;
const moverPageSize = 16;
const isPeriod = (value: string): value is HistoryPeriod =>
  value === "24h" || value === "7d" || value === "30d" || value === "league";

export const marketCommandUsage = {
  help: "!poe help",
  rates: "!poe rates",
  price: "!poe price <name>",
  movers: "!poe movers <category>",
  top: "!poe top <category>",
  history: "!poe history <name> [24h|7d|30d|league]",
  "chase add": "!poe chase add <name>",
  "chase remove": "!poe chase remove <name>",
  "chase list": "!poe chase list",
  select: "!poe select <number>",
};
const usage = marketCommandUsage;

export const marketHelp: Message = { embeds: [{
  title: "PoE2 Economy Reporter",
  description: [
    `\`${usage.help}\` — Show this list.`,
    `\`${usage.rates}\` — Show the six core exchange rates.`,
    `\`${usage.price}\` — Show an item price and 7d chart.`,
    `\`${usage.movers}\` — Show eligible 24h gainers and losers.`,
    `\`${usage.top}\` — Show up to ${topLimit} items by price in Div.`,
    `\`${usage.history}\` — Show price history (default 7d).`,
    `\`${usage.select}\` — Choose one of your pending item matches.`,
  ].join("\n"),
  fields: [{ name: "Category aliases", value: categoryHelp },
    { name: "Item aliases", value: "div · ex" }],
}]};

const chaseHelp = {
  name: "Chase watchlist",
  value: `\`${usage["chase add"]}\` — Track an item variant.\n` +
    `\`${usage["chase remove"]}\` — Stop tracking a variant.\n` +
    `\`${usage["chase list"]}\` — Show the shared list and card links.`,
};

export function parseMarketCommand(content: string): { command: string; args: string } | null {
  const match = /^!poe(?:\s+([^\s]+)(?:\s+([\s\S]*))?)?$/i.exec(content.trim());
  return match ? { command: match[1]?.toLowerCase() ?? "", args: (match[2] ?? "").replace(/\s+/gu, " ").trim() } : null;
}

const notice = (content: string): Message[] => [{ content }];
const invalid = (command: keyof typeof usage, categories = false) =>
  notice(`Usage: \`${usage[command]}\`${categories ? `\nCategories: ${categoryHelp}` : ""}`);
const noLeague = () => notice("Market data is unavailable. No current league has been selected.");

export class MarketCommands {
  private readonly selections = new MarketSelections<ItemOperation>();

  constructor(private readonly analytics: MarketAnalytics, private readonly options: CardOptions,
    private readonly chase?: ChaseCommands) {}

  private help(): Message[] {
    if (!this.chase) return [marketHelp];
    const [embed] = marketHelp.embeds!;
    return [{ embeds: [{ ...embed, fields: [...embed!.fields!, chaseHelp] }] }];
  }

  run(command: string, args: string, request: Request): Message[] {
    switch (command) {
      case "": return this.help();
      case "help": return args ? invalid(command) : this.help();
      case "rates": return args ? invalid(command) : this.rates(request.now);
      case "top":
      case "movers": return this.ranking(command, args, request.now);
      case "price":
      case "history": return this.lookup(command, args, request);
      case "chase": return this.chaseCommand(args, request);
      case "select": return this.select(args, request);
      default: return notice("Unknown Market command. Use `!poe help` for available commands.");
    }
  }

  private context(league: CurrentLeague, now: number) {
    return `${label(league.name, 100)} · Updated ${formatTime(now, this.options.timezone)}`;
  }

  private chaseCommand(args: string, request: Request): Message[] {
    if (!this.chase) return notice("Chase is unavailable. The bot has no configured Chase channel.");
    const [action, ...words] = args.split(" ");
    const query = words.join(" ");
    switch (action?.toLowerCase()) {
      case "add": return this.lookup("chase add", query, request);
      case "remove": return this.lookup("chase remove", query, request);
      case "list": return query ? invalid("chase list") : [this.chase.list(request.now)];
      default: return notice(`Usage: \`${usage["chase add"]}\`, \`${usage["chase remove"]}\`, or \`${usage["chase list"]}\``);
    }
  }

  private rates(now: number): Message[] {
    const rates = this.analytics.coreRates(now);
    const league = this.analytics.league(now);
    if (!rates || !league) return noLeague();
    return [{ embeds: [{
      title: "Core Exchange Rates",
      description: marketDataLink,
      color: this.options.colors.core_currency,
      fields: rates.map(rate => ({
        name: rate.name,
        value: [`**${formatCoreRate(rate.id, rate.quote, rate.rate, rate.current?.divine)}**${rate.status === "fresh" ? "" : ` · 🟡 ${statusLabel[rate.status]}`}`,
          `6h ${changeLabel(rate.change6h)} · 24h ${changeLabel(rate.change24h)} · 7d ${changeLabel(rate.change7d)}`,
          rate.current && (rate.current.validatedAt === undefined ? formatTime(rate.current.at, this.options.timezone)
            : `Confirmed unchanged ${formatTime(rate.current.validatedAt, this.options.timezone)}`)].filter(Boolean).join("\n"),
        inline: true,
      })),
      footer: { text: this.context(league, now) },
    }] }];
  }

  private lookup(command: ItemOperation["command"], args: string, { user, channel, now }: Request): Message[] {
    this.selections.clear(user, channel);
    const words = args.split(" ");
    const tail = words.at(-1)?.toLowerCase() ?? "";
    let period: HistoryPeriod = "7d";
    if (command === "history" && isPeriod(tail)) {
      period = tail;
      words.pop();
    } else if (command === "history" && /^\d+(?:m|h|d|w|y)$/i.test(tail)) {
      return invalid(command);
    }
    const query = words.join(" ");
    if (!query || query.length > MAX_QUERY_LENGTH) return invalid(command);

    const catalog = this.analytics.catalog(now);
    if (!catalog) return noLeague();
    const tracked = command === "chase remove" ? this.chase?.trackedKeys(catalog.league.generation) : undefined;
    const matches = searchMarketItems(catalog.items, query, tracked);
    const operation = { command, period };
    if (!matches.length) return notice(tracked ? "No matching tracked item. Use `!poe chase list` to see the watchlist."
      : "No matching item in the current league. Try an item name or alias.");
    if (matches.length === 1) return this.show(matches[0]!.key, operation, catalog.league.generation, now);
    this.selections.set(user, channel, catalog.league.generation, operation, matches.map(item => item.key), now);
    return [{ embeds: [{
      title: "Multiple item matches",
      description: matches.map((item, index) => {
        const analysis = this.analytics.item(item.key, now);
        const price = analysis ? quotedPrice(analysis, analysis.lastKnown) : "N/A";
        const status = analysis && statusLabel[analysis.status];
        return `${index + 1}. ${label(itemLabel(item), 115)} · ${label(item.source, 60)} · ${price}` +
          (status ? ` · ${status}` : "");
      }).join("\n") + `\n\nUse \`!poe select <number>\` within five minutes.\n${marketDataLink}`,
      footer: { text: this.context(catalog.league, now) },
    }] }];
  }

  private select(args: string, { user, channel, now }: Request): Message[] {
    if (!/^[1-5]$/.test(args)) return invalid("select");
    const league = this.analytics.league(now);
    if (!league) return noLeague();
    const selected = this.selections.select(user, channel, league.generation, Number(args), now);
    if (!selected) return notice("No matching pending selection. Use an offered number or repeat your item query.");
    return this.show(selected.key, selected.operation, league.generation, now);
  }

  private show(key: string, operation: ItemOperation, generation: number, now: number): Message[] {
    if (operation.command === "chase add" && this.chase) return [this.chase.add(key, generation, now)];
    if (operation.command === "chase remove" && this.chase) return [this.chase.remove(key, generation, now)];
    const analysis = this.analytics.item(key, now);
    if (!analysis) return notice("That item variant is no longer in the current league. Repeat your item query.");
    const { period } = operation;
    const history = period === "7d" ? analysis.range7d : this.analytics.history(key, period, now);
    return [buildItemCard(analysis, history, period, now, this.options)];
  }

  private ranking(command: "top" | "movers", args: string, now: number): Message[] {
    const category = marketCategory(args);
    if (!category) return invalid(command, true);
    const { group, title, matches, movementGroup } = category;
    const color = this.options.colors[group];
    if (command === "top") {
      const result = this.analytics.top(matches, topLimit, now);
      if (!result) return noLeague();
      const rows = result.entries.map(({ item, price }, i) =>
        `${i + 1}. ${label(itemLabel(item), 100)} · **${amount(price, "divine")}**`,
      ).join("\n") || "No fresh Div prices in this category.";
      return [{ embeds: [{
        title: `Top ${title} by price`,
        color,
        description: `${rows}\n\n${marketDataLink}`,
        footer: { text: this.context(result.league, now) },
      }] }];
    }
    if (!movementGroup) return notice("Daily has no Boss Fragment movement ranking. Use `!poe top boss` for prices.");
    const result = this.analytics.movers(movementGroup, matches, now);
    if (!result) return noLeague();
    const messages: Message[] = [];
    for (const [direction, rows] of [["Gainers", result.gainers], ["Losers", result.losers]] as const) {
      const pages = Math.max(1, Math.ceil(rows.length / moverPageSize));
      for (let page = 0; page < pages; page++) {
        const start = page * moverPageSize;
        const description = rows.slice(start, start + moverPageSize).map(({ item, change }, index) =>
          `${start + index + 1}. ${label(itemLabel(item), 85)} · ${changeLabel(change)} · ${amount(change.current.price, "divine")}`,
        ).join("\n") || "No eligible moves with fresh prices and 24h history.";
        messages.push({ embeds: [{
          title: `${title} · 24h ${direction}${pages > 1 ? ` (${page + 1}/${pages})` : ""}`,
          color,
          description: `${description}\n\n${marketDataLink}`,
          footer: { text: this.context(result.league, now) },
        }] });
      }
    }
    return messages;
  }
}
