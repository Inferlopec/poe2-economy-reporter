# M1 market data

## Repository audit

M1 reuses the TypeScript and Node 24 toolchain, the provider category constants, the existing reduced provider fixtures, and reviewed catalog IDs from the 0.3 series. It also reuses the directory writer lock, npm checks, and the non-root Docker image build. Node's bundled SQLite driver avoids a new native dependency.

The 0.3 runtime uses fixed or permissive league discovery, converts prices during normalization, filters collection by report coverage, and retains seven days of JSON history. Its conditional retrieval path appends newly timestamped copies on HTTP 304. Those behaviors are unsafe for the new market lifecycle and history. The M1 collector has an independent CLI entry and a dedicated volume. The 0.3 Gryt webhook and retention bot are legacy paths scheduled for replacement when the Fluxer transport is implemented in M3. Release packaging is tracked in M10.

## Verified poe.ninja contract

The live probe on **2026-11-30** selected `Forbidden Rites` and obtained nonempty HTTP 200 JSON from all 23 documented PoE2 overview types. Both families received the exact league ID as a query parameter. The collector persisted 1,298 catalog entries and observations from that pass. [poe.ninja public API reference](https://poe.ninja/docs/api)

| API path under `/poe2/api/economy` | Data used |
| --- | --- |
| `/leagues` | Array of `id` and `name`. The first entry is the economy provider's current temporary league. The live list also contained a second softcore temporary league, HC variants, Standard and Hardcore. |
| `/exchange/current/overview?league={id}&type={type}` | Line `id` is stable within an overview type. Category metadata comes from `items`, with a fallback to `core.items`. `primaryValue` and `volumePrimaryValue` are monetary values in `core.primary`. |
| `/stash/current/item/overview?league={id}&type={type}` | `itemId`, `variant`, and `corrupted` distinguish source variants within a type. `primaryValue` uses the overview's `core.primary`. `listingCount` counts listings behind the estimate. The numeric line `id` is not used as the durable item identity. |

Both families returned a core with currency IDs and cross-rates. For the live Divine-denominated exchange example, `core.rates.exalted = 402.3` while the Exalted Orb line was priced at `0.002486` Divine. This establishes the conversion direction as units of quote currency per unit of primary currency. Each snapshot stores its own rates. The six core currencies use the exact Currency line IDs `divine`, `chaos`, `perfect-chaos-orb`, `perfect-exalted-orb`, `annul`, and `mirror`. Five quote Exalted and Mirror quotes Divine. Missing prices or quotes give an unavailable rate. [poe.ninja public API reference](https://poe.ninja/docs/api)

The selected capture contained both public max-age exchange responses and revalidated stash/discovery responses. An exchange sample had `max-age=1800` and `Age: 774`. The adapter sends the provider ETag back as received, honors cache lifetimes, and records HTTP Date and Age when present. The response bodies carry no documented snapshot timestamp. Sparklines have relative samples and are excluded from stored observation timestamps. HTTP metadata describes response delivery and caching. [poe.ninja public API reference](https://poe.ninja/docs/api)

Exchange turnover has a documented monetary denomination. The aggregation window, treatment of trades across pairs, and a traded-quantity or transaction-count contract remain unverified. Stash listings represent listings behind the estimate. The database stores these metric kinds separately. Mechanic Activity live enablement still requires provider evidence for the turnover window and comparable cohort. [poe.ninja public API reference](https://poe.ninja/docs/api)

The economy league payload omits a start timestamp. Grinding Gear Games documents optional `startAt` on the PoE2 League object, but its endpoint requires OAuth `service:leagues` and returned HTTP 401 in an unauthenticated probe. M1 supports exact-ID UTC start configuration and continues collecting with an unknown start. [Grinding Gear Games League API](https://www.pathofexile.com/developer/docs/reference#leagues)

The collector preserves the provider's `detailsId` and validated icon URLs. A link to a specific source-defined variant requires a verified URL contract. Coverage is limited to documented/verified public PoE2 economy types and the variants they supply. General rare equipment, individual rolls or corruption combinations absent from the payload, and other unsupported trade listings have no M1 valuation.

## Coverage and classification

| Family | Verified types |
| --- | --- |
| Exchange | Currency, Fragments, Runes, SoulCores, Idols, LineageSupportGems, Essences, Ritual, Breach, Delirium, Abyss, Verisium, UncutGems, Expedition |
| Stash | UniqueWeapons, UniqueArmours, UniqueAccessories, UniqueFlasks, UniqueCharms, UniqueJewels, UniqueSanctumRelics, UniqueTablets, PrecursorTablets |

Collection retains cheap entries and entries outside publication groups. UncutGems is limited to the four source IDs for level 19 and 20 Skill and Spirit gems. A catalog row has at most one publication group and can have multiple mechanic memberships. Listing or price thresholds belong to downstream consumers.

- Currency Movers uses reviewed ordinary/general orb IDs from Currency. The six fixed Core Currency entries are exclusive to that group.
- Socketables comprises Runes, Soul Cores and Idols. Lineage Support Gems have a separate group. Public unique stash sources provide candidates for Popular Uniques. Precursor Tablets remain in the searchable catalog.
- Crafting covers Essences, Omens, Catalysts, Liquid Emotions, Abyssal Bones, Verisium and Alloys, and Expedition Flux. Mixed endpoints use item IDs and family-specific ID patterns. Catalog and source-category provenance is preserved for all remaining entries.
- Boss Fragments combines verified boss access items and explicit key components from the current catalog. The existing Crisis, Trialmaster, Simulacrum, Breach, Ritual, Abyss and Arbiter mappings are supplemented by the Expedition Triskelions and boss Sagas and by Ritual's Head of the King. Reliquary loot keys, generic Logbooks, Sacred Bloom, and bulk splinters remain catalog entries. Recheck boss access item roles when game content changes. [GGG 0.5.0 notes](https://www.pathofexile.com/forum/view-thread/3932540), [GGG 0.5.4b notes](https://www.pathofexile.com/forum/view-thread/3980516), [GGG 0.5.5 notes](https://www.pathofexile.com/forum/view-thread/4000864)

The public API reference enumerates types and exposes league discovery. It has no category-discovery endpoint. New item IDs in configured sources enter the catalog automatically. When poe.ninja adds a live category type with one of the two supported overview schemas, add its exact type under `market.additional_sources.exchange` or `market.additional_sources.stash` and restart. These additions collect into the searchable catalog with no automatic publication or mechanic assignment until their rules are verified. A category that becomes unavailable produces a source error and preserves the catalog and history. [poe.ninja public API reference](https://poe.ninja/docs/api)

The 2026-11-30 capture is represented by reduced public response fixtures under `tests/fixtures/market-data/`. They preserve the league array and selected real item IDs, variants, quotes, prices, activity and optional metadata. They omit unrelated response fields and headers. The prior public response fixtures in `tests/fixtures/` cover all 23 category types in deterministic tests.

## Collection and persistence

- The scheduler polls on startup and then at UTC hour boundaries. It keeps at most one outstanding request, times out after 20 seconds, retries a transient connection/5xx failure once with one-second backoff, and persists a provider Retry-After deadline. Each source's bounded failure leaves other sources eligible for collection. Known responses are conditional when an ETag is available. A restart resumes unfinished sources in the current hour and skips finalized source polls.
- SQLite stores the UTC acquisition bucket as an epoch hour and the time of a completed fetch in milliseconds. A verified published observation timestamp is unavailable. Each source/hour has at most one snapshot, and each item/hour has at most one price/activity row. A poll records changed data, valid unchanged data, stale cache, or unavailability. A 304, identical normalized market content, a stale cache response, or an unsuccessful check produces no new market point. Its poll record preserves the reason for that gap. Historical samples retain the primary unit, activity kind and same-snapshot rates. A source-level digest tracks repeated payloads. Individual item comparisons still need their own price and activity evidence.
- Missing amounts are SQL nulls and a reported zero activity is a valid zero. An omitted item keeps its existing identity and history. There is no documented completeness marker for establishing item unavailability from an omission.
- Only a valid eligible first discovery entry switches the market league. Rollover clears prior market state and selects the new generation in one transaction. In-flight writes and old generation reads cannot cross that boundary. Configuration stays outside the market data. The collector uses a five-minute stale writer lock and the Compose service allows three minutes for shutdown so a synchronous large reset has time to finish. The later lifecycle milestone integrates bot-owned message cleanup and states that do not exist in M1.
- The schema uses `PRAGMA user_version = 1`, parameterized operations, foreign keys, WAL with full synchronization and automatic checkpoints at 1,000 pages. The 8 MiB journal size limit applies when SQLite reuses or truncates the WAL. Large transactions or a long-lived reader can temporarily exceed it. Use the dedicated volume for `market.sqlite` and its sidecar files. Rollover returns database pages to SQLite's freelist for reuse in the next league. It does not shrink the database file at rollover. An offline SQLite `VACUUM` can reclaim host filesystem space if the saved high-water mark needs to be reduced.

## Storage benchmark

Run the workload with production schema and inserts on the target filesystem.

```sh
npm run build
mkdir -p data
TMPDIR="$PWD/data" node scripts/benchmark-market.mjs
```

The benchmark uses 5,000 variants distributed across the 23 source types in proportions derived from response fixtures. It generates changed prices and activity for 120 days of hourly collection, checks actual row counts, times indexed hourly and per-item full history queries, and measures WAL and free pages after rollover. Its database is temporary.

The final schema was exercised on local WSL ext4 with Node 24.22.2. The 30-day run at 5,000 items produced **3,600,000 observations**, close to a 120-day run at the 1,298-item live catalog size (3,738,240 observations). The database occupied **171.9 MiB** after checkpoint. Warm median reads over seven runs took **13.56 ms** for 5,000 rows from one hour and **1.21 ms** for 720 rows of one item's history. The observed WAL reached **12.5 MiB** during collection and **119.2 MiB** during the rollover transaction. The 20.82-second rollover removed all observations and left 43,993 of 44,004 database pages reusable.

The full 120-day run used the same sample, observation and index layout before the catalog's mechanic membership field was finalized. It wrote **14,400,000 observations** at 5,000 items and 2,880 hours. The checkpointed database occupied **696.2 MiB**. The warm median was **12.50 ms** for 5,000 rows from one hour and **4.98 ms** for 2,880 rows of full item history. WAL reached **12.6 MiB** during routine writes and **523.0 MiB** at rollover. Rollover took **92.87 seconds**, removed all observations and left 178,206 of 178,217 pages reusable. Allow disk headroom for the database and transient rollover WAL together. Rollover timings depend on the storage device and concurrent load.

## Verification

The local regression suite passed 171 tests. The collector was exercised against the live public overview endpoints with an isolated database. On Linux Docker Engine 29.9.3, the verification script seeded a disposable named volume via the collector with public fixtures while networking was disabled. Restarting the same container verified the stored league, prices and six core rates on that volume.
