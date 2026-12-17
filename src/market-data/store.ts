import { DatabaseSync } from "node:sqlite";
import type { StatementSync } from "node:sqlite";
import { alertOutcomesSchema, alertSchema, AlertStore } from "../alerts/store.js";
import { chaseBaselineMigration, chaseSchema, ChaseStore } from "../chase/store.js";
import { dailySchema, DailyStore } from "../daily/store.js";
import { commandCleanupSchema, CommandCleanupStore } from "../fluxer/command-cleanup.js";
import { deliverySchema, DeliveryJournal } from "../fluxer/journal.js";
import type { RetentionConfig } from "../fluxer/retention-config.js";
import { HOUR, positive } from "../shared.js";
import { observationTime, sampleFreshnessAt, unchangedEvidenceAt } from "./evidence.js";
import { marketHour, standardFirstDiscovery } from "./model.js";
import type {
  ActivityKind, CurrentLeague, League, MarketItem, MarketOverview, MarketSource, SourceHealth,
} from "./model.js";
import { diagnosticsWindowMs } from "./request-policy.js";
import type { ProviderRequestJournal, ProviderState, ProviderStop } from "./request-policy.js";
import { toQuote } from "./quotes.js";
import type { PriceCurrency } from "./quotes.js";
import { coreCurrencies } from "./taxonomy.js";

export const databaseName = "market.sqlite";
const schemaVersion = 10;
const busyTimeoutMs = 5_000;
const schema = `
  CREATE TABLE current_league (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    generation INTEGER NOT NULL,
    selectedAt INTEGER NOT NULL,
    startAt INTEGER
  ) STRICT;

  CREATE TABLE polls (
    endpoint TEXT NOT NULL,
    family TEXT NOT NULL CHECK (family IN ('discovery', 'exchange', 'stash')),
    hour INTEGER NOT NULL,
    checkedAt INTEGER NOT NULL,
    lastSuccessAt INTEGER,
    lastChangedAt INTEGER,
    status TEXT NOT NULL CHECK (status IN ('changed', 'unchanged', 'stale', 'unavailable')),
    fingerprint TEXT,
    etag TEXT,
    httpDate INTEGER,
    cacheAgeSeconds INTEGER,
    nextRequestAt INTEGER,
    error TEXT,
    PRIMARY KEY (endpoint, family, hour)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE catalog (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL,
    family TEXT NOT NULL CHECK (family IN ('exchange', 'stash')),
    sourceId TEXT NOT NULL,
    name TEXT NOT NULL,
    variant TEXT,
    corrupted INTEGER CHECK (corrupted IN (0, 1)),
    category TEXT,
    marketGroup TEXT,
    mechanics TEXT NOT NULL CHECK (json_valid(mechanics) AND json_type(mechanics) = 'array'),
    iconUrl TEXT,
    detailsId TEXT
  ) STRICT;

  CREATE TABLE samples (
    id INTEGER PRIMARY KEY,
    endpoint TEXT NOT NULL,
    family TEXT NOT NULL CHECK (family IN ('exchange', 'stash')),
    hour INTEGER NOT NULL,
    fetchedAt INTEGER NOT NULL,
    httpDate INTEGER,
    cacheAgeSeconds INTEGER,
    etag TEXT,
    fingerprint TEXT NOT NULL,
    priceUnit TEXT,
    UNIQUE (endpoint, family, hour)
  ) STRICT;

  CREATE INDEX samples_by_hour ON samples(hour, id);

  CREATE TABLE sample_rates (
    sampleId INTEGER NOT NULL REFERENCES samples(id),
    quote TEXT NOT NULL,
    unitsPerPrimary REAL NOT NULL CHECK (unitsPerPrimary > 0),
    PRIMARY KEY (sampleId, quote)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE observations (
    itemId INTEGER NOT NULL REFERENCES catalog(id),
    hour INTEGER NOT NULL,
    sampleId INTEGER NOT NULL REFERENCES samples(id),
    price REAL CHECK (price > 0),
    activity REAL CHECK (activity >= 0),
    PRIMARY KEY (itemId, hour)
  ) STRICT, WITHOUT ROWID;

  CREATE INDEX observations_by_sample ON observations(sampleId);
`;

const collectionCycleSchema = `
  CREATE TABLE collection_cycle_tracking (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    fromHour INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE completed_collection_cycles (
    hour INTEGER PRIMARY KEY,
    completedAt INTEGER NOT NULL
  ) STRICT;
`;

