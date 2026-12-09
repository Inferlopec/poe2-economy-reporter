import type { AlertMovementSettings, AlertPriceGroup } from "../alerts/config.js";
import { buildPriceAlertMessage } from "../alerts/presentation.js";
import { rankPriceSignals } from "../alerts/signals.js";
import type { AlertSignal, AlertSignalType } from "../alerts/signals.js";
import type { AlertOutcomeKind, AlertOutcomeRow, AlertType } from "../alerts/store.js";
import { DailySchedule } from "../daily/schedule.js";
import { messageLimits } from "../fluxer/message.js";
import { movementGroups } from "../market-analytics/config.js";
import type { MovementGroup } from "../market-analytics/config.js";
import { referenceToleranceMs } from "../market-analytics/prices.js";
import type { Activity, PriceChange, PricePoint, TimeBasis } from "../market-analytics/prices.js";
import { alertThresholdExceedance, eligibility, eligibleActivity, eligiblePrice } from "../market-analytics/ranking.js";
import { currentLeagueWarmup, warmupPhaseStart } from "../market-analytics/service.js";
import { leagueWarmup } from "../market-analytics/warmup.js";
import type { Warmup } from "../market-analytics/warmup.js";
import type { MarketConfig } from "../market-data/config.js";
import { observationTime, sampleFreshnessAt, unchangedEvidenceAt } from "../market-data/evidence.js";
import { marketHour } from "../market-data/model.js";
import type { CurrentLeague, MarketGroup, MarketItem, SourceHealth } from "../market-data/model.js";
import { toQuote } from "../market-data/quotes.js";
import type { PriceQuote } from "../market-data/quotes.js";
import type { CalibrationSample, MarketStore, StoredObservation } from "../market-data/store.js";
import { coreCurrencies } from "../market-data/taxonomy.js";
import { HOUR, positive } from "../shared.js";

const REPORT_SCHEMA_VERSION = 1;
const SCALES_6H = [0.75, 1.0, 1.25, 1.5, 2.0] as const;
const SCALES_24H = [1.5, 2.0, 2.5] as const;
const MAX_RECENT_OUTCOMES = 50;
const MAX_SIMULATION_EXAMPLES = 20;
const LOOKBACK_HOURS = 26;
const ANTI_ECHO_MS = 25 * HOUR;
const COOLDOWN_24H_MS = 24 * HOUR;

export interface QuantileSummary {
  count: number;
  min: number | null;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export interface CalibrationReportOptions {
  days?: number;
  databaseBytes?: number;
  walBytes?: number;
  onReplayOutcome?: (result: CalibrationReplayOutcome) => void;
}

export interface CalibrationReplayOutcome {
  scale: number;
  hour: number;
  signalKey: string;
  outcome: "sent" | "unknown" | "estimated_send" | "cooldown" | "quota" | "message_limit";
}

interface CooldownTimingCounts {
  delivered: number;
  attempted: number;
  estimated: number;
}

export interface CalibrationExample6h {
  at: string;
  localDay: string;
  leagueDay: number | null;
  phase: string;
  group: MarketGroup;
  type: AlertType;
  itemName: string;
  variant: string | null;
  direction: -1 | 1;
  quote: PriceQuote;
  prevPrice: number;
  currPrice: number;
  percent: number;
  absolute: number;
  activityKind: "turnover" | "listings" | null;
  activityValue: number | null;
}

export interface CalibrationExample24h extends CalibrationExample6h {
  max6hInLast24h: number | null;
}

export interface CalibrationReport {
  reportSchemaVersion: number;
  generatedAt: string;
  timezone: string;
  league: {
    id: string;
    name: string;
    generation: number;
    selectedAt: string;
    startAt: string | null;
    leagueDay: number | null;
    warmupPhase: string | null;
  } | null;
  storage: {
    schemaVersion: number;
    databaseBytes: number;
    walBytes: number;
  };
  window?: {
    daysRequested: number | null;
    fromHour: number;
    toHour: number;
    fromAt: string;
    toAt: string;
    totalHours: number;
  };
  config?: {
    maxAgeHours: number;
    daily: MarketConfig["daily"] & {
      bossFragmentsLimit: number;
      movers: MarketConfig["analytics"]["movers"];
      socketableOverrides: Record<string, MarketConfig["analytics"]["movers"]["socketables"]>;
    };
    alerts: {
      enabled: boolean;
      dailyBudgets: MarketConfig["alerts"]["dailyBudgets"];
      bossFragmentsLimit: number;
      groups: Record<AlertPriceGroup, { minPercent: number; minAbsolute: number; cooldownHours: number }>;
      socketableOverrides: Record<string, { minPercent: number; minAbsolute: number; cooldownHours: number }>;
    };
    warmup: MarketConfig["analytics"]["warmup"];
  };
  collectionHealth?: Array<{
    source: string;
    family: string;
    hoursObserved: number;
    changed: number;
    unchanged: number;
    stale: number;
    unavailable: number;
    missingHours: number;
  }>;
  actualAlertOutcomes?: {
    available: boolean;
    totalConfirmed: number;
    byPhaseAndGroup: Array<{
      phase: string;
      group: string;
      type: AlertType;
      total: number;
      counts: Partial<Record<AlertOutcomeKind, number>>;
    }>;
    byLocalDay: {
      daysWithConfirmed: number;
      currencyMessagesPerDay: QuantileSummary;
      itemMessagesPerDay: QuantileSummary;
      currencyDaysAtQuota: number;
      itemDaysAtQuota: number;
    } | null;
    recentSamples: Array<{
      at: string;
      localDay: string;
      phase: string;
      type: AlertType;
      group: string;
      itemName: string;
      variant: string | null;
      direction: -1 | 1;
      quote: PriceQuote;
      prevPrice: number;
      currPrice: number;
      percent: number;
      absolute: number;
      activityKind: "turnover" | "listings" | null;
      activityValue: number | null;
      outcome: AlertOutcomeKind;
    }>;
  };
  alertSimulation?: {
    cycleTrackingFromHour: number | null;
    grid6h: Array<{
      scale: number;
      totalConfirmed: number;
      totalFired: number;
      totalMessages: number;
      cooldownTiming: CooldownTimingCounts;
      byPhaseAndGroup: Array<{ phase: string; group: MarketGroup; confirmed: number; fired: number }>;
      quotaPressure: {
        daysEvaluated: number;
        currencyMessagesPerDay: QuantileSummary;
        itemMessagesPerDay: QuantileSummary;
        currencyDaysOverBudget: number;
        itemDaysOverBudget: number;
      };
      topExamples: CalibrationExample6h[];
    }>;
    blindSpot24h: Array<{
      scaleOf6hThreshold: number;
      antiEchoHours: number;
      totalConfirmed: number;
      totalFired: number;
      byPhaseAndGroup: Array<{ phase: string; group: MarketGroup; confirmed: number; fired: number }>;
      topExamples: CalibrationExample24h[];
    }>;
  };
  dailyCalibration?: {
    daysEvaluated: number;
    byGroup: Record<MovementGroup, {
      configuredLimit: number;
      gainersPerDay: QuantileSummary;
      losersPerDay: QuantileSummary;
      emptyDays: number;
      cappedGainerDays: number;
      cappedLoserDays: number;
      nearMissSingleGate: {
        onlyPrice: number;
        onlyActivity: number;
        onlyPercent: number;
        onlyAbsolute: number;
      };
    }>;
  };
  bossFragments?: {
    hoursEvaluated: number;
    shortlistLimit: number;
    top5ChurnRate: number;
    fragments: Array<{
      itemName: string;
      sourceId: string;
      hoursFresh: number;
      hoursInTop5: number;
      shareInTop5: number;
      turnoverDivine: QuantileSummary;
    }>;
  };
}

interface SampleMeta {
  validBase: boolean;
  validUnvalidated: boolean;
  at: number;
  freshnessAt: number;
  timeBasis: TimeBasis;
  divineRate: number | undefined;
  exaltedRate: number | undefined;
}

interface CompactPoint {
  hour: number;
  observationHour: number;
  at: number;
  price: number;
  divine: number | null;
  timeBasis: TimeBasis | "revalidated";
  sampleId: number;
}

interface CompactChange {
  current: CompactPoint;
  reference: CompactPoint;
  percent: number;
  absolute: number;
}

interface ConfirmationState {
  hour: number;
  phase: string;
  direction: -1 | 1;
  observedAt: number;
}

interface ItemSimState {
  window: CompactPoint[];
  priors6h: Array<ConfirmationState | null>;
  priors24h: Array<ConfirmationState | null>;
  lastFired24h: Array<number | null>;
  lastBase6hConfirmedAt: number | null;
  rolling6h: Array<{ at: number; absPercent: number }>;
}

interface SimBucket {
  phase: string;
  group: MarketGroup;
  confirmed: number;
  fired: number;
}

interface CompactConfirmed6h {
  itemId: number;
  item: MarketItem;
  group: MarketGroup;
  type: AlertSignalType;
  phase: string;
  leagueDay: number | null;
  direction: -1 | 1;
  priority: number;
  minPercent: number;
  minAbsolute: number;
  cooldownMs: number;
  change: CompactChange;
  activity: Activity | null;
}

const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const atLeast = (value: number, minimum: number, scale = value) =>
  value >= minimum || minimum - value <= Number.EPSILON * scale;

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function quantiles(values: readonly number[]): QuantileSummary {
  if (!values.length) return { count: 0, min: null, p50: null, p95: null, max: null };
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]!;
  return {
    count: sorted.length,
    min: round(sorted[0]!),
    p50: round(pick(0.5)),
    p95: round(pick(0.95)),
    max: round(sorted[sorted.length - 1]!),
  };
}

