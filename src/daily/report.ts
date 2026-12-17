import { marketDataLink } from "../market-data/attribution.js";
import {
  ANSI, ansiBlock, ansiSigned, formatAmount, formatPercent, formatShortTime, formatSigned, formatTime, stripAnsi,
} from "../market-analytics/display.js";
import type { PriceChange } from "../market-analytics/prices.js";
import type { DailyAnalysis, ExchangeRateRow } from "../market-analytics/service.js";
import type { MovementGroup } from "../market-analytics/config.js";
import type { BossFragment } from "../market-analytics/ranking.js";
import type { MarketGroup } from "../market-data/model.js";
import { coreCurrencies } from "../market-data/taxonomy.js";
import { safeText, validateMessage } from "../fluxer/message.js";
import type { Message, RichEmbed } from "../fluxer/message.js";

export interface DailyReportOptions {
  timezone: string;
  colors: Readonly<Record<MarketGroup, number>>;
}

const markerRoom = 96;
const movementTitle: Record<MovementGroup, string> = {
  currency_movers: "Currency Movers", socketables: "Socketables", crafting: "Crafting Currency",
  lineage_supports: "Lineage Supports", popular_uniques: "Popular Uniques",
};

const shortCoreName: Record<string, string> = {
  divine: "Divine Orb",
  chaos: "Chaos Orb",
  "perfect-chaos-orb": "Perfect Chaos",
  "perfect-exalted-orb": "Perfect Exalt",
  annul: "Annulment",
  mirror: "Mirror",
};

function text(value: string, limit: number): string {
  const clean = stripAnsi(value)
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\p{Surrogate}/gu, "").replace(/@/g, "@\u200b").replace(/`/g, "'").replace(/\s+/gu, " ").trim();
  if (!clean) return "Unknown item";
  if (clean.length <= limit) return clean;
  const prefix = clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "");
  return `${prefix}…`;
}

function itemName(item: { name: string; variant: string | null }): string {
  if (!item.variant) return text(item.name, 90);
  const variant = text(item.variant, 34);
  const name = text(item.name, Math.max(12, 86 - variant.length));
  return `${name} — ${variant}`;
}

function reportContext(data: DailyAnalysis, now: number, timezone: string, status: string): string {
  const fresh = data.sourceFreshness.filter(({ status }) => status === "fresh");
  const observations = fresh.length ? fresh : data.sourceFreshness;
  const latest = observations.reduce((max, source) =>
    source.latestObservationAt === null ? max : Math.max(max, source.latestObservationAt), 0);
  const observationLabel = fresh.length ? "observed" : latest ? "last observation (stale/unavailable)" : "observed";
  const observed = latest ? formatShortTime(latest, timezone) : "none";
  const validated = fresh.reduce((max, source) =>
    source.freshnessAt !== null && source.latestObservationAt !== null && source.freshnessAt > source.latestObservationAt
      ? Math.max(max, source.freshnessAt) : max, 0);
  const warmup = warmupLine(data);
  return [
    `-# ${[safeText(data.league.name), marketDataLink, status, warmup].filter(Boolean).join(" · ")}`,
    `-# ${[`${observationLabel} ${observed}`, validated ? `unchanged confirmed ${formatShortTime(validated, timezone)}` : "",
      `updated ${formatShortTime(now, timezone)}`].filter(Boolean).join(" · ")}`,
  ].join("\n");
}

function warmupLine(data: DailyAnalysis): string | undefined {
  if (data.warmup.state !== "known" || data.warmup.leagueDay === null || data.warmup.leagueDay > 7) return undefined;
  return `Warmup · ${data.warmup.phase} · league day ${data.warmup.leagueDay}`;
}

function sourceStatus(data: DailyAnalysis): string {
  const failed = data.sourceFreshness.filter(({ status }) => status === "unavailable" || status === "no_observation");
  const stale = data.sourceFreshness.filter(({ status }) => status === "stale");
  if (!failed.length && !stale.length) return "all sources fresh";
  const labels = [failed.length ? `${failed.length} unavailable` : "", stale.length ? `${stale.length} stale` : ""]
    .filter(Boolean).join(", ");
  return `🟡 ${labels}`;
}

