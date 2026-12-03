import type { DatabaseSync } from "node:sqlite";

export type AlertType = "currency_rate" | "item_price" | "mechanic_activity";
export type AlertOutcomeKind =
  | "sent" | "cooldown" | "quota" | "message_limit" | "expired" | "unknown" | "send_failed" | "unavailable";

export interface AlertOutcomeInput {
  type: AlertType;
  marketGroup: string;
  signalKey: string;
  itemName: string;
  variant: string | null;
  direction: -1 | 1;
  quote: "divine" | "exalted";
  prevPrice: number;
  currPrice: number;
  percent: number;
  absolute: number;
  activityKind: "turnover" | "listings" | null;
  activityValue: number | null;
  outcome: AlertOutcomeKind;
}

export interface AlertOutcomeRow extends AlertOutcomeInput {
  generation: number;
  hour: number;
  day: string;
  phase: string;
  recordedAt: number;
}

export interface AlertReplayDelivery {
  hour: number;
  type: AlertType;
  state: "sent" | "deleted" | "unknown";
  attemptedAt: number | null;
  deliveredAt: number | null;
  signalKeys: readonly string[];
}

export interface AlertTarget {
  instance: string;
  bot: string;
  guild: string;
  channel: string;
}

export interface AlertEvidence {
  key: string;
  direction: -1 | 1;
  observedAt: number;
}

export const alertSchema = `
  CREATE TABLE alert_ticks (
    generation INTEGER NOT NULL,
    hour INTEGER NOT NULL,
    phase TEXT NOT NULL,
    PRIMARY KEY (generation, hour)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE alert_confirmations (
    generation INTEGER NOT NULL,
    key TEXT NOT NULL,
    direction INTEGER NOT NULL CHECK (direction IN (-1, 1)),
    observedAt INTEGER NOT NULL,
    hour INTEGER NOT NULL,
    phase TEXT NOT NULL,
    PRIMARY KEY (generation, key)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE alert_confirmed (
    generation INTEGER NOT NULL,
    hour INTEGER NOT NULL,
    key TEXT NOT NULL,
    direction INTEGER NOT NULL CHECK (direction IN (-1, 1)),
    observedAt INTEGER NOT NULL,
    phase TEXT NOT NULL,
    PRIMARY KEY (generation, hour, key)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE alert_reservations (
    key TEXT PRIMARY KEY,
    generation INTEGER NOT NULL,
    hour INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('currency_rate', 'item_price', 'mechanic_activity')),
    day TEXT NOT NULL,
    instance TEXT NOT NULL,
    bot TEXT NOT NULL,
    guild TEXT NOT NULL,
    channel TEXT NOT NULL,
    eligibleUntil INTEGER NOT NULL,
    reservedAt INTEGER NOT NULL,
    UNIQUE (generation, hour, type)
  ) STRICT;

  CREATE INDEX alert_reservations_by_day ON alert_reservations(day, type, key);
  CREATE TABLE alert_signal_locks (
    generation INTEGER NOT NULL,
    signalKey TEXT NOT NULL,
    reservationKey TEXT NOT NULL REFERENCES alert_reservations(key) ON DELETE CASCADE,
    cooldownMs INTEGER NOT NULL CHECK (cooldownMs > 0),
    PRIMARY KEY (generation, signalKey)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX alert_locks_by_reservation ON alert_signal_locks(reservationKey);
`;

export const alertOutcomesSchema = `
  CREATE TABLE alert_outcomes (
    generation INTEGER NOT NULL,
    hour INTEGER NOT NULL,
    day TEXT NOT NULL,
    phase TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('currency_rate', 'item_price', 'mechanic_activity')),
    marketGroup TEXT NOT NULL,
    signalKey TEXT NOT NULL,
    itemName TEXT NOT NULL,
    variant TEXT,
    direction INTEGER NOT NULL CHECK (direction IN (-1, 1)),
    quote TEXT NOT NULL CHECK (quote IN ('divine', 'exalted')),
    prevPrice REAL NOT NULL CHECK (prevPrice > 0),
    currPrice REAL NOT NULL CHECK (currPrice > 0),
    percent REAL NOT NULL,
    absolute REAL NOT NULL,
    activityKind TEXT CHECK (activityKind IN ('turnover', 'listings')),
    activityValue REAL CHECK (activityValue >= 0),
    outcome TEXT NOT NULL CHECK (outcome IN (
      'sent', 'cooldown', 'quota', 'message_limit', 'expired', 'unknown', 'send_failed', 'unavailable'
    )),
    recordedAt INTEGER NOT NULL,
    PRIMARY KEY (generation, hour, signalKey)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX alert_outcomes_by_hour ON alert_outcomes(generation, hour);
`;