function requiredQuote(item: MarketItem): PriceQuote {
  return item.group === "core_currency"
    ? coreCurrencies.find(({ id }) => id === item.sourceId)?.quote ?? "divine"
    : "divine";
}

function alertSettings(config: MarketConfig["alerts"], item: MarketItem): AlertMovementSettings {
  if (item.group === "core_currency") return config.groups.currency_rate;
  if (item.group === "socketables") return config.socketableOverrides.get(item.source) ?? config.groups.socketables;
  return config.groups[item.group as Exclude<MarketGroup, "core_currency">];
}

function phaseOf(warmup: Warmup): string {
  return warmup.phase ?? warmup.state;
}

function buildSampleMeta(sample: CalibrationSample, maxAgeMs: number): SampleMeta {
  const { fetchedAt, cacheAgeSeconds, httpDate } = sample;
  const cacheAge = typeof cacheAgeSeconds === "number" && Number.isSafeInteger(cacheAgeSeconds) &&
    cacheAgeSeconds >= 0 ? cacheAgeSeconds : null;
  const at = observationTime({ sourceObservedAt: null, fetchedAt, cacheAgeSeconds: cacheAge });
  const freshnessAt = sampleFreshnessAt({ sourceObservedAt: null, fetchedAt, cacheAgeSeconds: cacheAge, httpDate });
  const validBase = Number.isFinite(fetchedAt) && Number.isFinite(at) && at >= 0 && at <= fetchedAt;
  return {
    validBase,
    validUnvalidated: validBase && fetchedAt - freshnessAt <= maxAgeMs,
    at,
    freshnessAt,
    timeBasis: cacheAge !== null ? "cache_age" : "first_retrieval",
    divineRate: sample.divineRate ?? undefined,
    exaltedRate: sample.exaltedRate ?? undefined,
  };
}

function valueRowCompact(
  item: MarketItem,
  sample: CalibrationSample,
  meta: SampleMeta,
  price: number | null,
  activity: number | null,
  quote: PriceQuote,
  hour: number,
  validatedAt?: number,
): { point: CompactPoint; activity: Activity | null; freshnessAt: number } | null {
  if (validatedAt === undefined ? !meta.validUnvalidated : !meta.validBase) return null;
  const divine = positive(price) ? toQuote(price, sample.priceUnit, "divine", meta.divineRate) : null;
  const pointPrice = quote === "divine"
    ? divine
    : (positive(price) ? toQuote(price, sample.priceUnit, "exalted", meta.exaltedRate) : null);
  if (!positive(pointPrice)) return null;

  let normalizedActivity: Activity | null = null;
  if (item.family === "stash") {
    if (activity !== null && Number.isSafeInteger(activity) && activity >= 0) {
      normalizedActivity = { kind: "listings", value: activity };
    }
  } else if (activity !== null) {
    const turnover = toQuote(activity, sample.priceUnit, "divine", meta.divineRate);
    if (turnover !== null) normalizedActivity = { kind: "turnover", value: turnover };
  }

  return {
    point: {
      hour,
      observationHour: sample.hour,
      at: validatedAt ?? meta.at,
      price: pointPrice,
      divine: quote === "exalted" && divine !== null ? divine : null,
      timeBasis: validatedAt === undefined ? meta.timeBasis : "revalidated",
      sampleId: sample.id,
    },
    activity: normalizedActivity,
    freshnessAt: validatedAt ?? meta.freshnessAt,
  };
}

function referenceChangeCompact(
  current: CompactPoint, history: readonly CompactPoint[], windowMs: number, earliestAt: number,
): CompactChange | null {
  if (!positive(windowMs) || !Number.isFinite(current.at) || !positive(current.price) || current.at < earliestAt) {
    return null;
  }
  const target = current.at - windowMs;
  if (target + referenceToleranceMs < earliestAt) return null;
  let best: CompactPoint | null = null;
  let distance = referenceToleranceMs;
  for (const candidate of history) {
    if (candidate.at < earliestAt || !positive(candidate.price) ||
        !Number.isFinite(candidate.at) || candidate.at >= current.at)
      continue;
    const delta = Math.abs(candidate.at - target);
    if (delta > distance) continue;
    if (!best || delta < distance || candidate.at < best.at ||
        (candidate.at === best.at && candidate.observationHour < best.observationHour)) {
      best = candidate;
      distance = delta;
    }
  }
  if (!best) return null;
  const absolute = current.price - best.price;
  const percent = absolute / best.price * 100;
  return Number.isFinite(percent) ? { current, reference: best, absolute, percent } : null;
}

function toStoredObservation(
  league: CurrentLeague, item: MarketItem, sample: CalibrationSample, price: number | null, activity: number | null,
): StoredObservation {
  return {
    leagueId: league.id,
    leagueGeneration: league.generation,
    key: item.key,
    source: item.source,
    family: item.family,
    sourceId: item.sourceId,
    hour: sample.hour,
    sampleId: sample.id,
    sourceObservedAt: null,
    fetchedAt: sample.fetchedAt,
    httpDate: sample.httpDate,
    cacheAgeSeconds: sample.cacheAgeSeconds,
    etag: sample.etag,
    snapshotFingerprint: sample.fingerprint,
    price,
    priceUnit: sample.priceUnit,
    activity,
    activityKind: item.family === "stash" ? "listings" : "turnover",
    activityUnit: item.family === "stash" ? "count" : sample.priceUnit,
  };
}

function toPricePoint(
  league: CurrentLeague,
  item: MarketItem,
  quote: PriceQuote,
  pt: CompactPoint,
  sample: CalibrationSample,
): PricePoint {
  return {
    observation: toStoredObservation(league, item, sample, null, null),
    at: pt.at,
    timeBasis: pt.timeBasis,
    quote,
    price: pt.price,
    ...(quote === "exalted" && pt.divine !== null ? { divine: pt.divine } : {}),
  };
}

