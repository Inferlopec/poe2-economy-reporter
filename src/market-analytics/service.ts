import { HOUR, positive } from "../shared.js";
import { observationTime, sampleFreshnessAt, unchangedEvidenceAt } from "../market-data/evidence.js";
import { marketHour } from "../market-data/model.js";
import type { MarketConfig } from "../market-data/config.js";
import type { CurrentLeague, MarketGroup, MarketItem, MarketSource, SourceHealth } from "../market-data/model.js";
import type { PriceCurrency, PriceQuote } from "../market-data/quotes.js";
import type { MarketStore, StoredObservation } from "../market-data/store.js";
import { coreCurrencies, dailyGroupsForSource } from "../market-data/taxonomy.js";
import { resolveDisplayQuote } from "./display.js";
import { movementGroups } from "./config.js";
import type { AnalyticsConfig, MovementGroup } from "./config.js";
import { historyPointHour, point, referenceChange, referenceToleranceMs, summarizeHistory, valueObservation } from "./prices.js";
import type { PriceChange, PriceHistory, PricePoint, ValuedObservation } from "./prices.js";
import { eligibility, eligibleActivity, rankBossFragments, rankDailyMovers } from "./ranking.js";
import type { BossFragment, Movement, MovementRanking } from "./ranking.js";
import { leagueWarmup } from "./warmup.js";
import type { Warmup } from "./warmup.js";

const periods = { "24h": 24, "7d": 168, "30d": 720 } as const;
export type HistoryPeriod = keyof typeof periods | "league";
export type PriceStatus =
  | "fresh" | "stale" | "source_unavailable" | "missing_from_latest"
  | "no_observation" | "no_price" | "missing_rate";

interface CurrentPrice {
  status: PriceStatus;
  current: ValuedObservation | null;
}

interface Comparisons {
  change6h: PriceChange | null;
  change24h: PriceChange | null;
  change7d: PriceChange | null;
}

export interface ItemAnalysis<Q extends PriceCurrency = PriceQuote> extends CurrentPrice, Comparisons {
  league: CurrentLeague;
  item: MarketItem;
  quote: PriceQuote;
  displayQuote: Q;
  /** Current price status in the denomination selected for display. */
  displayStatus: PriceStatus;
  displayChange6h: PriceChange | null;
  displayChange24h: PriceChange | null;
  displayChange7d: PriceChange | null;
  lastKnown: ValuedObservation | null;
  range7d: PriceHistory;
  displayRange7d: PriceHistory;
}

export interface ExchangeRateRow {
  id: string;
  name: string;
  status: PriceStatus;
  displayQuote: PriceCurrency;
  displayStatus: PriceStatus;
  displayRate: number | null;
  displayChanges: Comparisons;
}

export interface CoreRate extends CurrentPrice, Comparisons {
  id: string;
  name: string;
  quote: PriceQuote;
  rate: number | null;
  /** Display denomination and values use rates from the current sample. */
  displayQuote: PriceQuote;
  displayStatus: PriceStatus;
  displayRate: number | null;
  displayChanges: Comparisons;
}

export interface DailyAnalysis {
  league: CurrentLeague;
  warmup: Warmup;
  coreRates: CoreRate[];
  divineChaosRate: ExchangeRateRow;
  movers: Record<MovementGroup, MovementRanking>;
  bossFragments: BossFragment[];
  sources: (MarketSource & { health: SourceHealth | null })[];
  /** Coverage metadata for presentation; rankings and existing consumers are unchanged. */
  sourceFreshness: DailySourceFreshness[];
  groupStatus: Record<MarketGroup, DailyGroupStatus>;
}

export interface DailySourceFreshness {
  source: MarketSource;
  health: SourceHealth | null;
  latestObservationAt: number | null;
  freshnessAt: number | null;
  ageMs: number | null;
  status: "fresh" | "stale" | "unavailable" | "no_observation";
}

export interface DailyGroupStatus {
  sources: string[];
  unavailableSources: string[];
  staleSources: string[];
  missingHistory: number;
  missingRates: number;
  latestObservationAt: number | null;
}

const emptyGroupStatus = (): DailyGroupStatus => ({ sources: [], unavailableSources: [], staleSources: [],
  missingHistory: 0, missingRates: 0, latestObservationAt: null });

const currency: MarketSource = { type: "Currency", family: "exchange" };
const requiredQuote = (item: MarketItem): PriceQuote =>
  item.group === "core_currency" ? coreCurrencies.find(({ id }) => id === item.sourceId)?.quote ?? "divine" : "divine";

