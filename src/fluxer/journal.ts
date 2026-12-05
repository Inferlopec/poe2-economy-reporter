import type { DatabaseSync } from "node:sqlite";

export const deliverySchema = `
  CREATE TABLE fluxer_delivery (
    instance TEXT NOT NULL,
    bot TEXT NOT NULL,
    key TEXT NOT NULL,
    guild TEXT NOT NULL,
    channel TEXT NOT NULL,
    digest TEXT NOT NULL,
    nonce TEXT NOT NULL,
    eligibleUntil INTEGER NOT NULL,
    requestedAt INTEGER NOT NULL,
    attemptedAt INTEGER,
    retryVersion TEXT,
    checkedAt INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'unknown', 'sent', 'deleted')),
    message TEXT,
    deliveredAt INTEGER,
    CHECK ((state IN ('sent', 'deleted')) = (message IS NOT NULL AND deliveredAt IS NOT NULL)),
    CHECK (state != 'unknown' OR attemptedAt IS NOT NULL),
    PRIMARY KEY (instance, bot, key),
    UNIQUE (instance, bot, nonce),
    UNIQUE (instance, bot, channel, message)
  ) STRICT, WITHOUT ROWID;

  CREATE INDEX fluxer_delivery_unknown ON fluxer_delivery(instance, bot, guild, channel, checkedAt, key)
    WHERE state = 'unknown';
`;

/** Applied after deliverySchema. Runtime migration code owns invoking this once per database. */
export const retentionSchema = `
  ALTER TABLE fluxer_delivery ADD COLUMN expiresAt INTEGER;
  ALTER TABLE fluxer_delivery ADD COLUMN rolloverRequested INTEGER NOT NULL DEFAULT 0 CHECK (rolloverRequested IN (0, 1));
  ALTER TABLE fluxer_delivery ADD COLUMN rolloverAt INTEGER;
  ALTER TABLE fluxer_delivery ADD COLUMN retentionCheckedAt INTEGER;
  ALTER TABLE fluxer_delivery ADD COLUMN retentionKind TEXT CHECK (retentionKind IN ('daily', 'alert', 'market'));
  CREATE INDEX fluxer_delivery_retention ON fluxer_delivery(instance, bot, channel, retentionCheckedAt, expiresAt, key)
    WHERE state IN ('sent', 'unknown') AND expiresAt IS NOT NULL;
  CREATE INDEX fluxer_delivery_rollover ON fluxer_delivery(instance, bot, channel, rolloverRequested, state, key)
    WHERE rolloverRequested = 1;

  CREATE TABLE IF NOT EXISTS fluxer_retention_cursor (
    instance TEXT NOT NULL,
    bot TEXT NOT NULL,
    guild TEXT NOT NULL,
    channel TEXT NOT NULL,
    checkedAt INTEGER NOT NULL,
    PRIMARY KEY (instance, bot, guild)
  ) STRICT, WITHOUT ROWID;
`;

export interface DeliveryIntent {
  key: string;
  guild: string;
  channel: string;
  digest: string;
  nonce: string;
  eligibleUntil: number;
  requestedAt: number;
}

export interface DeliveryRow extends DeliveryIntent {
  state: "pending" | "unknown" | "sent" | "deleted";
  attemptedAt: number | null;
  retryVersion: string | null;
  message: string | null;
  deliveredAt: number | null;
  expiresAt: number | null;
  rolloverRequested: number;
  rolloverAt: number | null;
  retentionCheckedAt: number | null;
  retentionKind: "daily" | "alert" | "market" | null;
}

export interface RetentionHours {
  dailyHours: number;
  alertsHours: number;
  marketHours: number;
}

export const defaultRetentionHours: Readonly<RetentionHours> = Object.freeze({
  dailyHours: 24,
  alertsHours: 24,
  marketHours: 24,
});

export interface RetentionCandidate extends DeliveryRow {
  message: string | null;
}

function validHours(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= 8760;
}

function snowflakeKey(value: string): boolean {
  if (!/^[1-9]\d{0,19}$/.test(value)) return false;
  try { return BigInt(value) <= 0xffff_ffff_ffff_ffffn; } catch { return false; }
}