function toRankSignal(entry: CompactConfirmed6h, league: CurrentLeague): AlertSignal {
  const quote = entry.type === "currency_rate" ? requiredQuote(entry.item) : "divine";
  const observation = { key: entry.item.key, leagueId: league.id, leagueGeneration: league.generation } as StoredObservation;
  return {
    key: entry.item.key,
    group: entry.group,
    item: entry.item,
    change: {
      current: {
        observation,
        at: entry.change.current.at,
        timeBasis: entry.change.current.timeBasis,
        quote,
        price: entry.change.current.price,
      },
      reference: {
        observation,
        at: entry.change.reference.at,
        timeBasis: entry.change.reference.timeBasis,
        quote,
        price: entry.change.reference.price,
      },
      percent: entry.change.percent,
      absolute: entry.change.absolute,
    },
    activity: entry.activity,
    direction: entry.direction,
    priority: entry.priority,
    minPercent: entry.minPercent,
    minAbsolute: entry.minAbsolute,
    cooldownMs: entry.cooldownMs,
    observedAt: entry.change.current.at,
    type: entry.type,
  };
}

function materializeAlertSignal(
  entry: CompactConfirmed6h,
  league: CurrentLeague,
  sampleForId: (id: number) => CalibrationSample,
): AlertSignal {
  const quote = entry.type === "currency_rate" ? requiredQuote(entry.item) : "divine";
  const currentSample = sampleForId(entry.change.current.sampleId);
  const referenceSample = sampleForId(entry.change.reference.sampleId);
  const change: PriceChange = {
    current: toPricePoint(league, entry.item, quote, entry.change.current, currentSample),
    reference: toPricePoint(league, entry.item, quote, entry.change.reference, referenceSample),
    percent: entry.change.percent,
    absolute: entry.change.absolute,
  };
  return {
    key: entry.item.key,
    group: entry.group,
    item: entry.item,
    change,
    activity: entry.activity,
    direction: entry.direction,
    priority: entry.priority,
    minPercent: entry.minPercent,
    minAbsolute: entry.minAbsolute,
    cooldownMs: entry.cooldownMs,
    observedAt: entry.change.current.at,
    type: entry.type,
  };
}

function pushTopExample<T extends { percent: number; at: string; itemName: string; variant: string | null }>(
  list: T[], entry: T, limit: number,
): void {
  list.push(entry);
  list.sort((a, b) => Math.abs(b.percent) - Math.abs(a.percent) ||
    lexical(b.at, a.at) || lexical(a.itemName, b.itemName) || lexical(a.variant ?? "", b.variant ?? ""));
  if (list.length > limit) list.length = limit;
}

function formatIso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function buildDailySlots(config: MarketConfig["daily"], fromAt: number, now: number) {
  const schedule = new DailySchedule(config);
  const slots: Array<{ day: string; at: number }> = [];
  const seenDays = new Set<string>();
  for (let cursor = fromAt; cursor <= now; cursor += 12 * HOUR) {
    const slot = schedule.current(cursor);
    if (!seenDays.has(slot.day) && slot.scheduledAt >= fromAt && slot.scheduledAt <= now) {
      seenDays.add(slot.day);
      slots.push({ day: slot.day, at: slot.scheduledAt });
    }
  }
  const endSlot = schedule.current(now);
  if (!seenDays.has(endSlot.day) && endSlot.scheduledAt >= fromAt && endSlot.scheduledAt <= now) {
    slots.push({ day: endSlot.day, at: endSlot.scheduledAt });
  }
  slots.sort((a, b) => a.at - b.at);
  return slots;
}

function summarizeOutcomes(
  rows: readonly AlertOutcomeRow[] | null,
  fromHour: number,
  toHour: number,
  dailyBudgets: MarketConfig["alerts"]["dailyBudgets"],
): NonNullable<CalibrationReport["actualAlertOutcomes"]> {
  if (!rows) {
    return { available: false, totalConfirmed: 0, byPhaseAndGroup: [], byLocalDay: null, recentSamples: [] };
  }
  const inWindow = rows.filter((row) => row.hour >= fromHour && row.hour <= toHour);
  const byBucket = new Map<string, {
    phase: string; group: string; type: AlertType; total: number; counts: Partial<Record<AlertOutcomeKind, number>>;
  }>();
  const days = new Map<string, { currencyMessages: Set<string>; itemMessages: Set<string> }>();
  for (const row of inWindow) {
    const key = `${row.phase}\0${row.marketGroup}\0${row.type}`;
    let bucket = byBucket.get(key);
    if (!bucket) {
      bucket = { phase: row.phase, group: row.marketGroup, type: row.type, total: 0, counts: {} };
      byBucket.set(key, bucket);
    }
    bucket.total++;
    bucket.counts[row.outcome] = (bucket.counts[row.outcome] ?? 0) + 1;

    let dayStats = days.get(row.day);
    if (!dayStats) {
      dayStats = { currencyMessages: new Set(), itemMessages: new Set() };
      days.set(row.day, dayStats);
    }
    if (row.outcome === "sent" || row.outcome === "unknown") {
      const deliveryKey = `alert/${row.generation}/${row.hour}/${row.type}`;
      if (row.type === "currency_rate") dayStats.currencyMessages.add(deliveryKey);
      else if (row.type === "item_price") dayStats.itemMessages.add(deliveryKey);
    }
  }

  const dayList = [...days.values()];
  const currencySent = dayList.map(({ currencyMessages }) => currencyMessages.size);
  const itemSent = dayList.map(({ itemMessages }) => itemMessages.size);
  const recentSamples = inWindow.slice(-MAX_RECENT_OUTCOMES).reverse().map((row) => ({
    at: formatIso(row.hour * HOUR),
    localDay: row.day,
    phase: row.phase,
    type: row.type,
    group: row.marketGroup,
    itemName: row.itemName,
    variant: row.variant,
    direction: row.direction,
    quote: row.quote,
    prevPrice: round(row.prevPrice),
    currPrice: round(row.currPrice),
    percent: round(row.percent, 2),
    absolute: round(row.absolute),
    activityKind: row.activityKind,
    activityValue: row.activityValue === null ? null : round(row.activityValue),
    outcome: row.outcome,
  }));

  return {
    available: true,
    totalConfirmed: inWindow.length,
    byPhaseAndGroup: [...byBucket.values()].sort((a, b) =>
      lexical(a.phase, b.phase) || lexical(a.group, b.group) || lexical(a.type, b.type)),
    byLocalDay: {
      daysWithConfirmed: dayList.length,
      currencyMessagesPerDay: quantiles(currencySent),
      itemMessagesPerDay: quantiles(itemSent),
      currencyDaysAtQuota: currencySent.filter((count) => count >= dailyBudgets.currencyRate).length,
      itemDaysAtQuota: itemSent.filter((count) => count >= dailyBudgets.itemPrice).length,
    },
    recentSamples,
  };
}

function summarizeHealth(
  config: MarketConfig, polls: readonly SourceHealth[], fromHour: number, toHour: number,
) {
  const totalHours = Math.max(0, toHour - fromHour + 1);
  const bySource = new Map<string, { changed: number; unchanged: number; stale: number; unavailable: number; hours: Set<number> }>();
  for (const poll of polls) {
    if (poll.hour < fromHour || poll.hour > toHour) continue;
    const key = `${poll.endpoint}\0${poll.family}`;
    let entry = bySource.get(key);
    if (!entry) {
      entry = { changed: 0, unchanged: 0, stale: 0, unavailable: 0, hours: new Set() };
      bySource.set(key, entry);
    }
    entry.hours.add(poll.hour);
    entry[poll.status]++;
  }
  return config.sources.map((source) => {
    const entry = bySource.get(`${source.type}\0${source.family}`);
    const hoursObserved = entry?.hours.size ?? 0;
    return {
      source: source.type,
      family: source.family,
      hoursObserved,
      changed: entry?.changed ?? 0,
      unchanged: entry?.unchanged ?? 0,
      stale: entry?.stale ?? 0,
      unavailable: entry?.unavailable ?? 0,
      missingHours: Math.max(0, totalHours - hoursObserved),
    };
  });
}

