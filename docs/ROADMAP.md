# PoE2 Economy Reporter 0.4.0 — Development Roadmap

Status: M1–M6 complete, M7 implemented with post-deployment verification and calibration, M9 complete, M10 release candidate published, M11 provider-use safeguards and documentation audit complete, M8 deferred.
Scope authority: [specification](SPECIFICATION.md). Repository rules: [AGENTS.md](../AGENTS.md).

## Delivery strategy

The 0.4.0 release requires M1–M7, M9 and M10, with the live alert follow-up below scheduled after release and server installation. Installed-server compatibility and physical attachment reclamation for hourly PNG replacement require live evidence. Tagging and publication require explicit approval.

| ID | Milestone | Main dependency | Status |
|---|---|---|---|
| M1 | Market Data | Repository audit | Complete |
| M2 | Market Analytics | M1 | Complete |
| M3 | Fluxer Integration | M1; shared contracts from M2 | Complete |
| M4 | Daily Reports | M2, M3 | Complete |
| M5 | Market Commands | M2, M3 | Complete |
| M6 | Chase Items | M5, M3 | Complete |
| M7 | Market Alerts | M2, M3, M6 | Implemented, live follow-up after deployment |
| M8 | [Mechanic Activity](#m8--mechanic-activity) | M1, M2, M7 | Deferred beyond 0.4.0 |
| M9 | Lifecycle & Retention | M4–M7 | Complete |
| M10 | Release | M1–M7, M9 | 0.4.0-rc.3 candidate, stable release pending |
| M11 | [poe.ninja API use and documentation audit](#m11--poeninja-api-use-and-documentation-audit) | M1, M9 | Complete |

Dependencies indicate functional prerequisites, not permission to delay safety-critical behavior. Design idempotency, timestamps, league isolation, configuration validation and message ownership into the first relevant milestone; M9 hardens and integrates their lifecycle behavior rather than introducing them for the first time.

## Completed milestones

- M1–M5 delivered market collection and analytics, Fluxer integration, Daily reports, and Market commands. See the [integration guides](integrations/README.md) and [dated verification records](verification/README.md).
- M6 delivered a shared variant watchlist with persistent Chase cards, a pinned index, and recovery after outages, message deletion, and league rollover. See the [Chase verification](verification/2026-12-01-chase.md).

See the [changelog](../CHANGELOG.md) for user-visible changes.

## M11 — poe.ninja API use and documentation audit

Apply bounded provider-wide request safeguards, persistent 429 cooldown and 403 operator recovery, bounded request diagnostics, and synthetic test market data. Reconcile repository documentation with the implemented behavior and add deterministic offline internal-link validation. The [poe.ninja integration contract](integrations/POE_NINJA.md) is the canonical home for endpoint use, cache handling, attribution, retention, recovery, and known data-use uncertainties.

Local implementation and documentation checks passed, including container restart and recovery tests. The [M11 verification record](verification/2026-12-02-provider-maintenance.md) covers the evidence and the remaining limits of the external link audit.

## M7 — Market Alerts

Confirmed currency-rate and item-price alerts, Warmup in Daily and Alerts, and durable quota, cooldown, and delivery state are implemented. The [M7 verification record](verification/2026-12-01-market-alerts.md) covers automated acceptance.

After release and server installation, verify live alert publication. At the next observed league launch, review the item signals that pass eligibility and confirmation on the first day after Launch. Review threshold sensitivity and the Boss Fragment shortlist on real observations before changing defaults.

## M9 — Lifecycle & Retention

**Goal:** bounded storage and consistent application/message state through restarts, outages and league changes.

The retention and rollover coordinator, command cleanup journal, and diagnostics are implemented. The [M9 verification record](verification/2026-12-01-lifecycle-retention.md) tracks local acceptance and storage evidence.

The installed storage probe confirmed reclamation for 100 ordinary Chase PNG replacements. The installed application smoke test verified the adopted Chase update path. See the [M9 verification record](verification/2026-12-01-lifecycle-retention.md#retain-then-delete-follow-up).

## M10 — Release

**Goal:** complete, deployable Fluxer-only 0.4.0 with evidence of correctness and documented limitations.

RC2 publication and the RC1-to-RC2 SQLite upgrade are recorded in the [0.4.0-rc.2 readiness report](verification/2026-12-02-release-candidate-2.md). The [0.4.0-rc.1 readiness report](verification/2026-12-01-release-candidate.md) records the first candidate. See the [installation guide](INSTALLATION.md) for setup and upgrade steps.

The [0.4.0-rc.3 readiness report](verification/2026-12-03-release-candidate-3.md) records the local image, the RC2 upgrade and rollback, the replay benchmark, and installed Fluxer checks.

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