/** Classify exact application identities; prefix lookalikes and unrelated keys are never retained. */
export function retentionKindForKey(key: string): "daily" | "alert" | "market" | null {
  const daily = /^daily\/(\d{4}-\d{2}-\d{2})\/(\d{1,2})$/.exec(key);
  if (daily && Number(daily[2]) >= 1 && Number(daily[2]) <= 20 &&
      !Number.isNaN(Date.parse(`${daily[1]}T00:00:00.000Z`)) &&
      new Date(`${daily[1]}T00:00:00.000Z`).toISOString().slice(0, 10) === daily[1]) return "daily";
  if (/^alert\/\d{1,12}\/\d{1,15}\/(?:currency_rate|item_price|mechanic_activity)$/.test(key)) return "alert";
  const market = /^(?:market|help)\/(\d{1,20})\/(\d{1,20})(?:\/(\d{1,2}))?$/.exec(key);
  if (market && snowflakeKey(market[1]!) && snowflakeKey(market[2]!) &&
      (market[3] === undefined || (Number(market[3]) >= 2 && Number(market[3]) <= 20))) return "market";
  return null;
}

export function retentionHoursForKey(key: string, hours: RetentionHours = defaultRetentionHours): number | null {
  switch (retentionKindForKey(key)) {
    case "daily": return hours.dailyHours;
    case "alert": return hours.alertsHours;
    case "market": return hours.marketHours;
    default: return null;
  }
}

export interface RetentionStatus {
  expired: number;
  pending: number;
  unresolved: number;
  rollover: number;
}

export class DeliveryJournal {
  private readonly retentionHours: RetentionHours;
  private hasRetentionColumns: boolean;

  constructor(private readonly db: DatabaseSync, retentionHours: Partial<RetentionHours> = {}) {
    this.retentionHours = {...defaultRetentionHours, ...retentionHours};
    if (!Object.values(this.retentionHours).every(validHours)) throw Error("Invalid delivery retention hours");
    const columns = new Set((db.prepare("PRAGMA table_info(fluxer_delivery)").all() as Array<{name: string}>).map(row => row.name));
    this.hasRetentionColumns = columns.has("expiresAt") && columns.has("retentionKind");
  }

  /** Called by writable schema migration; explicitly separate so read-only opens never write. */
  migrateRetention(currentGeneration?: number, selectedAt?: number, now = Date.now()): void {
    if (!this.hasRetentionColumns) this.db.exec(retentionSchema);
    this.hasRetentionColumns = true;
    const delivered = this.db.prepare(`SELECT instance, bot, key, deliveredAt FROM fluxer_delivery
      WHERE deliveredAt IS NOT NULL`).all() as unknown as Array<{
        instance: string; bot: string; key: string; deliveredAt: number;
      }>;
    const setRetention = this.db.prepare(`UPDATE fluxer_delivery SET retentionKind = ?, expiresAt = COALESCE(expiresAt, ?)
      WHERE instance = ? AND bot = ? AND key = ?`);
    for (const row of delivered) {
      const kind = retentionKindForKey(row.key);
      const hours = retentionHoursForKey(row.key, this.retentionHours);
      if (kind !== null && hours !== null)
        setRetention.run(kind, row.deliveredAt + hours * 3_600_000, row.instance, row.bot, row.key);
    }
    const intents = this.db.prepare(`SELECT instance, bot, key FROM fluxer_delivery WHERE retentionKind IS NULL`)
      .all() as unknown as Array<{instance: string; bot: string; key: string}>;
    const setKind = this.db.prepare(`UPDATE fluxer_delivery SET retentionKind = ? WHERE instance = ? AND bot = ? AND key = ?`);
    for (const row of intents) {
      const kind = retentionKindForKey(row.key);
      if (kind) setKind.run(kind, row.instance, row.bot, row.key);
    }
    if (currentGeneration !== undefined && Number.isSafeInteger(currentGeneration) && currentGeneration > 1) {
      const oldAlerts = this.db.prepare(`SELECT instance, bot, key FROM fluxer_delivery
        WHERE state IN ('sent', 'unknown') AND retentionKind = 'alert'`).all() as unknown as
        Array<{instance: string; bot: string; key: string}>;
      const markOld = this.db.prepare(`UPDATE fluxer_delivery SET rolloverRequested = 1, rolloverAt = ?, retentionCheckedAt = NULL
        WHERE instance = ? AND bot = ? AND key = ?`);
      for (const row of oldAlerts) {
        const match = /^alert\/(\d+)\//.exec(row.key);
        if (match && Number(match[1]) < currentGeneration) markOld.run(now, row.instance, row.bot, row.key);
      }
      if (selectedAt !== undefined && Number.isSafeInteger(selectedAt))
        this.db.prepare(`UPDATE fluxer_delivery SET rolloverRequested = 1, rolloverAt = ?, retentionCheckedAt = NULL
          WHERE state IN ('sent', 'unknown') AND retentionKind = 'daily'
            AND requestedAt < ?`).run(now, selectedAt);
      if (selectedAt !== undefined && Number.isSafeInteger(selectedAt))
        this.db.prepare(`DELETE FROM fluxer_delivery WHERE state = 'pending' AND attemptedAt IS NULL
          AND requestedAt < ? AND retentionKind = 'daily'`).run(selectedAt);
    }
  }

