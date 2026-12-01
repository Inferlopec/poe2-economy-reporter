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
}

export class DeliveryJournal {
  constructor(private readonly db: DatabaseSync) {}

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
    this.db.prepare(`INSERT INTO fluxer_delivery
      (instance, bot, key, guild, channel, digest, nonce, eligibleUntil, requestedAt, checkedAt, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending') ON CONFLICT(instance, bot, key) DO NOTHING`)
      .run(instance, bot, intent.key, intent.guild, intent.channel, intent.digest, intent.nonce,
        intent.eligibleUntil, intent.requestedAt, intent.requestedAt);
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
    this.db.prepare(`UPDATE fluxer_delivery SET state = 'sent', message = ?, deliveredAt = ?
      WHERE instance = ? AND bot = ? AND key = ? AND state = 'unknown'`)
      .run(message, deliveredAt, instance, bot, key);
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
}
