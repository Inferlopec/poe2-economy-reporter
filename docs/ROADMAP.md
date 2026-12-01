# PoE2 Economy Reporter 0.4.0 — Development Roadmap

Status: M1–M6 complete, M7 implemented with live launch calibration pending, M9–M10 planned, M8 deferred.
Scope authority: [specification](SPECIFICATION.md). Repository rules: [AGENTS.md](../AGENTS.md).

## Delivery strategy

Continue the 0.4.0 sequence with M9 and M10. Inspect and reuse suitable existing code before changing it. Do not treat this roadmap as authorization to start a milestone; each step requires the user's instruction. Keep the project buildable and report results before proceeding.

The planned 0.4.0 release requires M1–M7, M9 and M10. A required production behavior that depends on an unverified external contract remains blocked until validation. Unit tests or mocks cannot substitute for physical-storage or installed-server integration tests. Do not tag or publish a release without explicit approval.

| ID | Milestone | Main dependency | Status |
|---|---|---|---|
| M1 | Market Data | Repository audit | Complete |
| M2 | Market Analytics | M1 | Complete |
| M3 | Fluxer Integration | M1; shared contracts from M2 | Complete |
| M4 | Daily Reports | M2, M3 | Complete |
| M5 | Market Commands | M2, M3 | Complete |
| M6 | Chase Items | M5, M3 | Complete |
| M7 | Market Alerts | M2, M3, M6 | Implemented, live calibration pending |
| M8 | [Mechanic Activity](#m8--mechanic-activity) | M1, M2, M7 | Deferred beyond 0.4.0 |
| M9 | Lifecycle & Retention | M4–M7 | Planned |
| M10 | Release | M1–M7, M9 | Planned |

Dependencies indicate functional prerequisites, not permission to delay safety-critical behavior. Design idempotency, timestamps, league isolation, configuration validation and message ownership into the first relevant milestone; M9 hardens and integrates their lifecycle behavior rather than introducing them for the first time.

## Completed milestones

- M1–M5 delivered market collection and analytics, Fluxer integration, Daily reports, and Market commands. See the [integration guides](integrations/README.md) and [dated verification records](verification/README.md).
- M6 delivered a shared variant watchlist with persistent Chase cards, a pinned index, and recovery after outages, message deletion, and league rollover. See the [Chase verification](verification/2026-12-01-chase.md).

See the [changelog](../CHANGELOG.md) for user-visible changes.

## M7 — Market Alerts

Confirmed currency-rate and item-price alerts, Warmup in Daily and Alerts, and durable quota, cooldown, and delivery state are implemented. The [M7 verification record](verification/2026-12-01-market-alerts.md) covers automated acceptance.

**Open calibration gate:** during the next observed league launch, review the item signals that pass eligibility and confirmation on the first day after Launch. Review the threshold sensitivity and Boss Fragment shortlist on real observations before changing defaults.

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
- Verify clean install, configuration validation, healthcheck, graceful shutdown, persistence, restart recovery, partial-source degradation, Fluxer outage and league-change scenario. Test Daily, Market, Chase and price alerts.
- Update README, configuration example and env template, CLI docs, CHANGELOG, setup/permissions/channel instructions, storage sizing, API contract notes, operational limitations and troubleshooting.
- Produce release-readiness report with tests actually executed, live-server evidence, unresolved assumptions, calibration recommendations and any blockers. Document deployment with a dedicated volume.

### Tests and acceptance

- Acceptance criteria for M1–M7 and M9 are satisfied. Installed API compatibility and physical attachment reclamation for hourly PNG replacement are release gates.
- All automated tests, typecheck and build pass; Docker starts using documented settings, maintains state and survives restart. Verify the approved Market command cleanup and preservation of other user messages. No secret leakage.
- Verify agreed defaults: six core rates, 57 maximum Daily rows, 09:00 Europe/Riga, hourly observations, full current-league history, two-hour freshness, 10 Chase entries, 7-day Warmup, 3 Currency Rate and 5 Item Price messages per day, 72/72/24h retention. Config overrides tested.
- Verify exclusions and no duplicate messages in tested recovery cases. Report any platform-level limits on exactly-once behavior.
- Version and changelog prepared consistently for approval; do not commit, tag, publish images or deploy without explicit instruction.

**Deliverables:** release candidate, deployment documentation, verified configuration, regression/integration results and release-readiness report.

Use the completion report format in [AGENTS.md](../AGENTS.md). Keep dated test details in [verification records](verification/README.md) and link to them from the relevant milestone.

## Calibration after deployment

Use observed Daily output and alert logs to evaluate selection quality, threshold sensitivity and ranking weights; measure disk footprint and attachment lifecycle in operation. Adjust configuration only after reviewing evidence with the owner. Calibration is not a license to silently alter approved defaults. New target-price, multi-league or web-dashboard features are out of scope and require separate decisions.

## Deferred milestones

### M8 — Mechanic Activity

**Status:** deferred. A future release and implementation schedule are open.

**Goal:** detect abnormal growth in monetary turnover for game-mechanic markets.

#### Proposed work

- Verify provider turnover semantics, aggregation interval, primary currency, optional traded-quantity data and group coverage. Explicitly record unknowns. Do not sum overlapping observations as independent transactions.
- Validate the candidate mappings against current-league data. Deduplicate item IDs within each mechanic and allow overlap with Daily groups.
- Define comparable cohorts, coverage gates and minimum observations. Start with a proposed seven-day median of comparable hourly observations for a fixed eligible cohort. Skip missing or zero baselines and insufficient coverage. Compare consistent units and windows, including when membership changes.
- Proposed thresholds are ≥50% turnover growth, growth in ≥40% of comparable members, ≥3 active comparable members, two fresh confirmations, a 24h cooldown and eligibility from day 8 onward.
- Address price-driven monetary-volume inflation in output/logic. Do not infer demand or profitability from turnover. Use valid quantities or explicitly qualified proxies only where evidence permits.
- Implement a mechanic alert card with current turnover, change from baseline, baseline period, active and eligible member counts, leading items with turnover and price changes, and source status. Include a bounded activity chart using the shared renderer where feasible. Add an independent two-message daily budget and a configuration toggle that defaults to disabled.

| Mechanic | Candidate groups and items |
|---|---|
| Breach | Breach Splinters, Breachstones, Catalysts |
| Ritual | Omens, Ritual boss-access items |
| Delirium | Liquid Emotions, Simulacrum Splinters |
| Expedition | Logbooks, Verisium, Alloys, Flux |
| Abyss | Abyssal Bones and verified associated materials |
| Essence | Essences |
| Bossing | Boss Fragments |

#### Proposed tests and acceptance

- Stable turnover, broad growth, single-item outlier, price-only inflation, missing members, changing cohort, duplicate samples, zero baseline, insufficient history and stale snapshots.
- Day 8 gate, confirmation, per-mechanic cooldown and 2-message quota; no falling-activity or generic category price trends. No fabricated time-window labels.
- Review real response fixtures and recorded sampling behavior. Resolve the turnover window and coverage and review test feedback before enabling publication.
- Verify representative charts and payloads with fixtures or authorized tests. Provide diagnostics that explain why a candidate qualified or was skipped.

**Deliverables:** mechanic mapping and activity engine, configuration, embeds, diagnostics, tests, provider-contract evidence.