export interface AlertReservationInput {
  generation: number;
  hour: number;
  type: AlertType;
  day: string;
  now: number;
  eligibleUntil: number;
  /** Per-type daily message budget. */
  limit: number;
  target: AlertTarget;
  signals: readonly { key: string; cooldownMs: number }[];
}

export type AlertReserveResult =
  | { state: "reserved"; key: string }
  | { state: "quota" | "unavailable" };

interface LockRow {
  generation: number;
  signalKey: string;
  reservationKey: string;
  cooldownMs: number;
  eligibleUntil: number;
  attemptedAt: number | null;
  deliveredAt: number | null;
  state: "pending" | "unknown" | "sent" | "deleted" | null;
}

const validInt = (value: number) => Number.isSafeInteger(value);
const maxSignalsPerMessage = 10;
const validOutcomes = new Set<AlertOutcomeKind>([
  "sent", "cooldown", "quota", "message_limit", "expired", "unknown", "send_failed", "unavailable",
]);

/** Durable confirmation, quota and cooldown state backed by the Fluxer delivery journal. */
export class AlertStore {
  constructor(private readonly db: DatabaseSync) {}

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  evaluate<T extends AlertEvidence>(generation: number, hour: number, phase: string,
    evidence: readonly T[]): T[] | null {
    if (!validInt(generation) || generation < 0 || !validInt(hour) || !phase.trim() ||
        evidence.some(({key, direction, observedAt}) =>
          !key.trim() || (direction !== -1 && direction !== 1) || !validInt(observedAt)) ||
        new Set(evidence.map(({key}) => key)).size !== evidence.length)
      throw Error("Invalid alert evaluation");

    return this.transaction(() => {
      const current = this.db.prepare("SELECT generation FROM current_league WHERE singleton = 1")
        .get() as {generation: number} | undefined;
      if (current?.generation !== generation) return null;
      const lastTick = this.db.prepare("SELECT MAX(hour) AS hour FROM alert_ticks WHERE generation = ?")
        .get(generation) as {hour: number | null} | undefined;
      if (lastTick?.hour !== null && lastTick?.hour !== undefined && hour <= lastTick.hour) return null;
      const inserted = this.db.prepare(`INSERT INTO alert_ticks(generation, hour, phase) VALUES (?, ?, ?)
        ON CONFLICT(generation, hour) DO NOTHING`).run(generation, hour, phase).changes;
      if (inserted !== 1) return null;

      const previous = this.db.prepare(`SELECT key, direction, observedAt, hour, phase
        FROM alert_confirmations WHERE generation = ?`).all(generation) as unknown as Array<{
          key: string; direction: -1 | 1; observedAt: number; hour: number; phase: string;
        }>;
      const byKey = new Map(previous.map((row) => [row.key, row]));
      const confirmed: T[] = [];
      const putConfirmation = this.db.prepare(`INSERT INTO alert_confirmations
        (generation, key, direction, observedAt, hour, phase) VALUES (?, ?, ?, ?, ?, ?)`);
      const putConfirmed = this.db.prepare(`INSERT INTO alert_confirmed
        (generation, hour, key, direction, observedAt, phase) VALUES (?, ?, ?, ?, ?, ?)`);
      this.db.prepare("DELETE FROM alert_confirmations WHERE generation = ?").run(generation);
      for (const item of evidence) {
        const prior = byKey.get(item.key);
        if (prior?.hour === hour - 1 && prior.phase === phase && prior.direction === item.direction &&
            item.observedAt > prior.observedAt) {
          confirmed.push(item);
          putConfirmed.run(generation, hour, item.key, item.direction, item.observedAt, phase);
        }
        // A repeated or regressing provider timestamp cannot establish fresh evidence for a later tick.
        if (!prior || item.observedAt > prior.observedAt)
          putConfirmation.run(generation, item.key, item.direction, item.observedAt, hour, phase);
      }
      this.db.prepare("DELETE FROM alert_confirmed WHERE generation = ? AND hour < ? - 1")
        .run(generation, hour);
      this.db.prepare("DELETE FROM alert_ticks WHERE generation = ? AND hour < ? - 48")
        .run(generation, hour);
      return confirmed;
    });
  }