function hasPrice(value: ValuedObservation | null, quote?: PriceCurrency): value is ValuedObservation {
  if (value === null) return false;
  return quote ? value[quote] !== null : value.divine !== null || value.exalted !== null;
}

export function currentLeagueWarmup(league: CurrentLeague, now: number, config: AnalyticsConfig): Warmup {
  return leagueWarmup(league.id,
    { leagueId: league.id, at: league.selectedAt }, now, config.warmup);
}

export function warmupPhaseStart(league: CurrentLeague, warmup: Warmup, config: AnalyticsConfig): number {
  if (warmup.phase === null) return league.selectedAt;
  const phaseAge = warmup.phase === "launch" ? 0
    : warmup.phase === "early" ? config.warmup.launchHours
      : warmup.phase === "stabilization" ? config.warmup.earlyUntilHours
        : config.warmup.stabilizationUntilHours;
  return league.selectedAt + phaseAge * HOUR;
}

export interface AlertObservation {
  item: MarketItem;
  current: ValuedObservation;
  change6h: PriceChange | null;
  activity: ValuedObservation["activity"];
  referenceActivity?: ValuedObservation["activity"];
}

export interface AlertSnapshot {
  league: CurrentLeague;
  warmup: Warmup;
  observations: AlertObservation[];
}

class AnalyticsRead {
  private readonly rates = new Map<number, ReadonlyMap<string, number>>();

  constructor(
    private readonly store: MarketStore, readonly league: CurrentLeague, readonly now: number,
    private readonly config: AnalyticsConfig,
  ) {}

  private value(raw: StoredObservation, validatedAt?: number): ValuedObservation | null {
    if (raw.fetchedAt > this.now) return null;
    let rates = this.rates.get(raw.sampleId);
    if (!rates) {
      rates = this.store.sampleRates(this.league, raw.sampleId);
      this.rates.set(raw.sampleId, rates);
    }
    return valueObservation(raw, rates, this.config.maxAgeMs, validatedAt);
  }

  health({ type, family }: MarketSource) {
    return this.store.sourceHealth(type, family, this.now);
  }

  current(
    raw: StoredObservation | undefined, health: SourceHealth | null, quote: PriceCurrency,
  ): CurrentPrice {
    if (health?.status === "unavailable") return { status: "source_unavailable", current: null };
    if (health?.status === "stale") return { status: "stale", current: null };
    if (!raw) return { status: health?.lastChangedAt != null ? "missing_from_latest" : "no_observation", current: null };
    const validatedAt = health ? unchangedEvidenceAt(health, raw) : undefined;
    const value = this.value(raw, validatedAt);
    if (!value || this.now - (validatedAt ?? sampleFreshnessAt(raw)) > this.config.maxAgeMs)
      return { status: "stale", current: null };
    const status = !positive(raw.price) ? "no_price" : value[quote] === null ? "missing_rate" : "fresh";
    return { status, current: value };
  }

  sourceFreshness(source: MarketSource, health: SourceHealth | null): DailySourceFreshness {
    const [raw] = this.latest(source);
    const latestObservationAt = raw ? observationTime(raw) : null;
    const validatedAt = health && raw ? unchangedEvidenceAt(health, raw) : undefined;
    const freshnessAt = validatedAt ?? (raw ? sampleFreshnessAt(raw) : null);
    const ageMs = freshnessAt === null ? null : Math.max(0, this.now - freshnessAt);
    const status = health?.status === "unavailable" ? "unavailable"
      : health?.status === "stale" ? "stale"
      : !raw ? "no_observation"
      : !this.value(raw, validatedAt) || ageMs! > this.config.maxAgeMs ? "stale" : "fresh";
    return { source, health, latestObservationAt, freshnessAt, ageMs, status };
  }

  latest(source: MarketSource, key?: string) {
    return this.store.latestSourceObservations(this.league, source, this.now, key);
  }

  lastKnown(key: string, quote?: PriceCurrency): ValuedObservation | null {
    const filter = quote ?? "any_quote";
    let to = marketHour(this.now);
    for (const raw of this.store.itemObservationsNewestFirst(this.league, key, this.now, filter)) {
      if (raw.hour + 1 <= to) {
        for (const { sample, validatedAt } of this.store.validatedHistory(this.league, key, raw.hour + 1, to, this.now, true, filter)) {
          const confirmed = this.value(sample, validatedAt);
          if (hasPrice(confirmed, quote)) return confirmed;
        }
      }
      const value = this.value(raw);
      if (hasPrice(value, quote)) return value;
      to = raw.hour;
    }
    return null;
  }

