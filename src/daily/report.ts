import type { DailyAnalysis } from "../market-analytics/service.js";
import type { MovementGroup } from "../market-analytics/config.js";
import type { BossFragment, Movement } from "../market-analytics/ranking.js";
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

function display(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  return value !== 0 && Math.abs(value) < 0.5 * 10 ** -digits
    ? value.toExponential(2) : value.toFixed(digits).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

function signed(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  return `${value > 0 ? "+" : ""}${display(value, digits)}`;
}

function text(value: string, limit: number): string {
  const clean = value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\p{Surrogate}/gu, "�").replace(/@/g, "@\u200b").replace(/`/g, "'").replace(/\s+/gu, " ").trim();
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

function formatTime(time: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "short", day: "2-digit",
    hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(new Date(time));
}

function reportContext(data: DailyAnalysis, now: number, timezone: string, sourceStatus: string): string {
  const fresh = data.sourceFreshness.filter(({ status }) => status === "fresh");
  const observations = fresh.length ? fresh : data.sourceFreshness;
  const latest = observations.reduce((max, source) =>
    source.latestObservationAt === null ? max : Math.max(max, source.latestObservationAt), 0);
  const observationLabel = fresh.length ? "observed" : latest ? "last observation (stale/unavailable)" : "observed";
  const observed = latest ? formatTime(latest, timezone) : "none";
  const warmup = warmupLine(data);
  return [
    [safeText(data.league.name), "poe.ninja", sourceStatus, warmup].filter(Boolean).join(" · "),
    `${observationLabel} ${observed} · updated ${formatTime(now, timezone)}`,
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

function changeLabel(value: number | null | undefined, digits: number, unit: string): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  const direction = value > 0 ? "🟢 " : value < 0 ? "🔴 " : "";
  return `${direction}${signed(value, digits)}${unit}`;
}

function movementLine(movement: Movement): string {
  const { item, change } = movement;
  const name = itemName(item);
  return `${`${signed(change.percent, 1)}%`.padStart(6)} | ${`${display(change.current.price)} Div`.padStart(8)} | ${name}`;
}

function splitLines(lines: string[], max = 3400): string[][] {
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
  return lines.length ? `**${title}**\n\`\`\`text\n${lines.join("\n")}\n\`\`\`` : "";
}

function movementEmbeds(group: MovementGroup, data: DailyAnalysis, options: DailyReportOptions): RichEmbed[] {
  const { gainers, losers } = data.movers[group];
  const rows = [...gainers, ...losers].map(movementLine);
  const base = { color: options.colors[group], ...warningFooter(data, group) };
  if (!rows.length) return [{ ...base, title: movementTitle[group],
    description: base.footer ? "No qualifying rows from available data" : "No significant market movements" }];

  let offset = 0;
  return splitLines(rows).map((lines, index) => {
    const gainCount = Math.max(0, gainers.length - offset);
    offset += lines.length;
    return {
      ...base, title: `${movementTitle[group]}${index ? ` · ${index + 1}` : ""}`,
      description: [movementSection("🟢 Gainers · 24h", lines.slice(0, gainCount)),
        movementSection("🔴 Losers · 24h", lines.slice(gainCount))].filter(Boolean).join("\n"),
    };
  });
}

function currencyEmbed(data: DailyAnalysis, options: DailyReportOptions): RichEmbed[] {
  const fields = coreCurrencies.map((currency) => {
    const rate = data.coreRates.find(({ id }) => id === currency.id);
    const quoteName = currency.quote === "exalted" ? "Ex" : "Div";
    const fresh = rate?.status === "fresh" && rate.rate !== null;
    const current = fresh ? `${display(rate.rate, 3)} ${quoteName}` : "N/A";
    const day = changeLabel(fresh ? rate.change24h?.absolute : null, 3, ` ${quoteName}`);
    const week = changeLabel(fresh ? rate.change7d?.absolute : null, 3, ` ${quoteName}`);
    return { name: currency.name, value: `**${current}**\n24h ${day}\n7d ${week}`, inline: true };
  });
  return [{ title: "Currency Exchange", color: options.colors.core_currency,
    fields, ...warningFooter(data, "core_currency") }];
}

function bossEmbeds(rows: readonly BossFragment[], data: DailyAnalysis, options: DailyReportOptions): RichEmbed[] {
  const entries = rows.map(({ item, current, change24h, turnoverDivine }, index) =>
    `**${index + 1} · ${safeText(itemName(item))}** · ${display(current.divine)} Div · 24h ${changeLabel(change24h?.percent, 1, "%")}\nTurnover ${display(turnoverDivine)} Div`);
  if (!entries.length) entries.push(categoryWarning(data, "boss_fragments").length
    ? "No eligible boss fragments in available data" : "No eligible boss fragments available");
  return splitLines(entries).map((chunk, index) => ({
    title: `Boss Fragments${index ? ` · ${index + 1}` : ""}`, description: chunk.join("\n\n"),
    color: options.colors.boss_fragments, ...warningFooter(data, "boss_fragments"),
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
    const message = { content: `**${title}**`, embeds: current };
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
    content: `**${title}${messages.length > 1 ? ` · continued ${index + 1}/${messages.length}` : ""}**\n${context}` }));
}

/** Build validated, marker-safe native embed messages for the scheduled Daily report. */
export function buildDailyReport(analysis: DailyAnalysis | null, now: number,
  options: DailyReportOptions): Message[] {
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid Daily report time");
  // Validate timezone eagerly; invalid configuration must not create an unrenderable report.
  formatTime(now, options.timezone);
  if (!analysis) {
    const failure: Message = { content: `🟡 Daily report unavailable: no current league has been selected · poe.ninja · updated ${formatTime(now, options.timezone)}.` };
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
    const failure: Message = { content: text(`🟡 Daily report has no fresh market sources for ${analysis.league.name}: ${detail} · poe.ninja.${observation} Updated ${formatTime(now, options.timezone)}.`, 500) };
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