  private requireRetentionSchema(): void {
    if (!this.hasRetentionColumns) throw Error("Delivery retention schema has not been migrated");
  }

  get(instance: string, bot: string, key: string): DeliveryRow | null {
    return (this.db.prepare(`SELECT * FROM fluxer_delivery WHERE instance = ? AND bot = ? AND key = ?`)
      .get(instance, bot, key) as unknown as DeliveryRow | undefined) ?? null;
  }

  discard(instance: string, bot: string, key: string): boolean {
    return this.db.prepare(`DELETE FROM fluxer_delivery
      WHERE instance = ? AND bot = ? AND key = ? AND state IN ('pending', 'deleted')`)
      .run(instance, bot, key).changes === 1;
  }

  reserve(instance: string, bot: string, intent: DeliveryIntent): DeliveryRow {
    if (this.hasRetentionColumns) {
      this.db.prepare(`INSERT INTO fluxer_delivery
        (instance, bot, key, guild, channel, digest, nonce, eligibleUntil, requestedAt, checkedAt, state, retentionKind)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?) ON CONFLICT(instance, bot, key) DO NOTHING`)
        .run(instance, bot, intent.key, intent.guild, intent.channel, intent.digest, intent.nonce,
          intent.eligibleUntil, intent.requestedAt, intent.requestedAt, retentionKindForKey(intent.key));
    } else {
      this.db.prepare(`INSERT INTO fluxer_delivery
        (instance, bot, key, guild, channel, digest, nonce, eligibleUntil, requestedAt, checkedAt, state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending') ON CONFLICT(instance, bot, key) DO NOTHING`)
        .run(instance, bot, intent.key, intent.guild, intent.channel, intent.digest, intent.nonce,
          intent.eligibleUntil, intent.requestedAt, intent.requestedAt);
    }
    return this.get(instance, bot, intent.key)!;
  }

  claim(instance: string, bot: string, key: string, now: number, retryVersion: string | null): boolean {
    return this.db.prepare(`UPDATE fluxer_delivery SET state = 'unknown', attemptedAt = ?, checkedAt = ?, retryVersion = ?
      WHERE instance = ? AND bot = ? AND key = ? AND state = 'pending' AND eligibleUntil > ?`)
      .run(now, now, retryVersion, instance, bot, key, now).changes === 1;
  }

  rejected(instance: string, bot: string, key: string): void {
    this.db.prepare(`UPDATE fluxer_delivery SET state = 'pending', attemptedAt = NULL, retryVersion = NULL
      WHERE instance = ? AND bot = ? AND key = ? AND state = 'unknown'`)
      .run(instance, bot, key);
  }

  sent(instance: string, bot: string, key: string, message: string, deliveredAt: number): void {
    const hours = retentionHoursForKey(key, this.retentionHours);
    if (!this.hasRetentionColumns) {
      this.db.prepare(`UPDATE fluxer_delivery SET state = 'sent', message = ?, deliveredAt = ?
        WHERE instance = ? AND bot = ? AND key = ? AND state = 'unknown'`)
        .run(message, deliveredAt, instance, bot, key);
      return;
    }
    this.db.prepare(`UPDATE fluxer_delivery SET state = 'sent', message = ?, deliveredAt = ?, expiresAt = ?
      , retentionKind = ?
      WHERE instance = ? AND bot = ? AND key = ? AND state = 'unknown'`)
      .run(message, deliveredAt, hours === null ? null : deliveredAt + hours * 3_600_000,
        retentionKindForKey(key), instance, bot, key);
  }

