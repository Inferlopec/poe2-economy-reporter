import type { DatabaseSync } from "node:sqlite";
import type { Message } from "../fluxer/message.js";
import type { DailySlot } from "./schedule.js";

export const dailySchema = `
  CREATE TABLE daily_run (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    day TEXT NOT NULL,
    scheduledAt INTEGER NOT NULL,
    eligibleUntil INTEGER NOT NULL,
    capturedAt INTEGER NOT NULL,
    instance TEXT NOT NULL,
    guild TEXT NOT NULL,
    channel TEXT NOT NULL,
    bot TEXT,
    parts INTEGER NOT NULL CHECK (parts > 0),
    payload TEXT
  ) STRICT;
`;

export interface DailyDestination {
  instance: string;
  guild: string;
  channel: string;
}

export interface DailyRun extends DailySlot, DailyDestination {
  capturedAt: number;
  bot: string | null;
  payload: string | null;
}

export class DailyStore {
  constructor(private readonly db: DatabaseSync) {}

  latest(): DailyRun | null {
    const row = this.db.prepare(`SELECT day, scheduledAt, eligibleUntil, capturedAt, instance, guild, channel, bot, payload
      FROM daily_run WHERE singleton = 1`).get() as unknown as DailyRun | undefined;
    return row ?? null;
  }

  capture(slot: DailySlot, target: DailyDestination, capturedAt: number, parts: readonly Message[]): boolean {
    return this.db.prepare(`INSERT INTO daily_run
      (singleton, day, scheduledAt, eligibleUntil, capturedAt, instance, guild, channel, bot, parts, payload)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?) ON CONFLICT(singleton) DO UPDATE SET
      day = excluded.day, scheduledAt = excluded.scheduledAt, eligibleUntil = excluded.eligibleUntil,
      capturedAt = excluded.capturedAt, instance = excluded.instance, guild = excluded.guild,
      channel = excluded.channel, bot = excluded.bot, parts = excluded.parts, payload = excluded.payload
      WHERE excluded.day > daily_run.day`)
      .run(slot.day, slot.scheduledAt, slot.eligibleUntil, capturedAt, target.instance, target.guild,
        target.channel, parts.length, JSON.stringify(parts)).changes === 1;
  }

  bindBot(day: string, bot: string): boolean {
    return this.db.prepare(`UPDATE daily_run SET bot = ?
      WHERE singleton = 1 AND day = ? AND payload IS NOT NULL AND (bot IS NULL OR bot = ?)`)
      .run(bot, day, bot).changes === 1;
  }

  active(day: string): boolean {
    return this.db.prepare(`SELECT 1 FROM daily_run WHERE singleton = 1 AND day = ? AND payload IS NOT NULL`)
      .get(day) !== undefined;
  }

  clearPayload() {
    this.db.exec("UPDATE daily_run SET payload = NULL WHERE singleton = 1");
  }

  status() {
    const run = this.db.prepare(`SELECT day, scheduledAt, eligibleUntil, capturedAt, instance, guild, channel,
      bot, parts, payload IS NULL AS cancelled FROM daily_run WHERE singleton = 1`).get();
    if (!run) return null;
    const deliveries = this.db.prepare(`SELECT key, state, message, deliveredAt
      FROM fluxer_delivery WHERE instance = ? AND bot = ? AND guild = ? AND channel = ?
      AND key GLOB ? ORDER BY length(key), key`)
      .all(run.instance!, run.bot ?? null, run.guild!, run.channel!, `daily/${run.day}/*`);
    return {...run, cancelled: run.cancelled === 1, deliveries};
  }
}