  available<T extends AlertEvidence & { cooldownMs: number }>(generation: number, now: number,
    signals: readonly T[]): T[] {
    if (!validInt(generation) || !validInt(now)) throw Error("Invalid alert availability query");
    return this.transaction(() => {
      const unique = new Set<string>();
      for (const signal of signals) {
        if (!signal.key.trim() || !validInt(signal.cooldownMs) || signal.cooldownMs <= 0 || unique.has(signal.key))
          throw Error("Invalid alert signal");
        unique.add(signal.key);
      }
      this.prune(now);
      const blocked = this.expireLocks(generation, now);
      const current = this.db.prepare("SELECT generation FROM current_league WHERE singleton = 1")
        .get() as {generation: number} | undefined;
      if (current?.generation !== generation) return [];
      return signals.filter(({key}) => !blocked.has(key));
    });
  }

  reserve(input: AlertReservationInput): AlertReserveResult {
    const {generation, hour, type, day, now, eligibleUntil, limit, target, signals} = input;
    if (!validInt(generation) || generation < 0 || !validInt(hour) || !validInt(now) ||
        !validInt(eligibleUntil) || eligibleUntil <= now || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        !["currency_rate", "item_price", "mechanic_activity"].includes(type) ||
        !validInt(limit) || limit < 0 || ![target.instance, target.bot, target.guild, target.channel].every(value =>
          typeof value === "string" && value.length > 0) ||
        !signals.length || signals.length > maxSignalsPerMessage ||
        new Set(signals.map(({key}) => key)).size !== signals.length || signals.some(({key, cooldownMs}) =>
          !key.trim() || !validInt(cooldownMs) || cooldownMs <= 0))
      throw Error("Invalid alert reservation");

    return this.transaction(() => {
      this.prune(now, day);
      this.expireLocks(generation, now);
      const current = this.db.prepare("SELECT generation FROM current_league WHERE singleton = 1")
        .get() as {generation: number} | undefined;
      const latest = this.db.prepare("SELECT MAX(hour) AS hour FROM alert_ticks WHERE generation = ?")
        .get(generation) as {hour: number | null} | undefined;
      if (current?.generation !== generation || latest?.hour !== hour || eligibleUntil <= now) return {state: "unavailable"};
      const confirmed = this.db.prepare(`SELECT key FROM alert_confirmed
        WHERE generation = ? AND hour = ? AND phase = (SELECT phase FROM alert_ticks WHERE generation = ? AND hour = ?)`)
        .all(generation, hour, generation, hour) as unknown as Array<{key: string}>;
      const confirmedKeys = new Set(confirmed.map(({key}) => key));
      if (signals.some(({key}) => !confirmedKeys.has(key))) return {state: "unavailable"};

      const priorLock = this.db.prepare(`SELECT signalKey FROM alert_signal_locks
        WHERE generation = ? AND signalKey IN (${signals.map(() => "?").join(",")})`).all(generation,
        ...signals.map(({key}) => key)) as unknown as Array<{signalKey: string}>;
      if (priorLock.length) return {state: "unavailable"};

      const used = this.db.prepare(`SELECT COUNT(*) AS count
        FROM alert_reservations r LEFT JOIN fluxer_delivery d
          ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key
        WHERE r.day = ? AND r.type = ? AND (d.state IN ('unknown', 'sent', 'deleted') OR
          (d.state IS NULL OR d.state = 'pending') AND r.eligibleUntil > ?)`)
        .get(day, type, now) as {count: number};
      if (used.count >= limit) return {state: "quota"};

      const key = `alert/${generation}/${hour}/${type}`;
      const taken = this.db.prepare(`INSERT INTO alert_reservations
        (key, generation, hour, type, day, instance, bot, guild, channel, eligibleUntil, reservedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(key, generation, hour,
        type, day, target.instance, target.bot, target.guild, target.channel, eligibleUntil, now).changes;
      if (!taken) return {state: "unavailable"};
      const addLock = this.db.prepare(`INSERT INTO alert_signal_locks
        (generation, signalKey, reservationKey, cooldownMs) VALUES (?, ?, ?, ?)`);
      for (const signal of signals) addLock.run(generation, signal.key, key, signal.cooldownMs);
      return {state: "reserved", key};
    });
  }

  /** Release only an unattempted intent; journal ownership after an attempt is retained. */
  release(key: string): void {
    if (!key.trim()) throw Error("Invalid alert reservation key");
    this.transaction(() => {
      const row = this.db.prepare("SELECT instance, bot FROM alert_reservations WHERE key = ?")
        .get(key) as {instance: string; bot: string} | undefined;
      if (!row) return;
      const journal = this.db.prepare(`SELECT state, attemptedAt FROM fluxer_delivery
        WHERE instance = ? AND bot = ? AND key = ?`).get(row.instance, row.bot, key) as
        {state: string; attemptedAt: number | null} | undefined;
      if (journal && (journal.state !== "pending" || journal.attemptedAt !== null)) return;
      if (journal) this.db.prepare(`DELETE FROM fluxer_delivery
        WHERE instance = ? AND bot = ? AND key = ? AND state = 'pending' AND attemptedAt IS NULL`)
        .run(row.instance, row.bot, key);
      this.db.prepare("DELETE FROM alert_reservations WHERE key = ?").run(key);
    });
  }

  /** Called inside MarketStore's existing rollover transaction. */
  reset(): void {
    const old = this.db.prepare(`SELECT r.key, r.instance, r.bot, d.state, d.attemptedAt
      FROM alert_reservations r LEFT JOIN fluxer_delivery d
        ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key`).all() as unknown as Array<{
          key: string; instance: string; bot: string; state: string | null; attemptedAt: number | null;
        }>;
    for (const row of old) {
      if (row.state === null || (row.state === "pending" && row.attemptedAt === null)) {
        if (row.state === "pending") this.db.prepare(`DELETE FROM fluxer_delivery
          WHERE instance = ? AND bot = ? AND key = ? AND state = 'pending' AND attemptedAt IS NULL`)
          .run(row.instance, row.bot, row.key);
        this.db.prepare("DELETE FROM alert_reservations WHERE key = ?").run(row.key);
      }
    }
    this.db.exec(`DELETE FROM alert_ticks; DELETE FROM alert_confirmations; DELETE FROM alert_confirmed;
      DELETE FROM alert_signal_locks;`);
    if (this.hasOutcomesTable()) this.db.exec("DELETE FROM alert_outcomes;");
  }

  private hasOutcomesTable(): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'alert_outcomes'").get());
  }

  recordOutcomes(
    generation: number, hour: number, day: string, phase: string, recordedAt: number,
    entries: readonly AlertOutcomeInput[],
  ): void {
    if (!validInt(generation) || generation < 0 || !validInt(hour) || hour < 0 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day) || !phase.trim() || !validInt(recordedAt) || recordedAt < 0)
      throw Error("Invalid alert outcome context");
    for (const entry of entries) {
      if (!["currency_rate", "item_price", "mechanic_activity"].includes(entry.type) ||
          !entry.marketGroup.trim() || !entry.signalKey.trim() || !entry.itemName.trim() ||
          (entry.direction !== -1 && entry.direction !== 1) ||
          (entry.quote !== "divine" && entry.quote !== "exalted") ||
          !Number.isFinite(entry.prevPrice) || entry.prevPrice <= 0 ||
          !Number.isFinite(entry.currPrice) || entry.currPrice <= 0 ||
          !Number.isFinite(entry.percent) || !Number.isFinite(entry.absolute) ||
          !validOutcomes.has(entry.outcome) ||
          (entry.activityKind !== null && entry.activityKind !== "turnover" && entry.activityKind !== "listings") ||
          (entry.activityValue !== null && (!Number.isFinite(entry.activityValue) || entry.activityValue < 0)))
        throw Error("Invalid alert outcome entry");
    }
    if (!entries.length || !this.hasOutcomesTable()) return;
    this.transaction(() => {
      const current = this.db.prepare("SELECT generation FROM current_league WHERE singleton = 1")
        .get() as {generation: number} | undefined;
      if (current?.generation !== generation) return;
      const upsert = this.db.prepare(`
        INSERT INTO alert_outcomes (
          generation, hour, day, phase, type, marketGroup, signalKey, itemName, variant,
          direction, quote, prevPrice, currPrice, percent, absolute, activityKind, activityValue,
          outcome, recordedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(generation, hour, signalKey) DO UPDATE SET
          outcome = excluded.outcome, recordedAt = excluded.recordedAt
      `);
      for (const entry of entries) {
        upsert.run(generation, hour, day, phase, entry.type, entry.marketGroup, entry.signalKey,
          entry.itemName, entry.variant, entry.direction, entry.quote, entry.prevPrice, entry.currPrice,
          entry.percent, entry.absolute, entry.activityKind, entry.activityValue, entry.outcome, recordedAt);
      }
    });
  }

  syncReconciledOutcomes(recordedAt: number): number {
    if (!validInt(recordedAt) || recordedAt < 0) throw Error("Invalid alert outcome timestamp");
    if (!this.hasOutcomesTable()) return 0;
    return this.transaction(() => Number(this.db.prepare(`
      UPDATE alert_outcomes
      SET outcome = 'sent', recordedAt = ?
      WHERE outcome = 'unknown' AND EXISTS (
        SELECT 1 FROM alert_reservations r
        JOIN fluxer_delivery d ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key
        WHERE r.generation = alert_outcomes.generation AND r.hour = alert_outcomes.hour
          AND r.type = alert_outcomes.type AND d.state IN ('sent', 'deleted')
      )
    `).run(recordedAt).changes));
  }

  outcomes(generation: number, fromHour: number, toHour: number): AlertOutcomeRow[] | null {
    if (!validInt(generation) || generation < 0 || !validInt(fromHour) || !validInt(toHour))
      throw Error("Invalid alert outcome query");
    if (!this.hasOutcomesTable()) return null;
    return this.db.prepare(`
      SELECT o.generation, o.hour, o.day, o.phase, o.type, o.marketGroup, o.signalKey, o.itemName, o.variant,
        o.direction, o.quote, o.prevPrice, o.currPrice, o.percent, o.absolute, o.activityKind, o.activityValue,
        CASE
          WHEN o.outcome = 'unknown' AND EXISTS (
            SELECT 1 FROM alert_reservations r
            JOIN fluxer_delivery d ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key
            WHERE r.generation = o.generation AND r.hour = o.hour AND r.type = o.type
              AND d.state IN ('sent', 'deleted')
          ) THEN 'sent'
          ELSE o.outcome
        END AS outcome,
        o.recordedAt
      FROM alert_outcomes o
      WHERE o.generation = ? AND o.hour BETWEEN ? AND ?
      ORDER BY o.hour, o.signalKey
    `).all(generation, fromHour, toHour) as unknown as AlertOutcomeRow[];
  }

  /** Delivery timestamps and membership for exact reserved batches, used by deterministic replay. */
  replayDeliveries(generation: number, fromHour: number, toHour: number): AlertReplayDelivery[] {
    if (!validInt(generation) || generation < 0 || !validInt(fromHour) || !validInt(toHour))
      throw Error("Invalid alert replay delivery query");
    if (!this.hasOutcomesTable()) return [];
    const batches = this.db.prepare(`
      SELECT r.generation, r.hour, r.type, r.key, d.state, d.attemptedAt, d.deliveredAt
      FROM alert_reservations r
      JOIN fluxer_delivery d ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key
      WHERE r.generation = ? AND r.hour BETWEEN ? AND ?
        AND d.state IN ('sent', 'deleted', 'unknown')
      ORDER BY r.hour, r.type
    `).all(generation, fromHour, toHour) as unknown as Array<{
      generation: number; hour: number; type: AlertType; key: string;
      state: AlertReplayDelivery["state"]; attemptedAt: number | null; deliveredAt: number | null;
    }>;
    if (!batches.length) return [];
    const keys = this.db.prepare(`
      SELECT signalKey FROM alert_outcomes
      WHERE generation = ? AND hour = ? AND type = ? AND outcome IN ('sent', 'unknown')
      ORDER BY signalKey
    `);
    return batches.map(batch => ({
      hour: batch.hour,
      type: batch.type,
      state: batch.state,
      attemptedAt: batch.attemptedAt,
      deliveredAt: batch.deliveredAt,
      signalKeys: (keys.all(batch.generation, batch.hour, batch.type) as unknown as Array<{signalKey: string}>)
        .map(row => row.signalKey),
    }));
  }

  status(): {generation: number | null; latestHour: number | null; pending: number; unknown: number;
    sent: number; latestDay: string | null; latestDayCount: number} {
    const current = this.db.prepare(`SELECT l.generation, MAX(t.hour) AS latestHour FROM current_league l
      LEFT JOIN alert_ticks t ON t.generation = l.generation WHERE l.singleton = 1 GROUP BY l.generation`)
      .get() as {generation: number; latestHour: number | null} | undefined;
    const now = Date.now();
    const counts = this.db.prepare(`SELECT
        SUM(CASE WHEN (d.state = 'pending' OR d.state IS NULL) AND r.eligibleUntil > ? THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN d.state = 'unknown' THEN 1 ELSE 0 END) AS unknown,
        SUM(CASE WHEN d.state IN ('sent', 'deleted') THEN 1 ELSE 0 END) AS sent
      FROM alert_reservations r LEFT JOIN fluxer_delivery d
        ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key`)
      .get(now) as {pending: number | null; unknown: number | null; sent: number | null};
    const latestDay = this.db.prepare("SELECT MAX(day) AS day FROM alert_reservations").get() as {day: string | null};
    const quota = latestDay.day === null ? {count: 0} : this.db.prepare(`SELECT COUNT(*) AS count
      FROM alert_reservations r LEFT JOIN fluxer_delivery d
        ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key
      WHERE r.day = ? AND (d.state IN ('unknown', 'sent', 'deleted') OR
        ((d.state IS NULL OR d.state = 'pending') AND r.eligibleUntil > ?))`)
      .get(latestDay.day, now) as {count: number};
    return {generation: current?.generation ?? null, latestHour: current?.latestHour ?? null,
      pending: counts.pending ?? 0, unknown: counts.unknown ?? 0, sent: counts.sent ?? 0,
      latestDay: latestDay.day, latestDayCount: quota.count};
  }

  expireReservations(now: number, localDay: string): void {
    this.transaction(() => this.prune(now, localDay));
  }

  private lockUntil(lock: LockRow): number {
    if (lock.state === "sent" || lock.state === "deleted")
      return (lock.deliveredAt ?? Number.MAX_SAFE_INTEGER) + lock.cooldownMs;
    if (lock.state === "unknown") return (lock.attemptedAt ?? Number.MAX_SAFE_INTEGER) + lock.cooldownMs;
    return lock.eligibleUntil;
  }

  private prune(now: number, day?: string): void {
    const pending = this.db.prepare(`SELECT r.key, r.instance, r.bot FROM alert_reservations r
      LEFT JOIN fluxer_delivery d ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key
      WHERE r.eligibleUntil <= ? AND (d.state IS NULL OR (d.state = 'pending' AND d.attemptedAt IS NULL))
      ORDER BY r.eligibleUntil, r.key LIMIT 100`).all(now) as unknown as Array<{
        key: string; instance: string; bot: string;
      }>;
    for (const row of pending) {
      this.db.prepare(`DELETE FROM fluxer_delivery WHERE instance = ? AND bot = ? AND key = ?
        AND state = 'pending' AND attemptedAt IS NULL`).run(row.instance, row.bot, row.key);
      this.db.prepare("DELETE FROM alert_reservations WHERE key = ?").run(row.key);
    }
    if (day) this.db.prepare(`DELETE FROM alert_reservations WHERE key IN (
      SELECT r.key FROM alert_reservations r WHERE r.day < ? AND NOT EXISTS (
        SELECT 1 FROM alert_signal_locks l LEFT JOIN fluxer_delivery d
          ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key
        WHERE l.reservationKey = r.key AND (
          (d.state IN ('sent', 'deleted') AND d.deliveredAt + l.cooldownMs > ?) OR
          (d.state = 'unknown' AND d.attemptedAt + l.cooldownMs > ?) OR
          ((d.state IS NULL OR d.state = 'pending') AND r.eligibleUntil > ?)
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM current_league c WHERE c.singleton = 1 AND c.generation = r.generation
          AND EXISTS (SELECT 1 FROM fluxer_delivery d WHERE d.instance = r.instance
            AND d.bot = r.bot AND d.key = r.key AND d.state IN ('sent', 'deleted', 'unknown'))
      ) ORDER BY r.day, r.key LIMIT 500
    )`).run(day, now, now, now);
  }

  private expireLocks(generation: number, now: number): Set<string> {
    const locks = this.db.prepare(`SELECT l.generation, l.signalKey, l.reservationKey, l.cooldownMs,
        r.eligibleUntil, d.attemptedAt, d.deliveredAt, d.state
      FROM alert_signal_locks l JOIN alert_reservations r ON r.key = l.reservationKey
      LEFT JOIN fluxer_delivery d ON d.instance = r.instance AND d.bot = r.bot AND d.key = r.key
      WHERE l.generation = ?`).all(generation) as unknown as LockRow[];
    const blocked = new Set<string>();
    const remove = this.db.prepare("DELETE FROM alert_signal_locks WHERE generation = ? AND signalKey = ?");
    for (const lock of locks) {
      if (this.lockUntil(lock) > now) blocked.add(lock.signalKey);
      else remove.run(generation, lock.signalKey);
    }
    return blocked;
  }
}