  movement(item: MarketItem, current: ValuedObservation): Movement | null | undefined {
    const minimum = eligibility(item, this.config);
    const { activity } = current;
    if (!minimum || !item.group || item.group === "core_currency" || !activity ||
        !eligibleActivity(item.group, activity, minimum.minActivity)) return undefined;
    const change = this.comparison(current, "divine", 24);
    return change ? { item, change, activity } : null;
  }

  comparison(value: ValuedObservation | null, quote: PriceCurrency, hours: number, earliestAt = 0) {
    const current = point(value, quote);
    if (!current || current.at < earliestAt) return null;
    const target = current.at - hours * HOUR;
    if (target + referenceToleranceMs < earliestAt) return null;
    // The hourly cycle may finish a request across the next hour boundary.
    const from = Math.max(0, marketHour(Math.max(earliestAt, target - referenceToleranceMs)) - 1);
    const to = Math.min(marketHour(this.now),
      marketHour(target + referenceToleranceMs + this.config.maxAgeMs));
    return referenceChange(current, this.points(current.observation.key, quote, from, to, earliestAt), hours * HOUR);
  }

  private *points(key: string, quote: PriceCurrency, from: number, to: number, earliestAt = 0): IterableIterator<PricePoint> {
    for (const raw of this.store.history(this.league, key, from, to, quote)) {
      const priced = point(this.value(raw), quote);
      if (priced && priced.at >= earliestAt) yield priced;
    }
    for (const { sample, validatedAt } of this.store.validatedHistory(this.league, key, from, to, this.now, false, quote)) {
      const priced = point(this.value(sample, validatedAt), quote);
      if (priced && priced.at >= earliestAt) yield priced;
    }
  }

  history(key: string, quote: PriceCurrency, period: HistoryPeriod): PriceHistory {
    const toHour = marketHour(this.now);
    if (period === "league") {
      const points = [...this.points(key, quote, 0, toHour)];
      // Current-league history begins with the oldest priced observation available to this item.
      const from = points.reduce((earliest, p) => Math.min(earliest, historyPointHour(p)), toHour);
      return summarizeHistory(points, quote, from, toHour);
    }
    const fromAt = Math.max(0, this.now - periods[period] * HOUR);
    const fromHour = marketHour(fromAt);
    return summarizeHistory(this.points(key, quote, fromHour, toHour), quote, fromHour, toHour);
  }

  comparisons(value: ValuedObservation | null, quote: PriceCurrency): Comparisons {
    return {
      change6h: this.comparison(value, quote, 6),
      change24h: this.comparison(value, quote, 24),
      change7d: this.comparison(value, quote, 168),
    };
  }

  referenceActivity(reference: PricePoint): ValuedObservation["activity"] {
    const validatedAt = reference.timeBasis === "revalidated" ? reference.at : undefined;
    return this.value(reference.observation, validatedAt)?.activity ?? null;
  }

  coreRates(
    health = this.health(currency),
    observations: Iterable<StoredObservation> = this.latest(currency),
  ): CoreRate[] {
    const latest = new Map([...observations].map((raw) => [raw.sourceId, raw]));
    return coreCurrencies.map((core) => {
      const current = this.current(latest.get(core.id), health, core.quote);
      const displayQuote = resolveDisplayQuote(core.id, "core_currency", core.quote, current.current);
      const displayRate = current.current?.[displayQuote] ?? null;
      const displayStatus = positive(displayRate) ? "fresh" : current.status;
      const canonicalChanges = this.comparisons(current.current, core.quote);
      const displayChanges = displayQuote === core.quote
        ? canonicalChanges : this.comparisons(current.current, displayQuote);
      return { ...core, ...current, ...canonicalChanges,
        rate: current.current?.[core.quote] ?? null,
        displayQuote, displayStatus, displayRate, displayChanges };
    });
  }

  divineChaosRate(
    health = this.health(currency),
    observations: Iterable<StoredObservation> = this.latest(currency),
  ): ExchangeRateRow {
    const divine = [...observations].find(({ sourceId }) => sourceId === "divine");
    const { status, current } = this.current(divine, health, "chaos");
    return {
      id: "divine-chaos",
      name: "Divine Orb (Chaos)",
      status,
      displayQuote: "chaos",
      displayStatus: status,
      displayRate: current?.chaos ?? null,
      displayChanges: this.comparisons(current, "chaos"),
    };
  }

  exchangeRates() {
    const health = this.health(currency);
    const observations = [...this.latest(currency)];
    const pair = this.divineChaosRate(health, observations);
    const rates: ExchangeRateRow[] = this.coreRates(health, observations)
      .flatMap(rate => rate.id === "divine" ? [rate, pair] : [rate]);
    return { league: this.league, rates };
  }
}

