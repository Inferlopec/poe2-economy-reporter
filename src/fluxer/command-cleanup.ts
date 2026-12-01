import type { DatabaseSync } from "node:sqlite";

export const commandCleanupSchema = `
  CREATE TABLE fluxer_command_cleanup (
    instance TEXT NOT NULL,
    bot TEXT NOT NULL,
    guild TEXT NOT NULL,
    channel TEXT NOT NULL,
    base_key TEXT NOT NULL,
    request_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    command_digest TEXT NOT NULL,
    intended_parts INTEGER NOT NULL CHECK (intended_parts BETWEEN 1 AND 20),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    cleanup_checked_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('in_flight', 'complete', 'deleted', 'skipped')),
    PRIMARY KEY (instance, bot, channel, base_key),
    UNIQUE (instance, bot, channel, request_id)
  ) STRICT, WITHOUT ROWID;

  CREATE INDEX fluxer_command_cleanup_pending
    ON fluxer_command_cleanup(instance, bot, guild, channel, state, cleanup_checked_at, created_at, base_key)
    WHERE state IN ('in_flight', 'complete');
`;

export interface CommandCleanupIntent {
  instance: string;
  bot: string;
  guild: string;
  channel: string;
  baseKey: string;
  requestId: string;
  authorId: string;
  commandDigest: string;
  intendedParts: number;
  createdAt: number;
  expiresAt: number;
}

export interface CommandCleanupRow extends CommandCleanupIntent {
  cleanupCheckedAt: number;
  state: "in_flight" | "complete" | "deleted" | "skipped";
}

const readRow = (row: Record<string, unknown> | undefined): CommandCleanupRow | null => row ? ({
  instance: row.instance as string,
  bot: row.bot as string,
  guild: row.guild as string,
  channel: row.channel as string,
  baseKey: row.base_key as string,
  requestId: row.request_id as string,
  authorId: row.author_id as string,
  commandDigest: row.command_digest as string,
  intendedParts: row.intended_parts as number,
  createdAt: row.created_at as number,
  expiresAt: row.expires_at as number,
  cleanupCheckedAt: row.cleanup_checked_at as number,
  state: row.state as CommandCleanupRow["state"],
}) : null;

export class CommandCleanupStore {
  constructor(private readonly db: DatabaseSync) {}

  get(instance: string, bot: string, channel: string, baseKey: string): CommandCleanupRow | null {
    return readRow(this.db.prepare(`SELECT * FROM fluxer_command_cleanup
      WHERE instance = ? AND bot = ? AND channel = ? AND base_key = ?`)
      .get(instance, bot, channel, baseKey) as Record<string, unknown> | undefined);
  }

  reserve(intent: CommandCleanupIntent): CommandCleanupRow {
    if (!intent.baseKey.trim() || intent.baseKey.length > 200 || !/^[0-9a-f]{64}$/.test(intent.commandDigest) ||
        !Number.isSafeInteger(intent.intendedParts) || intent.intendedParts < 1 || intent.intendedParts > 20 ||
        !Number.isSafeInteger(intent.createdAt) || !Number.isSafeInteger(intent.expiresAt) ||
        intent.expiresAt <= intent.createdAt)
      throw Error("Invalid Fluxer command cleanup intent");
    this.db.prepare(`INSERT INTO fluxer_command_cleanup
      (instance, bot, guild, channel, base_key, request_id, author_id, command_digest, intended_parts, created_at, expires_at,
        cleanup_checked_at, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_flight')
      ON CONFLICT(instance, bot, channel, base_key) DO NOTHING`)
      .run(intent.instance, intent.bot, intent.guild, intent.channel, intent.baseKey, intent.requestId,
        intent.authorId, intent.commandDigest, intent.intendedParts, intent.createdAt, intent.expiresAt, intent.createdAt);
    const row = this.get(intent.instance, intent.bot, intent.channel, intent.baseKey);
    if (!row || row.requestId !== intent.requestId || row.authorId !== intent.authorId || row.commandDigest !== intent.commandDigest ||
        row.intendedParts !== intent.intendedParts || row.guild !== intent.guild)
      throw Error("Fluxer command cleanup identity conflict");
    return row;
  }

