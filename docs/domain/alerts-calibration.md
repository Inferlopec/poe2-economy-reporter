# Price Alerts & Calibration Replay

Canonical reference for `src/alerts/` and `src/calibration/`.

## Price-Alert Defaults & Eligibility

Evaluates **6-hour** changes in both directions, 24/7, with no mentions or quiet hours.

| Group (`alerts.groups`) | Min abs % (6h) | Min abs Δ Div | Cooldown | Eligibility floor |
| --- | ---: | ---: | --- | --- |
| `currency_rate` | 10 | — (native quote) | 6h per rate | None (never activity-gated) |
| `currency_movers` | 25 | 0.1 | 12h per item | `daily.movers.currency_movers` |
| `socketables` | 25 | 0.5 | 12h | `daily.movers.socketables` + `daily.socketable_overrides` |
| `crafting` | 25 | 0.1 | 12h | `daily.movers.crafting` |
| `lineage_supports` | 20 | 1.0 | 12h | `daily.movers.lineage_supports` |
| `popular_uniques` | 20 | 2.0 | 12h | `daily.movers.popular_uniques` |
| `boss_fragments` | 20 | 0.5 | 12h | Top `alerts.boss_fragments_limit` (5) fresh fragments by valid turnover (tie: stable variant key), chosen before movement screening |

- `alerts.socketable_overrides` overrides `%`, `min_change_divine`, and `cooldown_hours` per `Runes`, `SoulCores`, or `Idols`.
- Evaluate at **full hourly collection-cycle completion** using latest source snapshot and health.
- **Confirmation:** 2 consecutive adjacent collection hours with independent fresh qualifying observations (same item, direction, Warmup phase; strictly increasing effective observation times; both ends of each 6h comparison inside current phase).
- Failed, skipped, stale, or unchanged checks cannot independently qualify/confirm (valid unchanged points still act as 6h historical baselines). Nonqualifying, invalid, or opposite-direction observations reset pending confirmation.
- A fresh, validated discovery response with `Standard` first pauses live price alerts, alert replay and Daily publication until eligible discovery succeeds. The latest definitive discovery is persisted, so failed requests and restarts preserve the pause. Collection and Chase continue using the retained league.

## League Warmup

Driven by persisted `current_league.selectedAt` using elapsed 24-hour periods (DST-independent) in `src/market-analytics/warmup.ts`:

| Phase | League age | % multiplier | Core rate alerts | Item price alerts |
| --- | --- | ---: | --- | --- |
| `Launch` | `0–<48h` | ×2 | On (after history/confirmation) | Off |
| `Early Economy` | `48–<96h` | ×2 | On | On |
| `Stabilization` | `96–<168h` | ×1.5 | On | On |
| `Established` | `≥168h` | ×1 | On | On |

- Multiplier scales `%` thresholds only (not Div price/delta floors or activity).
- `league_warmup.skip_for_league_id` skips Warmup for exact `league.id` (`warmup.state: skipped`); resets to `Launch` on league rollover. No retrospective alerts on phase transitions.

## Priority, Quotas & Delivery

- **Ranking:** core rates by `|6h %| / effective_%_threshold`. Items within group+direction by Market Impact Score; cross-group priority compares each group+direction's head unsent candidate by smallest ratio of measured movement to enabled threshold (ties: group key → direction → stable variant key).
- **Quotas & batching:** local-day budgets (configured timezone, DST-aware): `currency_rate: 3`, `item_price: 5` (8 total). At most 1 message per type per evaluation, packing ranked signals up to Fluxer embed limits. Apply daily quotas and message caps **before** starting cooldowns.
- **Reservation & send window:** atomically reserve 1 quota slot (by delivery message key) + included signals before POST; send window ≤2 min (ending before next hour), rechecking league, phase, local day, and freshness before POST.
  - Confirmed send charges original local day and starts cooldowns at **reported delivery time**.
  - Definite refusal releases slot and signals (REST may retry definite rate-limit refusal within window).
  - Ambiguous `unknown` keeps original local-day quota slot and holds cooldowns from **attempt time** until journal reconciliation resolves it.
- **Formatting:** rise `#22C55E`, fall `#EF4444`, info `#64748B`. Compact C1+C2 card: `▲`/`▼` title, `-#` context subtitle, `### prev → current` hero line, ANSI metric block (`Prev`, colored `6h` `%` + absolute delta, `Turnover`/`Listings` with 6h `%` activity change when reference activity is valid and positive), `-#` confirmation/reference/Chase/source footer line, and native `embed.timestamp`. Include journal-verified Chase card link if resolved within 2s budget (never suppress an alert if card link is unavailable).
- **Calibration ledger:** `alert_outcomes` (`sent`, `cooldown`, `quota`, `message_limit`, `expired`, `unknown`, `send_failed`, `unavailable`) and attempted alert reservations/receipts persist across the current league past message TTL (cleared on rollover).

## Offline Replay & `calibration-report` Invariants

`calibration-report [--days <N>]` (`1–365`) runs read-only in a short-lived worker (bounded V8 heap, consistent SQLite snapshot, non-blocking to collection, `src/calibration/`):

- **Streaming & eviction:** stream chronologically; keep per-item state and bounded rolling windows; **evict points by validation hour for revalidated observations and by observation hour otherwise**; never buffer signal lists across the league.
- **Reconstruction:** reconstruct cooldown, quota, and anti-echo state from league selection even when `--days` restricts output.
- **Live parity:** match live units, ordering, quota-before-cooldown ordering, and full-cycle timing (`alertSimulation.cycleTrackingFromHour` uses recorded completions; earlier cycles estimated). `cooldownTiming` (`delivered`, `attempted`, `estimated`): recorded timing applies at `1.0×` when reconstructed batch matches journal batch; sensitivity grids and unmatched older batches use `estimated`.
- **Testing & benchmark:** parity tests compare live `AlertRunner` vs `buildCalibrationReport` on the same SQLite fixture at `1.0×` by signal key, evaluation hour, and aggregates. Boundary fixtures cover `unchanged` streaks > lookback window, omitted items, stale/unavailable sources, same-hour batching/overflow, `Europe/Riga` midnight resets, and delayed sibling sources. Budget (120d × 5k variants / 10.8M obs, 25% unchanged): **≤60s / ≤512 MiB RSS** (measured: 54.52s / 369.8 MiB full, 53.59s / 347.1 MiB 14d via `scripts/benchmark-calibration.mjs`).