/** Shared transport-independent reads for Daily, Market, Chase and Alerts. */
export class MarketAnalytics {
  constructor(private readonly store: MarketStore, private readonly config: MarketConfig) {}

  private read<T>(now: number, action: (read: AnalyticsRead) => T): T | null {
    if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid market analysis time");
    return this.store.readCurrent((league) => now < league.selectedAt ? null
      : action(new AnalyticsRead(this.store, league, now, this.config.analytics)));
  }

  coreRates(now = Date.now()): CoreRate[] | null {
    return this.read(now, (read) => read.coreRates());
  }

  exchangeRates(now = Date.now()) {
    return this.read(now, (read) => read.exchangeRates());
  }

  league(now = Date.now()) {
    return this.read(now, ({ league }) => league);
  }

  catalog(now = Date.now()) {
    return this.read(now, ({ league }) => ({ league, items: this.store.catalog(league) }));
  }

  private *currentPrices(read: AnalyticsRead, matches: (item: MarketItem) => boolean) {
    const items = new Map(this.store.catalog(read.league).filter(matches).map(item => [item.key, item]));
    for (const source of this.config.sources) {
      const health = read.health(source);
      if (health?.status === "unavailable" || health?.status === "stale") continue;
      for (const raw of read.latest(source)) {
        const item = items.get(raw.key);
        if (!item) continue;
        const { current } = read.current(raw, health, "divine");
        if (current && current.divine !== null) yield { item, current, price: current.divine };
      }
    }
  }

  top(matches: (item: MarketItem) => boolean, limit: number, now = Date.now()) {
    return this.read(now, read => ({
      league: read.league,
      entries: [...this.currentPrices(read, matches)].sort((a, b) =>
        b.price - a.price || (a.item.key < b.item.key ? -1 : a.item.key > b.item.key ? 1 : 0),
      ).slice(0, limit),
    }));
  }

  movers(group: MovementGroup, matches: (item: MarketItem) => boolean, now = Date.now()) {
    return this.read(now, read => {
      const candidates: Movement[] = [];
      for (const { item, current } of this.currentPrices(read, item => item.group === group && matches(item))) {
        const movement = read.movement(item, current);
        if (movement) candidates.push(movement);
      }
      return { league: read.league, ...rankDailyMovers(group, candidates, this.config.analytics) };
    });
  }

  item(key: string, now?: number): ItemAnalysis<PriceQuote> | null;
  item(key: string, now: number, quoteOverride: PriceCurrency | undefined): ItemAnalysis<PriceCurrency> | null;
  item(key: string, now = Date.now(), quoteOverride?: PriceCurrency): ItemAnalysis<PriceCurrency> | null {
    return this.read(now, (read) => {
      const item = this.store.item(read.league, key);
      if (!item) return null;
      const source = { type: item.source, family: item.family };
      const quote = requiredQuote(item);
      const [raw] = read.latest(source, key);
      const current = read.current(raw, read.health(source), quote);
      const lastKnown = hasPrice(current.current, quoteOverride) ? current.current : read.lastKnown(key, quoteOverride);
      const comparisons = read.comparisons(current.current, quote);
      const range7d = read.history(key, quote, "7d");
      const displayQuote = quoteOverride ?? resolveDisplayQuote(item.sourceId, item.group, quote, lastKnown);
      const displayHasCurrent = positive(current.current?.[displayQuote]);
      const displayStatus = displayHasCurrent ? "fresh"
        : quoteOverride && current.status === "fresh" ? "missing_rate" : current.status;
      const displayValue = displayHasCurrent ? current.current : null;
      const displayComparisons = read.comparisons(displayValue, displayQuote);
      const displayRange7d = displayQuote === quote ? range7d : read.history(key, displayQuote, "7d");
      return {
        league: read.league, item, quote, displayQuote, displayStatus, ...current, ...comparisons,
        displayChange6h: displayComparisons.change6h,
        displayChange24h: displayComparisons.change24h,
        displayChange7d: displayComparisons.change7d,
        lastKnown, range7d, displayRange7d,
      };
    });
  }

  history(key: string, period: HistoryPeriod, now = Date.now(), quoteOverride?: PriceCurrency): PriceHistory | null {
    return this.read(now, (read) => {
      const item = this.store.item(read.league, key);
      return item ? read.history(key, quoteOverride ?? requiredQuote(item), period) : null;
    });
  }

