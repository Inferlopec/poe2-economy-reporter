# Market Data & SQLite Storage

Canonical reference for `src/market-data/` (poe.ninja API, catalog taxonomy, request/cache policy, SQLite schema v10, league rollover).

## poe.ninja Public API Contract

Use only the documented public economy endpoints ([poe.ninja API reference](https://poe.ninja/docs/api)). Never call internal/non-economy endpoints, bypass cache or access controls, or trigger upstream polling from user activity.

| Route under `/poe2/api/economy` | Identity & fields used |
| --- | --- |
| `GET /leagues` | Array of `{ id, name }`. Validate the full list and use its first entry only if eligible. |
| `GET /exchange/current/overview?league={id}&type={type}` | Stable line `id` within type; metadata from `items` (fallback `core.items`); `primaryValue` & `volumePrimaryValue` in `core.primary`. |
| `GET /stash/current/item/overview?league={id}&type={type}` | Durable variant identity = `(type, itemId, variant, corrupted)` (never numeric line `id`); `primaryValue` in `core.primary`; integer `listingCount`. |

- `core.rates`: quote units per 1 primary unit; store per snapshot (never join across snapshots).
- Core Currency exact `Currency` line IDs: `divine`, `chaos`, `perfect-chaos-orb`, `perfect-exalted-orb`, `annul`, `mirror`.
- Preserve `detailsId` and validated icon URLs; never invent item URLs or icons.
- Unverified provider semantics (do not infer from fixtures): no provider observation timestamp (exclude sparklines); turnover aggregation window, cross-pair treatment, and trade-count/quantity meaning are unverified (never call turnover "trades" or listings "sales/demand"); omission from a snapshot does not prove delisting.
- Attribution & data use: user-facing outputs display `Market data: poe.ninja`. No public market-data API or accumulated DB export; operator is responsible for [poe.ninja Terms](https://poe.ninja/terms/) compliance.
- `tests/fixtures/` holds synthetic prices/activity with real schemas/IDs; ordinary tests never hit network.

## Coverage & Classification

Documented overview types for PoE 2 1.0 (2026-12-14):

- **Exchange (15):** `Currency`, `Fragments`, `Runes`, `SoulCores`, `Idols`, `LineageSupportGems`, `Essences`, `Ritual`, `Breach`, `Delirium`, `Abyss`, `Verisium`, `UncutGems`, `Expedition`, `Forgemarks`.
- **Stash (9):** `UniqueWeapons`, `UniqueArmours`, `UniqueAccessories`, `UniqueFlasks`, `UniqueCharms`, `UniqueJewels`, `UniqueSanctumRelics`, `UniqueTablets`, `PrecursorTablets`.
- `market.additional_sources.{exchange,stash}` enters the searchable catalog without automatic publication.
- An existing `Forgemarks` entry in `market.additional_sources.exchange` is accepted and collected once as a built-in source. Previously collected `Forgemarks` rows receive their publication group on the next changed snapshot.

Taxonomy rules (`catalog.ts`, `taxonomy.ts`):
- Collect the complete catalog except `UncutGems`: collect only the 4 source IDs for level 19–20 Skill and Spirit gems; exclude lower levels from search, history, and Chase.
- Each catalog row belongs to at most 1 publication group:
  - `Core Currency` (6 fixed IDs)
  - `Currency Movers` (reviewed ordinary orbs, excluding Core Currency)
  - `Socketables` (`Runes`, `SoulCores`, `Idols`)
  - `Crafting Currency` (Essences, Omens, Catalysts, Liquid Emotions, Abyssal Bones, Verisium/Alloys, Expedition Flux, and all Forgemarks & Bloodmarks; excludes ordinary orbs)
  - `Lineage Supports` (`LineageSupportGems`)
  - `Popular Uniques` (unique stash sources; no fixed list)
  - `Boss Fragments` (verified boss-access items & explicit key components: Crisis, Trialmaster, Simulacrum, Breach, Ritual incl. Head of the King, Abyss, Arbiter, Expedition Triskelions & boss Sagas; reliquary loot keys, generic Logbooks, Sacred Bloom, bulk splinters stay catalog-only)
  - `PrecursorTablets` and remaining entries stay catalog-only.

## Request, Cache & Recovery Policy

Internal application safeguards in `provider.ts`, `request-policy.ts`, `collector.ts`, `schedule.ts` (not numerical provider limits):

- **Schedule & concurrency:** UTC-hour windows, 0–60s random startup jitter, serial queue (concurrency 1, ≥2s between starts across discovery + all types), 20s timeout, ≤1 transient retry after 5s within window. User-Agent: `PoE2EconomyReporter/<version> (+https://github.com/Inferlopec/poe2-economy-reporter)`. Internal safeguards, not provider limits.
- **HTTP caching:** send `ETag` via `If-None-Match` (weak match on 304); honor `Cache-Control`, `Age`, `Retry-After`; no cache-busting. Freshly received 200/304 with zero cache lifetime is usable unless stale marker, positive `Age`, or cache `HIT` indicates stale reuse. Positive TTL expiry and next-eligible request share the same effective HTTP age.
- **HTTP 429 / 403:** 429 aborts cycle, persists provider cooldown (`Retry-After` or 5m fallback) across restarts, skips finalized polls on resume, never ingests late data into expired UTC hours. 403 halts all requests across restarts; clear only via `market-status --clear-provider-block` while stopped.
- **`market-status`:** bounded 24h request/status/retry counters, cooldown/block state, next eligible time (no HTTP bodies).

## Evidence Timestamps & Unchanged Linking

- Diagnostics fields (Unix ms; observation/freshness null for discovery): `checkedAt`, `lastSuccessAt`, `lastChangedAt`, `latestObservationAt` (provider ts if present, else first retrieval minus `Age`), `freshnessAt` (`max(elapsed Date, Age)`; accepted unchanged without either header uses check time).
- Only changed normalized content writes item observations/rates. Valid unchanged 304 or identical 200 links to the source's last changed snapshot (matching change time & content digest) without copying rows, adding a historical point only in its own collection hour when cache-adjusted time ≥ linked snapshot retrieval. Failed/skipped/stale checks add no point. Missing prices/activity are SQL `NULL`; reported `0` activity is valid zero.

## League Discovery, Rollover & SQLite v10

- Discovery rejects empty or malformed `/leagues` lists and case-insensitive duplicate IDs or names. A first entry marked Standard, Hardcore, SSF, Ruthless, or private is ineligible. A rejected response leaves the current league unchanged, even if a later entry is eligible.
- Persist `current_league.selectedAt` (UTC) on first selection. `market.league_start_by_id` is separate optional diagnostic metadata.
- Verified league transition executes in one SQLite transaction: discard old market data, cancel remaining Daily, clear alert confirmation/signal state and Chase watchlist, retire old Chase cards, preserve prior-day alert quota accounting and minimal Fluxer cleanup markers. New-league collection starts immediately without waiting for Fluxer.
- Storage engine: bundled `node:sqlite`, schema **v10**, parameterized SQL, foreign keys, WAL + `synchronous=FULL`, auto-checkpoint 1,000 pages, directory writer lock (`proper-lockfile`).
- The v10 migration preserves Chase entries, projections, and delivery ownership. Existing baselines enter the pending state described in [the Chase contract](market-chase.md).
- Rollover returns deleted pages to SQLite's freelist and runs a non-blocking WAL truncate checkpoint; offline `VACUUM` shrinks the host file if needed.
- Measured baseline (Node 24, WSL ext4): 120d × 5,000 variants (14.4M observations) = **~696 MiB** main DB + **~523 MiB** peak rollover WAL (~92s rollover; 99.98% pages reusable).
