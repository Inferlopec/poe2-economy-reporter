import { HOUR } from "../shared.js";
import type {
  CurrentLeague, HealthStatus, MarketSource, ResponseMetadata, SourceHealth,
} from "./model.js";
import { marketHour, marketSources, standardFirstDiscovery } from "./model.js";
import { overviewFingerprint, SourceError } from "./provider.js";
import type { PoeNinja, ProviderResponse } from "./provider.js";
import { CollectionWindowClosed, ProviderPaused, requestSpacingEnds } from "./request-policy.js";
import type { MarketStore } from "./store.js";

export { marketHour } from "./model.js";

function due(previous: SourceHealth | null, hour: number, now: number): boolean {
  return (!previous || previous.hour < hour) && (previous?.nextRequestAt ?? 0) <= now;
}

interface PollUpdate {
  status: HealthStatus;
  metadata?: ResponseMetadata;
  fingerprint?: string;
  error?: string;
  retryAt?: number | null;
}

async function evaluate<T>(
  request: Promise<ProviderResponse<T>>,
  signal: AbortSignal,
  previous: SourceHealth | null,
  fingerprintOf: (result: T) => string,
  withinWindow: () => boolean,
): Promise<{ update: PollUpdate; value: T | null } | null> {
  try {
    const result = await request;
    if (signal.aborted) return null;
    if (!withinWindow()) throw new CollectionWindowClosed();
    if (result.status === "ok") {
      const fingerprint = fingerprintOf(result.value);
      return { value: result.value, update: {
        status: fingerprint === previous?.fingerprint ? "unchanged" : "changed",
        metadata: result.metadata, fingerprint,
      } };
    }
    return { value: null, update: {
      status: result.status, metadata: result.metadata,
      ...(result.status === "stale" ? { error: "Provider served a stale cached response" } : {}),
    } };
  } catch (error) {
    if (signal.aborted) return null;
    if (!(error instanceof SourceError)) throw error;
    if (!withinWindow()) throw new CollectionWindowClosed();
    return { value: null, update: {
      status: "unavailable", error: error.message, retryAt: error.retryAt,
    } };
  }
}

function poll(
  endpoint: string, family: SourceHealth["family"], hour: number, checkedAt: number,
  previous: SourceHealth | null, update: PollUpdate,
): SourceHealth {
  const success = update.status === "changed" || update.status === "unchanged";
  const metadata = update.metadata;
  const previousEtag = previous?.etag ?? null;
  const etag = metadata?.discardValidator ? null
    : !success ? previousEtag
    : metadata?.etag ?? (update.fingerprint === undefined ? previousEtag : null);
  return {
    endpoint, family, hour, checkedAt,
    status: update.status,
    lastSuccessAt: success ? checkedAt : previous?.lastSuccessAt ?? null,
    lastChangedAt: update.status === "changed" ? checkedAt : previous?.lastChangedAt ?? null,
    fingerprint: update.fingerprint ?? previous?.fingerprint ?? null,
    etag,
    httpDate: metadata?.httpDate ?? null,
    cacheAgeSeconds: metadata?.cacheAgeSeconds ?? null,
    nextRequestAt: update.retryAt ?? metadata?.nextRequestAt ??
      (success && update.fingerprint === undefined ? previous?.nextRequestAt ?? null : null),
    error: update.error ?? null,
  };
}

export class MarketCollector {
  constructor(
    private readonly store: MarketStore,
    private readonly provider: PoeNinja,
    private readonly starts: ReadonlyMap<string, number>,
    private readonly sources: readonly MarketSource[] = marketSources,
    private readonly clock: () => number = Date.now,
    private readonly log: (entry: object) => void = (entry) => console.log(JSON.stringify(entry)),
    private readonly leagueChanged?: () => void,
  ) {}

  async collect(hour: number, signal: AbortSignal): Promise<"complete" | "paused" | "window_closed"> {
    try {
      await this.collectWindow(hour, signal);
      return "complete";
    } catch (error) {
      if (error instanceof CollectionWindowClosed) return "window_closed";
      if (!(error instanceof ProviderPaused)) throw error;
      this.log({component: "market-data", event: "provider_paused", ...error.stop});
      return "paused";
    }
  }

