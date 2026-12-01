import type {
  CurrentLeague, HealthStatus, MarketSource, ResponseMetadata, SourceHealth,
} from "./model.js";
import { marketSources } from "./model.js";
import { overviewFingerprint, SourceError } from "./provider.js";
import type { PoeNinja, ProviderResponse } from "./provider.js";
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
): Promise<{ update: PollUpdate; value: T | null } | null> {
  try {
    const result = await request;
    if (signal.aborted) return null;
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
  return {
    endpoint, family, hour, checkedAt,
    status: update.status,
    lastSuccessAt: success ? checkedAt : previous?.lastSuccessAt ?? null,
    lastChangedAt: update.status === "changed" ? checkedAt : previous?.lastChangedAt ?? null,
    fingerprint: update.fingerprint ?? previous?.fingerprint ?? null,
    etag: success && update.fingerprint !== undefined
      ? metadata?.etag ?? null
      : previous?.etag ?? null,
    httpDate: metadata?.httpDate ?? null,
    cacheAgeSeconds: metadata?.cacheAgeSeconds ?? null,
    nextRequestAt: update.retryAt ?? metadata?.nextRequestAt ?? null,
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

  async collect(hour: number, signal: AbortSignal): Promise<void> {
    const current = this.store.currentLeague();
    let previous = current;
    if (current) {
      const startAt = this.starts.get(current.id) ?? null;
      if (startAt !== current.startAt) {
        this.store.syncStart(current, startAt);
        previous = { ...current, startAt };
      }
    }
    const league = await this.discover(previous, hour, signal);
    if (!league || signal.aborted) return;

    const results: Partial<Record<HealthStatus, number>> = {};
    for (const source of this.sources) {
      if (signal.aborted) return;
      const status = await this.collectSource(league, source, hour, signal);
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

  private async discover(known: CurrentLeague | null, hour: number, signal: AbortSignal) {
    const previous = this.store.sourceHealth("leagues", "discovery");
    if (!due(previous, hour, this.clock()) || signal.aborted) return known;
    const result = await evaluate(this.provider.discover(previous?.etag ?? null, signal),
      signal, previous, ({ id, name }) => JSON.stringify([id, name]));
    if (!result) return known;

    const selected = result.value;
    const health = poll("leagues", "discovery", hour, this.clock(), previous, result.update);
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
    league: CurrentLeague, source: MarketSource, hour: number, signal: AbortSignal,
  ): Promise<HealthStatus | null> {
    const previous = this.store.sourceHealth(source.type, source.family);
    if (!due(previous, hour, this.clock())) return null;
    const result = await evaluate(this.provider.overview(league, source, previous?.etag ?? null, signal),
      signal, previous, overviewFingerprint);
    if (!result) return null;

    const health = poll(source.type, source.family, hour, this.clock(), previous, result.update);
    this.store.recordOverview(league, health, result.value ?? undefined);
    this.reportHealth(health, previous, league);
    return health.status;
  }
}
