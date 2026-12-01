export function removeAlertTables(db) {
  db.exec(`DROP TABLE alert_signal_locks; DROP TABLE alert_reservations;
    DROP TABLE alert_confirmed; DROP TABLE alert_confirmations; DROP TABLE alert_ticks;`);
}
