# PoE2 Economy Reporter 0.4.0 — Development Roadmap

Status: see the milestone table.
Scope authority: `SPECIFICATION.md`. Agent rules: `AGENTS.md`.

## Delivery strategy

Implement ten sequential milestones in the existing repository. Inspect the existing code before changing it, reuse suitable market-data and operational code, and replace Gryt-specific runtime paths as the Fluxer integration becomes available. Do not treat this roadmap as authorization to implement subsequent milestones automatically. Each milestone should leave a buildable, testable project and report its results before proceeding.

All milestones are required for the planned 0.4.0 release. M8 requires implementing and testing Mechanic Activity with publication disabled by default. Live enablement is a separate decision after test feedback and provider verification. A required production behavior that depends on an unverified external contract remains blocked until validation. Unit tests or mocks cannot substitute for physical-storage or installed-server integration tests. Do not tag or publish a release without explicit approval.

| ID | Milestone | Main dependency | Status |
|---|---|---|---|
| M1 | Market Data | Repository audit | Complete |
| M2 | Market Analytics | M1 | Complete |
| M3 | Fluxer Integration | M1; shared contracts from M2 | Complete |
| M4 | Daily Reports | M2, M3 | Complete |
| M5 | Market Commands | M2, M3 | Complete |
| M6 | Chase Items | M5, M3 | Planned |
| M7 | Market Alerts | M2, M3, M6 | Planned |
| M8 | Mechanic Activity | M1, M2, M7 | Planned |
| M9 | Lifecycle & Retention | M4–M8 | Planned |
| M10 | Release | M1–M9 | Planned |

Dependencies indicate functional prerequisites, not permission to delay safety-critical behavior. Design idempotency, timestamps, league isolation, configuration validation and message ownership into the first relevant milestone; M9 hardens and integrates their lifecycle behavior rather than introducing them for the first time.

## M1 — Market Data

**Goal:** obtain and persist trustworthy hourly observations for one automatically detected league.

### Work

- Inspect current repository, runtime, CLI, source providers, persistence, tests and Docker configuration. Report reusable code, obsolete Gryt-specific code and integration risks. Keep TypeScript/Node.js and current viable tooling.
- Verify PoE2 market endpoints, eligible league discovery, available item groups, variant identity, observation timestamps, rates and activity field units. Select the first entry in poe.ninja's league list after validating its eligibility and use its ID in overview queries. Verify any automatic league-start provider and support a UTC start keyed by exact league ID. Capture sanitized real response fixtures and document confirmed and unknown contracts.
- Implement normalized catalog and SQLite schema/versioning; indexes, unique observation keys, transactions and persistent volume. Preserve the entire current-league hourly price and activity history in a dedicated volume.
- Implement six core exchange rates and mappings for Currency Movers, Socketables, Crafting Currency, Lineage Supports, Popular Uniques, Boss Fragments and remaining searchable catalog. Include Uncut Skill/Spirit Gems levels 19–20 only. Separate ordinary orbs from crafting, core from movers, and mechanic membership from publication taxonomy. Start Boss Fragments from the current source catalog and refine the verified mapping during testing.
- Implement hourly collection independent of Fluxer, source health, timeouts, retries, freshness provenance and safe storage of absent/invalid values. Use UTC internally.
- Implement verified league detection, league isolation and transactional market-state reset foundation. Remote-message cleanup is completed in M9; no cross-league comparisons are ever permitted.
- Benchmark initial schema with realistic synthetic catalog and full-league workload or justified scaled equivalent; record actual disk and query behavior, not just projected row counts.

### Tests and acceptance