  inFlight(instance: string, bot: string, guild: string, channel: string, limit = 100): CommandCleanupRow[] {
    return this.rows(instance, bot, guild, channel, "in_flight", limit);
  }

  completed(instance: string, bot: string, guild: string, channel: string, limit = 100): CommandCleanupRow[] {
    return this.rows(instance, bot, guild, channel, "complete", limit);
  }

  private rows(instance: string, bot: string, guild: string, channel: string,
    state: "in_flight" | "complete", limit: number): CommandCleanupRow[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw Error("Invalid cleanup query limit");
    return (this.db.prepare(`SELECT * FROM fluxer_command_cleanup
      WHERE instance = ? AND bot = ? AND guild = ? AND channel = ? AND state = ?
      ORDER BY cleanup_checked_at, created_at, base_key LIMIT ?`)
      .all(instance, bot, guild, channel, state, limit) as
      Record<string, unknown>[]).map(row => readRow(row)!);
  }

  markComplete(row: CommandCleanupRow): boolean {
    return this.db.prepare(`UPDATE fluxer_command_cleanup SET state = 'complete'
      WHERE instance = ? AND bot = ? AND channel = ? AND base_key = ? AND state = 'in_flight'`)
      .run(row.instance, row.bot, row.channel, row.baseKey).changes === 1;
  }

  markDeleted(row: CommandCleanupRow): boolean {
    return this.db.prepare(`UPDATE fluxer_command_cleanup SET state = 'deleted'
      WHERE instance = ? AND bot = ? AND channel = ? AND base_key = ? AND state = 'complete'`)
      .run(row.instance, row.bot, row.channel, row.baseKey).changes === 1;
  }

  markSkipped(row: CommandCleanupRow): boolean {
    return this.db.prepare(`UPDATE fluxer_command_cleanup SET state = 'skipped'
      WHERE instance = ? AND bot = ? AND channel = ? AND base_key = ? AND state = 'complete'`)
      .run(row.instance, row.bot, row.channel, row.baseKey).changes === 1;
  }

  checked(row: CommandCleanupRow, now: number): void {
    this.db.prepare(`UPDATE fluxer_command_cleanup SET cleanup_checked_at = ?
      WHERE instance = ? AND bot = ? AND channel = ? AND base_key = ? AND state = ?`)
      .run(now, row.instance, row.bot, row.channel, row.baseKey, row.state);
  }

  discard(row: CommandCleanupRow): boolean {
    return this.db.prepare(`DELETE FROM fluxer_command_cleanup
      WHERE instance = ? AND bot = ? AND channel = ? AND base_key = ? AND state = 'in_flight'`)
      .run(row.instance, row.bot, row.channel, row.baseKey).changes === 1;
  }

  pruneDeleted(before: number, limit = 500): number {
    if (!Number.isSafeInteger(before) || !Number.isSafeInteger(limit) || limit < 1 || limit > 5000)
      throw Error("Invalid cleanup prune request");
    return this.db.prepare(`DELETE FROM fluxer_command_cleanup
      WHERE (instance, bot, channel, base_key) IN (
        SELECT instance, bot, channel, base_key FROM fluxer_command_cleanup
        WHERE state IN ('deleted', 'skipped') AND expires_at <= ? ORDER BY expires_at LIMIT ?)`)
      .run(before, limit).changes as number;
  }

  status(): {inFlight: number; complete: number; deleted: number; skipped: number} {
    const rows = this.db.prepare(`SELECT state, COUNT(*) AS count FROM fluxer_command_cleanup GROUP BY state`)
      .all() as {state: string; count: number}[];
    const result = {inFlight: 0, complete: 0, deleted: 0, skipped: 0};
    for (const row of rows) {
      const count = Number(row.count);
      if (row.state === "in_flight") result.inFlight = count;
      if (row.state === "complete") result.complete = count;
      if (row.state === "deleted") result.deleted = count;
      if (row.state === "skipped") result.skipped = count;
    }
    return result;
  }
}
