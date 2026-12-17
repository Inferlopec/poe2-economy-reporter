# Changelog

## 0.4.2

- Add Divine Orb in Chaos to Daily Currency Exchange and `!poe rates`.
- Show a Chaos equivalent on eligible Market and Chase cards. Use `in chaos`, `in div`, or `in ex` with `!poe price` and `!poe history` to choose the currency for prices, changes, and charts. Historical values use each snapshot's own rates.
- Set a Chase baseline when the first fresh price arrives for an entry added without a price. This also repairs existing entries with an empty baseline.

## 0.4.1

- Track PoE 2 1.0 Forgemarks and Bloodmarks by default and include them in Crafting Currency.
- Add `forgemarks` and `bloodmarks` aliases to `!poe help`, `!poe top`, and `!poe movers`.

## 0.4.0

- Replace the Gryt webhook setup with a Fluxer bot, hourly poe.ninja collection, and persistent SQLite. Existing Gryt installations require a fresh Fluxer setup with a dedicated data volume.
- Publish scheduled Daily market reports, provide variant-aware `!poe` price and history commands, and maintain a shared Chase watchlist with pinned cards and charts.
- Select Ex or Div for display and use observation-time rates for historical comparisons. Keep chart gaps tied to collection hours and preserve genuine gaps.
- Confirm six-hour price alerts with independent observations. Pause alerts and Daily reports when verified league discovery returns Standard first and resume after eligible discovery. Chase and market collection continue using the retained league.
- Add league rollover, Warmup, provider cooldown diagnostics, and the read-only `calibration-report` command.
- Default Daily, Alerts, and Market reply retention to 24 hours. Active Chase projections and the Market welcome stay pinned or available according to their existing lifecycle.

### Upgrade

RC4 already uses SQLite v10. Keep the existing data volume and configuration when updating to 0.4.0. If upgrading from RC3, back up the stopped reporter's v9 volume first. The migration preserves market history, Chase membership, and card links. Existing Chase baselines restart with the first available fresh price. Restore the v9 backup to roll back to RC3. See the [installation guide](docs/INSTALLATION.md).

## 0.4.0-rc.4

- Auto-select Ex or Div for displayed market prices, changes, and charts. Historical conversions use each observation's own rates. Price alerts still evaluate their canonical quotes.
- Refresh the Daily, Market, Chase, and Alerts layouts and compact PNG charts.
- Fix false gaps in hourly charts when a cache-adjusted observation timestamp falls in another hour. Valid unchanged checks still contribute evidence in their own collection hour.
- Store both available Chase baseline quotes. Replace or remove the previous PNG when the selected chart currency changes.

### Upgrade from 0.4.0-rc.3

Back up the stopped reporter's data volume before opening it with RC4. SQLite upgrades from v9 to v10 and retains the Chase watchlist and card links. Existing Chase baselines restart with the first available fresh price. Restore the v9 backup to roll back to RC3. See the [installation guide](docs/INSTALLATION.md).

## 0.4.0-rc.3

- Add `calibration-report [--days <N>]` read-only CLI diagnostic output (JSON) with confirmed-alert outcomes, 6h and 24h threshold simulations, Daily near-miss metrics, Boss Fragment shortlist stability, and source collection health. The 6h simulation reports when cooldown timing comes from delivery evidence and when it is estimated.
- Display the observation-time Divine equivalent in parentheses next to Exalted quotes (`<Ex> Ex (<Div> Div)`) for `Chaos Orb`, `Perfect Chaos Orb`, `Perfect Exalted Orb`, and `Orb of Annulment` whenever their valid Divine value is at least `1 Div`, while keeping Exalted as the canonical unit for changes, charts, Chase baselines, and alerts.
- Keep Daily, Market, and Chase prices fresh after valid unchanged provider checks. Show 0% for equal prices when historical evidence supports the comparison. Preserve chart gaps, reuse existing SQLite snapshots, and require independent observations to confirm Alerts.
- Accept freshly received provider responses with a zero cache lifetime. Use the same effective HTTP age for positive cache lifetimes and request scheduling.
- Remove the legacy `preview --demo` CLI command (and `npm run preview`).
- Change `market-status` `fluxerAttachmentReclamation` from a string (`"unverified"`) to an object (`{ chaseChartLayout: "ordinary_attachment", runtimeVerification: "not_checked_at_runtime" }`); scripts that parse this field may need updating.

### Upgrade from 0.4.0-rc.2

Back up the stopped reporter's data volume before the first writable open of SQLite schema v9. Follow the [RC3 upgrade and rollback instructions](https://github.com/Inferlopec/poe2-economy-reporter/blob/v0.4.0-rc.3/docs/INSTALLATION.md#upgrade-from-040-rc2).

## 0.4.0-rc.2