function evaluateGroupGate(
  item: MarketItem,
  currentPrice: number,
  referencePrice: number,
  activity: Activity | null,
  warmup: Warmup,
  analytics: MarketConfig["analytics"],
  bossCohort: ReadonlySet<string> | undefined,
): boolean {
  const group = item.group;
  if (!group) return false;
  if (group === "core_currency") return warmup.coreAllowed;
  if (!warmup.itemsAllowed) return false;
  if (group === "boss_fragments") return bossCohort?.has(item.key) ?? false;
  const inherited = eligibility(item, analytics);
  return Boolean(
    inherited &&
    eligiblePrice(currentPrice, referencePrice, inherited) &&
    activity &&
    eligibleActivity(group, activity, inherited.minActivity),
  );
}

/** Build a compact, bounded read-only calibration report from the local SQLite history. */
export function buildCalibrationReport(
  store: MarketStore, config: MarketConfig, now = Date.now(), options: CalibrationReportOptions = {},
): CalibrationReport {
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid calibration report time");
  if (options.days !== undefined && (!Number.isSafeInteger(options.days) || options.days < 1 || options.days > 365))
    throw Error("Invalid calibration report days window");

  const status = store.status(now);
  const storage = {
    schemaVersion: status.schemaVersion,
    databaseBytes: options.databaseBytes ?? 0,
    walBytes: options.walBytes ?? 0,
  };

  const report = store.readCurrent((league): CalibrationReport => {
    const toHour = marketHour(now);
    const leagueStartHour = marketHour(league.selectedAt);
    const recordedDeliveries = new Map(
      store.alerts.replayDeliveries(league.generation, leagueStartHour, toHour)
        .map(delivery => [`${delivery.hour}/${delivery.type}`, delivery] as const),
    );
    const cooldownTiming = SCALES_6H.map((): CooldownTimingCounts => ({delivered: 0, attempted: 0, estimated: 0}));
    const fromHour = options.days !== undefined
      ? Math.max(leagueStartHour, toHour - options.days * 24 + 1)
      : leagueStartHour;
    const maxAgeHours = Math.ceil(config.analytics.maxAgeMs / HOUR);
    const lookbackHours = LOOKBACK_HOURS + maxAgeHours;
    const dataFromHour = Math.max(0, leagueStartHour - lookbackHours);
    const totalHours = Math.max(0, toHour - fromHour + 1);
    const currentWarmup = currentLeagueWarmup(league, now, config.analytics);

    const dayFormatter = new Intl.DateTimeFormat("sv-SE", {
      timeZone: config.daily.timezone, calendar: "iso8601", numberingSystem: "latn",
      year: "numeric", month: "2-digit", day: "2-digit",
    });
    const evaluatedDays: string[] = [];
    const seenEvaluatedDays = new Set<string>();
    for (let hour = fromHour; hour <= toHour; hour++) {
      const day = dayFormatter.format(Math.min(now, hour * HOUR));
      if (!seenEvaluatedDays.has(day)) {
        seenEvaluatedDays.add(day);
        evaluatedDays.push(day);
      }
    }
    const nowDay = dayFormatter.format(now);
    if (!seenEvaluatedDays.has(nowDay)) {
      seenEvaluatedDays.add(nowDay);
      evaluatedDays.push(nowDay);
    }

    const itemsById = store.calibrationCatalog(league);
    const sampleCache = new Map<number, CalibrationSample>();
    const sampleForId = (id: number): CalibrationSample => {
      const cached = sampleCache.get(id);
      if (cached) {
        sampleCache.delete(id);
        sampleCache.set(id, cached);
        return cached;
      }
      const sample = store.calibrationSample(league, id);
      if (!sample) throw Error(`Missing calibration sample ${id}`);
      sampleCache.set(id, sample);
      if (sampleCache.size > 2_000) sampleCache.delete(sampleCache.keys().next().value!);
      return sample;
    };
    const sampleMetaBySample = new WeakMap<CalibrationSample, SampleMeta>();
    const metaForSample = (sample: CalibrationSample): SampleMeta => {
      let meta = sampleMetaBySample.get(sample);
      if (!meta) {
        meta = buildSampleMeta(sample, config.analytics.maxAgeMs);
        sampleMetaBySample.set(sample, meta);
      }
      return meta;
    };

    const polls = store.calibrationPolls(league, dataFromHour, toHour);
    const { trackedFromHour, completedByHour } = store.collectionCycleCoverage(dataFromHour, toHour, now);
    const hourTickAt = new Map<number, number>();
    const sampleLookup = new Map<string, number>();
    const pollsBySource = new Map<string, SourceHealth[]>();
    const samplesBySource = new Map<string, Array<{ id: number; fetchedAt: number }>>();
    const activeHourSet = new Set<number>();

    for (const sample of store.calibrationSampleTimeline(league, toHour)) {
      if (sample.fetchedAt > now) continue;
      const sourceKey = `${sample.endpoint}\0${sample.family}`;
      sampleLookup.set(`${sourceKey}\0${sample.hour}\0${sample.fetchedAt}`, sample.id);
      let list = samplesBySource.get(sourceKey);
      if (!list) { list = []; samplesBySource.set(sourceKey, list); }
      list.push({ id: sample.id, fetchedAt: sample.fetchedAt });
      if (sample.hour >= dataFromHour && sample.hour <= toHour) activeHourSet.add(sample.hour);
    }
    const unchangedPollsByHour = new Map<number, Array<{
      sampleId: number; validatedAt: number; checkedAt: number;
    }>>();
    for (const poll of polls) {
      if (poll.checkedAt <= now) {
        hourTickAt.set(poll.hour, Math.max(hourTickAt.get(poll.hour) ?? 0, poll.checkedAt));
      }
      const sourceKey = `${poll.endpoint}\0${poll.family}`;
      let list = pollsBySource.get(sourceKey);
      if (!list) { list = []; pollsBySource.set(sourceKey, list); }
      list.push(poll);
      if (poll.status === "unchanged" && poll.lastChangedAt !== null && poll.checkedAt <= now) {
        const sampleId = sampleLookup.get(`${sourceKey}\0${marketHour(poll.lastChangedAt)}\0${poll.lastChangedAt}`);
        if (sampleId === undefined) continue;
        const sample = sampleForId(sampleId);
        const validatedAt = unchangedEvidenceAt(poll, {
          sourceObservedAt: null,
          fetchedAt: sample.fetchedAt,
          cacheAgeSeconds: sample.cacheAgeSeconds,
          snapshotFingerprint: sample.fingerprint,
        });
        if (validatedAt !== undefined && marketHour(validatedAt) === poll.hour) {
          let entries = unchangedPollsByHour.get(poll.hour);
          if (!entries) { entries = []; unchangedPollsByHour.set(poll.hour, entries); }
          entries.push({ sampleId, validatedAt, checkedAt: poll.checkedAt });
          activeHourSet.add(poll.hour);
        }
      }
    }
    for (const entries of unchangedPollsByHour.values()) entries.sort((a, b) => a.checkedAt - b.checkedAt);

    const dailySlots = buildDailySlots(config.daily, Math.max(fromHour * HOUR, league.selectedAt), now);
    const dailySourceState = new Map<string, Array<{ sampleId: number; validatedAt?: number | undefined } | null>>();
    for (const source of config.sources) {
      const sourceKey = `${source.type}\0${source.family}`;
      const sourcePolls = pollsBySource.get(sourceKey) ?? [];
      const sourceSamples = samplesBySource.get(sourceKey) ?? [];
      const states = dailySlots.map((slot) => {
        let poll: SourceHealth | undefined;
        for (let i = sourcePolls.length - 1; i >= 0; i--) {
          if (sourcePolls[i]!.checkedAt <= slot.at) {
            poll = sourcePolls[i]!;
            break;
          }
        }
        if (poll?.status === "unavailable" || poll?.status === "stale") return null;
        let sample: { id: number; fetchedAt: number } | undefined;
        for (let i = sourceSamples.length - 1; i >= 0; i--) {
          if (sourceSamples[i]!.fetchedAt <= slot.at) {
            sample = sourceSamples[i]!;
            break;
          }
        }
        if (!sample) return null;
        const sampleMeta = sampleForId(sample.id);
        const validatedAt = poll
          ? unchangedEvidenceAt(poll, {
              sourceObservedAt: null,
              fetchedAt: sampleMeta.fetchedAt,
              cacheAgeSeconds: sampleMeta.cacheAgeSeconds,
              snapshotFingerprint: sampleMeta.fingerprint,
            })
          : undefined;
        const freshnessAt = validatedAt ?? sampleFreshnessAt({
          sourceObservedAt: null,
          fetchedAt: sampleMeta.fetchedAt,
          cacheAgeSeconds: sampleMeta.cacheAgeSeconds,
          httpDate: sampleMeta.httpDate,
        });
        if (slot.at - freshnessAt > config.analytics.maxAgeMs) return null;
        return { sampleId: sample.id, validatedAt };
      });
      dailySourceState.set(sourceKey, states);
    }

    const dailySlotsByHour = new Map<number, Array<{ slotIdx: number; day: string; at: number }>>();
    for (let slotIdx = 0; slotIdx < dailySlots.length; slotIdx++) {
      const slot = dailySlots[slotIdx]!;
      const slotHour = marketHour(slot.at);
      let list = dailySlotsByHour.get(slotHour);
      if (!list) { list = []; dailySlotsByHour.set(slotHour, list); }
      list.push({ slotIdx, day: slot.day, at: slot.at });
      activeHourSet.add(slotHour);
    }

    // Precompute per-item metadata once per catalog entry.
    const itemMetaById = new Map<number, {
      item: MarketItem;
      group: MarketGroup;
      quote: PriceQuote;
      signalType: AlertSignalType;
      settings: AlertMovementSettings;
      dailyThreshold: ReturnType<typeof eligibility>;
    }>();
    for (const [itemId, item] of itemsById) {
      if (!item.group) continue;
      itemMetaById.set(itemId, {
        item,
        group: item.group,
        quote: requiredQuote(item),
        signalType: item.group === "core_currency" ? "currency_rate" : "item_price",
        settings: alertSettings(config.alerts, item),
        dailyThreshold: item.group !== "core_currency" && item.group !== "boss_fragments"
          ? eligibility(item, config.analytics)
          : null,
      });
    }

    // Single chronological hour-by-hour pass: Boss Fragments, Daily slots, 6h & 24h simulations.
    const bossStats = new Map<number, { item: MarketItem; hoursFresh: number; hoursInTop5: number; turnovers: number[] }>();
    let prevTop5Key = "";
    let top5Changes = 0;
    let bossHoursEvaluated = 0;

    const sim6h = SCALES_6H.map((scale) => ({
      scale,
      totalConfirmed: 0,
      totalFired: 0,
      firedDeliveryKeys: new Set<string>(),
      cooldownUntil: new Map<number, number>(),
      usedQuotaByDay: new Map<string, { currency_rate: number; item_price: number }>(),
      quotaSuppressedDays: { currency: new Set<string>(), item: new Set<string>() },
      buckets: new Map<string, SimBucket>(),
      dailyMessages: new Map<string, { currency: Set<string>; item: Set<string> }>(
        evaluatedDays.map((day) => [day, { currency: new Set<string>(), item: new Set<string>() }]),
      ),
      examples: [] as CalibrationExample6h[],
    }));
    const sim24h = SCALES_24H.map((scale) => ({
      scale,
      totalConfirmed: 0,
      totalFired: 0,
      buckets: new Map<string, SimBucket>(),
      examples: [] as CalibrationExample24h[],
    }));

    const dailyPerGroup = Object.fromEntries(movementGroups.map((group) => [
      group,
      {
        days: new Map<string, { gainers: number; losers: number }>(
          dailySlots.map(({ day }) => [day, { gainers: 0, losers: 0 }]),
        ),
        nearMiss: { onlyPrice: 0, onlyActivity: 0, onlyPercent: 0, onlyAbsolute: 0 },
      },
    ])) as Record<MovementGroup, {
      days: Map<string, { gainers: number; losers: number }>;
      nearMiss: { onlyPrice: number; onlyActivity: number; onlyPercent: number; onlyAbsolute: number };
    }>;

    const addBucket = (buckets: Map<string, SimBucket>, phase: string, group: MarketGroup, fired: boolean) => {
      const key = `${phase}\0${group}`;
      let bucket = buckets.get(key);
      if (!bucket) { bucket = { phase, group, confirmed: 0, fired: 0 }; buckets.set(key, bucket); }
      bucket.confirmed++;
      if (fired) bucket.fired++;
    };

    const itemStates = new Map<number, ItemSimState>();
    const getOrCreateItemState = (itemId: number): ItemSimState => {
      let state = itemStates.get(itemId);
      if (!state) {
        state = {
          window: [],
          priors6h: SCALES_6H.map(() => null),
          priors24h: SCALES_24H.map(() => null),
          lastFired24h: SCALES_24H.map(() => null),
          lastBase6hConfirmedAt: null,
          rolling6h: [],
        };
        itemStates.set(itemId, state);
      }
      return state;
    };

    type SampleRows = Array<{ itemId: number; price: number | null; activity: number | null }>;
    const latestSampleRowsBySource = new Map<string, { sampleId: number; rows: SampleRows }>();
    const rowsForSample = (sample: CalibrationSample): SampleRows => {
      const sourceKey = `${sample.endpoint}\0${sample.family}`;
      const cached = latestSampleRowsBySource.get(sourceKey);
      if (cached && cached.sampleId === sample.id) return cached.rows;
      const rows = store.calibrationSampleObservations(league, sample.id);
      latestSampleRowsBySource.set(sourceKey, { sampleId: sample.id, rows });
      return rows;
    };

    const activeHours = [...activeHourSet].sort((a, b) => a - b);
    const obsIter = store.calibrationObservationsByHour(league, dataFromHour, toHour);
    let nextObs = obsIter.next();

    const alertMessageOptions = { timezone: config.daily.timezone, colors: config.alerts.colors };
    const priceTypes: readonly AlertSignalType[] = ["currency_rate", "item_price"];
    const sourceLookup = new Map<string, MarketConfig["sources"][number]>(
      config.sources.map((s) => [`${s.type}\0${s.family}`, s]),
    );

    for (const hour of activeHours) {
      while (!nextObs.done && nextObs.value.hour < hour) {
        nextObs = obsIter.next();
      }
      const changedBySampleId = new Map<number, SampleRows>();
      while (!nextObs.done && nextObs.value.hour === hour) {
        const obs = nextObs.value;
        const sample = sampleForId(obs.sampleId);
        if (sample && sample.fetchedAt <= now) {
          let list = changedBySampleId.get(obs.sampleId);
          if (!list) { list = []; changedBySampleId.set(obs.sampleId, list); }
          list.push({ itemId: obs.itemId, price: obs.price, activity: obs.activity });
        }
        nextObs = obsIter.next();
      }

      const changedSamplesInHour = [...changedBySampleId.entries()]
        .map(([sampleId, rows]) => ({
          sample: sampleForId(sampleId),
          meta: metaForSample(sampleForId(sampleId)),
          rows,
        }))
        .sort((a, b) => a.sample.fetchedAt - b.sample.fetchedAt || a.sample.id - b.sample.id);
      const unchangedInHour = unchangedPollsByHour.get(hour) ?? [];
      const slotsInHour = dailySlotsByHour.get(hour) ?? [];

      const bossHourItems = new Map<number, { item: MarketItem; turnover: number }>();
      const changedItemsThisHour: Array<{
        itemId: number;
        itemMeta: NonNullable<ReturnType<typeof itemMetaById.get>>;
        sample: CalibrationSample;
        point: CompactPoint;
        activity: Activity | null;
        freshnessAt: number;
      }> = [];
      let maxFetchedAtInChanged = 0;

      const pushWindowPoint = (state: ItemSimState, pt: CompactPoint) => {
        while (state.window.length && hour - state.window[0]!.hour > lookbackHours + 1) {
          state.window.shift();
        }
        state.window.push(pt);
      };

      const ingestChangedSample = (entry: (typeof changedSamplesInHour)[number]) => {
        const { sample, meta, rows } = entry;
        latestSampleRowsBySource.set(`${sample.endpoint}\0${sample.family}`, { sampleId: sample.id, rows });
        if (sample.fetchedAt > maxFetchedAtInChanged) maxFetchedAtInChanged = sample.fetchedAt;
        for (const row of rows) {
          const itemMeta = itemMetaById.get(row.itemId);
          if (!itemMeta) continue;
          const valued = valueRowCompact(itemMeta.item, sample, meta, row.price, row.activity, itemMeta.quote, hour);
          if (!valued) continue;
          const state = getOrCreateItemState(row.itemId);
          pushWindowPoint(state, valued.point);
          changedItemsThisHour.push({
            itemId: row.itemId,
            itemMeta,
            sample,
            point: valued.point,
            activity: valued.activity,
            freshnessAt: valued.freshnessAt,
          });
          if (itemMeta.group === "boss_fragments" && valued.activity?.kind === "turnover" &&
              Number.isFinite(valued.activity.value) && valued.activity.value >= 0) {
            bossHourItems.set(row.itemId, { item: itemMeta.item, turnover: valued.activity.value });
          }
        }
      };

      const ingestUnchangedPoll = (entry: (typeof unchangedInHour)[number]) => {
        const sample = sampleForId(entry.sampleId);
        const meta = metaForSample(sample);
        const { validatedAt } = entry;
        const rows = rowsForSample(sample);
        for (const row of rows) {
          const itemMeta = itemMetaById.get(row.itemId);
          if (!itemMeta) continue;
          const valued = valueRowCompact(
            itemMeta.item, sample, meta, row.price, row.activity, itemMeta.quote, hour, validatedAt,
          );
          if (!valued) continue;
          const state = getOrCreateItemState(row.itemId);
          pushWindowPoint(state, valued.point);
          if (itemMeta.group === "boss_fragments" && valued.activity?.kind === "turnover" &&
              Number.isFinite(valued.activity.value) && valued.activity.value >= 0) {
            bossHourItems.set(row.itemId, { item: itemMeta.item, turnover: valued.activity.value });
          }
        }
      };

      const evaluateDailySlot = (slot: { slotIdx: number; day: string; at: number }) => {
        for (const sourceKey of sourceLookup.keys()) {
          const active = dailySourceState.get(sourceKey)?.[slot.slotIdx];
          if (!active) continue;
          const sample = sampleForId(active.sampleId);
          const activeMeta = metaForSample(sample);
          const rows = rowsForSample(sample);
          for (const row of rows) {
            const itemMeta = itemMetaById.get(row.itemId);
            if (!itemMeta?.dailyThreshold) continue;
            const valued = valueRowCompact(
              itemMeta.item, sample, activeMeta, row.price, row.activity, "divine", hour, active.validatedAt,
            );
            if (!valued) continue;
            const state = itemStates.get(row.itemId);
            if (!state) continue;
            const ch24 = referenceChangeCompact(valued.point, state.window, 24 * HOUR, 0);
            if (!ch24) continue;
            const threshold = itemMeta.dailyThreshold;
            const group = itemMeta.group as MovementGroup;
            const dailyEntry = dailyPerGroup[group];
            const okPrice = eligiblePrice(ch24.current.price, ch24.reference.price, threshold);
            const act = valued.activity;
            const okActivity = Boolean(act && eligibleActivity(group, act, threshold.minActivity));
            const nonzero = ch24.absolute !== 0;
            const scale = Math.max(ch24.current.price, ch24.reference.price);
            const okPercent = nonzero &&
              atLeast(Math.abs(ch24.absolute), ch24.reference.price * (threshold.minPercent / 100), scale);
            const okAbsolute = nonzero && atLeast(Math.abs(ch24.absolute), threshold.minAbsolute, scale);
            const passed = [okPrice, okActivity, okPercent, okAbsolute].filter(Boolean).length;
            if (passed === 4) {
              const counts = dailyEntry.days.get(slot.day)!;
              if (ch24.absolute > 0) counts.gainers++;
              else counts.losers++;
            } else if (passed === 3 && nonzero) {
              if (!okPrice) dailyEntry.nearMiss.onlyPrice++;
              else if (!okActivity) dailyEntry.nearMiss.onlyActivity++;
              else if (!okPercent) dailyEntry.nearMiss.onlyPercent++;
              else dailyEntry.nearMiss.onlyAbsolute++;
            }
          }
        }
      };

      let changedIdx = 0;
      let unchangedIdx = 0;
      for (const slot of slotsInHour) {
        while (changedIdx < changedSamplesInHour.length &&
               changedSamplesInHour[changedIdx]!.sample.fetchedAt <= slot.at) {
          ingestChangedSample(changedSamplesInHour[changedIdx++]!);
        }
        while (unchangedIdx < unchangedInHour.length && unchangedInHour[unchangedIdx]!.checkedAt <= slot.at) {
          ingestUnchangedPoll(unchangedInHour[unchangedIdx++]!);
        }
        evaluateDailySlot(slot);
      }
      while (changedIdx < changedSamplesInHour.length) {
        ingestChangedSample(changedSamplesInHour[changedIdx++]!);
      }
      while (unchangedIdx < unchangedInHour.length) {
        ingestUnchangedPoll(unchangedInHour[unchangedIdx++]!);
      }

      // Boss Fragments ranking & alert cohort for this hour.
      const inReportWindow = hour >= fromHour && hour <= toHour;
      let bossTopAlert: Set<string> | undefined;
      if (bossHourItems.size > 0) {
        const rankedBoss = [...bossHourItems.entries()]
          .sort((a, b) => b[1].turnover - a[1].turnover || lexical(a[1].item.key, b[1].item.key));
        bossTopAlert = new Set(rankedBoss.slice(0, config.alerts.bossFragmentsLimit).map(([, e]) => e.item.key));
        if (inReportWindow) {
          bossHoursEvaluated++;
          for (const [itemId, { item, turnover }] of rankedBoss) {
            let stat = bossStats.get(itemId);
            if (!stat) {
              stat = { item, hoursFresh: 0, hoursInTop5: 0, turnovers: [] };
              bossStats.set(itemId, stat);
            }
            stat.hoursFresh++;
            stat.turnovers.push(turnover);
          }
          const top5 = rankedBoss.slice(0, config.analytics.bossFragmentsLimit);
          for (const [itemId] of top5) {
            const stat = bossStats.get(itemId);
            if (stat) stat.hoursInTop5++;
          }
          const top5Key = top5.map(([, e]) => e.item.key).join("\0");
          if (prevTop5Key && top5Key !== prevTop5Key) top5Changes++;
          prevTop5Key = top5Key;
        }
      }

      if (!changedItemsThisHour.length) continue;

      const completedAt = completedByHour.get(hour);
      if (trackedFromHour !== null && hour >= trackedFromHour && completedAt === undefined) continue;
      const tickAt = completedAt ?? Math.max(hourTickAt.get(hour) ?? 0, maxFetchedAtInChanged);
      if (store.isBetweenLeagues(tickAt)) continue;
      const warmup = leagueWarmup(
        league.id,
        { leagueId: league.id, at: league.selectedAt },
        tickAt,
        config.analytics.warmup,
      );
      const phase = phaseOf(warmup);
      const mult = warmup.percentMultiplier ?? 1;
      const phaseStart = warmupPhaseStart(league, warmup, config.analytics);
      const localDay = dayFormatter.format(tickAt);
      const hourConfirmed6h: CompactConfirmed6h[][] = SCALES_6H.map(() => []);

      for (const changed of changedItemsThisHour) {
        const { itemId, itemMeta, point: current, activity, freshnessAt } = changed;
        const { item, group, signalType, settings } = itemMeta;
        const state = itemStates.get(itemId)!;

        if (current.at < phaseStart || tickAt - freshnessAt > config.analytics.maxAgeMs) {
          state.priors6h.fill(null);
          state.priors24h.fill(null);
          continue;
        }

        const change6h = referenceChangeCompact(current, state.window, 6 * HOUR, phaseStart);
        const change24h = referenceChangeCompact(current, state.window, 24 * HOUR, phaseStart);

        if (change6h) {
          state.rolling6h.push({ at: current.at, absPercent: Math.abs(change6h.percent) });
        }
        while (state.rolling6h.length && current.at - state.rolling6h[0]!.at > COOLDOWN_24H_MS) {
          state.rolling6h.shift();
        }

        const eligible6h = change6h !== null && change6h.absolute !== 0 &&
          evaluateGroupGate(item, change6h.current.price, change6h.reference.price, activity, warmup, config.analytics, bossTopAlert);

        for (let i = 0; i < SCALES_6H.length; i++) {
          const sim = sim6h[i]!;
          const prior = state.priors6h[i]!;
          const priority = eligible6h
            ? alertThresholdExceedance(change6h as unknown as PriceChange, settings, mult * sim.scale)
            : null;
          if (priority !== null) {
            const dir: -1 | 1 = change6h!.absolute > 0 ? 1 : -1;
            const activePrior = prior && prior.hour === hour - 1 ? prior : null;
            if (activePrior && activePrior.phase === phase &&
                activePrior.direction === dir && current.at > activePrior.observedAt) {
              if (sim.scale === 1.0) state.lastBase6hConfirmedAt = current.at;
              hourConfirmed6h[i]!.push({
                itemId,
                item,
                group,
                type: signalType,
                phase,
                leagueDay: warmup.leagueDay,
                direction: dir,
                priority,
                minPercent: settings.minPercent * mult * sim.scale,
                minAbsolute: settings.minAbsolute,
                cooldownMs: settings.cooldownMs,
                change: change6h!,
                activity,
              });
            }
            state.priors6h[i] = !activePrior || current.at > activePrior.observedAt
              ? { hour, phase, direction: dir, observedAt: current.at }
              : null;
          } else {
            state.priors6h[i] = null;
          }
        }

        const eligible24h = change24h !== null && change24h.absolute !== 0 &&
          evaluateGroupGate(item, change24h.current.price, change24h.reference.price, activity, warmup, config.analytics, bossTopAlert);

        for (let i = 0; i < SCALES_24H.length; i++) {
          const sim = sim24h[i]!;
          const prior = state.priors24h[i]!;
          if (eligible24h &&
              alertThresholdExceedance(change24h as unknown as PriceChange, settings, mult * sim.scale) !== null) {
            const dir: -1 | 1 = change24h.absolute > 0 ? 1 : -1;
            const activePrior = prior && prior.hour === hour - 1 ? prior : null;
            const antiEchoOk = state.lastBase6hConfirmedAt === null ||
              current.at - state.lastBase6hConfirmedAt >= ANTI_ECHO_MS;
            if (antiEchoOk && activePrior && activePrior.phase === phase &&
                activePrior.direction === dir && current.at > activePrior.observedAt) {
              const fired = state.lastFired24h[i] === null || tickAt - state.lastFired24h[i]! >= COOLDOWN_24H_MS;
              if (fired) state.lastFired24h[i] = tickAt;
              if (inReportWindow) {
                sim.totalConfirmed++;
                if (fired) {
                  sim.totalFired++;
                  const max6h = state.rolling6h.length
                    ? round(state.rolling6h.reduce((max, s) => Math.max(max, s.absPercent), 0), 2)
                    : null;
                  pushTopExample(sim.examples, {
                    at: formatIso(current.at),
                    localDay,
                    leagueDay: warmup.leagueDay,
                    phase,
                    group,
                    type: signalType,
                    itemName: item.name,
                    variant: item.variant,
                    direction: dir,
                    quote: itemMeta.quote,
                    prevPrice: round(change24h.reference.price),
                    currPrice: round(change24h.current.price),
                    percent: round(change24h.percent, 2),
                    absolute: round(change24h.absolute),
                    activityKind: activity?.kind ?? null,
                    activityValue: activity ? round(activity.value) : null,
                    max6hInLast24h: max6h,
                  }, MAX_SIMULATION_EXAMPLES);
                }
                addBucket(sim.buckets, phase, group, fired);
              }
            }
            state.priors24h[i] = !activePrior || current.at > activePrior.observedAt
              ? { hour, phase, direction: dir, observedAt: current.at }
              : null;
          } else {
            state.priors24h[i] = null;
          }
        }
      }

      // Immediately resolve this hour's confirmed 6h signals (cooldown -> quota -> rank & message cap -> start cooldown).
      for (let i = 0; i < SCALES_6H.length; i++) {
        const sim = sim6h[i]!;
        const hourEntries = hourConfirmed6h[i]!;
        if (!hourEntries.length) continue;

        const emit = (entry: CompactConfirmed6h, outcome: CalibrationReplayOutcome["outcome"]) =>
          options.onReplayOutcome?.({ scale: sim.scale, hour, signalKey: entry.item.key, outcome });
        for (const type of priceTypes) {
          const byType = hourEntries.filter((entry) => entry.type === type);
          if (!byType.length) continue;

          const available: CompactConfirmed6h[] = [];
          for (const entry of byType) {
            if ((sim.cooldownUntil.get(entry.itemId) ?? -Infinity) <= tickAt) {
              available.push(entry);
            } else if (inReportWindow) {
              sim.totalConfirmed++;
              addBucket(sim.buckets, entry.phase, entry.group, false);
              emit(entry, "cooldown");
            }
          }
          if (!available.length) continue;

          const budget = type === "currency_rate"
            ? config.alerts.dailyBudgets.currencyRate
            : config.alerts.dailyBudgets.itemPrice;
          let dayUsed = sim.usedQuotaByDay.get(localDay);
          if (!dayUsed) {
            dayUsed = { currency_rate: 0, item_price: 0 };
            sim.usedQuotaByDay.set(localDay, dayUsed);
          }
          if (dayUsed[type] >= budget) {
            if (inReportWindow) {
              if (type === "currency_rate") sim.quotaSuppressedDays.currency.add(localDay);
              else sim.quotaSuppressedDays.item.add(localDay);
              for (const entry of available) {
                sim.totalConfirmed++;
                addBucket(sim.buckets, entry.phase, entry.group, false);
                emit(entry, "quota");
              }
            }
            continue;
          }

          let includedEntries: CompactConfirmed6h[];
          let overflowEntries: CompactConfirmed6h[];
          if (available.length === 1) {
            includedEntries = available;
            overflowEntries = [];
          } else {
            const byKey = new Map(available.map((entry) => [entry.item.key, entry]));
            const ranked = rankPriceSignals(available.map((entry) => toRankSignal(entry, league)), config.analytics.weights);
            const topCandidates = ranked.slice(0, messageLimits.embeds)
              .map((s) => materializeAlertSignal(byKey.get(s.key)!, league, sampleForId));
            const includedKeys = new Set(
              buildPriceAlertMessage(topCandidates, league, alertMessageOptions).included.map((s) => s.key),
            );
            includedEntries = [];
            overflowEntries = [];
            for (const entry of available) {
              if (includedKeys.has(entry.item.key)) includedEntries.push(entry);
              else overflowEntries.push(entry);
            }
          }
          if (!includedEntries.length) continue;

          const recorded = sim.scale === 1 ? recordedDeliveries.get(`${hour}/${type}`) : undefined;
          let cooldownAt = tickAt;
          let timing: keyof CooldownTimingCounts = "estimated";
          let outcome: CalibrationReplayOutcome["outcome"] = "estimated_send";
          if (recorded?.signalKeys.length === includedEntries.length &&
              includedEntries.every(({item}) => recorded.signalKeys.includes(item.key))) {
            const attempted = recorded.state === "unknown";
            const at = attempted ? recorded.attemptedAt : recorded.deliveredAt;
            if (at !== null && at <= now) {
              cooldownAt = at;
              timing = attempted ? "attempted" : "delivered";
              outcome = attempted ? "unknown" : "sent";
            }
          }
          dayUsed[type]++;
          for (const entry of includedEntries) {
            sim.cooldownUntil.set(entry.itemId, cooldownAt + entry.cooldownMs);
            if (inReportWindow) {
              sim.totalConfirmed++;
              sim.totalFired++;
              addBucket(sim.buckets, entry.phase, entry.group, true);
              emit(entry, outcome);
              const quote = entry.type === "currency_rate" ? requiredQuote(entry.item) : "divine";
              pushTopExample(sim.examples, {
                at: formatIso(entry.change.current.at),
                localDay,
                leagueDay: entry.leagueDay,
                phase: entry.phase,
                group: entry.group,
                type,
                itemName: entry.item.name,
                variant: entry.item.variant,
                direction: entry.direction,
                quote,
                prevPrice: round(entry.change.reference.price),
                currPrice: round(entry.change.current.price),
                percent: round(entry.change.percent, 2),
                absolute: round(entry.change.absolute),
                activityKind: entry.activity?.kind ?? null,
                activityValue: entry.activity ? round(entry.activity.value) : null,
              }, MAX_SIMULATION_EXAMPLES);
            }
          }
          for (const entry of overflowEntries) {
            if (inReportWindow) {
              sim.totalConfirmed++;
              addBucket(sim.buckets, entry.phase, entry.group, false);
              emit(entry, "message_limit");
            }
          }
          if (inReportWindow) {
            cooldownTiming[i]![timing]++;
            const deliveryKey = `alert/${league.generation}/${hour}/${type}`;
            sim.firedDeliveryKeys.add(deliveryKey);
            let dayEntry = sim.dailyMessages.get(localDay);
            if (!dayEntry) {
              dayEntry = { currency: new Set<string>(), item: new Set<string>() };
              sim.dailyMessages.set(localDay, dayEntry);
            }
            if (type === "currency_rate") dayEntry.currency.add(deliveryKey);
            else dayEntry.item.add(deliveryKey);
          }
        }
      }
    }

    const bossFragments: CalibrationReport["bossFragments"] = {
      hoursEvaluated: bossHoursEvaluated,
      shortlistLimit: config.analytics.bossFragmentsLimit,
      top5ChurnRate: bossHoursEvaluated > 1 ? round(top5Changes / (bossHoursEvaluated - 1)) : 0,
      fragments: [...bossStats.values()]
        .sort((a, b) => b.hoursInTop5 - a.hoursInTop5 || b.hoursFresh - a.hoursFresh || lexical(a.item.key, b.item.key))
        .map((stat) => ({
          itemName: stat.item.name,
          sourceId: stat.item.sourceId,
          hoursFresh: stat.hoursFresh,
          hoursInTop5: stat.hoursInTop5,
          shareInTop5: bossHoursEvaluated > 0 ? round(stat.hoursInTop5 / bossHoursEvaluated) : 0,
          turnoverDivine: quantiles(stat.turnovers),
        })),
    };

    const outcomes = store.alerts.outcomes(league.generation, fromHour, toHour);
    const sortBuckets = (buckets: Map<string, SimBucket>) => [...buckets.values()]
      .sort((a, b) => lexical(a.phase, b.phase) || lexical(a.group, b.group));

    const alertGroups = Object.fromEntries(
      (Object.keys(config.alerts.groups) as AlertPriceGroup[]).map((group) => {
        const s = config.alerts.groups[group];
        return [group, { minPercent: s.minPercent, minAbsolute: s.minAbsolute, cooldownHours: s.cooldownMs / HOUR }];
      }),
    ) as NonNullable<CalibrationReport["config"]>["alerts"]["groups"];
    const alertSocketableOverrides = Object.fromEntries(
      [...config.alerts.socketableOverrides.entries()].map(([source, s]) => [
        source,
        { minPercent: s.minPercent, minAbsolute: s.minAbsolute, cooldownHours: s.cooldownMs / HOUR },
      ]),
    );

    return {
      reportSchemaVersion: REPORT_SCHEMA_VERSION,
      generatedAt: formatIso(now),
      timezone: config.daily.timezone,
      league: {
        id: league.id,
        name: league.name,
        generation: league.generation,
        selectedAt: formatIso(league.selectedAt),
        startAt: league.startAt === null ? null : formatIso(league.startAt),
        leagueDay: currentWarmup.leagueDay,
        warmupPhase: currentWarmup.phase ?? currentWarmup.state,
      },
      storage,
      window: {
        daysRequested: options.days ?? null,
        fromHour,
        toHour,
        fromAt: formatIso(fromHour * HOUR),
        toAt: formatIso(now),
        totalHours,
      },
      config: {
        maxAgeHours: config.analytics.maxAgeMs / HOUR,
        daily: {
          ...config.daily,
          bossFragmentsLimit: config.analytics.bossFragmentsLimit,
          movers: config.analytics.movers,
          socketableOverrides: Object.fromEntries(config.analytics.socketableOverrides),
        },
        alerts: {
          enabled: config.alerts.enabled,
          dailyBudgets: config.alerts.dailyBudgets,
          bossFragmentsLimit: config.alerts.bossFragmentsLimit,
          groups: alertGroups,
          socketableOverrides: alertSocketableOverrides,
        },
        warmup: config.analytics.warmup,
      },
      collectionHealth: summarizeHealth(config, polls, fromHour, toHour),
      actualAlertOutcomes: summarizeOutcomes(outcomes, fromHour, toHour, config.alerts.dailyBudgets),
      alertSimulation: {
        cycleTrackingFromHour: trackedFromHour,
        grid6h: sim6h.map((sim, i) => {
          const currencyPerDay = evaluatedDays.map((day) => sim.dailyMessages.get(day)?.currency.size ?? 0);
          const itemPerDay = evaluatedDays.map((day) => sim.dailyMessages.get(day)?.item.size ?? 0);
          return {
            scale: sim.scale,
            totalConfirmed: sim.totalConfirmed,
            totalFired: sim.totalFired,
            totalMessages: sim.firedDeliveryKeys.size,
            cooldownTiming: cooldownTiming[i]!,
            byPhaseAndGroup: sortBuckets(sim.buckets),
            quotaPressure: {
              daysEvaluated: evaluatedDays.length,
              currencyMessagesPerDay: quantiles(currencyPerDay),
              itemMessagesPerDay: quantiles(itemPerDay),
              currencyDaysOverBudget: sim.quotaSuppressedDays.currency.size,
              itemDaysOverBudget: sim.quotaSuppressedDays.item.size,
            },
            topExamples: sim.examples,
          };
        }),
        blindSpot24h: sim24h.map((sim) => ({
          scaleOf6hThreshold: sim.scale,
          antiEchoHours: ANTI_ECHO_MS / HOUR,
          totalConfirmed: sim.totalConfirmed,
          totalFired: sim.totalFired,
          byPhaseAndGroup: sortBuckets(sim.buckets),
          topExamples: sim.examples,
        })),
      },
      dailyCalibration: {
        daysEvaluated: dailySlots.length,
        byGroup: Object.fromEntries(movementGroups.map((group) => {
          const entry = dailyPerGroup[group];
          const limit = config.analytics.movers[group].limit;
          const gainers = [...entry.days.values()].map((d) => d.gainers);
          const losers = [...entry.days.values()].map((d) => d.losers);
          return [group, {
            configuredLimit: limit,
            gainersPerDay: quantiles(gainers),
            losersPerDay: quantiles(losers),
            emptyDays: [...entry.days.values()].filter((d) => d.gainers === 0 && d.losers === 0).length,
            cappedGainerDays: gainers.filter((count) => count >= limit).length,
            cappedLoserDays: losers.filter((count) => count >= limit).length,
            nearMissSingleGate: entry.nearMiss,
          }];
        })) as NonNullable<CalibrationReport["dailyCalibration"]>["byGroup"],
      },
      bossFragments,
    };
  });

  return report ?? {
    reportSchemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt: formatIso(now),
    timezone: config.daily.timezone,
    league: null,
    storage,
  };
}