  daily(now = Date.now()): DailyAnalysis | null {
    const config = this.config.analytics;
    return this.read(now, (read) => {
      const catalog = new Map(this.store.catalog(read.league).map((item) => [item.key, item]));
      const sources = this.config.sources.map((source) => ({ ...source, health: read.health(source) }));
      const sourceFreshness = sources.map(({ type, family, health }) => read.sourceFreshness({ type, family }, health));
      const groupStatus = Object.fromEntries(([
        "core_currency", "currency_movers", "socketables", "crafting", "lineage_supports", "popular_uniques", "boss_fragments",
      ] as MarketGroup[]).map((group) => [group, emptyGroupStatus()])) as Record<MarketGroup, DailyGroupStatus>;
      for (const source of sourceFreshness) for (const group of dailyGroupsForSource(source.source.type)) {
        const status = groupStatus[group]!;
        status.sources.push(source.source.type);
        if (source.status === "unavailable" || source.status === "no_observation") status.unavailableSources.push(source.source.type);
        if (source.status === "stale") status.staleSources.push(source.source.type);
        if (source.latestObservationAt !== null)
          status.latestObservationAt = Math.max(status.latestObservationAt ?? 0, source.latestObservationAt);
      }
      const candidates = new Map<MovementGroup, Movement[]>(movementGroups.map((g) => [g, []]));
      const fragments: BossFragment[] = [];
      for (const source of sources) {
        if (source.health?.status === "unavailable" || source.health?.status === "stale") continue;
        for (const raw of read.latest(source)) {
          const item = catalog.get(raw.key);
          if (!item?.group || item.group === "core_currency") continue;
          const priced = read.current(raw, source.health, "divine");
          const { current } = priced;
          const groupStatusValue = groupStatus[item.group]!;
          if (priced.status === "missing_rate") groupStatusValue.missingRates++;
          if (!current || !point(current, "divine") || !current.activity) continue;
          const activity = current.activity;
          if (item.group === "boss_fragments") {
            if (activity.kind !== "turnover") continue;
            const change24h = read.comparison(current, "divine", 24);
            if (!change24h) groupStatusValue.missingHistory++;
            fragments.push({ item, current, turnoverDivine: activity.value, change24h });
          } else {
            const movement = read.movement(item, current);
            if (movement) candidates.get(item.group)!.push(movement);
            else if (movement === null) groupStatusValue.missingHistory++;
          }
        }
      }
      const movers = Object.fromEntries(movementGroups.map((group) =>
        [group, rankDailyMovers(group, candidates.get(group)!, config)],
      )) as DailyAnalysis["movers"];
      const coreStatus = groupStatus.core_currency!;
      const currencyHealth = read.health(currency);
      const currencyObservations = [...read.latest(currency)];
      const coreRates = read.coreRates(currencyHealth, currencyObservations);
      const divineChaosRate = read.divineChaosRate(currencyHealth, currencyObservations);
      for (const rate of [...coreRates, divineChaosRate]) {
        if (rate.displayStatus === "missing_rate") coreStatus.missingRates++;
        if (rate.displayStatus === "fresh" && !rate.displayChanges.change24h) coreStatus.missingHistory++;
      }
      return { league: read.league, warmup: currentLeagueWarmup(read.league, now, config),
        coreRates, divineChaosRate, movers, bossFragments: rankBossFragments(fragments, config.bossFragmentsLimit),
        sources, sourceFreshness, groupStatus };
    });
  }

  alertSnapshot(now = Date.now()): AlertSnapshot | null {
    const config = this.config.analytics;
    return this.read(now, (read) => {
      const warmup = currentLeagueWarmup(read.league, now, config);
      if (this.store.isBetweenLeagues(now)) return { league: read.league, warmup, observations: [] };
      const phaseStart = warmupPhaseStart(read.league, warmup, config);
      const catalog = new Map(this.store.catalog(read.league).map((item) => [item.key, item]));
      const observations: AlertObservation[] = [];
      for (const source of this.config.sources) {
        const health = read.health(source);
        if (health?.status === "unavailable" || health?.status === "stale") continue;
        for (const raw of read.latest(source)) {
          const item = catalog.get(raw.key);
          if (!item || item.group === null) continue;
          const quote = requiredQuote(item);
          const { current } = read.current(raw, health, quote);
          if (!current || !point(current, quote)) continue;
          const change6h = read.comparison(current, quote, 6, phaseStart);
          const referenceActivity = change6h ? read.referenceActivity(change6h.reference) : null;
          observations.push({item, current, change6h, activity: current.activity, referenceActivity});
        }
      }
      return {league: read.league, warmup, observations};
    });
  }
}