- Fixture-driven normalization covers all supported source families, duplicate names, variants, missing fields, price denominations, unsupported Uncut levels and source errors.
- Catalog includes cheap items excluded from automatic reports; no duplicated core/crafting rows. Known source variants retain independent histories.
- Repeat fetch/restart is idempotent; stale cached responses and failed fetches are not independent confirmations. Source failure cannot wipe catalog or change league.
- Simulated rollover from a verified new league starts with an empty market history. Failed or invalid discovery preserves the current league. Test the league-ID-keyed UTC fallback and collection when start metadata is missing. Use isolated data for these tests.
- SQLite persists across container restart; hourly and full-history queries perform acceptably with recorded benchmark evidence. Document real storage estimate, WAL and reclamation approach.
- Confirmed API contracts and unresolved coverage are documented. Do not claim unavailable source groups are supported. M1 can be blocked if current league selection or required price sources cannot be validated. Missing start-time metadata uses the documented fallback. Unverified mechanic turnover semantics prevent M8 live enablement.

**Deliverables:** provider(s), normalized domain model, SQLite persistence, collector/scheduler foundation, league discovery/reset foundation, fixtures, source-contract notes and tests.

See [M1 implementation and verification notes](MARKET_DATA.md) for the repository audit, verified provider contract, operational limits and storage benchmark.

## M2 — Market Analytics

**Goal:** consistent price calculations, filtering and deterministic ranking independent of transport.

### Work

- Implement Div/Ex conversions and native core rate comparisons using appropriate timestamped rates. Handle missing reference/conversion data and non-finite/zero values.
- Implement 6h/24h/7d changes, min/max, 24h/7d/30d/full-league history queries, explicit gaps and two-hour freshness default. Document reference-time matching tolerance and chart aggregation inputs.
- Implement all Daily eligibility filters, configurable per-category thresholds and optional socketable subcategory overrides. Use max(current, reference) for price floors. Keep manual search independent of these filters.
- Implement Market Impact Score with initial 40/35/25 weights; select and document robust normalization, stable tie-breaking, small-population behavior, and cross-category alert ordering strategy. Boss Fragments Daily uses activity ranking, not score.
- Resolve or explicitly document provisional Currency Movers Daily thresholds and Boss Fragment alert eligibility policy before using them. Preserve configured user-approved parameters.
- Implement the shared League Warmup phase calculation from verified start time, including elapsed thresholds at 24h, 96h and 168h and an unknown-start result. Daily and Alerts use the same helper.
- Provide pure/domain-level analysis interfaces reusable by Daily, Market, Chase and Alerts.

### Tests and acceptance

- Boundary cases: exact thresholds, price drops below floor, large percentage change on cheap item, insufficient history, missing/zero rate, stale current vs valid historical reference, and equal timestamps/values.
- Test Warmup phase boundaries and missing or mismatched start metadata.
- Gain and loss rankings independent per group; deterministic output under ties and input order changes; outlier, singleton and equal-value normalization tested. No ranking claims across mixed activity units.
- Verify exact defaults and configurable limits from specification (Core 6; Currency Movers 3+3; Socketables/Crafting/Lineage/Uniques 5+5 each; Boss Fragments 5 by turnover). No forced fill.
- Manual lookup and history remain available for excluded cheap/illiquid items. Listings are never described as sales.
- Unit tests cover calculations without external network access; document provisional defaults and open calibration issues.

**Deliverables:** analytics services, Warmup helper, configuration schema for thresholds and ranking, history API, fixtures and tests.

See [M2 implementation and verification notes](MARKET_ANALYTICS.md) for matching tolerance, freshness, ranking and calibration decisions.

## M3 — Fluxer Integration

**Goal:** a single bot transport and reusable Rich Embed delivery layer on self-hosted Fluxer.

### Work

- Remove Gryt integration paths from new version as replacement becomes available; no webhooks or separate retention bot. Use configurable Fluxer API base URL and bot token via environment.
- Verify installed-version REST/Gateway contract, message events/intents, channel permissions, link format, send/edit/delete/pin, upload and rate-limit behavior. Record version and real request/response evidence with secrets removed.
- Implement bounded reconnect/resume, retries and rate-limit handling; honor retry-after. Keep collector independent of transport and log degraded service.
- Introduce typed embed/message models, safe formatting, attachment handling and common message ownership/delivery journal. Prevent mentions and user-supplied malformed content. Persist a delivery identity before each send and verify nonce deduplication on the installed instance. Reconcile ambiguous results with bounded history lookup and preserve unresolved outcomes as `unknown`. Verify history access before treating a missing card or index as deleted.
- Support text command routing in `#market`; initial `help` smoke test. Ignore bot messages. Establish category colors, native embed layout and validated message limits.
- **Early integration probe:** test PATCH with replacement PNG and stable message ID now; inspect whether old attachment disappears from message. Start physical-storage probe early if authorized access exists; formal 100-replacement test remains M9 gate.