function categoryWarning(data: DailyAnalysis, group: MarketGroup): string[] {
  const status = data.groupStatus[group]!;
  const warnings: string[] = [];
  if (status.unavailableSources.length)
    warnings.push(`🟡 Unavailable source: ${status.unavailableSources.join(", ")}`);
  if (status.staleSources.length)
    warnings.push(`🟡 Stale source: ${status.staleSources.join(", ")}`);
  if (status.missingHistory) warnings.push(`🟡 Insufficient 24h history: ${status.missingHistory}`);
  if (status.missingRates) warnings.push(`🟡 Missing exchange rates: ${status.missingRates}`);
  return warnings;
}

function warningFooter(data: DailyAnalysis, group: MarketGroup): Pick<RichEmbed, "footer"> {
  const warnings = categoryWarning(data, group);
  return warnings.length ? { footer: { text: warnings.join(" · ") } } : {};
}

function splitLines(lines: string[], max = 3200): string[][] {
  const result: string[][] = [];
  let chunk: string[] = [];
  let length = 0;
  for (const line of lines) {
    if (chunk.length && length + line.length + 1 > max) {
      result.push(chunk); chunk = []; length = 0;
    }
    chunk.push(line); length += line.length + 1;
  }
  if (chunk.length || !result.length) result.push(chunk);
  return result;
}

function movementSection(title: string, lines: string[]): string {
  return lines.length ? `**${title}**\n${ansiBlock(lines)}` : "";
}

function movementEmbeds(group: MovementGroup, data: DailyAnalysis, options: DailyReportOptions): RichEmbed[] {
  const { gainers, losers } = data.movers[group];
  const all = [...gainers, ...losers];
  const base = { color: options.colors[group], ...warningFooter(data, group) };
  if (!all.length) return [{ ...base, title: movementTitle[group],
    description: base.footer ? "No qualifying rows from available data" : "No significant market movements" }];

  const formatted = all.map(({ item, change }) => ({
    pct: formatPercent(change.percent, 1),
    percent: change.percent,
    price: formatAmount(change.current.price, "divine"),
    name: itemName(item),
  }));
  const wPct = Math.max(...formatted.map((r) => r.pct.length));
  const wPrice = Math.max(...formatted.map((r) => r.price.length));
  const rows = formatted.map((r) =>
    `${ansiSigned(r.pct.padStart(wPct), r.percent)}  ${ANSI.white}${r.price.padStart(wPrice)}${ANSI.reset}  ${r.name}`);

  let offset = 0;
  return splitLines(rows).map((lines, index) => {
    const gainCount = Math.max(0, gainers.length - offset);
    offset += lines.length;
    return {
      ...base, title: `${movementTitle[group]}${index ? ` · ${index + 1}` : ""}`,
      description: [
        movementSection("▲ Gainers · 24h", lines.slice(0, gainCount)),
        movementSection("▼ Losers · 24h", lines.slice(gainCount)),
      ].filter(Boolean).join("\n"),
    };
  });
}

function formatCoreDelta(change: PriceChange | null | undefined): { text: string; value: number | null } {
  if (!change || !Number.isFinite(change.percent) || !Number.isFinite(change.absolute)) {
    return { text: "N/A", value: null };
  }
  return {
    text: `${formatPercent(change.percent, 1)}(${formatSigned(change.absolute)})`,
    value: change.absolute,
  };
}

function resolveCoreDisplay(currency: { id: string; name: string }, rate: ExchangeRateRow | undefined) {
  if (rate?.displayStatus !== "fresh" || rate.displayRate === null) {
    return {
      name: shortCoreName[currency.id] ?? currency.name,
      price: "N/A",
      fresh: false,
      d24: { text: "N/A", value: null as number | null },
      d7: { text: "N/A", value: null as number | null },
    };
  }
  const price = formatAmount(rate.displayRate, rate.displayQuote);
  const c24 = rate.displayChanges.change24h;
  const c7 = rate.displayChanges.change7d;
  return {
    name: shortCoreName[currency.id] ?? currency.name,
    price,
    fresh: true,
    d24: formatCoreDelta(c24),
    d7: formatCoreDelta(c7),
  };
}