  edited(instance: string, bot: string, key: string, digest: string): void {
    this.db.prepare(`UPDATE fluxer_delivery SET digest = ? WHERE instance = ? AND bot = ? AND key = ? AND state = 'sent'`)
      .run(digest, instance, bot, key);
  }

  revisePending(instance: string, bot: string, key: string, digest: string): void {
    this.db.prepare(`UPDATE fluxer_delivery SET digest = ? WHERE instance = ? AND bot = ? AND key = ?
      AND state = 'pending' AND attemptedAt IS NULL`).run(digest, instance, bot, key);
  }

  reopenDeleted(instance: string, bot: string, key: string, digest: string, nonce: string, now: number): boolean {
    return this.db.prepare(`UPDATE fluxer_delivery SET state = 'pending', digest = ?, nonce = ?, eligibleUntil = ?,
      requestedAt = ?, attemptedAt = NULL, retryVersion = NULL, checkedAt = ?, message = NULL,
      deliveredAt = NULL, expiresAt = NULL, rolloverRequested = 0, rolloverAt = NULL, retentionCheckedAt = NULL
      WHERE instance = ? AND bot = ? AND key = ? AND state = 'deleted'`)
      .run(digest, nonce, Number.MAX_SAFE_INTEGER, now, now, instance, bot, key).changes === 1;
  }

  unresolved(instance: string, bot: string, guild: string, channel: string, before: number): DeliveryRow[] {
    return this.db.prepare(`SELECT * FROM fluxer_delivery
      WHERE instance = ? AND bot = ? AND guild = ? AND channel = ? AND state = 'unknown' AND checkedAt <= ?
      ORDER BY checkedAt, key LIMIT 20`).all(instance, bot, guild, channel, before) as unknown as DeliveryRow[];
  }

  checked(instance: string, bot: string, key: string, now: number): void {
    this.db.prepare(`UPDATE fluxer_delivery SET checkedAt = ?
      WHERE instance = ? AND bot = ? AND key = ? AND state = 'unknown'`).run(now, instance, bot, key);
  }

  deleted(instance: string, bot: string, key: string): void {
    this.db.prepare(`UPDATE fluxer_delivery SET state = 'deleted'
      WHERE instance = ? AND bot = ? AND key = ? AND state = 'sent'`)
      .run(instance, bot, key);
  }

  /**
   * Mark old-league application posts for cleanup and cancel sends which have not started.
   * A POST already claimed as unknown keeps this flag if it later resolves as sent.
   * Caller must invoke this inside the same SQLite transaction as league rotation.
   */
  requestLeagueRollover(now: number): number {
    if (!Number.isSafeInteger(now)) throw Error("Invalid rollover time");
    this.requireRetentionSchema();
    const marked = this.db.prepare(`UPDATE fluxer_delivery SET rolloverRequested = 1, rolloverAt = ?,
        retentionCheckedAt = NULL
      WHERE state IN ('sent', 'unknown') AND (
        retentionKind IN ('daily', 'alert')
      )`).run(now);
    const removed = this.db.prepare(`DELETE FROM fluxer_delivery
      WHERE state = 'pending' AND attemptedAt IS NULL AND retentionKind IN ('daily', 'alert')`).run();
    return Number(marked.changes) + Number(removed.changes);
  }

