import { marketDataLink } from "../market-data/attribution.js";
import type { ChaseService } from "../chase/service.js";
import type { Message } from "../fluxer/message.js";
import {
  ANSI, ansiBlock, ansiSigned, formatAmount, formatPercent, formatShortTime, resolveDisplayQuote, stripAnsi,
} from "../market-analytics/display.js";
import type { HistoryPeriod, MarketAnalytics } from "../market-analytics/service.js";
import type { CurrentLeague } from "../market-data/model.js";
import type { PriceCurrency } from "../market-data/quotes.js";
import { categoryHelp, marketCategory } from "./categories.js";
import { buildItemCard, label, quotedPrice, statusLabel } from "./item-card.js";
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
  quote?: PriceCurrency;
}

type ChaseCommands = Pick<ChaseService, "add" | "remove" | "list" | "trackedKeys">;

const topLimit = 10;
const moverPageSize = 16;
const isPeriod = (value: string): value is HistoryPeriod =>
  value === "24h" || value === "7d" || value === "30d" || value === "league";
const quoteSuffixes = new Map<string, PriceCurrency>([
  ["chaos", "chaos"],
  ["c", "chaos"],
  ["div", "divine"],
  ["divine", "divine"],
  ["ex", "exalted"],
  ["exalt", "exalted"],
  ["exalted", "exalted"],
]);

function stripQuoteSuffix(words: string[]): PriceCurrency | undefined {
  if (words.length < 2 || words.at(-2)?.toLowerCase() !== "in") return undefined;
  const resolved = quoteSuffixes.get(words.at(-1)!.toLowerCase());
  if (!resolved) return undefined;
  words.splice(-2, 2);
  return resolved;
}

const shortCoreName: Record<string, string> = {
  divine: "Divine Orb",
  chaos: "Chaos Orb",
  "perfect-chaos-orb": "Perfect Chaos",
  "perfect-exalted-orb": "Perfect Exalt",
  annul: "Annulment",
  mirror: "Mirror",
};

function cleanAnsiName(value: string, limit: number): string {
  const clean = stripAnsi(value)
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\p{Surrogate}/gu, "").replace(/@/g, "@\u200b").replace(/`/g, "'").replace(/\s+/gu, " ").trim();
  if (!clean) return "Unknown item";
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "")}…`;
}