function currencyEmbed(data: DailyAnalysis, options: DailyReportOptions): RichEmbed[] {
  const rows = coreCurrencies.flatMap((currency) => {
    const coreRow = resolveCoreDisplay(currency, data.coreRates.find(({ id }) => id === currency.id));
    if (currency.id !== "divine" || !data.divineChaosRate) return [coreRow];
    return [coreRow, resolveCoreDisplay({ id: "divine-chaos", name: "Divine Orb (Chaos)" }, data.divineChaosRate)];
  });
  const colName = Math.max("Currency".length, ...rows.map((r) => r.name.length));
  const colPrice = Math.max("Price".length, ...rows.map((r) => r.price.length));
  const col24 = Math.max("24h".length, ...rows.map((r) => r.d24.text.length));
  const header = `${ANSI.dim}${"Currency".padEnd(colName)}  ${"Price".padStart(colPrice)}  ${"24h".padEnd(col24)}  7d${ANSI.reset}`;
  const lines = [
    header,
    ...rows.map((r) => {
      const priceCol = r.fresh
        ? `${ANSI.white}${r.price.padStart(colPrice)}${ANSI.reset}`
        : `${ANSI.dim}${r.price.padStart(colPrice)}${ANSI.reset}`;
      return `${r.name.padEnd(colName)}  ${priceCol}  ${ansiSigned(r.d24.text, r.d24.value, col24)}  ${ansiSigned(r.d7.text, r.d7.value)}`;
    }),
  ];
  return [{
    title: "Currency Exchange",
    color: options.colors.core_currency,
    description: ansiBlock(lines),
    ...warningFooter(data, "core_currency"),
  }];
}

function bossEmbeds(rows: readonly BossFragment[], data: DailyAnalysis, options: DailyReportOptions): RichEmbed[] {
  const base = { color: options.colors.boss_fragments, ...warningFooter(data, "boss_fragments") };
  if (!rows.length) {
    return [{
      ...base,
      title: "Boss Fragments",
      description: categoryWarning(data, "boss_fragments").length
        ? "No eligible boss fragments in available data" : "No eligible boss fragments available",
    }];
  }
  const formatted = rows.map(({ item, current, change24h, turnoverDivine }, index) => ({
    rank: `${index + 1}.`,
    price: formatAmount(current.divine, "divine"),
    pct: change24h ? formatPercent(change24h.percent, 1) : "N/A",
    percent: change24h?.percent ?? null,
    vol: `Vol ${formatAmount(turnoverDivine, "divine")}`,
    name: itemName(item),
  }));
  const wRank = Math.max(...formatted.map((r) => r.rank.length));
  const wPrice = Math.max(...formatted.map((r) => r.price.length));
  const wPct = Math.max(...formatted.map((r) => r.pct.length));
  const wVol = Math.max(...formatted.map((r) => r.vol.length));
  const lines = formatted.map((r) =>
    `${ANSI.dim}${r.rank.padEnd(wRank)}${ANSI.reset} ${ANSI.white}${r.price.padStart(wPrice)}${ANSI.reset}  ` +
    `${ansiSigned(r.pct.padStart(wPct), r.percent)}  ${ANSI.dim}${r.vol.padEnd(wVol)}${ANSI.reset}  ${r.name}`);
  return splitLines(lines).map((chunk, index) => ({
    ...base,
    title: `Boss Fragments${index ? ` · ${index + 1}` : ""}`,
    description: ansiBlock(chunk),
  }));
}