  /** Return distinct destinations that have due known messages or ambiguous attempted sends. */
  retentionDestinations(instance: string, bot: string, guild: string, now: number, checkedBefore: number,
    afterChannel: string | null, limit = 20): Array<{guild: string; channel: string}> {
    this.requireRetentionSchema();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw Error("Invalid retention destination limit");
    return this.db.prepare(`SELECT guild, channel, MIN(COALESCE(retentionCheckedAt, 0)) AS checked
      FROM fluxer_delivery
      WHERE instance = ? AND bot = ? AND guild = ? AND (
        (state = 'sent' AND retentionKind IS NOT NULL AND (rolloverRequested = 1 OR expiresAt <= ?)) OR
        (state = 'unknown' AND retentionKind IS NOT NULL AND (rolloverRequested = 1 OR expiresAt <= ? OR attemptedAt <= ? -
          CASE retentionKind WHEN 'daily' THEN ? WHEN 'alert' THEN ? ELSE ? END)) OR
        (state = 'pending' AND attemptedAt IS NULL AND ((rolloverRequested = 1 AND retentionKind IN ('daily', 'alert'))
          OR (eligibleUntil <= ? AND retentionKind IN ('daily', 'market'))))
      ) AND (retentionCheckedAt IS NULL OR retentionCheckedAt <= ?)
      GROUP BY guild, channel ORDER BY CASE WHEN ? IS NULL OR channel > ? THEN 0 ELSE 1 END, channel LIMIT ?`)
      .all(instance, bot, guild, now, now, now, this.retentionHours.dailyHours * 3_600_000,
        this.retentionHours.alertsHours * 3_600_000, this.retentionHours.marketHours * 3_600_000,
        now, checkedBefore, afterChannel, afterChannel, limit) as unknown as Array<{guild: string; channel: string}>;
  }

  retentionCursor(instance: string, bot: string, guild: string): string | null {
    this.requireRetentionSchema();
    const row = this.db.prepare(`SELECT channel FROM fluxer_retention_cursor WHERE instance = ? AND bot = ? AND guild = ?`)
      .get(instance, bot, guild) as {channel: string} | undefined;
    return row?.channel ?? null;
  }

  setRetentionCursor(instance: string, bot: string, guild: string, channel: string, now: number): void {
    this.requireRetentionSchema();
    this.db.prepare(`INSERT INTO fluxer_retention_cursor(instance, bot, guild, channel, checkedAt)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(instance, bot, guild) DO UPDATE SET
      channel = excluded.channel, checkedAt = excluded.checkedAt`)
      .run(instance, bot, guild, channel, now);
  }

  retentionHasMore(instance: string, bot: string, guild: string, now: number, checkedBefore: number): boolean {
    this.requireRetentionSchema();
    return Boolean(this.db.prepare(`SELECT 1 AS yes FROM fluxer_delivery
      WHERE instance = ? AND bot = ? AND guild = ? AND (
        (state = 'sent' AND retentionKind IS NOT NULL AND (rolloverRequested = 1 OR expiresAt <= ?)) OR
        (state = 'unknown' AND retentionKind IS NOT NULL AND (rolloverRequested = 1 OR expiresAt <= ? OR attemptedAt <= ? -
          CASE retentionKind WHEN 'daily' THEN ? WHEN 'alert' THEN ? ELSE ? END)) OR
        (state = 'pending' AND attemptedAt IS NULL AND ((rolloverRequested = 1 AND retentionKind IN ('daily', 'alert'))
          OR (eligibleUntil <= ? AND retentionKind IN ('daily', 'market'))))
      ) AND (retentionCheckedAt IS NULL OR retentionCheckedAt <= ?) LIMIT 1`)
      .get(instance, bot, guild, now, now, now, this.retentionHours.dailyHours * 3_600_000,
        this.retentionHours.alertsHours * 3_600_000, this.retentionHours.marketHours * 3_600_000,
        now, checkedBefore));
  }

  retentionCandidates(instance: string, bot: string, guild: string, channel: string, now: number,
    checkedBefore: number, limit = 10): RetentionCandidate[] {
    this.requireRetentionSchema();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error("Invalid retention candidate limit");
    return this.db.prepare(`SELECT * FROM fluxer_delivery
      WHERE instance = ? AND bot = ? AND guild = ? AND channel = ? AND (
        (state = 'sent' AND retentionKind IS NOT NULL AND (rolloverRequested = 1 OR expiresAt <= ?)) OR
        (state = 'unknown' AND retentionKind IS NOT NULL AND (rolloverRequested = 1 OR expiresAt <= ? OR attemptedAt <= ? -
          CASE retentionKind WHEN 'daily' THEN ? WHEN 'alert' THEN ? ELSE ? END)) OR
        (state = 'pending' AND attemptedAt IS NULL AND ((rolloverRequested = 1 AND retentionKind IN ('daily', 'alert'))
          OR (eligibleUntil <= ? AND retentionKind IN ('daily', 'market'))))
      ) AND (retentionCheckedAt IS NULL OR retentionCheckedAt <= ?)
      ORDER BY COALESCE(retentionCheckedAt, 0), COALESCE(expiresAt, eligibleUntil), key LIMIT ?`)
      .all(instance, bot, guild, channel, now, now, now,
        this.retentionHours.dailyHours * 3_600_000, this.retentionHours.alertsHours * 3_600_000,
        this.retentionHours.marketHours * 3_600_000, now, checkedBefore, limit) as unknown as RetentionCandidate[];
  }