export const marketCommandUsage = {
  help: "!poe help",
  rates: "!poe rates",
  price: "!poe price <name> [in chaos|div|ex]",
  movers: "!poe movers <category>",
  top: "!poe top <category>",
  history: "!poe history <name> [24h|7d|30d|league] [in chaos|div|ex]",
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
    `\`${usage.rates}\` — Show core exchange rates (including Divine in Chaos).`,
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
    return `${label(league.name, 100)} · Updated ${formatShortTime(now, this.options.timezone)}`;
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
    const exchange = this.analytics.exchangeRates(now);
    if (!exchange) return noLeague();
    const { rates, league } = exchange;
    const warnings: string[] = [];
    const rows = rates.map((rate) => {
      const name = rate.id === "divine-chaos" ? "Divine Orb (Chaos)" : shortCoreName[rate.id] ?? rate.name;
      const fresh = rate.displayStatus === "fresh" && rate.displayRate !== null;
      if (!fresh) {
        const status = statusLabel[rate.status];
        if (status) warnings.push(`${name}: ${status}`);
        return { name, price: "N/A", fresh: false, d6: "N/A", v6: null as number | null,
          d24: "N/A", v24: null as number | null, d7: "N/A", v7: null as number | null };
      }
      const price = formatAmount(rate.displayRate, rate.displayQuote);
      const c6 = rate.displayChanges.change6h;
      const c24 = rate.displayChanges.change24h;
      const c7 = rate.displayChanges.change7d;
      return {
        name, price, fresh: true,
        d6: c6 ? formatPercent(c6.percent, 1) : "N/A", v6: c6?.percent ?? null,
        d24: c24 ? formatPercent(c24.percent, 1) : "N/A", v24: c24?.percent ?? null,
        d7: c7 ? formatPercent(c7.percent, 1) : "N/A", v7: c7?.percent ?? null,
      };
    });
    const colName = Math.max("Currency".length, ...rows.map(r => r.name.length));
    const colPrice = Math.max("Price".length, ...rows.map(r => r.price.length));
    const col6 = Math.max("6h".length, ...rows.map(r => r.d6.length));
    const col24 = Math.max("24h".length, ...rows.map(r => r.d24.length));
    const lines = [
      `${ANSI.dim}${"Currency".padEnd(colName)}  ${"Price".padStart(colPrice)}  ${"6h".padEnd(col6)}  ${"24h".padEnd(col24)}  7d${ANSI.reset}`,
      ...rows.map((r) => {
        const priceCol = r.fresh
          ? `${ANSI.white}${r.price.padStart(colPrice)}${ANSI.reset}`
          : `${ANSI.dim}${r.price.padStart(colPrice)}${ANSI.reset}`;
        return `${r.name.padEnd(colName)}  ${priceCol}  ${ansiSigned(r.d6, r.v6, col6)}  ${ansiSigned(r.d24, r.v24, col24)}  ${ansiSigned(r.d7, r.v7)}`;
      }),
    ];
    return [{ embeds: [{
      title: "Core Exchange Rates",
      description: [
        ansiBlock(lines),
        ...(warnings.length ? [`> [!WARNING]\n> ${warnings.join(" · ")}`] : []),
        `-# ${label(league.name, 100)} · ${marketDataLink}`,
      ].join("\n"),
      color: this.options.colors.core_currency,
      footer: { text: `Updated ${formatShortTime(now, this.options.timezone)}` },
      timestamp: new Date(now).toISOString(),
    }] }];
  }

  private lookup(command: ItemOperation["command"], args: string, { user, channel, now }: Request): Message[] {
    this.selections.clear(user, channel);
    const words = args.split(" ");
    let quote = command === "price" || command === "history" ? stripQuoteSuffix(words) : undefined;
    const tail = words.at(-1)?.toLowerCase() ?? "";
    let period: HistoryPeriod = "7d";
    if (command === "history" && isPeriod(tail)) {
      period = tail;
      words.pop();
      if (!quote) quote = stripQuoteSuffix(words);
    } else if (command === "history" && /^\d+(?:m|h|d|w|y)$/i.test(tail)) {
      return invalid(command);
    }
    const query = words.join(" ");
    if (!query || query.length > MAX_QUERY_LENGTH) return invalid(command);

    const catalog = this.analytics.catalog(now);
    if (!catalog) return noLeague();
    const tracked = command === "chase remove" ? this.chase?.trackedKeys(catalog.league.generation) : undefined;
    const matches = searchMarketItems(catalog.items, query, tracked);
    const operation: ItemOperation = { command, period, ...(quote ? { quote } : {}) };
    if (!matches.length) return notice(tracked ? "No matching tracked item. Use `!poe chase list` to see the watchlist."
      : "No matching item in the current league. Try an item name or alias.");
    if (matches.length === 1) return this.show(matches[0]!.key, operation, catalog.league.generation, now);
    this.selections.set(user, channel, catalog.league.generation, operation, matches.map(item => item.key), now);
    return [{ embeds: [{
      title: "Multiple item matches",
      description: matches.map((item, index) => {
        const analysis = this.analytics.item(item.key, now, quote);
        const price = analysis ? quotedPrice(analysis, analysis.lastKnown) : "N/A";
        const status = analysis && statusLabel[quote ? analysis.displayStatus : analysis.status];
        return `${index + 1}. **${label(itemLabel(item), 115)}** · ${label(item.source, 60)} · ${price}` +
          (status ? ` · ${status}` : "");
      }).join("\n") + `\n\n-# Use \`!poe select <number>\` within five minutes · ${marketDataLink}`,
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
    const analysis = this.analytics.item(key, now, operation.quote);
    if (!analysis) return notice("That item variant is no longer in the current league. Repeat your item query.");
    const { period } = operation;
    const history = period === "7d"
      ? analysis.displayRange7d
      : this.analytics.history(key, period, now, analysis.displayQuote);
    return [buildItemCard(analysis, history, period, now, { ...this.options, showChaosEquivalent: !operation.quote })];
  }

  private ranking(command: "top" | "movers", args: string, now: number): Message[] {
    const category = marketCategory(args);
    if (!category) return invalid(command, true);
    const { group, title, matches, movementGroup } = category;
    const color = this.options.colors[group];
    if (command === "top") {
      const result = this.analytics.top(matches, topLimit, now);
      if (!result) return noLeague();
      if (!result.entries.length) {
        return [{ embeds: [{
          title: `Top ${title} by price`,
          color,
          description: `No fresh Div prices in this category.\n\n-# ${label(result.league.name, 100)} · ${marketDataLink}`,
          footer: { text: `Updated ${formatShortTime(now, this.options.timezone)}` },
        }] }];
      }
      const formatted = result.entries.map(({ item, current }, index) => {
        const displayQuote = resolveDisplayQuote(item.sourceId, item.group, "divine", current);
        const shown = formatAmount(current[displayQuote], displayQuote);
        return { rank: `${index + 1}.`, price: shown, name: cleanAnsiName(itemLabel(item), 100) };
      });
      const wRank = Math.max(...formatted.map(r => r.rank.length));
      const wPrice = Math.max(...formatted.map(r => r.price.length));
      const lines = formatted.map(r =>
        `${ANSI.dim}${r.rank.padEnd(wRank)}${ANSI.reset} ${ANSI.white}${r.price.padStart(wPrice)}${ANSI.reset}  ${r.name}`);
      return [{ embeds: [{
        title: `Top ${title} by price`,
        color,
        description: `${ansiBlock(lines)}\n-# ${label(result.league.name, 100)} · ${marketDataLink}`,
        footer: { text: `Updated ${formatShortTime(now, this.options.timezone)}` },
        timestamp: new Date(now).toISOString(),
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
        const slice = rows.slice(start, start + moverPageSize);
        let body: string;
        if (!slice.length) {
          body = "No eligible moves with fresh prices and 24h history.";
        } else {
          const formatted = slice.map(({ item, change }, index) => ({
            rank: `${start + index + 1}.`,
            pct: formatPercent(change.percent, 1),
            percent: change.percent,
            price: formatAmount(change.current.price, "divine"),
            name: cleanAnsiName(itemLabel(item), 85),
          }));
          const wRank = Math.max(...formatted.map(r => r.rank.length));
          const wPct = Math.max(...formatted.map(r => r.pct.length));
          const wPrice = Math.max(...formatted.map(r => r.price.length));
          const lines = formatted.map(r =>
            `${ANSI.dim}${r.rank.padEnd(wRank)}${ANSI.reset} ${ansiSigned(r.pct.padStart(wPct), r.percent)}  ` +
            `${ANSI.white}${r.price.padStart(wPrice)}${ANSI.reset}  ${r.name}`);
          body = ansiBlock(lines);
        }
        messages.push({ embeds: [{
          title: `${title} · 24h ${direction}${pages > 1 ? ` (${page + 1}/${pages})` : ""}`,
          color,
          description: `${body}\n-# ${label(result.league.name, 100)} · ${marketDataLink}`,
          footer: { text: `Updated ${formatShortTime(now, this.options.timezone)}` },
          timestamp: new Date(now).toISOString(),
        }] });
      }
    }
    return messages;
  }
}
