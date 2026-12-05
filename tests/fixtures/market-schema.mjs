import { deliverySchema } from "../../dist/fluxer/journal.js";

export function removeCollectionCycleTables(db) {
  db.exec("DROP TABLE completed_collection_cycles; DROP TABLE collection_cycle_tracking;");
}

export function removeLifecycleTables(db) {
  removeCollectionCycleTables(db);
  db.exec(`DROP TABLE fluxer_command_cleanup;
    ALTER TABLE fluxer_delivery RENAME TO new_delivery;
    DROP INDEX fluxer_delivery_unknown;
    ${deliverySchema}
    INSERT INTO fluxer_delivery (instance, bot, key, guild, channel, digest, nonce, eligibleUntil,
      requestedAt, attemptedAt, retryVersion, checkedAt, state, message, deliveredAt)
      SELECT instance, bot, key, guild, channel, digest, nonce, eligibleUntil,
        requestedAt, attemptedAt, retryVersion, checkedAt, state, message, deliveredAt FROM new_delivery;
    DROP TABLE new_delivery;`);
}

export function removeAlertTables(db) {
  removeLifecycleTables(db);
  db.exec(`DROP TABLE IF EXISTS alert_outcomes; DROP TABLE alert_signal_locks; DROP TABLE alert_reservations;
    DROP TABLE alert_confirmed; DROP TABLE alert_confirmations; DROP TABLE alert_ticks;`);
}

export function restoreLegacyChaseEntries(db) {
  db.exec(`
    ALTER TABLE chase_entries RENAME TO new_chase_entries;
    CREATE TABLE chase_entries (
      id TEXT PRIMARY KEY, generation INTEGER NOT NULL, itemKey TEXT NOT NULL, addedAt INTEGER NOT NULL,
      baseline REAL CHECK (baseline > 0),
      quote TEXT NOT NULL CHECK (quote IN ('divine', 'exalted')),
      UNIQUE (generation, itemKey)
    ) STRICT;
    INSERT INTO chase_entries
      SELECT id, generation, itemKey, addedAt, baselineDivine, 'divine' FROM new_chase_entries;
    DROP TABLE new_chase_entries;
  `);
}