  retentionChecked(instance: string, bot: string, key: string, now: number): void {
    this.requireRetentionSchema();
    this.db.prepare(`UPDATE fluxer_delivery SET retentionCheckedAt = ?
      WHERE instance = ? AND bot = ? AND key = ? AND state IN ('sent', 'unknown', 'deleted', 'pending')`)
      .run(now, instance, bot, key);
  }

  discardRetentionPending(instance: string, bot: string, key: string, now: number): boolean {
    this.requireRetentionSchema();
    return this.db.prepare(`DELETE FROM fluxer_delivery WHERE instance = ? AND bot = ? AND key = ?
      AND state = 'pending' AND attemptedAt IS NULL AND (
        (rolloverRequested = 1 AND retentionKind IN ('daily', 'alert')) OR
        (eligibleUntil <= ? AND retentionKind IN ('daily', 'market'))
      )`).run(instance, bot, key, now).changes === 1;
  }

  /** Remove a journal row only after its replay/alert interval can no longer depend on it. */
  pruneRetention(instance: string, bot: string, now: number, limit = 100): number {
    this.requireRetentionSchema();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw Error("Invalid retention prune limit");
    const tablePresent = (this.db.prepare(`SELECT 1 AS yes FROM sqlite_schema
      WHERE type = 'table' AND name = 'fluxer_command_cleanup'`).get() as {yes: number} | undefined)?.yes === 1;
    const commandGuard = tablePresent ? `AND NOT EXISTS (
        SELECT 1 FROM fluxer_command_cleanup c WHERE c.instance = d.instance AND c.bot = d.bot
          AND c.guild = d.guild AND c.channel = d.channel AND c.state = 'in_flight'
          AND (d.key = c.base_key OR (substr(d.key, 1, length(c.base_key) + 1) = c.base_key || '/'
            AND substr(d.key, length(c.base_key) + 2) GLOB '[0-9]*'))
      )` : "";
    const result = this.db.prepare(`DELETE FROM fluxer_delivery WHERE (instance, bot, key) IN (
      SELECT d.instance, d.bot, d.key FROM fluxer_delivery d WHERE d.instance = ? AND d.bot = ? AND d.expiresAt <= ?
        AND d.eligibleUntil <= ?
        AND d.state = 'deleted' AND d.retentionKind IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM alert_reservations r WHERE r.instance = d.instance AND r.bot = d.bot AND r.key = d.key)
        ${commandGuard}
      ORDER BY d.expiresAt, d.key LIMIT ?
    )`).run(instance, bot, now, now, limit);
    return Number(result.changes);
  }

  retentionStatus(now: number): RetentionStatus {
    this.requireRetentionSchema();
    const row = this.db.prepare(`SELECT
      SUM(CASE WHEN state = 'sent' AND (rolloverRequested = 1 OR expiresAt <= ?) THEN 1 ELSE 0 END) AS expired,
      SUM(CASE WHEN state = 'pending' AND attemptedAt IS NULL AND retentionKind IN ('daily', 'market')
        AND (rolloverRequested = 1 OR eligibleUntil <= ?) THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN state = 'unknown' THEN 1 ELSE 0 END) AS unresolved,
      SUM(CASE WHEN rolloverRequested = 1 AND state IN ('sent', 'unknown') THEN 1 ELSE 0 END) AS rollover
      FROM fluxer_delivery`).get(now, now) as {expired: number | null; pending: number | null;
        unresolved: number | null; rollover: number | null};
    return {expired: row.expired ?? 0, pending: row.pending ?? 0, unresolved: row.unresolved ?? 0,
      rollover: row.rollover ?? 0};
  }
}