- Keep a pinned command guide in Market and restore it after deletion.
- Rotate reporter logs in the standard Docker Compose deployment.
- Allow an explicit Warmup exception for one league ID when enabling Warmup mid-league.
- Pace hourly poe.ninja collection, retain provider-wide HTTP 429 cooldowns and HTTP 403 blocks across restarts, and expose 24-hour request diagnostics in `market-status`.
- Attribute market reports, command replies, Chase cards, alerts, and PNG charts to poe.ninja.
- Fix premature Fluxer Gateway reconnects when an ACK for a server-requested heartbeat arrives after the next scheduled heartbeat tick. Attempt to resume after a server heartbeat timeout.
- Remove unknown or malformed `!poe` commands in Market after the bot's full error response is confirmed.
- Label each Chase graph with its tracked item name and variant so the separate PNG can be matched to its card.

### Upgrade from 0.4.0-rc.1

Follow the [installation guide for 0.4.0-rc.2](https://github.com/Inferlopec/poe2-economy-reporter/blob/v0.4.0-rc.2/docs/INSTALLATION.md#upgrade-from-040-rc1) to back up SQLite, keep the existing volume, and update Compose. Grant `PIN_MESSAGES` in Market for the pinned command guide.

## 0.4.0-rc.1

- Replace the Gryt/webhook deployment with one Fluxer bot using REST and Gateway, a persistent SQLite database, and hourly market collection. Hourly collection continues during Fluxer outages.
- Publish a scheduled Daily market report with six exchange rates, ranked price movements, active boss fragments and source health, using persistent per-message delivery and same-day catch-up.
- Add `!poe` Market commands for core rates, variant-aware item lookup, fresh price rankings, eligible 24-hour movers, history, and gap-aware PNG charts.
- Add a shared variant-aware Chase watchlist with persistent price cards, a pinned index, chart replacement, and outage handling.
- Publish confirmed six-hour currency-rate and item-price alerts with persistent cooldowns, local-day quotas, optional Chase links, and persisted league-selection Warmup.
- Clean up expired Daily, Alert, and Market messages and completed Market commands. After a verified trade league change, clear old market data and reconcile stale Fluxer posts and the Chase index.
- Provide Docker Compose deployment for the pinned Linux/amd64 GHCR image, with persistent SQLite storage, a health check, and separate source-build overlays. [Installation guide for 0.4.0-rc.1](https://github.com/Inferlopec/poe2-economy-reporter/blob/v0.4.0-rc.1/docs/INSTALLATION.md)
- Do not migrate Gryt identities, prior configuration, or existing application state. Configure the Fluxer bot and channels afresh.
- Add market analytics with timestamped Div and Ex conversions, native core-rate changes, gap-aware history, configurable Daily rankings, and league Warmup diagnostics; add automatic trade-league selection, hourly poe.ninja collection, six core rates, and source/coverage diagnostics.
- Review market-alert selection and league-launch behavior against live observations after deployment. [M7 calibration follow-up](https://github.com/Inferlopec/poe2-economy-reporter/blob/v0.4.0-rc.1/docs/ROADMAP.md#m7--market-alerts)

## 0.3.2

- Restore automatic cleanup after Gryt disconnects or the bot SDK fails. The Reporter reconnects with its saved bot identity, bounds SDK waits and logs failures and recovery.
- Resume interrupted cleanup on the same day. The Reporter skips messages already marked deleted or absent in the journal.

### Upgrade from 0.3.1

Change the image tag in your existing `compose.yaml` to `0.3.2`, run `docker compose pull`, then `docker compose up -d`. Keep your existing data volume and configuration. The Reporter reuses its saved Gryt bot approval and deletion journal.

## 0.3.1

- Daily reports use the age of the last successful retrieval to decide whether data is fresh. Unchanged market data and valid HTTP 304 responses can keep the report current. Alerts still require a recent content change and distinct confirmations. ([#1](https://github.com/Inferlopec/poe2-economy-reporter/issues/1))
- Daily gainers and losers must meet two movement thresholds, 0.1 Div and 10% by default. Each category's thresholds are configurable under `daily_report.mover_thresholds`. ([#2](https://github.com/Inferlopec/poe2-economy-reporter/issues/2))

### Upgrade from 0.3.0

Change the image tag in your existing `compose.yaml` to `0.3.1`, run `docker compose pull`, then `docker compose up -d`. Keep your existing data volume and configuration. The new mover thresholds apply automatically unless overridden in YAML.

## 0.3.0 — 2026-11-19

- Add optional automatic retention for scheduled reports, alerts and manual currency reports, disabled by default with a three-day lifetime.
- Keep webhook publication; use a persistent Gryt bot identity only for deletion after administrator approval, inside the existing container/data volume.
- Track acknowledged message IDs with server/channel/time metadata; skip legacy/unknown sends and old-server records. Preserve market history and delivery counters.
- Confirm deletion events, continue after already-absent messages, and isolate cleanup errors from normal collection/publication. Test/demo sends remain excluded.

### Upgrade from 0.2.0

Change your Compose image tag to `0.3.0`, pull the image and recreate the service. Preserve the existing data volume and configuration. Retention stays disabled unless explicitly enabled in YAML; its default lifetime is three days. Approve the new retention bot in Gryt only if enabling cleanup. No state reset or manual migration is needed. Messages published before this upgrade without complete channel/time receipts remain untouched.

## 0.2.0 — 2026-11-19

Consistent report rows and independent category selection for automatic alerts.

- Use percentage | bold compact price | item name in daily movements, expensive rankings, currency reports and individual alerts; retain category icons, colors and all eligible rows.
- Display sub-Div individual alert prices in Ex using the current Currency conversion rate, and use vertical separators in alert details.
- Add optional `alerts.categories` for individual and group alerts: `socketable`, `lineage_supports`, `crafting`, `uniques` and `boss_fragments`. All five remain enabled by default; `[]` disables alert generation for every group.
- Keep daily report categories and market/history collection independent of alert selection. Clear disabled-category confirmations while retaining cooldowns, delivery records and daily reservations.
- Preserve confirmation progress after an item is reassigned into an enabled category, even while its former category remains in retained history.
- Update configuration documentation and regression coverage. Market analysis, thresholds and architecture are unchanged.

### Upgrade from 0.1.x

Change the image tag in your existing `compose.yaml` to `0.2.0`, run `docker compose pull`, then `docker compose up -d`. Preserve `.env`, optional YAML configuration and the existing data volume/project name. No state migration is required. Omitted `alerts.categories` retains all five groups. Previously prepared immutable report parts retain their original payload.

The core functionality was preliminarily checked by the operator on 0.1.1. The 0.2.0 changes have automated and offline Docker demo coverage; a sustained operational run remains recommended before 1.0.

## 0.1.1 — 2026-11-18

Report presentation improvements; market analysis, filtering, scheduling and delivery behavior are unchanged.

- Combine gainers and losers in one Markdown card per category.
- Add distinct category icons, human-readable names and accent colors shared by movements, rankings and intermediate alerts.
- Use colored movement markers, bold signed percentages and compact prices without trailing zeros; clarify currency pair units and alert baselines/windows.
- Escape external item names as Markdown text and preserve styling, Unicode and all rows when splitting oversized cards.
- Replace generic demo labels with realistic examples from reviewed API fixtures, preserving synthetic identities, prices and activity.
- Verify all 13 demo scenarios (47 physical messages) and add formatter regressions; live Gryt delivery/rendering is not part of automated verification.
- Publish image `ghcr.io/inferlopec/poe2-economy-reporter:0.1.1` and update `latest` for Linux/amd64.

### Upgrade from 0.1.0

Change the image tag in your existing `compose.yaml` to `0.1.1`, run `docker compose pull`, then `docker compose up -d`. Preserve `.env`, optional YAML configuration and the existing data volume/project name. No configuration or state migration is required. Previously prepared immutable report parts retain their original payload.

## 0.1.0 — 2026-11-18

First MVP for self-hosted PoE2 economy reports in one Gryt channel.

- Daily English report with three currency pairs, currency turnover ranking, item gainers/losers and most-expensive rankings across five groups.
- Explicit selection of 14 Fragments plus Audience and Breachstone from their existing sources; configurable item overrides and deliberate source omissions.
- Individual/group price alerts with distinct-content confirmation, cooldowns and a maximum of three intermediate messages per local day.
- Hourly public poe.ninja collection, conservative freshness estimates, per-source conversion, seven-day league-isolated JSON history and atomic persisted delivery state.
- Numbered report parts, rate-limit handling and conservative treatment of ambiguous webhook outcomes.
- Read-only `check`/`preview`, manual currency delivery, test message delivery and a deterministic 13-case visual suite (46 messages) using a separate test webhook.
- Non-root Node.js 24 container, persistent volume, image-only Compose deployment with a separate source-build overlay, verification CI and release-tag automation for GHCR and GitHub releases.
- Versioned image: `ghcr.io/inferlopec/poe2-economy-reporter:0.1.0`; `latest` follows stable release publication. The initial registry image targets Linux/amd64; other hosts can build from source.

### Operational limits

- Compatibility and card rendering on a real deployed Gryt server have not yet been tested. Use `preview --demo --all`, then explicitly send selected cases to a separate test channel.
- poe.ninja generation time and turnover window are unverified. The default two-hour unchanged-content ceiling can suppress genuinely unchanged markets; activity filters can leave short rankings.
- Percentage changes and alerts need newly collected history. Boss Fragments membership is an explicit product selection, not exhaustive current-league boss coverage.
- Exactly-once delivery is not guaranteed. Inspect unknown delivery records before deliberately repeating a send; do not clear production state to retry.
- Local verification does not establish live-server compatibility; CI status and registry availability must be checked separately at publication.