### Tests and acceptance

- Mock protocol tests for success, 429/retry-after, network timeout, 401/403, 404, server errors, reconnect, malformed event and duplicate delivery. Never treat forbidden or timeout as confirmed deletion.
- Live disposable-channel test on representative self-hosted Fluxer: command receipt, send, edit, attach, replace, pin, unpin/delete where applicable, message link, no mentions and actual render limits.
- Rich Embed design works within native limitations; exact column layout may vary by client. Document real limits and permission requirements, not guessed constants.
- Data collection continues under simulated Fluxer outage. Secrets absent from test output and logs.
- If live access is unavailable, clearly record blocked integration checks; do not claim installed API compatibility.

**Deliverables:** Fluxer transport/gateway, message/attachment abstraction, shared embed helpers, ownership/delivery persistence, integration evidence and tests.

See [M3 integration evidence and test procedure](FLUXER_INTEGRATION.md).

## M4 — Daily Reports

**Goal:** dependable 09:00 daily overview with meaningful market selection.

### Work

- Build seven category embeds grouped into three messages: Currency Overview (12 rows), Crafting & Upgrades (30), Equipment & Bossing (15). Maximum 57 rows with default limits.
- Core displays six rates with Δ24h/Δ7d. Movers use combined ranking and signed changes. Boss Fragments uses five most active by turnover with prices and 24h delta. Use configured colors, aligned text, source/league/timestamp and clear statuses.
- Implement local-calendar scheduler for 09:00 Europe/Riga with DST; persist scheduled run and each message delivery, reconcile retries and partial success. Document bounded missed-run behavior.
- Publish healthy partial blocks at scheduled time; identify missing/stale sources and unavailable history; suppress invalid dependent calculations. Healthy empty categories explicitly say no significant movement. All-source outage produces a failure notice. No second Daily on source recovery.
- Display current league phase during first seven days using the shared M2 phase helper.
- Record sent message ownership and timestamps for M9 retention. No special Chase/previous-alert recap.

### Tests and acceptance

- Golden/snapshot tests for three message groups, full 57 rows, compact empty output, long names, source failure, insufficient history, missing core rates, all-source failure and warmup status.
- Simulate DST, restart before/after 09:00, duplicate scheduler ticks, only one of three sends failing, ambiguous response and recovery. No duplicate successful parts in tested conditions.
- Verify live rendering on Fluxer, including aggregate content limits; preserve thematic grouping where possible and document any necessary splitting rather than silently dropping data.
- No forced top-list filler; no stale calculations; no duplicate report due only to source recovery.

**Deliverables:** Daily builder/scheduler, delivery state, rendered examples, tests and verified limits.