const providerSchema = `
  CREATE TABLE provider_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    lastRequestAt INTEGER,
    stopStatus INTEGER CHECK (stopStatus IN (403, 429)),
    endpoint TEXT,
    receivedAt INTEGER,
    retryAt INTEGER
  ) STRICT;
  INSERT INTO provider_state (singleton) VALUES (1);

  CREATE TABLE provider_requests (
    id INTEGER PRIMARY KEY,
    startedAt INTEGER NOT NULL,
    retry INTEGER NOT NULL CHECK (retry IN (0, 1)),
    status INTEGER
  ) STRICT;
  CREATE INDEX provider_requests_by_time ON provider_requests(startedAt);
`;

const currentGeneration = `EXISTS (SELECT 1 FROM current_league WHERE generation = ? AND id = ?)`;
const catalogFields = `
  key, source, family, sourceId, name, variant, corrupted, category, marketGroup AS "group",
  mechanics, iconUrl, detailsId
`;

type CatalogRow = Omit<MarketItem, "corrupted" | "mechanics"> & {
  corrupted: 0 | 1 | null;
  mechanics: string;
};

function readItem(row: CatalogRow): MarketItem {
  return {
    ...row, corrupted: row.corrupted === null ? null : !!row.corrupted,
    mechanics: JSON.parse(row.mechanics) as MarketItem["mechanics"],
  };
}

const quoteFilter = (quote?: PriceCurrency | "any_quote"): { sql: string; params: string[] } => {
  if (!quote) return { sql: "", params: [] };
  if (quote === "any_quote") {
    return {
      sql: `AND o.price IS NOT NULL AND s.priceUnit IS NOT NULL AND (
        s.priceUnit IN ('divine', 'exalted')
        OR EXISTS (SELECT 1 FROM sample_rates r WHERE r.sampleId = s.id AND r.quote IN ('divine', 'exalted'))
      )`,
      params: [],
    };
  }
  return {
    sql: `AND o.price IS NOT NULL AND s.priceUnit IS NOT NULL AND (
      s.priceUnit = ?
      OR EXISTS (SELECT 1 FROM sample_rates r WHERE r.sampleId = s.id AND r.quote = ?)
    )`,
    params: [quote, quote],
  };
};

const observationFields = `
  l.id AS leagueId, l.generation AS leagueGeneration,
  c.key, c.source, c.family, c.sourceId, o.hour, o.sampleId,
  NULL AS sourceObservedAt, s.fetchedAt, s.httpDate, s.cacheAgeSeconds, s.etag,
  s.fingerprint AS snapshotFingerprint,
  o.price, s.priceUnit, o.activity,
  CASE c.family WHEN 'stash' THEN 'listings' ELSE 'turnover' END AS activityKind,
  CASE c.family WHEN 'stash' THEN 'count' ELSE s.priceUnit END AS activityUnit
`;

export interface CalibrationSample {
  id: number;
  endpoint: string;
  family: MarketItem["family"];
  hour: number;
  fetchedAt: number;
  httpDate: number | null;
  cacheAgeSeconds: number | null;
  etag: string | null;
  fingerprint: string;
  priceUnit: string | null;
  divineRate: number | null;
  exaltedRate: number | null;
}

export interface CalibrationSampleRef {
  id: number;
  endpoint: string;
  family: MarketItem["family"];
  hour: number;
  fetchedAt: number;
}

export interface CalibrationRawObservation {
  hour: number;
  sampleId: number;
  itemId: number;
  price: number | null;
  activity: number | null;
}

export interface StoredObservation {
  leagueId: string;
  leagueGeneration: number;
  key: string;
  source: string;
  family: MarketItem["family"];
  sourceId: string;
  hour: number;
  sampleId: number;
  sourceObservedAt: number | null;
  fetchedAt: number;
  httpDate: number | null;
  cacheAgeSeconds: number | null;
  etag: string | null;
  snapshotFingerprint: string;
  price: number | null;
  priceUnit: string | null;
  activity: number | null;
  activityKind: ActivityKind;
  activityUnit: string | null;
}

export class MarketStore implements ProviderRequestJournal {
  private readonly db: DatabaseSync;
  readonly delivery: DeliveryJournal;
  readonly commandCleanup: CommandCleanupStore;
  readonly daily: DailyStore;
  readonly chase: ChaseStore;
  readonly alerts: AlertStore;
  private readonly installedSchema: number;
  private readonly putPoll: StatementSync;
  private readonly putItem: StatementSync;
  private readonly putSample: StatementSync;
  private readonly putRate: StatementSync;
  private readonly putObservation: StatementSync;
  private readonly getCalibrationSample: StatementSync;