  private async collectWindow(hour: number, signal: AbortSignal): Promise<void> {
    const before = (hour + 1) * HOUR;
    if (this.clock() >= before) throw new CollectionWindowClosed();
    const current = this.store.currentLeague();
    let previous = current;
    if (current) {
      const startAt = this.starts.get(current.id) ?? null;
      if (startAt !== current.startAt) {
        this.store.syncStart(current, startAt);
        previous = { ...current, startAt };
      }
    }
    const league = await this.discover(previous, hour, before, signal);
    if (!league || signal.aborted) return;

    const results: Partial<Record<HealthStatus, number>> = {};
    for (const source of this.sources) {
      if (signal.aborted) return;
      if (this.clock() >= before) throw new CollectionWindowClosed();
      const status = await this.collectSource(league, source, hour, before, signal);
      if (status) results[status] = (results[status] ?? 0) + 1;
    }
    this.log({ component: "market-data", league: league.id, hour, results });
  }

  private reportHealth(health: SourceHealth, previous: SourceHealth | null, league: CurrentLeague | null): void {
    if (health.error)
      this.log({ component: "market-data", league: league?.id ?? null, source: health.endpoint,
        family: health.family, hour: health.hour, status: health.status, error: health.error });
    else if (previous?.status === "unavailable" || previous?.status === "stale")
      this.log({ component: "market-data", league: league?.id ?? null, source: health.endpoint,
        family: health.family, hour: health.hour, status: health.status, previousStatus: previous.status });
  }

  private async discover(known: CurrentLeague | null, hour: number, before: number, signal: AbortSignal) {
    const previous = this.store.sourceHealth("leagues", "discovery");
    if (!due(previous, hour, this.clock()) || signal.aborted) return known;
    const result = await evaluate(this.provider.discover(previous?.etag ?? null, signal, before),
      signal, previous, ({ id, name }) => JSON.stringify([id, name]), () => this.clock() < before);
    if (!result) return known;

    const selected = result.value;
    const health = poll("leagues", "discovery", hour, this.clock(), previous, result.update);
    if (health.error === standardFirstDiscovery) health.etag = null;
    const startAt = selected ? this.starts.get(selected.id) ?? null : null;
    const league = this.store.recordDiscovery(known, selected, startAt, health);
    this.reportHealth(health, previous, league);
    if (league && league.generation !== known?.generation) {
      this.log({ component: "market-data", league: league.id, generation: league.generation,
        previousLeague: known?.id ?? null, startAt: league.startAt });
      if (known) {
        const checkpoint = this.store.truncateWalAfterRollover();
        this.log({ component: "market-data", operation: "rollover_checkpoint", league: league.id, checkpoint });
      }
      this.leagueChanged?.();
    }
    return league;
  }

  private async collectSource(
    league: CurrentLeague, source: MarketSource, hour: number, before: number, signal: AbortSignal,
  ): Promise<HealthStatus | null> {
    const previous = this.store.sourceHealth(source.type, source.family);
    if (!due(previous, hour, this.clock())) return null;
    const result = await evaluate(this.provider.overview(league, source, previous?.etag ?? null, signal, before),
      signal, previous, overviewFingerprint, () => this.clock() < before);
    if (!result) return null;

    const health = poll(source.type, source.family, hour, this.clock(), previous, result.update);
    this.store.recordOverview(league, health, result.value ?? undefined);
    this.reportHealth(health, previous, league);
    return health.status;
  }
}


export function nextEligibleCollectionAt(store: MarketStore, sources: readonly MarketSource[], now: number): number | null {
  const {lastRequestAt, stop} = store.providerState();
  if (stop?.status === 403) return null;
  const earliest = Math.max(now, stop?.retryAt ?? 0, requestSpacingEnds(lastRequestAt));
  const discovery = store.sourceHealth("leagues", "discovery");
  const polls = store.currentLeague()
    ? [discovery, ...sources.map(source => store.sourceHealth(source.type, source.family))]
    : [discovery];
  return Math.min(...polls.map(poll => {
    if (due(poll, marketHour(earliest), earliest)) return earliest;
    return Math.max((marketHour(earliest) + 1) * HOUR, ((poll?.hour ?? -1) + 1) * HOUR,
      Math.ceil((poll?.nextRequestAt ?? 0) / HOUR) * HOUR);
  }));
}
