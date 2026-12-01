# PoE2 Economy Reporter 0.4.0 — Development Roadmap

Status: M1–M6 complete; M7–M10 planned (see the milestone table).
Scope authority: [specification](SPECIFICATION.md). Repository rules: [AGENTS.md](../AGENTS.md).

## Delivery strategy

Deliver the ten planned milestones in sequence. Inspect and reuse suitable existing code before changing it. Do not treat this roadmap as authorization to start a milestone; each step requires the user's instruction. Keep the project buildable and report results before proceeding.

All milestones are required for the planned 0.4.0 release. M8 requires implementing and testing Mechanic Activity with publication disabled by default. Live enablement is a separate decision after test feedback and provider verification. A required production behavior that depends on an unverified external contract remains blocked until validation. Unit tests or mocks cannot substitute for physical-storage or installed-server integration tests. Do not tag or publish a release without explicit approval.

| ID | Milestone | Main dependency | Status |
|---|---|---|---|
| M1 | Market Data | Repository audit | Complete |
| M2 | Market Analytics | M1 | Complete |
| M3 | Fluxer Integration | M1; shared contracts from M2 | Complete |
| M4 | Daily Reports | M2, M3 | Complete |
| M5 | Market Commands | M2, M3 | Complete |
| M6 | Chase Items | M5, M3 | Complete |
| M7 | Market Alerts | M2, M3, M6 | Planned |
| M8 | Mechanic Activity | M1, M2, M7 | Planned |
| M9 | Lifecycle & Retention | M4–M8 | Planned |
| M10 | Release | M1–M9 | Planned |

Dependencies indicate functional prerequisites, not permission to delay safety-critical behavior. Design idempotency, timestamps, league isolation, configuration validation and message ownership into the first relevant milestone; M9 hardens and integrates their lifecycle behavior rather than introducing them for the first time.

## Completed milestones

- M1–M5 delivered market collection and analytics, Fluxer integration, Daily reports, and Market commands. See the [integration guides](integrations/README.md) and [dated verification records](verification/README.md).
- M6 delivered a shared variant watchlist with persistent Chase cards, a pinned index, and recovery after outages, message deletion, and league rollover. See the [Chase verification](verification/2026-12-01-chase.md).

See the [changelog](../CHANGELOG.md) for user-visible changes.

## M7 — Market Alerts

**Goal:** high-value confirmed price signals with adaptive start-of-league sensitivity.

### Work

- Implement currency-rate and individual-item alerts, both rise/fall, 6h window, hourly evaluation, two fresh confirmations, independent cooldowns (6h core, 12h item), category-specific percentage/absolute thresholds and eligibility from specification.
- Apply the [League Warmup schedule](SPECIFICATION.md#92-league-warmup) to alerts and Daily using the shared phase helper. Use the collector's persisted selection time and update the Launch default and example market configuration.
- Rank candidates, document cross-category comparison policy, combine same-type signals into one message subject to actual API limits. Add Chase card link when available.
- Persist local-calendar daily message quotas (3 currency, 5 item and 2 mechanic), confirmations, cooldowns and delivery state. Reserve quota and signals before send and hold reservations for ambiguous outcomes as specified. No pings, quiet hours, target or generic group trends, or delayed replay of quota-suppressed signals.
- Ensure duplicate scheduler ticks, phase changes and restart do not falsely confirm or emit repeated alerts. Record suppressed decisions in appropriately bounded logs/diagnostics.

### Tests and acceptance

- Parameterized tests for each agreed category, exact threshold boundaries, both directions, minimum price/turnover, confirmation reset, stale and missing baselines, cooldown expiration, grouping and message quotas.
- Verify exact default Warmup boundaries, first selection on a fresh install, and a new league ID. Repeated discovery, failed discovery and restarts preserve the saved time for the same league. Item alert confirmation starts only once the Launch phase ends. Verify that phase transitions neither fabricate history nor replay suppressed signals. DST/local-day quota reset is independent of elapsed Warmup time.
- During the next observed league launch, review the quality of the item signals that pass all eligibility and confirmation checks on the first day after Launch.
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

**Release blocker:** physical reclamation of Fluxer PNGs remains unverified. The [M6 probe](verification/2026-12-01-chase.md) verified replacement and status edits on the message.

### Work

- Implement hourly bot-owned message retention: Daily/Alerts 72h, Market 24h; active Chase/index unlimited. Use durable ownership journal and expiry timestamps; preserve unrelated posts. Retry transient errors; confirmed 404 means already absent.
- Delete completed `!poe` commands in `#market` under the [command cleanup rules](SPECIFICATION.md#10-fluxer-integration-and-message-retention). Test complete, partial, and ambiguous replies and channel isolation.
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
- All automated tests, typecheck and build pass; Docker starts using documented settings, maintains state and survives restart. Verify the approved Market command cleanup and preservation of other user messages. No secret leakage.
- Verify agreed defaults: six core rates, 57 maximum Daily rows, 09:00 Europe/Riga, hourly observations, full current-league history, two-hour freshness, 10 Chase entries, 7-day Warmup, 3/5/2 daily alert-message budgets, 72/72/24h retention. Config overrides tested.
- Verify exclusions and no duplicate messages in tested recovery cases. Report any platform-level limits on exactly-once behavior.
- Version and changelog prepared consistently for approval; do not commit, tag, publish images or deploy without explicit instruction.

**Deliverables:** release candidate, deployment documentation, verified configuration, regression/integration results and release-readiness report.

Use the completion report format in [AGENTS.md](../AGENTS.md). Keep dated test details in [verification records](verification/README.md) and link to them from the relevant milestone.

## Calibration after deployment

Use observed Daily output and alert logs to evaluate selection quality, threshold sensitivity and ranking weights; measure disk footprint and attachment lifecycle in operation. Adjust configuration only after reviewing evidence with the owner. Calibration is not a license to silently alter approved defaults. New target-price, multi-league or web-dashboard features are out of scope and require separate decisions.