See [M4 delivery and Fluxer test evidence](FLUXER_INTEGRATION.md#m4-daily-delivery-and-rendering).

## M5 — Market Commands

**Goal:** useful on-demand item discovery, rates, rankings and price charts.

### Work

- Implement `!poe help`, `rates`, `price`, `movers`, `top`, `history`, `select`; publish exact syntax and aliases. Chase command routing completed with M6. Restrict command handling to configured Market channel.
- Implement case-insensitive exact/alias/partial/fuzzy search with source-defined variants. Up to five candidates for ambiguity; scoped, expiring selection context preserving the original operation and arguments.
- Implement item card with price in Div/Ex or native rate quote, 6h/24h/7d, 7d low/high, numerical turnover/listings, category, icon, variant, source link, league, timestamps and warnings.
- Implement PNG chart renderer (target 800×300), 7d default, history periods 24h/7d/30d/league; bounded aggregation and explicit gaps, shorter coverage, no chart when insufficient points. Attach through verified transport.
- Ensure low-activity items and missing/stale last-known values remain queryable. Track bot response IDs for 24h retention.
- Document decisions for top/movers limits and category/subcategory aliases; avoid invented source links.

### Tests and acceptance

- Exact, alias, partial, fuzzy, ambiguous and no-result searches; variant distinctions, level 19/20 only; correct selection user/channel/expiry and command replay; no action from another user's selection.
- Cards handle missing rates, histories, activity, icons, invalid source URL, stale/unavailable entries; no false zero; appropriate listing semantics.
- PNG tests cover short/missing/gapped/long series, axis units, bounded resources and aggregation; inspect representative live images visually.
- Manual commands return cheap items outside automated filters; `top` is explicitly price-based and `movers` uses documented eligibility and ranking. Invalid args yield useful English usage.

**Deliverables:** command handlers, search, shared item-card and chart renderer, docs and tests.

See [Market commands](README.md#market-commands) for syntax and ranking decisions, and the [M5 Fluxer check](FLUXER_INTEGRATION.md#m5-market-command-card-and-png) for the uploaded chart evidence.

## M6 — Chase Items

**Goal:** a reliable shared ten-item watchlist with persistent cards and pinned navigation.

### Work

- Implement add/remove/list, using M5 search and selection. Everyone can add/remove any item. Default max 10; each variant separate. No target prices, roles, preloaded items or personal notes.
- Persist tracking intent, initial valid price/date, item and variant identity, message ID, index ID and reconciliation state. DB is source of truth.
- Implement shared Market card template with status, tracking date, Price when added and Since added (signed absolute/percent), 7d graph. Handle missing initial baseline explicitly.
- Create one pinned index including count/limit, names, prices, Δ24h, links and empty-state instructions. Refresh on modifications and hourly.
- Hourly refresh after fresh observation: edit same card and replace PNG even if price unchanged; keep previous chart on stale/source failure, update status. Distinguish item absent from source outage. Recover manually deleted cards/index, preserve identities and links.
- Implement race-safe add/remove/refresh, retry cleanup, duplicate add returns current card, re-add after removal establishes new baseline. Keep market history when removing watchlist entry.
- Preserve message ownership so retention does not touch active cards/index.

### Tests and acceptance

- Empty initialization yields one pinned index; ten entries allowed, eleventh rejected with understandable message; repeated add does not consume quota or reset baseline.
- Concurrent requests cannot exceed cap or create duplicate entries; remove during refresh cannot resurrect item. Duplicate names/variants resolve correctly.
- Restart preserves cards/index/baselines, edits in place, recreates confirmed deleted messages, does not recreate on transient failures; update links when ID changes.
- Unavailable/stale item retains history and resumes automatically; all participants can manage watchlist. Removed entry is not restored by reconciliation.
- Live test validates PNG replacement, pin/index links and layout. If physical cleanup not yet confirmed, record explicit M9 blocker; do not run unbounded production graph refresh as a test.

**Deliverables:** Chase service/reconciliation, DB state, pinned index/card formatting, handlers, tests.

## M7 — Market Alerts

**Goal:** high-value confirmed price signals with adaptive start-of-league sensitivity.

### Work

- Implement currency-rate and individual-item alerts, both rise/fall, 6h window, hourly evaluation, two fresh confirmations, independent cooldowns (6h core, 12h item), category-specific percentage/absolute thresholds and eligibility from specification.
- Apply the shared M2 Warmup phases to alerts. First 24h: core only at ×2. Days 2–4: ×2. Days 5–7: ×1.5. Day 8 onward: standard thresholds. Apply the multiplier to percentage thresholds only. Handle unknown start according to the specification.
- Rank candidates, document cross-category comparison policy, combine same-type signals into one message subject to actual API limits. Add Chase card link when available.
- Persist local-calendar daily message quotas (3 currency, 5 item and 2 mechanic), confirmations, cooldowns and delivery state. Reserve quota and signals before send and hold reservations for ambiguous outcomes as specified. No pings, quiet hours, target or generic group trends, or delayed replay of quota-suppressed signals.
- Ensure duplicate scheduler ticks, phase changes and restart do not falsely confirm or emit repeated alerts. Record suppressed decisions in appropriately bounded logs/diagnostics.

### Tests and acceptance

- Parameterized tests for each agreed category, exact threshold boundaries, both directions, minimum price/turnover, confirmation reset, stale and missing baselines, cooldown expiration, grouping and message quotas.
- Warmup boundaries at elapsed 24h/96h/168h; first-day item suppression; no history fabrication, no retroactive burst after phase transition. DST/local-day quota reset independent of elapsed league age.
- Restart/retry/ambiguous delivery tests ensure quota/cooldown and confirmation consistency; no duplicate delivered signal in tested cases. Source outage blocks affected signals only.
- Mock market scenarios show meaningful alerts without cheap-item spam; output contains reason, prices, delta, activity, confirmation and verified Chase link (where present). Document that thresholds need calibration on real league data.

**Deliverables:** alert engine, quota/cooldown persistence, alert embeds, tests.

## M8 — Mechanic Activity

**Goal:** implement and test experimental detection of abnormal turnover growth in game-mechanic markets with publication disabled for the initial rollout.

### Work

- Verify provider turnover semantics, aggregation interval, primary currency, optional traded-quantity data and group coverage. Explicitly record unknowns. Do not sum overlapping observations as independent transactions.
- Validate mechanic mappings for Breach, Ritual, Delirium, Expedition, Abyss, Essence and Bossing against available current-league data. Deduplicate within each mechanic.
- Define comparable cohort, coverage gates, minimum observations and seven-day median baseline. Default ≥50% turnover increase, ≥40% members increased, ≥3 active comparable members, two fresh confirmations, 24h cooldown and earliest day 8. Separate from price alerts; only growth.
- Address price-driven monetary-volume inflation in output/logic. Do not infer demand or profitability from turnover. Use valid quantities or explicitly qualified proxies only where evidence permits.
- Implement mechanic alert card with totals, baseline, member count, leaders and price changes; bounded activity chart using shared renderer where feasible. Add an independent two-message daily budget and configuration toggle that defaults to disabled.

### Tests and acceptance

- Stable turnover, broad growth, single-item outlier, price-only inflation, missing members, changing cohort, duplicate samples, zero baseline, insufficient history and stale snapshots.
- Day 8 gate, confirmation, per-mechanic cooldown and 2-message quota; no falling-activity or generic category price trends. No fabricated time-window labels.
- Review real response fixtures and recorded sampling behavior. An unresolved turnover window or coverage blocks live enablement, while the tested disabled module can ship. Collect test feedback before deciding whether to enable publication.
- Verify representative charts and payloads with fixtures or authorized tests. Provide diagnostics that explain why a candidate qualified or was skipped.

**Deliverables:** mechanic mapping and activity engine, configuration, embeds, diagnostics, tests, provider-contract evidence.

## M9 — Lifecycle & Retention

**Goal:** bounded storage and consistent application/message state through restarts, outages and league changes.

### Work

- Implement hourly bot-owned message retention: Daily/Alerts 72h, Market 24h; active Chase/index unlimited. Use durable ownership journal and expiry timestamps; never delete user content or unrelated bot posts. Retry transient errors; confirmed 404 means already absent.
- Integrate full automatic league rollover: safely invalidate old collection/publication state, erase prior catalog/history/alert state/watchlist, delete old Daily/Alerts/Chase cards and reset pinned index. Keep deployment settings. Market responses expire normally. Maintain minimal durable cleanup IDs during outages; do not keep old price history.
- Harden reconciliation across interrupted cleanup, startup, manual message deletion and concurrent commands. Document SQLite disk reclamation behavior and validate actual footprint after reset.
- Execute physical attachment cleanup gate from specification on representative self-hosted server. Create one card, record storage baseline and IDs, replace PNG 100 times, inspect original objects/bytes after supported GC delay, then delete card and verify final cleanup. Include Market retention deletion. Record server version/backend/cache/GC behavior. If PATCH leaks, test supported explicit attachment deletion and safe failure ordering. Obtain approval for any change to hourly graph refresh.
- Add operational diagnostic commands/health output for DB, pending cleanup, delivery, league, sources and attachment lifecycle.

### Tests and acceptance

- TTL boundaries, configurable retention, owner/active-card protection, transient failure, confirmed already-missing, partial cleanup restart, unrelated/user message preservation.
- Simulated rollover during collection, refresh, pending send, pending selection and Fluxer outage. No old prices in new reports, no old Chase entries, no stale alerts or duplicate index; cleanup recovers when transport returns.
- Benchmark/inspect disk behavior on representative data. Verify physical PNG reclamation independently of message rendering; document remaining thumbnail/cache behavior and recovery.
- **Hard gate:** if storage cannot be inspected or cleanup is unsafe, mark M9 blocked, report exact limitation, do not release hourly PNG replacement as proven safe. A mock HTTP deletion response is not proof of disk reclamation.

**Deliverables:** retention/rollover coordinator, cleanup journal, diagnostics, lifecycle tests, physical-storage test report.

## M10 — Release

**Goal:** complete, deployable Fluxer-only 0.4.0 with evidence of correctness and documented limitations.

### Work

- Run full regression suite, type checking, build, lint if configured, dependency/security review and Docker/Compose build/smoke tests. Use isolated temporary data and test channels, not production volumes.
- Audit code against specification: no Gryt runtime or webhook dependency, no unsupported external services, and no excluded features.
- Verify clean install, configuration validation, healthcheck, graceful shutdown, persistence, restart recovery, partial-source degradation, Fluxer outage and league-change scenario. Test Daily, Market, Chase and price alerts. Verify that Mechanic Activity ships disabled, record test feedback and defer any decision to enable it until review.
- Update README, configuration example and env template, CLI docs, CHANGELOG, setup/permissions/channel instructions, storage sizing, API contract notes, operational limitations and troubleshooting. Explicitly describe experimental mechanism activation and safe behavior if unsupported.
- Produce release-readiness report with tests actually executed, live-server evidence, unresolved assumptions, calibration recommendations and any blockers. Document deployment with a dedicated volume.

### Tests and acceptance

- M1–M9 acceptance criteria are satisfied for the supported release scope. Installed API compatibility and physical attachment reclamation for hourly PNG replacement are release gates. Unverified production turnover semantics can be recorded as a limitation for the disabled, tested Mechanic Activity module.
- All automated tests, typecheck and build pass; Docker starts using documented settings, maintains state and survives restart. User messages never deleted. No secret leakage.
- Verify agreed defaults: six core rates, 57 maximum Daily rows, 09:00 Europe/Riga, hourly observations, full current-league history, two-hour freshness, 10 Chase entries, 7-day Warmup, 3/5/2 daily alert-message budgets, 72/72/24h retention. Config overrides tested.
- Verify exclusions and no duplicate messages in tested recovery cases. Report any platform-level limits on exactly-once behavior.
- Version and changelog prepared consistently for approval; do not commit, tag, publish images or deploy without explicit instruction.

**Deliverables:** release candidate, deployment documentation, verified configuration, regression/integration results and release-readiness report.

## Milestone report template

```text
Milestone: Mx — Name
Status: complete | partial | blocked
Implemented:
- ...
Tests actually executed:
- command / result
External integration evidence:
- version / sanitized observations / not tested
Configuration or schema changes:
- ...
Decisions and deviations:
- ...
Known limitations / blockers:
- ...
Remaining work:
- ...
```

## Calibration after deployment

Use observed Daily output and alert logs to evaluate selection quality, threshold sensitivity and ranking weights; measure disk footprint and attachment lifecycle in operation. Adjust configuration only after reviewing evidence with the owner. Calibration is not a license to silently alter approved defaults. New target-price, multi-league or web-dashboard features are out of scope and require separate decisions.
