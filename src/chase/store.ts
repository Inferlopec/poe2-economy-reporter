import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const chaseIndexSlot = "index";

export interface ChaseEntry {
  id: string;
  generation: number;
  itemKey: string;
  addedAt: number;
  baselineAt: number | null;
  baselineDivine: number | null;
  baselineExalted: number | null;
}

type ChaseBaseline = Pick<ChaseEntry, "baselineDivine" | "baselineExalted"> & { baselineAt: number };

export interface ChaseDestination {
  instance: string;
  bot: string;
  guild: string;
  channel: string;
}

export interface ChaseProjection extends ChaseDestination {
  key: string;
  slot: string;
  payload: string | null;
  applied: string | null;
}

export type AddChaseResult =
  | { state: "added" | "existing"; entry: ChaseEntry }
  | { state: "full" }
  | { state: "changed" };

const chaseEntriesSchema = `
  CREATE TABLE chase_entries (
    id TEXT PRIMARY KEY,
    generation INTEGER NOT NULL,
    itemKey TEXT NOT NULL,
    addedAt INTEGER NOT NULL,
    baselineAt INTEGER,
    baselineDivine REAL CHECK (baselineDivine > 0),
    baselineExalted REAL CHECK (baselineExalted > 0),
    CHECK (baselineAt IS NOT NULL OR (baselineDivine IS NULL AND baselineExalted IS NULL)),
    UNIQUE (generation, itemKey)
  ) STRICT;
`;

export const chaseBaselineMigration = `
  ALTER TABLE chase_entries RENAME TO previous_chase_entries;
  ${chaseEntriesSchema}
  INSERT INTO chase_entries (id, generation, itemKey, addedAt)
    SELECT id, generation, itemKey, addedAt FROM previous_chase_entries;
  DROP TABLE previous_chase_entries;
`;

export const chaseSchema = `
  ${chaseEntriesSchema}

  CREATE TABLE chase_projections (
    key TEXT PRIMARY KEY,
    slot TEXT NOT NULL,
    instance TEXT NOT NULL,
    bot TEXT NOT NULL,
    guild TEXT NOT NULL,
    channel TEXT NOT NULL,
    payload TEXT,
    applied TEXT,
    retired INTEGER NOT NULL DEFAULT 0 CHECK (retired IN (0, 1)),
    cleanupOrder INTEGER NOT NULL
  ) STRICT;

  CREATE UNIQUE INDEX chase_active_slot ON chase_projections(slot) WHERE retired = 0;
  CREATE INDEX chase_retired_order ON chase_projections(retired, cleanupOrder, key);

  CREATE TABLE chase_cleanup_cursor (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    afterOrder INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  INSERT INTO chase_cleanup_cursor(singleton, afterOrder) VALUES (1, 0);
`;

type ProjectionRow = ChaseProjection & { retired: number; cleanupOrder: number };

export class ChaseStore {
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

  add(input: Omit<ChaseEntry, "id">, limit: number): AddChaseResult {
    if (!Number.isSafeInteger(limit) || limit < 0) throw Error("Invalid Chase limit");
    return this.transaction(() => {
      const current = this.db.prepare("SELECT generation FROM current_league WHERE singleton = 1").get() as
        { generation: number } | undefined;
      if (!current || current.generation !== input.generation) return { state: "changed" };
      const existing = this.db.prepare("SELECT * FROM chase_entries WHERE generation = ? AND itemKey = ?")
        .get(input.generation, input.itemKey) as unknown as ChaseEntry | undefined;
      if (existing) return { state: "existing", entry: existing };
      const count = this.db.prepare("SELECT count(*) AS count FROM chase_entries WHERE generation = ?")
        .get(input.generation) as { count: number };
      if (count.count >= limit) return { state: "full" };
      const entry: ChaseEntry = { ...input, id: randomUUID() };
      this.db.prepare("INSERT INTO chase_entries VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(entry.id, entry.generation, entry.itemKey, entry.addedAt, entry.baselineAt,
          entry.baselineDivine, entry.baselineExalted);
      return { state: "added", entry };
    });
  }

  rebase(entry: ChaseEntry, baseline: ChaseBaseline): void {
    this.db.prepare(`
      UPDATE chase_entries SET baselineAt = ?, baselineDivine = ?, baselineExalted = ?
      WHERE id = ? AND generation = ? AND (baselineAt IS NULL OR (baselineDivine IS NULL AND baselineExalted IS NULL))
    `).run(baseline.baselineAt, baseline.baselineDivine, baseline.baselineExalted, entry.id, entry.generation);
  }

  list(): ChaseEntry[] {
    return this.db.prepare("SELECT * FROM chase_entries ORDER BY addedAt, id").all() as unknown as ChaseEntry[];
  }

