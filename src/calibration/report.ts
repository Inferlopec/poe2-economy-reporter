import type { AlertMovementSettings, AlertPriceGroup } from "../alerts/config.js";
import { buildPriceAlertMessage } from "../alerts/presentation.js";
import { rankPriceSignals } from "../alerts/signals.js";
import type { AlertSignal, AlertSignalType } from "../alerts/signals.js";
import type { AlertOutcomeKind, AlertOutcomeRow, AlertType } from "../alerts/store.js";
import { DailySchedule } from "../daily/schedule.js";
import { movementGroups } from "../market-analytics/config.js";
import type { MovementGroup } from "../market-analytics/config.js";
import { point, referenceChange, valueObservation } from "../market-analytics/prices.js";
import type { Activity, PriceChange, PricePoint, ValuedObservation } from "../market-analytics/prices.js";
import { alertThresholdExceedance, eligibility, eligibleActivity, eligiblePrice } from "../market-analytics/ranking.js";
import { currentLeagueWarmup, warmupPhaseStart } from "../market-analytics/service.js";
import { leagueWarmup } from "../market-analytics/warmup.js";
import type { Warmup } from "../market-analytics/warmup.js";
import type { MarketConfig } from "../market-data/config.js";
import { sampleFreshnessAt, unchangedEvidenceAt } from "../market-data/evidence.js";
import { marketHour } from "../market-data/model.js";
import type { CurrentLeague, MarketGroup, MarketItem, SourceHealth } from "../market-data/model.js";
import type { PriceQuote } from "../market-data/quotes.js";
import type { CalibrationSample, MarketStore, StoredObservation } from "../market-data/store.js";
import { coreCurrencies } from "../market-data/taxonomy.js";
import { HOUR } from "../shared.js";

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
    grid6h: Array<{
      scale: number;
      totalConfirmed: number;
      totalFired: number;
      totalMessages: number;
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

interface TimelinePoint {
  hour: number;
  at: number;
  availableAt: number;
  validatedAt?: number;
  valued: ValuedObservation;
  pricePoint: PricePoint;
}

interface ConfirmationState {
  hour: number;
  phase: string;
  direction: -1 | 1;
  observedAt: number;
}

interface SimBucket {
  phase: string;
  group: MarketGroup;
  confirmed: number;
  fired: number;
}

interface ConfirmedSim6h {
  hour: number;
  acquiredAt: number;
  at: number;
  leagueDay: number | null;
  phase: string;
  signal: AlertSignal;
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

function buildValidatedIndex(
  polls: readonly SourceHealth[], samplesById: ReadonlyMap<number, CalibrationSample>,
) {
  const sampleLookup = new Map<string, CalibrationSample>();
  for (const sample of samplesById.values()) {
    sampleLookup.set(`${sample.endpoint}\0${sample.family}\0${sample.hour}\0${sample.fetchedAt}`, sample);
  }
  const bySampleId = new Map<number, Array<{ hour: number; validatedAt: number; checkedAt: number }>>();
  for (const poll of polls) {
    if (poll.status !== "unchanged" || poll.lastChangedAt === null) continue;
    const sample = sampleLookup.get(
      `${poll.endpoint}\0${poll.family}\0${marketHour(poll.lastChangedAt)}\0${poll.lastChangedAt}`,
    );
    if (!sample) continue;
    const validatedAt = unchangedEvidenceAt(poll, {
      sourceObservedAt: null,
      fetchedAt: sample.fetchedAt,
      cacheAgeSeconds: sample.cacheAgeSeconds,
      snapshotFingerprint: sample.fingerprint,
    });
    if (validatedAt !== undefined && marketHour(validatedAt) === poll.hour) {
      let entries = bySampleId.get(sample.id);
      if (!entries) { entries = []; bySampleId.set(sample.id, entries); }
      entries.push({ hour: poll.hour, validatedAt, checkedAt: poll.checkedAt });
    }
  }
  return bySampleId;
}

function buildItemTimeline(
  league: CurrentLeague,
  item: MarketItem,
  rows: readonly { hour: number; sampleId: number; price: number | null; activity: number | null }[],
  samplesById: ReadonlyMap<number, CalibrationSample>,
  validatedBySampleId: ReadonlyMap<number, ReadonlyArray<{ hour: number; validatedAt: number; checkedAt: number }>>,
  maxAgeMs: number,
  lookbackFromHour: number,
  toHour: number,
): TimelinePoint[] {
  const quote = requiredQuote(item);
  const points: TimelinePoint[] = [];
  for (const row of rows) {
    const sample = samplesById.get(row.sampleId);
    if (!sample) continue;
    const raw = toStoredObservation(league, item, sample, row.price, row.activity);
    if (row.hour >= lookbackFromHour && row.hour <= toHour) {
      const valued = valueObservation(raw, sample.rates, maxAgeMs);
      const pricePoint = point(valued, quote);
      if (valued && pricePoint) points.push({ hour: row.hour, at: pricePoint.at, availableAt: sample.fetchedAt, valued, pricePoint });
    }
    const validations = validatedBySampleId.get(sample.id);
    if (validations) {
      for (const { hour, validatedAt, checkedAt } of validations) {
        if (hour < lookbackFromHour || hour > toHour) continue;
        const valued = valueObservation(raw, sample.rates, maxAgeMs, validatedAt);
        const pricePoint = point(valued, quote);
        if (valued && pricePoint) {
          points.push({ hour, at: pricePoint.at, availableAt: checkedAt, validatedAt, valued, pricePoint });
        }
      }
    }
  }
  points.sort((a, b) => a.hour - b.hour || a.at - b.at);
  return points;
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
  change: PriceChange,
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
    eligiblePrice(change.current.price, change.reference.price, inherited) &&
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

    const samplesById = store.calibrationSamples(league, toHour);
    const polls = store.calibrationPolls(league, dataFromHour, toHour);
    const validatedBySampleId = buildValidatedIndex(polls, samplesById);
    const extraSampleIds = new Set<number>();
    const sampleLookup = new Map<string, CalibrationSample>();
    const pollsBySource = new Map<string, SourceHealth[]>();
    const samplesBySource = new Map<string, CalibrationSample[]>();
    for (const sample of samplesById.values()) {
      const sourceKey = `${sample.endpoint}\0${sample.family}`;
      sampleLookup.set(`${sourceKey}\0${sample.hour}\0${sample.fetchedAt}`, sample);
      let list = samplesBySource.get(sourceKey);
      if (!list) { list = []; samplesBySource.set(sourceKey, list); }
      list.push(sample);
    }
    for (const list of samplesBySource.values()) list.sort((a, b) => a.hour - b.hour);
    for (const poll of polls) {
      const sourceKey = `${poll.endpoint}\0${poll.family}`;
      let list = pollsBySource.get(sourceKey);
      if (!list) { list = []; pollsBySource.set(sourceKey, list); }
      list.push(poll);
      if (poll.status === "unchanged" && poll.lastChangedAt !== null) {
        const sample = sampleLookup.get(
          `${sourceKey}\0${marketHour(poll.lastChangedAt)}\0${poll.lastChangedAt}`,
        );
        if (sample && sample.hour < dataFromHour) extraSampleIds.add(sample.id);
      }
    }

    const dailySlots = buildDailySlots(config.daily, Math.max(fromHour * HOUR, league.selectedAt), now);
    const dailySourceState = new Map<string, Array<{ sample: CalibrationSample; validatedAt?: number | undefined } | null>>();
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
        let sample: CalibrationSample | undefined;
        for (let i = sourceSamples.length - 1; i >= 0; i--) {
          if (sourceSamples[i]!.fetchedAt <= slot.at) {
            sample = sourceSamples[i]!;
            break;
          }
        }
        if (!sample) return null;
        const validatedAt = poll
          ? unchangedEvidenceAt(poll, {
              sourceObservedAt: null,
              fetchedAt: sample.fetchedAt,
              cacheAgeSeconds: sample.cacheAgeSeconds,
              snapshotFingerprint: sample.fingerprint,
            })
          : undefined;
        const freshnessAt = validatedAt ?? sampleFreshnessAt({
          sourceObservedAt: null,
          fetchedAt: sample.fetchedAt,
          cacheAgeSeconds: sample.cacheAgeSeconds,
          httpDate: sample.httpDate,
        });
        if (slot.at - freshnessAt > config.analytics.maxAgeMs) return null;
        if (sample.hour < dataFromHour) extraSampleIds.add(sample.id);
        return { sample, validatedAt };
      });
      dailySourceState.set(sourceKey, states);
    }
    const extraIds = [...extraSampleIds];

    // Pass 1: Boss Fragments shortlist & hourly alert cohort.
    const bossByHour = new Map<number, Array<{ item: MarketItem; turnover: number }>>();
    const bossStats = new Map<string, { item: MarketItem; hoursFresh: number; hoursInTop5: number; turnovers: number[] }>();
    const processBossItem = (
      item: MarketItem,
      rows: readonly { hour: number; sampleId: number; price: number | null; activity: number | null }[],
    ) => {
      const timeline = buildItemTimeline(
        league, item, rows, samplesById, validatedBySampleId,
        config.analytics.maxAgeMs, dataFromHour, toHour,
      );
      const stat = { item, hoursFresh: 0, hoursInTop5: 0, turnovers: [] as number[] };
      const seenHours = new Set<number>();
      for (const entry of timeline) {
        if (entry.hour < dataFromHour || entry.hour > toHour || seenHours.has(entry.hour)) continue;
        seenHours.add(entry.hour);
        const { valued } = entry;
        if (valued.divine === null || valued.activity?.kind !== "turnover" ||
            !Number.isFinite(valued.activity.value) || valued.activity.value < 0) continue;
        const turnover = valued.activity.value;
        if (entry.hour >= fromHour) {
          stat.hoursFresh++;
          stat.turnovers.push(turnover);
        }
        let list = bossByHour.get(entry.hour);
        if (!list) { list = []; bossByHour.set(entry.hour, list); }
        list.push({ item, turnover });
      }
      if (stat.hoursFresh > 0) bossStats.set(item.key, stat);
    };
    let bossItem: MarketItem | null = null;
    let bossRows: Array<{ hour: number; sampleId: number; price: number | null; activity: number | null }> = [];
    for (const row of store.calibrationGroupedObservations(league, dataFromHour, toHour, extraIds, "boss_fragments")) {
      if (bossItem && bossItem.key !== row.item.key) {
        processBossItem(bossItem, bossRows);
        bossRows = [];
      }
      bossItem = row.item;
      bossRows.push(row);
    }
    if (bossItem) processBossItem(bossItem, bossRows);

    const bossAlertCohortByHour = new Map<number, Set<string>>();
    const sortedBossHours = [...bossByHour.keys()].sort((a, b) => a - b);
    let prevTop5Key = "";
    let top5Changes = 0;
    let bossHoursEvaluated = 0;
    for (const hour of sortedBossHours) {
      const ranked = bossByHour.get(hour)!.sort((a, b) => b.turnover - a.turnover || lexical(a.item.key, b.item.key));
      bossAlertCohortByHour.set(hour, new Set(ranked.slice(0, config.alerts.bossFragmentsLimit).map(({ item }) => item.key)));
      if (hour < fromHour || hour > toHour) continue;
      bossHoursEvaluated++;
      const top5 = ranked.slice(0, config.analytics.bossFragmentsLimit);
      for (const { item } of top5) {
        const stat = bossStats.get(item.key);
        if (stat) stat.hoursInTop5++;
      }
      const key = top5.map(({ item }) => item.key).join("\0");
      if (prevTop5Key && key !== prevTop5Key) top5Changes++;
      prevTop5Key = key;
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

    // Pass 2: Stream all grouped items for 6h/24h alert simulations and Daily calibration.
    const sim6h = SCALES_6H.map((scale) => ({
      scale,
      totalConfirmed: 0,
      totalFired: 0,
      firedDeliveryKeys: new Set<string>(),
      confirmedByHour: new Map<number, ConfirmedSim6h[]>(),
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

    const processGroupedItem = (
      item: MarketItem,
      rows: readonly { hour: number; sampleId: number; price: number | null; activity: number | null }[],
    ) => {
      const group = item.group;
      if (!group) return;
      const timeline = buildItemTimeline(
        league, item, rows, samplesById, validatedBySampleId,
        config.analytics.maxAgeMs, dataFromHour, toHour,
      );
      if (!timeline.length) return;

      // Daily evaluation at scheduled 09:00 local slots.
      if (group !== "core_currency" && group !== "boss_fragments") {
        const threshold = eligibility(item, config.analytics);
        if (threshold) {
          const dailyEntry = dailyPerGroup[group];
          const rowBySampleId = new Map(rows.map((r) => [r.sampleId, r]));
          const sourceStates = dailySourceState.get(`${item.source}\0${item.family}`);
          let historyStart = 0;
          for (let slotIdx = 0; slotIdx < dailySlots.length; slotIdx++) {
            const slot = dailySlots[slotIdx]!;
            const active = sourceStates?.[slotIdx];
            if (!active) continue;
            const row = rowBySampleId.get(active.sample.id);
            if (!row) continue;
            const raw = toStoredObservation(league, item, active.sample, row.price, row.activity);
            const valued = valueObservation(raw, active.sample.rates, config.analytics.maxAgeMs, active.validatedAt);
            const currentPoint = point(valued, "divine");
            if (!valued || !currentPoint) continue;

            const slotHour = marketHour(slot.at);
            while (historyStart < timeline.length && timeline[historyStart]!.hour < slotHour - lookbackHours - 1) {
              historyStart++;
            }
            const candidates: PricePoint[] = [];
            for (let j = historyStart; j < timeline.length && timeline[j]!.hour <= slotHour; j++) {
              const entry = timeline[j]!;
              if (entry.availableAt <= slot.at) candidates.push(entry.pricePoint);
            }
            const ch24 = referenceChange(currentPoint, candidates, 24 * HOUR);
            if (!ch24) continue;
            const okPrice = eligiblePrice(ch24.current.price, ch24.reference.price, threshold);
            const act = valued.activity;
            const okActivity = Boolean(act && eligibleActivity(group, act, threshold.minActivity));
            const nonzero = ch24.absolute !== 0;
            const scale = Math.max(ch24.current.price, ch24.reference.price);
            const okPercent = nonzero && atLeast(Math.abs(ch24.absolute), ch24.reference.price * (threshold.minPercent / 100), scale);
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
      }

      // Hourly 6h and 24h alert simulation (changed observations in [dataFromHour, toHour], recorded in [fromHour, toHour]).
      const settings = alertSettings(config.alerts, item);
      const signalType: AlertSignalType = group === "core_currency" ? "currency_rate" : "item_price";
      const priors6h = SCALES_6H.map((): ConfirmationState | null => null);
      const priors24h = SCALES_24H.map((): ConfirmationState | null => null);
      const lastFired24h = SCALES_24H.map((): number | null => null);
      let lastBase6hConfirmedAt: number | null = null;
      const rolling6h: Array<{ at: number; absPercent: number }> = [];
      const windowEntries: TimelinePoint[] = [];

      for (const entry of timeline) {
        const current = entry.pricePoint;
        while (windowEntries.length && entry.hour - windowEntries[0]!.hour > lookbackHours + 1) {
          windowEntries.shift();
        }

        if (entry.validatedAt === undefined && entry.hour >= dataFromHour && entry.hour <= toHour) {
          const inReportWindow = entry.hour >= fromHour;
          const acquiredAt = entry.valued.observation.fetchedAt;
          const warmup = leagueWarmup(league.id, { leagueId: league.id, at: league.selectedAt }, acquiredAt, config.analytics.warmup);
          const phase = phaseOf(warmup);
          const mult = warmup.percentMultiplier ?? 1;
          const phaseStart = warmupPhaseStart(league, warmup, config.analytics);
          if (entry.at < phaseStart) {
            priors6h.fill(null);
            priors24h.fill(null);
            windowEntries.push(entry);
            continue;
          }
          const phasePoints = windowEntries.filter((pt) => pt.at >= phaseStart).map((pt) => pt.pricePoint);
          const change6h = referenceChange(current, phasePoints, 6 * HOUR);
          const change24h = referenceChange(current, phasePoints, 24 * HOUR);
          const bossCohort = bossAlertCohortByHour.get(entry.hour);
          const localDay = dayFormatter.format(acquiredAt);

          if (change6h) {
            rolling6h.push({ at: entry.at, absPercent: Math.abs(change6h.percent) });
          }
          while (rolling6h.length && entry.at - rolling6h[0]!.at > COOLDOWN_24H_MS) rolling6h.shift();

          const eligible6h = change6h !== null && change6h.absolute !== 0 &&
            evaluateGroupGate(item, change6h, entry.valued.activity, warmup, config.analytics, bossCohort);

          for (let i = 0; i < SCALES_6H.length; i++) {
            const sim = sim6h[i]!;
            const prior = priors6h[i]!;
            const priority = eligible6h ? alertThresholdExceedance(change6h, settings, mult * sim.scale) : null;
            if (priority !== null) {
              const dir: -1 | 1 = change6h!.absolute > 0 ? 1 : -1;
              const activePrior = prior && prior.hour === entry.hour - 1 ? prior : null;
              if (activePrior && activePrior.phase === phase &&
                  activePrior.direction === dir && entry.at > activePrior.observedAt) {
                if (sim.scale === 1.0) lastBase6hConfirmedAt = entry.at;
                const alertSignal: AlertSignal = {
                  key: item.key,
                  group,
                  item,
                  change: change6h!,
                  activity: entry.valued.activity,
                  direction: dir,
                  priority,
                  minPercent: settings.minPercent * mult * sim.scale,
                  minAbsolute: settings.minAbsolute,
                  cooldownMs: settings.cooldownMs,
                  observedAt: entry.at,
                  type: signalType,
                };
                let entries = sim.confirmedByHour.get(entry.hour);
                if (!entries) { entries = []; sim.confirmedByHour.set(entry.hour, entries); }
                entries.push({
                  hour: entry.hour,
                  acquiredAt,
                  at: entry.at,
                  leagueDay: warmup.leagueDay,
                  phase,
                  signal: alertSignal,
                });
              }
              priors6h[i] = !prior || entry.at > prior.observedAt
                ? { hour: entry.hour, phase, direction: dir, observedAt: entry.at }
                : null;
            } else {
              priors6h[i] = null;
            }
          }

          const eligible24h = change24h !== null && change24h.absolute !== 0 &&
            evaluateGroupGate(item, change24h, entry.valued.activity, warmup, config.analytics, bossCohort);

          for (let i = 0; i < SCALES_24H.length; i++) {
            const sim = sim24h[i]!;
            const prior = priors24h[i]!;
            if (eligible24h && alertThresholdExceedance(change24h, settings, mult * sim.scale) !== null) {
              const dir: -1 | 1 = change24h.absolute > 0 ? 1 : -1;
              const activePrior = prior && prior.hour === entry.hour - 1 ? prior : null;
              const antiEchoOk = lastBase6hConfirmedAt === null || entry.at - lastBase6hConfirmedAt >= ANTI_ECHO_MS;
              if (antiEchoOk && activePrior && activePrior.phase === phase &&
                  activePrior.direction === dir && entry.at > activePrior.observedAt) {
                const fired = lastFired24h[i] === null || acquiredAt - lastFired24h[i]! >= COOLDOWN_24H_MS;
                if (fired) lastFired24h[i] = acquiredAt;
                if (inReportWindow) {
                  sim.totalConfirmed++;
                  if (fired) {
                    sim.totalFired++;
                    const max6h = rolling6h.length
                      ? round(rolling6h.reduce((max, sample) => Math.max(max, sample.absPercent), 0), 2)
                      : null;
                    pushTopExample(sim.examples, {
                      at: formatIso(entry.at),
                      localDay,
                      leagueDay: warmup.leagueDay,
                      phase,
                      group,
                      type: signalType,
                      itemName: item.name,
                      variant: item.variant,
                      direction: dir,
                      quote: current.quote,
                      prevPrice: round(change24h.reference.price),
                      currPrice: round(change24h.current.price),
                      percent: round(change24h.percent, 2),
                      absolute: round(change24h.absolute),
                      activityKind: entry.valued.activity?.kind ?? null,
                      activityValue: entry.valued.activity ? round(entry.valued.activity.value) : null,
                      max6hInLast24h: max6h,
                    }, MAX_SIMULATION_EXAMPLES);
                  }
                  addBucket(sim.buckets, phase, group, fired);
                }
              }
              priors24h[i] = !prior || entry.at > prior.observedAt
                ? { hour: entry.hour, phase, direction: dir, observedAt: entry.at }
                : null;
            } else {
              priors24h[i] = null;
            }
          }
        } else {
          priors6h.fill(null);
          priors24h.fill(null);
        }

        windowEntries.push(entry);
      }
    };

    let currentItem: MarketItem | null = null;
    let currentRows: Array<{ hour: number; sampleId: number; price: number | null; activity: number | null }> = [];
    for (const row of store.calibrationGroupedObservations(league, dataFromHour, toHour, extraIds)) {
      if (currentItem && currentItem.key !== row.item.key) {
        processGroupedItem(currentItem, currentRows);
        currentRows = [];
      }
      currentItem = row.item;
      currentRows.push(row);
    }
    if (currentItem) processGroupedItem(currentItem, currentRows);

    // Stage B: Chronological 6h alert replay (cooldown -> rank & message cap -> daily quota -> start cooldown).
    const alertMessageOptions = { timezone: config.daily.timezone, colors: config.alerts.colors };
    const priceTypes: readonly AlertSignalType[] = ["currency_rate", "item_price"];
    for (const sim of sim6h) {
      const cooldownUntil = new Map<string, number>();
      const usedQuotaByDay = new Map<string, { currency_rate: number; item_price: number }>();
      const sortedHours = [...sim.confirmedByHour.keys()].sort((a, b) => a - b);
      for (const hour of sortedHours) {
        const inReportWindow = hour >= fromHour && hour <= toHour;
        const hourEntries = sim.confirmedByHour.get(hour)!;
        for (const type of priceTypes) {
          const byType = hourEntries.filter((entry) => entry.signal.type === type);
          if (!byType.length) continue;
          const tickAt = byType.reduce((max, entry) => Math.max(max, entry.acquiredAt), 0);
          const localDay = dayFormatter.format(tickAt);
          const available: ConfirmedSim6h[] = [];
          for (const entry of byType) {
            if ((cooldownUntil.get(entry.signal.key) ?? -Infinity) <= tickAt) {
              available.push(entry);
            } else if (inReportWindow) {
              sim.totalConfirmed++;
              addBucket(sim.buckets, entry.phase, entry.signal.group, false);
            }
          }
          if (!available.length) continue;

          let includedEntries: ConfirmedSim6h[];
          let overflowEntries: ConfirmedSim6h[];
          if (available.length === 1) {
            includedEntries = available;
            overflowEntries = [];
          } else {
            const ranked = rankPriceSignals(available.map((e) => e.signal), config.analytics.weights);
            const includedKeys = new Set(
              buildPriceAlertMessage(ranked, league, alertMessageOptions).included.map((s) => s.key),
            );
            includedEntries = [];
            overflowEntries = [];
            for (const entry of available) {
              if (includedKeys.has(entry.signal.key)) includedEntries.push(entry);
              else overflowEntries.push(entry);
            }
          }

          const budget = type === "currency_rate"
            ? config.alerts.dailyBudgets.currencyRate
            : config.alerts.dailyBudgets.itemPrice;
          let dayUsed = usedQuotaByDay.get(localDay);
          if (!dayUsed) {
            dayUsed = { currency_rate: 0, item_price: 0 };
            usedQuotaByDay.set(localDay, dayUsed);
          }
          if (dayUsed[type] >= budget) {
            if (inReportWindow) {
              if (type === "currency_rate") sim.quotaSuppressedDays.currency.add(localDay);
              else sim.quotaSuppressedDays.item.add(localDay);
              for (const entry of available) {
                sim.totalConfirmed++;
                addBucket(sim.buckets, entry.phase, entry.signal.group, false);
              }
            }
            continue;
          }
          if (!includedEntries.length) continue;

          dayUsed[type]++;
          for (const entry of includedEntries) {
            cooldownUntil.set(entry.signal.key, tickAt + entry.signal.cooldownMs);
            if (inReportWindow) {
              sim.totalConfirmed++;
              sim.totalFired++;
              addBucket(sim.buckets, entry.phase, entry.signal.group, true);
              const change6h = entry.signal.change;
              pushTopExample(sim.examples, {
                at: formatIso(entry.at),
                localDay,
                leagueDay: entry.leagueDay,
                phase: entry.phase,
                group: entry.signal.group,
                type,
                itemName: entry.signal.item.name,
                variant: entry.signal.item.variant,
                direction: entry.signal.direction,
                quote: change6h.current.quote,
                prevPrice: round(change6h.reference.price),
                currPrice: round(change6h.current.price),
                percent: round(change6h.percent, 2),
                absolute: round(change6h.absolute),
                activityKind: entry.signal.activity?.kind ?? null,
                activityValue: entry.signal.activity ? round(entry.signal.activity.value) : null,
              }, MAX_SIMULATION_EXAMPLES);
            }
          }
          for (const entry of overflowEntries) {
            if (inReportWindow) {
              sim.totalConfirmed++;
              addBucket(sim.buckets, entry.phase, entry.signal.group, false);
            }
          }
          if (inReportWindow) {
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
      sim.confirmedByHour.clear();
    }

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
        grid6h: sim6h.map((sim) => {
          const currencyPerDay = evaluatedDays.map((day) => sim.dailyMessages.get(day)?.currency.size ?? 0);
          const itemPerDay = evaluatedDays.map((day) => sim.dailyMessages.get(day)?.item.size ?? 0);
          return {
            scale: sim.scale,
            totalConfirmed: sim.totalConfirmed,
            totalFired: sim.totalFired,
            totalMessages: sim.firedDeliveryKeys.size,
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