  constructor(path: string, readOnly = false, retention?: RetentionConfig) {
    this.db = new DatabaseSync(path, { readOnly, timeout: busyTimeoutMs });
    try {
      this.db.exec("PRAGMA foreign_keys = ON");
      const version = () => this.db.prepare("PRAGMA user_version").get()?.user_version;
      if (!readOnly && version() !== schemaVersion) {
        this.transaction(() => {
          const installed = version();
          if (installed === schemaVersion) return;
          if (installed === 0) {
            const tables = this.db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'`).get();
            if (tables) throw Error("Unversioned database already contains tables");
            this.db.exec(schema);
          } else if (typeof installed !== "number" || installed < 1 || installed >= schemaVersion) {
            throw Error("Unsupported market database schema version");
          }
          if (installed < 2) this.db.exec(deliverySchema);
          if (installed < 3) this.db.exec(dailySchema);
          if (installed < 4) this.db.exec(chaseSchema);
          if (installed < 5) this.db.exec(alertSchema);
          if (installed < 6) {
            this.db.exec(commandCleanupSchema);
            const current = this.currentLeague();
            new DeliveryJournal(this.db, retention).migrateRetention(current?.generation, current?.selectedAt);
          }
          if (installed < 7) this.db.exec(providerSchema);
          if (installed < 8) this.db.exec(alertOutcomesSchema);
          if (installed < 9) this.db.exec(collectionCycleSchema);
          if (installed >= 4) this.db.exec(chaseBaselineMigration);
          this.db.exec(`PRAGMA user_version = ${schemaVersion}`);
        });
      }
      const installed = version();
      if (typeof installed !== "number" || (installed !== schemaVersion &&
          !(readOnly && installed >= 1 && installed < schemaVersion)))
        throw Error("Unsupported market database schema version");
      this.installedSchema = installed;
      this.delivery = new DeliveryJournal(this.db, retention);
      this.commandCleanup = new CommandCleanupStore(this.db);
      this.daily = new DailyStore(this.db);
      this.chase = new ChaseStore(this.db);
      this.alerts = new AlertStore(this.db);
      if (!readOnly) {
        this.db.exec(`PRAGMA journal_mode = WAL;
          PRAGMA synchronous = FULL;
          PRAGMA wal_autocheckpoint = 1000;
          PRAGMA journal_size_limit = 8388608;`);
      }
      this.putPoll = this.db.prepare(`INSERT INTO polls VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      this.putItem = this.db.prepare(`
        INSERT INTO catalog (key, source, family, sourceId, name, variant, corrupted, category,
          marketGroup, mechanics, iconUrl, detailsId)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET name = excluded.name, category = coalesce(excluded.category, catalog.category),
          marketGroup = excluded.marketGroup, mechanics = excluded.mechanics, iconUrl = coalesce(excluded.iconUrl, catalog.iconUrl),
          detailsId = coalesce(excluded.detailsId, catalog.detailsId)
        RETURNING id
      `);
      this.putSample = this.db.prepare(`
        INSERT INTO samples (endpoint, family, hour, fetchedAt, httpDate, cacheAgeSeconds, etag,
          fingerprint, priceUnit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      this.putRate = this.db.prepare("INSERT INTO sample_rates VALUES (?, ?, ?)");
      this.putObservation = this.db.prepare("INSERT INTO observations VALUES (?, ?, ?, ?, ?)");
      this.getCalibrationSample = this.db.prepare(`
        SELECT s.id, s.endpoint, s.family, s.hour, s.fetchedAt, s.httpDate, s.cacheAgeSeconds,
          s.etag, s.fingerprint, s.priceUnit,
          (SELECT unitsPerPrimary FROM sample_rates WHERE sampleId = s.id AND quote = 'divine') AS divineRate,
          (SELECT unitsPerPrimary FROM sample_rates WHERE sampleId = s.id AND quote = 'exalted') AS exaltedRate
        FROM samples s WHERE s.id = ? AND ${currentGeneration}
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  private transaction<T>(run: () => T, write = true): T {
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  providerState(): ProviderState {
    if (this.installedSchema < 7) return {lastRequestAt: null, stop: null};
    const row = this.db.prepare(`SELECT lastRequestAt, stopStatus, endpoint, receivedAt, retryAt
      FROM provider_state WHERE singleton = 1`).get() as unknown as {
      lastRequestAt: number | null; stopStatus: number | null; endpoint: string;
      receivedAt: number; retryAt: number;
    };
    const {lastRequestAt, stopStatus, endpoint, receivedAt, retryAt} = row;
    const stop = stopStatus === 403 ? {status: 403 as const, endpoint, receivedAt, retryAt: null}
      : stopStatus === 429 ? {status: 429 as const, endpoint, receivedAt, retryAt} : null;
    return {lastRequestAt, stop};
  }

  pruneProviderRequests(now: number): void {
    this.db.prepare("DELETE FROM provider_requests WHERE startedAt <= ?").run(now - diagnosticsWindowMs);
  }

  beginProviderRequest(at: number, retry: boolean): number {
    return this.transaction(() => {
      this.pruneProviderRequests(at);
      this.db.prepare("UPDATE provider_state SET lastRequestAt = ? WHERE singleton = 1").run(at);
      return Number(this.db.prepare("INSERT INTO provider_requests (startedAt, retry) VALUES (?, ?)")
        .run(at, Number(retry)).lastInsertRowid);
    });
  }

  finishProviderRequest(id: number, status: number | null, stop?: ProviderStop): void {
    const finish = () => this.db.prepare("UPDATE provider_requests SET status = ? WHERE id = ?").run(status, id);
    if (!stop) {
      finish();
      return;
    }
    this.transaction(() => {
      finish();
      this.db.prepare(`UPDATE provider_state SET stopStatus = ?, endpoint = ?, receivedAt = ?, retryAt = ?
        WHERE singleton = 1`).run(stop.status, stop.endpoint, stop.receivedAt, stop.retryAt);
    });
  }

  clearProviderBlock(): boolean {
    return this.db.prepare(`UPDATE provider_state SET stopStatus = NULL, endpoint = NULL,
      receivedAt = NULL, retryAt = NULL WHERE singleton = 1 AND stopStatus = 403`).run().changes > 0;
  }

  providerRequests(now: number) {
    if (this.installedSchema < 7) return null;
    return this.db.prepare(`SELECT count(*) AS requests, count(*) FILTER (WHERE retry) AS retries,
      count(*) FILTER (WHERE status = 200) AS http200, count(*) FILTER (WHERE status = 304) AS http304,
      count(*) FILTER (WHERE status = 403) AS http403, count(*) FILTER (WHERE status = 429) AS http429,
      count(*) FILTER (WHERE status IS NULL OR status NOT IN (200, 304, 403, 429)) AS otherFailures
      FROM provider_requests WHERE startedAt > ? AND startedAt <= ?`).get(now - diagnosticsWindowMs, now);
  }

  currentLeague(): CurrentLeague | null {
    return (this.db.prepare("SELECT id, name, generation, selectedAt, startAt FROM current_league")
      .get() as unknown as CurrentLeague | undefined) ?? null;
  }

  sourceHealth(endpoint: string, family: SourceHealth["family"], asOf?: number): SourceHealth | null {
    const row = asOf === undefined
      ? this.db.prepare("SELECT * FROM polls WHERE endpoint = ? AND family = ? ORDER BY hour DESC LIMIT 1")
        .get(endpoint, family)
      : this.db.prepare(`SELECT * FROM polls WHERE endpoint = ? AND family = ? AND checkedAt <= ?
        ORDER BY hour DESC LIMIT 1`).get(endpoint, family, asOf);
    return (row as unknown as SourceHealth | undefined) ?? null;
  }

  isBetweenLeagues(asOf: number): boolean {
    const discovery = this.db.prepare(`
      SELECT error FROM polls
      WHERE endpoint = 'leagues' AND family = 'discovery' AND checkedAt <= ?
        AND (status IN ('changed', 'unchanged') OR error = ?)
      ORDER BY hour DESC LIMIT 1
    `).get(asOf, standardFirstDiscovery);
    return discovery?.error === standardFirstDiscovery;
  }

  // Consumers materialize their result inside one SQLite read snapshot across a league rollover.
  readCurrent<T>(read: (league: CurrentLeague) => T): T | null {
    return this.transaction(() => {
      const league = this.currentLeague();
      return league ? read(league) : null;
    }, false);
  }

  private writePoll(health: SourceHealth): void {
    this.putPoll.run(health.endpoint, health.family, health.hour, health.checkedAt,
      health.lastSuccessAt, health.lastChangedAt, health.status, health.fingerprint, health.etag,
      health.httpDate, health.cacheAgeSeconds, health.nextRequestAt, health.error);
  }

  private checkLeague(expected: CurrentLeague | null): CurrentLeague | null {
    const league = this.currentLeague();
    if (expected?.generation !== league?.generation || expected?.id !== league?.id)
      throw Error("Market league changed while the provider request was in flight");
    return league;
  }

  recordDiscovery(
    expected: CurrentLeague | null, selected: League | null, startAt: number | null,
    health: SourceHealth,
  ): CurrentLeague | null {
    return this.transaction(() => {
      const current = this.checkLeague(expected);
      const previous = this.sourceHealth("leagues", "discovery");
      if (previous && previous.hour >= health.hour) return current;
      if (selected && selected.id !== current?.id) {
        if (current) {
          this.delivery.requestLeagueRollover(health.checkedAt);
          // Keep the scheduled day to avoid sending a second report on the same day.
          this.daily.clearPayload();
        }
        this.chase.reset();
        this.alerts.reset();
        this.db.exec(`
          DELETE FROM observations;
          DELETE FROM sample_rates;
          DELETE FROM samples;
          DELETE FROM catalog;
          DELETE FROM polls;
          DELETE FROM completed_collection_cycles;
        `);
        this.db.prepare(`INSERT OR REPLACE INTO current_league VALUES (1, ?, ?, ?, ?, ?)`)
          .run(selected.id, selected.name, (current?.generation ?? 0) + 1, health.checkedAt, startAt);
      } else if (selected) {
        this.db.prepare("UPDATE current_league SET name = ?, startAt = ? WHERE singleton = 1")
          .run(selected.name, startAt);
      }
      this.writePoll(health);
      return this.currentLeague();
    });
  }

  syncStart(league: CurrentLeague, startAt: number | null): void {
    this.db.prepare(`UPDATE current_league SET startAt = ? WHERE id = ? AND generation = ?`)
      .run(startAt, league.id, league.generation);
  }

  recordOverview(league: CurrentLeague, health: SourceHealth, overview?: MarketOverview): void {
    if (health.status === "changed" && !overview)
      throw Error("Missing market overview for a changed snapshot");
    if (overview && (overview.source.type !== health.endpoint || overview.source.family !== health.family))
      throw Error("Market overview does not match the checked source");
    this.transaction(() => {
      this.checkLeague(league);
      const previous = this.sourceHealth(health.endpoint, health.family);
      if (previous && previous.hour >= health.hour) return;
      this.writePoll(health);
      if (!overview) return;

      let sampleId: number | bigint | null = null;
      if (health.status === "changed") {
        sampleId = this.putSample.run(health.endpoint, health.family, health.hour, health.checkedAt,
          health.httpDate, health.cacheAgeSeconds, health.etag, health.fingerprint, overview.primary)
          .lastInsertRowid;
        for (const [quote, units] of Object.entries(overview.rates))
          this.putRate.run(sampleId, quote, units);
      }

      for (const { item, price, activity } of overview.lines) {
        const { id } = this.putItem.get(item.key, item.source, item.family, item.sourceId, item.name,
          item.variant, item.corrupted === null ? null : Number(item.corrupted), item.category,
          item.group, JSON.stringify(item.mechanics), item.iconUrl, item.detailsId)!;
        if (sampleId !== null) {
          if (typeof id !== "number") throw Error("Missing persisted market item ID");
          this.putObservation.run(id, health.hour, sampleId, price, activity);
        }
      }
    });
  }

  catalog(league: CurrentLeague): MarketItem[] {
    const rows = this.db.prepare(`
      SELECT ${catalogFields} FROM catalog WHERE ${currentGeneration} ORDER BY id
    `).all(league.generation, league.id) as unknown as CatalogRow[];
    return rows.map(readItem);
  }

  item(league: CurrentLeague, key: string): MarketItem | null {
    const row = this.db.prepare(`
      SELECT ${catalogFields} FROM catalog WHERE key = ? AND ${currentGeneration}
    `).get(key, league.generation, league.id) as unknown as CatalogRow | undefined;
    return row ? readItem(row) : null;
  }

  history(league: CurrentLeague, key: string, fromHour = 0, toHour = Number.MAX_SAFE_INTEGER, quote?: PriceCurrency) {
    const filter = quoteFilter(quote);
    return this.db.prepare(`
      SELECT ${observationFields}
      FROM catalog c JOIN observations o ON o.itemId = c.id JOIN samples s ON s.id = o.sampleId
      CROSS JOIN current_league l
      WHERE c.key = ? AND o.hour BETWEEN ? AND ? AND l.generation = ? AND l.id = ? ${filter.sql}
      ORDER BY o.hour
    `).iterate(key, fromHour, toHour, league.generation, league.id, ...filter.params) as IterableIterator<StoredObservation>;
  }

  *validatedHistory(league: CurrentLeague, key: string, fromHour: number, toHour: number, asOf: number,
    newestFirst = false, quote?: PriceCurrency | "any_quote") {
    const filter = quoteFilter(quote);
    const rows = this.db.prepare(`
      SELECT ${observationFields},
        p.hour AS validationHour, p.checkedAt, p.lastChangedAt, p.status, p.fingerprint,
        p.httpDate AS validationHttpDate, p.cacheAgeSeconds AS validationCacheAge
      FROM catalog c
      JOIN polls p ON p.endpoint = c.source AND p.family = c.family
      JOIN samples s ON s.endpoint = p.endpoint AND s.family = p.family
        AND s.hour = CAST(p.lastChangedAt / ${HOUR} AS INTEGER)
      JOIN observations o ON o.itemId = c.id AND o.hour = s.hour AND o.sampleId = s.id
      CROSS JOIN current_league l
      WHERE c.key = ? AND p.hour BETWEEN ? AND ? AND p.checkedAt <= ? AND p.status = 'unchanged'
        AND l.generation = ? AND l.id = ? ${filter.sql}
      ORDER BY p.hour ${newestFirst ? "DESC" : "ASC"}
    `).iterate(key, fromHour, toHour, asOf, league.generation, league.id, ...filter.params) as IterableIterator<
      StoredObservation & {
        validationHour: number; checkedAt: number; lastChangedAt: number | null;
        status: string; fingerprint: string | null; validationHttpDate: number | null; validationCacheAge: number | null;
      }>;
    for (const { validationHour, checkedAt, lastChangedAt, status, fingerprint,
      validationHttpDate, validationCacheAge, ...sample } of rows) {
      const validatedAt = unchangedEvidenceAt({ checkedAt, lastChangedAt, status, fingerprint,
        httpDate: validationHttpDate, cacheAgeSeconds: validationCacheAge }, sample);
      // A cached result from an earlier hour cannot fill a missed or failed collection interval.
      if (validatedAt !== undefined && marketHour(validatedAt) === validationHour) yield { sample, validatedAt };
    }
  }

  itemObservationsNewestFirst(league: CurrentLeague, key: string, asOf: number, quote?: PriceCurrency | "any_quote") {
    const filter = quoteFilter(quote);
    return this.db.prepare(`
      SELECT ${observationFields}
      FROM catalog c JOIN observations o ON o.itemId = c.id JOIN samples s ON s.id = o.sampleId
      CROSS JOIN current_league l
      WHERE c.key = ? AND s.fetchedAt <= ? AND l.generation = ? AND l.id = ? ${filter.sql}
      ORDER BY o.hour DESC
    `).iterate(key, asOf, league.generation, league.id, ...filter.params) as IterableIterator<StoredObservation>;
  }

  latestSourceObservations(league: CurrentLeague, source: MarketSource, asOf: number, key?: string) {
    return this.db.prepare(`
      SELECT ${observationFields}
      FROM samples s JOIN observations o ON o.sampleId = s.id JOIN catalog c ON c.id = o.itemId
      CROSS JOIN current_league l
      WHERE s.id = (
        SELECT id FROM samples WHERE endpoint = ? AND family = ? AND fetchedAt <= ?
        ORDER BY hour DESC LIMIT 1
      ) AND (? IS NULL OR c.key = ?) AND l.generation = ? AND l.id = ?
    `).iterate(source.type, source.family, asOf, key ?? null, key ?? null, league.generation, league.id) as IterableIterator<StoredObservation>;
  }

  observationsAt(league: CurrentLeague, hour: number) {
    return this.db.prepare(`
      SELECT ${observationFields}
      FROM samples s JOIN observations o ON o.sampleId = s.id JOIN catalog c ON c.id = o.itemId
      CROSS JOIN current_league l
      WHERE s.hour = ? AND l.generation = ? AND l.id = ?
    `).iterate(hour, league.generation, league.id) as IterableIterator<StoredObservation>;
  }

  sampleRates(league: CurrentLeague, sampleId: number): ReadonlyMap<string, number> {
    const rows = this.db.prepare(`
      SELECT quote, unitsPerPrimary FROM sample_rates WHERE sampleId = ? AND ${currentGeneration}
    `).all(sampleId, league.generation, league.id) as { quote: string; unitsPerPrimary: number }[];
    return new Map(rows.map(({ quote, unitsPerPrimary }) => [quote, unitsPerPrimary]));
  }

  *calibrationSampleTimeline(league: CurrentLeague, toHour: number): IterableIterator<CalibrationSampleRef> {
    const rows = this.db.prepare(`
      SELECT s.id, s.endpoint, s.family, s.hour, s.fetchedAt
      FROM samples s WHERE s.hour <= ? AND ${currentGeneration}
      ORDER BY s.hour, s.id
    `).iterate(toHour, league.generation, league.id) as IterableIterator<CalibrationSampleRef>;
    yield* rows;
  }

  calibrationSample(league: CurrentLeague, sampleId: number): CalibrationSample | null {
    return this.getCalibrationSample.get(sampleId, league.generation, league.id) as unknown as CalibrationSample | undefined ?? null;
  }

  calibrationPolls(league: CurrentLeague, fromHour: number, toHour: number): SourceHealth[] {
    return this.db.prepare(`
      SELECT endpoint, family, hour, checkedAt, lastSuccessAt, lastChangedAt, status, fingerprint,
        etag, httpDate, cacheAgeSeconds, nextRequestAt, error
      FROM polls
      WHERE family IN ('exchange', 'stash') AND hour BETWEEN ? AND ? AND ${currentGeneration}
      ORDER BY endpoint, family, hour
    `).all(fromHour, toHour, league.generation, league.id) as unknown as SourceHealth[];
  }

  startCollectionCycleTracking(hour: number): void {
    this.db.prepare(`INSERT INTO collection_cycle_tracking (singleton, fromHour) VALUES (1, ?)
      ON CONFLICT DO NOTHING`).run(hour);
  }

  recordCompletedCollectionCycle(hour: number, completedAt: number): void {
    this.db.prepare(`INSERT INTO completed_collection_cycles (hour, completedAt)
      SELECT ?, ? FROM current_league WHERE singleton = 1
      ON CONFLICT DO NOTHING`).run(hour, completedAt);
  }

  collectionCycleCoverage(fromHour: number, toHour: number, asOf: number) {
    const completedByHour = new Map<number, number>();
    if (this.installedSchema < 9) return { trackedFromHour: null, completedByHour };
    const tracking = this.db.prepare(`SELECT fromHour FROM collection_cycle_tracking
      WHERE singleton = 1 AND fromHour <= ?`).get(marketHour(asOf)) as
      { fromHour: number } | undefined;
    const rows = this.db.prepare(`SELECT hour, completedAt FROM completed_collection_cycles
      WHERE hour BETWEEN ? AND ? AND completedAt <= ?`).iterate(fromHour, toHour, asOf) as
      IterableIterator<{ hour: number; completedAt: number }>;
    for (const { hour, completedAt } of rows) completedByHour.set(hour, completedAt);
    return { trackedFromHour: tracking?.fromHour ?? null, completedByHour };
  }

  calibrationCatalog(league: CurrentLeague): Map<number, MarketItem> {
    const rows = this.db.prepare(`
      SELECT id, ${catalogFields}
      FROM catalog
      WHERE marketGroup IS NOT NULL AND ${currentGeneration}
      ORDER BY id
    `).all(league.generation, league.id) as unknown as Array<CatalogRow & { id: number }>;
    return new Map(rows.map(({ id, ...itemRow }) => [id, readItem(itemRow)]));
  }

  *calibrationObservationsByHour(
    league: CurrentLeague, fromHour: number, toHour: number,
  ): IterableIterator<CalibrationRawObservation> {
    const rows = this.db.prepare(`
      SELECT s.hour, o.sampleId, o.itemId, o.price, o.activity
      FROM samples s
      JOIN observations o ON o.sampleId = s.id
      JOIN catalog c ON c.id = o.itemId
      WHERE s.hour BETWEEN ? AND ? AND c.marketGroup IS NOT NULL
        AND ? = (SELECT generation FROM current_league WHERE singleton = 1)
        AND ? = (SELECT id FROM current_league WHERE singleton = 1)
      ORDER BY s.hour, s.id
    `).iterate(fromHour, toHour, league.generation, league.id) as IterableIterator<CalibrationRawObservation>;
    yield* rows;
  }

  calibrationSampleObservations(
    league: CurrentLeague, sampleId: number,
  ): Array<{ itemId: number; price: number | null; activity: number | null }> {
    return this.db.prepare(`
      SELECT o.itemId, o.price, o.activity
      FROM observations o
      JOIN catalog c ON c.id = o.itemId
      WHERE o.sampleId = ? AND c.marketGroup IS NOT NULL AND ${currentGeneration}
    `).all(sampleId, league.generation, league.id) as unknown as Array<{
      itemId: number; price: number | null; activity: number | null;
    }>;
  }

  coreRates(league: CurrentLeague, hour: number) {
    const rows = this.db.prepare(`
      WITH core(sourceId, quote) AS (VALUES ${coreCurrencies.map(() => "(?, ?)").join(", ")})
      SELECT c.sourceId, o.price, s.priceUnit, r.unitsPerPrimary
      FROM samples s JOIN observations o ON o.sampleId = s.id JOIN catalog c ON c.id = o.itemId
      JOIN core ON core.sourceId = c.sourceId
      LEFT JOIN sample_rates r ON r.sampleId = s.id AND r.quote = core.quote
      WHERE s.endpoint = 'Currency' AND s.family = 'exchange' AND s.hour = ?
        AND ${currentGeneration}
    `).all(...coreCurrencies.flatMap(({ id, quote }) => [id, quote]), hour,
      league.generation, league.id) as {
      sourceId: string; price: number | null; priceUnit: string | null; unitsPerPrimary: number | null;
    }[];
    const observations = new Map(rows.map((row) => [row.sourceId, row]));
    return coreCurrencies.map((currency) => {
      const row = observations.get(currency.id);
      const rate = row ? toQuote(row.price, row.priceUnit, currency.quote, row.unitsPerPrimary ?? undefined) : null;
      return { ...currency, rate: positive(rate) ? rate : null };
    });
  }

  status(now = Date.now()) {
    return this.transaction(() => ({
      schemaVersion: this.installedSchema,
      league: this.currentLeague(),
      catalog: this.db.prepare(`
        SELECT source, family, count(*) AS items FROM catalog GROUP BY source, family ORDER BY source
      `).all(),
      sources: (this.db.prepare(`
        SELECT endpoint, family, hour, checkedAt, lastSuccessAt, lastChangedAt, status, error, nextRequestAt
        FROM polls p WHERE hour = (SELECT max(hour) FROM polls
          WHERE endpoint = p.endpoint AND family = p.family) ORDER BY endpoint
      `).all() as unknown as SourceHealth[]).map(health => {
        const { endpoint, family, lastChangedAt, lastSuccessAt } = health;
        const sample = lastChangedAt === null ? undefined : this.db.prepare(`
          SELECT NULL AS sourceObservedAt, fetchedAt, httpDate, cacheAgeSeconds, fingerprint AS snapshotFingerprint
          FROM samples WHERE endpoint = ? AND family = ? AND hour = ? AND fetchedAt = ?
        `).get(endpoint, family, marketHour(lastChangedAt), lastChangedAt) as Pick<StoredObservation,
          "sourceObservedAt" | "fetchedAt" | "httpDate" | "cacheAgeSeconds" | "snapshotFingerprint"> | undefined;
        const validation = lastSuccessAt === null ? undefined : this.db.prepare(`
          SELECT * FROM polls WHERE endpoint = ? AND family = ? AND hour = ? AND checkedAt = ?
        `).get(endpoint, family, marketHour(lastSuccessAt), lastSuccessAt) as unknown as SourceHealth | undefined;
        const latestObservationAt = sample ? observationTime(sample) : null;
        const freshnessAt = sample
          ? (validation && unchangedEvidenceAt(validation, sample)) ?? sampleFreshnessAt(sample) : null;
        return { ...health, latestObservationAt, freshnessAt };
      }),
      latestCurrencyHour: this.db.prepare(`
        SELECT max(hour) AS hour FROM samples WHERE endpoint = 'Currency' AND family = 'exchange'
      `).get()?.hour ?? null,
      daily: this.installedSchema >= 3 ? this.daily.status() : null,
      chase: this.installedSchema >= 4 ? this.chase.status() : null,
      alerts: this.installedSchema >= 5 ? this.alerts.status() : null,
      retention: this.installedSchema >= 6 ? this.delivery.retentionStatus(now) : null,
      commandCleanup: this.installedSchema >= 6 ? this.commandCleanup.status() : null,
      storage: {
        pageSize: this.db.prepare("PRAGMA page_size").get()?.page_size,
        pages: this.db.prepare("PRAGMA page_count").get()?.page_count,
        reusablePages: this.db.prepare("PRAGMA freelist_count").get()?.freelist_count,
      },
    }), false);
  }

  checkpoint() {
    return this.db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
  }

  truncateWalAfterRollover() {
    // Let SQLite resume automatic checkpointing if a reader still pins an old snapshot.
    this.db.exec("PRAGMA busy_timeout = 0");
    try {
      return this.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    }
  }
}