  status() {
    return this.db.prepare(`SELECT
      (SELECT count(*) FROM chase_entries) AS tracked,
      count(*) FILTER (WHERE retired = 1) AS pendingCleanup,
      count(*) FILTER (WHERE retired = 1 AND state = 'unknown') AS ambiguousCleanup,
      max(CASE WHEN slot = 'index' AND retired = 0 AND state = 'sent' THEN message END) AS indexMessage
      FROM chase_projections p LEFT JOIN fluxer_delivery d
        ON d.instance = p.instance AND d.bot = p.bot AND d.key = p.key`).get();
  }

  remove(generation: number, itemKey: string): boolean {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT id FROM chase_entries WHERE generation = ? AND itemKey = ?")
        .get(generation, itemKey) as { id: string } | undefined;
      if (!row) return false;
      this.db.prepare("UPDATE chase_projections SET retired = 1, payload = NULL, applied = NULL WHERE slot = ? AND retired = 0")
        .run(row.id);
      this.db.prepare("DELETE FROM chase_entries WHERE id = ?").run(row.id);
      return true;
    });
  }

  reset(): void {
    // MarketStore calls this in the same transaction that installs a verified league.
    this.db.exec(`UPDATE chase_projections SET retired = 1, payload = NULL, applied = NULL
      WHERE slot != '${chaseIndexSlot}' AND retired = 0;
      UPDATE chase_projections SET payload = NULL, applied = NULL WHERE slot = '${chaseIndexSlot}' AND retired = 0;
      DELETE FROM chase_entries;`);
  }

  projection(slot: string): ChaseProjection | null {
    return (this.db.prepare(`SELECT key, slot, instance, bot, guild, channel, payload, applied
      FROM chase_projections WHERE slot = ? AND retired = 0`).get(slot) as unknown as ChaseProjection | undefined) ?? null;
  }

  active(key: string): boolean {
    return this.db.prepare("SELECT 1 FROM chase_projections WHERE key = ? AND retired = 0").get(key) !== undefined;
  }

  ensure(slot: string, destination: ChaseDestination): ChaseProjection | null {
    return this.transaction(() => {
      if (slot !== chaseIndexSlot && !this.db.prepare("SELECT 1 FROM chase_entries WHERE id = ?").get(slot)) return null;
      const existing = this.projection(slot);
      if (existing) return existing;
      const order = (this.db.prepare("SELECT coalesce(max(cleanupOrder), 0) + 1 AS n FROM chase_projections").get() as { n: number }).n;
      const key = `chase/${slot === chaseIndexSlot ? "index" : "card"}/${randomUUID()}`;
      this.db.prepare(`INSERT INTO chase_projections
        (key, slot, instance, bot, guild, channel, payload, applied, retired, cleanupOrder)
        VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?)`)
        .run(key, slot, destination.instance, destination.bot, destination.guild, destination.channel, order);
      return this.projection(slot);
    });
  }

  retire(key: string): void {
    this.db.prepare("UPDATE chase_projections SET retired = 1, payload = NULL, applied = NULL WHERE key = ? AND retired = 0")
      .run(key);
  }

  setPayload(key: string, payload: string): void {
    this.db.prepare("UPDATE chase_projections SET payload = ? WHERE key = ? AND retired = 0").run(payload, key);
  }

  setApplied(key: string, applied: string): void {
    this.db.prepare("UPDATE chase_projections SET applied = ?, payload = NULL WHERE key = ? AND retired = 0")
      .run(applied, key);
  }

  discardPayload(key: string): void {
    this.db.prepare("UPDATE chase_projections SET payload = NULL WHERE key = ? AND retired = 0").run(key);
  }

  retired(destination: ChaseDestination, limit: number): ChaseProjection[] {
    if (!Number.isSafeInteger(limit) || limit < 0) throw Error("Invalid cleanup limit");
    if (!limit) return [];
    return this.transaction(() => {
      const cursor = (this.db.prepare("SELECT afterOrder FROM chase_cleanup_cursor WHERE singleton = 1").get() as { afterOrder: number }).afterOrder;
      const rows = this.db.prepare(`SELECT key, slot, instance, bot, guild, channel, payload, applied, retired, cleanupOrder
        FROM chase_projections WHERE retired = 1 AND instance = ? AND bot = ? AND guild = ? AND channel = ?
        ORDER BY CASE WHEN cleanupOrder > ? THEN 0 ELSE 1 END, cleanupOrder, key LIMIT ?`)
        .all(destination.instance, destination.bot, destination.guild, destination.channel, cursor, limit) as unknown as ProjectionRow[];
      if (rows.length) this.db.prepare("UPDATE chase_cleanup_cursor SET afterOrder = ? WHERE singleton = 1")
        .run(rows[rows.length - 1]!.cleanupOrder);
      return rows.map(({ retired: _retired, cleanupOrder: _order, ...row }) => row);
    });
  }

  forget(key: string): void {
    this.db.prepare("DELETE FROM chase_projections WHERE key = ? AND retired = 1").run(key);
  }
}