function validateWithMarker(message: Message): void {
  // Delivery appends "Reporter delivery " and its persisted nonce to the first footer.
  const [first, ...rest] = message.embeds ?? [];
  const marked = first ? { ...message, embeds: [{ ...first,
    footer: { text: `${first.footer?.text ?? ""} · ${"x".repeat(markerRoom)}` } }, ...rest] }
    : { ...message, content: `${message.content ?? ""}\n${"x".repeat(markerRoom)}` };
  validateMessage(marked);
}

function packTheme(title: string, context: string, embeds: RichEmbed[]): Message[] {
  const messages: Message[] = [];
  let current: RichEmbed[] = [];
  const flush = () => {
    if (!current.length) return;
    const message = { content: `### ${title}`, embeds: current };
    validateWithMarker(message);
    messages.push(message);
    current = [];
  };
  for (const embed of embeds) {
    const candidate = { embeds: [...current, embed] };
    try {
      validateWithMarker(candidate);
      current.push(embed);
    } catch (error) {
      if (!current.length) throw Error(`Daily ${title} embed exceeds Fluxer payload limits: ${(error as Error).message}`);
      flush();
      validateWithMarker({ embeds: [embed] });
      current.push(embed);
    }
  }
  flush();
  return messages.map((message, index) => ({ ...message,
    content: `### ${title}${messages.length > 1 ? ` · continued ${index + 1}/${messages.length}` : ""}\n${context}` }));
}

/** Build validated, marker-safe native embed messages for the scheduled Daily report. */
export function buildDailyReport(analysis: DailyAnalysis | null, now: number,
  options: DailyReportOptions): Message[] {
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid Daily report time");
  // Validate timezone eagerly; invalid configuration must not create an unrenderable report.
  formatTime(now, options.timezone);
  if (!analysis) {
    const failure: Message = { content: `🟡 Daily report unavailable: no current league has been selected · ${marketDataLink} · updated ${formatTime(now, options.timezone)}.` };
    validateWithMarker(failure);
    return [failure];
  }
  const noFreshSources = analysis.sourceFreshness.length > 0 &&
    analysis.sourceFreshness.every(({ status }) => status !== "fresh");
  if (noFreshSources) {
    const unavailable = analysis.sourceFreshness.filter(({ status }) => status === "unavailable" || status === "no_observation").length;
    const stale = analysis.sourceFreshness.filter(({ status }) => status === "stale").length;
    const detail = [unavailable ? `${unavailable} unavailable` : "", stale ? `${stale} stale` : ""]
      .filter(Boolean).join(", ");
    const lastObserved = analysis.sourceFreshness.reduce((max, source) =>
      source.latestObservationAt === null ? max : Math.max(max, source.latestObservationAt), 0);
    const observation = lastObserved ? ` Last observation: ${formatTime(lastObserved, options.timezone)}.` : "";
    const failure: Message = { content: text(`🟡 Daily report has no fresh market sources for ${analysis.league.name}: ${detail} · ${marketDataLink}.${observation} Updated ${formatTime(now, options.timezone)}.`, 500) };
    validateWithMarker(failure);
    return [failure];
  }

  const groups = [
    { title: "Currency Overview", embeds: [ ...currencyEmbed(analysis, options),
      ...movementEmbeds("currency_movers", analysis, options) ] },
    { title: "Crafting & Upgrades", embeds: [ ...movementEmbeds("socketables", analysis, options),
      ...movementEmbeds("crafting", analysis, options), ...movementEmbeds("lineage_supports", analysis, options) ] },
    { title: "Equipment & Bossing", embeds: [ ...movementEmbeds("popular_uniques", analysis, options),
      ...bossEmbeds(analysis.bossFragments, analysis, options) ] },
  ];
  const context = reportContext(analysis, now, options.timezone, sourceStatus(analysis));
  const messages = groups.flatMap(({ title, embeds }) => packTheme(title, context, embeds));
  // Ensure defaults remain exactly the agreed three thematic messages.
  if (messages.length < 3) throw Error("Daily theme packing lost a required message group");
  for (const message of messages) validateWithMarker(message);
  return messages;
}
