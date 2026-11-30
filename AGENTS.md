# AGENTS.md — PoE2 Economy Reporter

## 1. Project context

PoE2 Economy Reporter 0.4.0 is a player-oriented market reporter for self-hosted Fluxer.
It collects PoE2 market data from poe.ninja, stores current-league history, publishes daily reports and alerts, and supports item queries and a shared watchlist.

Priorities, in order: data correctness, safe lifecycle behavior, useful player-facing output, stability, maintainability, and operational simplicity.
The application targets one active league, one bot, one application container, and a persistent SQLite database.
The application uses Fluxer exclusively.

## 2. Sources of truth

- `AGENTS.md`: repository-wide instructions and development guardrails.
- `SPECIFICATION.md`: approved product requirements, initial defaults, and unresolved technical assumptions.
- `ROADMAP.md`: milestone ordering, deliverables, test gates and acceptance criteria.
- `README.md`: installation, configuration, commands and operation.
- `CHANGELOG.md`: user-visible changes and version history.
- Existing code/tests: current implementation evidence, not authority to override approved product requirements.

Read the relevant sections of the specification and roadmap before editing.
Follow the user's explicit task; do not interpret a roadmap as authorization to implement all milestones.
If requirements conflict, identify the conflict and propose the smallest resolution. Do not silently rewrite requirements.
Distinguish agreed product behavior, provisional configuration defaults, and unverified external contracts.
Record material implementation decisions, particularly those left open in the specification.
Do not treat example schemas, mock prices or approximate visual layouts as actual API payloads.

## 3. Architecture

- Retain the existing TypeScript / Node.js stack and compatible project tooling.
- Use SQLite and a persistent volume; no PostgreSQL, Redis, message broker or additional service by default.
- Prefer one application container and a small set of explicit, testable modules.
- Reuse existing code that meets the new requirements; avoid a wholesale rewrite solely for aesthetic reasons.
- Keep source adapters, normalization, storage, analytics, application use cases, transport and presentation separate.
- Use one normalized catalog and one implementation of price/time/eligibility/ranking calculations.
- Make Daily, Alerts, Market and Chase independent consumers of market data.
- Keep collection and storage operational during Fluxer outages.
- DB state is authoritative; Fluxer messages are recoverable projections.
- Keep source-specific response structures inside adapters. Use validated domain types outside them.
- Prefer pure functions for calculations and thin interfaces at external I/O boundaries.
- Do not require a separate web server for charts unless approved after evidence that it is necessary.
- No legacy data migration, multi-league support or prior-league market archives.
- Remove obsolete Gryt runtime and webhook paths as part of the relevant milestones.

The module boundaries are conceptual, not a required directory layout. Inspect the repository before choosing names or moving files. Avoid speculative abstractions and duplicate services.

## 4. Development workflow

Before implementation:

1. Inspect the existing repository, current branch and working tree; preserve user changes.
2. Identify the requested task and current milestone, read its dependencies and acceptance criteria.
3. Locate reusable modules, tests, configuration and relevant API evidence.
4. Identify missing contracts and risky state transitions; choose a minimal implementation plan.
5. For uncertain requirements, document the assumption or ask the owner when a material product/scope decision is needed. Do not invent external facts.

During implementation:

- Change only what is needed for the assigned task.
- Keep the project buildable; use small cohesive changes rather than unrelated refactoring.
- Add or update tests alongside the behavior, including regression and negative cases.
- Treat live API access as an explicit integration test, not a dependency of normal unit tests.
- Update configuration examples and documentation when behavior or schema changes.
- Do not move to the next milestone without instruction.

After implementation:

- Run relevant tests, type checking, build and lint if configured.
- Inspect the final diff for unrelated edits, secrets, generated files and stale documentation.
- Report actual results, assumptions and unresolved issues. Never claim tests were run if they were not.
- Do not create commits, tags, releases, images in registries or production deployments without explicit authorization.

## 5. Code and configuration quality

- Use TypeScript strict mode where compatible; narrow unknown inputs at boundaries. Avoid `any` unless justified locally.
- Favor readable domain names, small cohesive functions and explicit errors.
- Validate configuration centrally at startup; give actionable errors for invalid values.
- Keep operational knobs and agreed numerical thresholds configurable; do not scatter magic numbers across modules.
- Preserve numerical precision for calculations; round only at presentation boundaries.
- Keep time in UTC internally. Use configured `Europe/Riga` by default for local scheduling, quota days and display.
- Handle DST with timezone-aware logic; elapsed league age is independent of local calendar boundaries.
- Use transactions, parameterized SQL, indexes and explicit schema versions. Keep migrations scoped to the application database schema.
- Bound retries, timeouts, concurrency, queues, chart size and query results. Use cancellable I/O and graceful shutdown.
- Prefer maintained dependencies already in the project; justify new dependencies by concrete requirements.
- Keep configuration secrets in environment variables; never commit real tokens, log auth headers or print secret values.
- Use comments to explain non-obvious reasoning and invariants, not to restate code.
- Keep UI text and docs in English; consistent naming, units, and statuses.

## 6. Market data integrity (non-negotiable)

- Do not substitute zero for missing prices, activity, rates or history.
- Do not combine observations from different leagues or different source-defined variants.
- Do not infer custom equipment variants, corruption prices or roll-specific valuations.
- Store stable identity, provenance, observation time, denomination and metric semantics.
- Distinguish fetch time, source observation time and message update time.
- Do not treat repeated stale source responses as independent fresh confirmations.
- Do not calculate movement from an invalid or stale current price; a valid historical reference is allowed at its own timestamp.
- Do not silently interpolate or forward-fill missing observations; show `N/A` or an explicit gap.
- Do not use current exchange rates to retroactively convert historical observations if timestamped rates are required.
- Do not treat listing count as trade count, sales, demand or proven liquidity.
- Do not treat monetary turnover as traded quantity or number of transactions.
- Do not assign a turnover time window or denomination without source evidence.
- Do not sum overlapping rolling turnover windows as if they were independent volume observations.
- Keep complete current-league collection separate from automatic-publication filters; Uncut Skill/Spirit Gems are limited to levels 19–20.
- Apply approved eligibility before ranking. Do not artificially fill top lists or compare group-relative scores as if they were globally calibrated.
- Do not silently tune economic thresholds, ranking weights or mechanic membership to obtain desired output.
- Do not equate activity growth with increased farm profitability.
- Maintain a distinction between item unavailability, insufficient history, stale data and source outage.
- Only validated current-league discovery can trigger a destructive league reset. Keep the league start time separate from the selection used for rollover.

## 7. External API rules

### poe.ninja

- Verify actual PoE2 endpoints, field meanings, variant identity, league metadata and coverage.
- Use sanitized real fixtures and validate input schemas. Handle optional or changed fields safely.
- Record unverified fields and unsupported categories rather than fabricating contracts.
- Apply bounded retry/backoff and source-specific health handling; partial failure must not invalidate healthy sources.
- Never infer a new league or absent item from an error or incomplete response.

### Fluxer

- One bot via REST API and Gateway; no Webhooks and no separate retention bot.
- Verify installed-version endpoints, payloads, gateway events, permission names, message links and limits.
- Use least required permissions; do not request Administrator by default.
- Honor rate-limit headers and retry-after; distinguish transient failure, authorization error and confirmed 404.
- Do not assume HTTP success implies physical attachment deletion.
- Persist delivery intent and use verified idempotency or durable reconciliation for ambiguous POST outcomes. Verify history access before using absence to recreate a message.
- Avoid duplicate sends, pins and watchlist cards; document any residual platform limitations on exactly-once behavior.
- Suppress mentions in bot-generated and user-derived content. Do not add unsolicited pings.
- Use native Rich Embeds; do not promise arbitrary text colors or fixed inline column layout.
- Do not use guessed source/item URLs, icons or attachment references.
- Never run destructive or load-heavy integration tests against production channels/storage without explicit authorization.

## 8. Lifecycle and persistence invariants

- Persist the complete current-league hourly history until verified rollover.
- League reset must remove old market data, alert state and watchlist; preserve deployment configuration.
- Journal outstanding bot-owned remote deletions so cleanup can resume after failure without archiving old price data.
- Daily must publish on schedule with available valid data even if some sources fail; source recovery alone is not a new Daily run.
- Persist delivery IDs, confirmation/cooldown/quota state and watchlist state across restarts. Preserve quota and signal reservations for ambiguous sends as specified.
- Watchlist identity is a source item variant, not a display name. Duplicate add must not change its initial price or date.
- Removing a Chase entry is an explicit state change; reconciliation must never resurrect it.
- A manually deleted active card or index is a projection failure, not a request to stop tracking.
- Serialize or otherwise make competing add/remove/refresh/reset operations race-safe.
- Never delete user-authored messages or unrelated messages. Retention uses known bot-owned IDs only.
- Protect active Chase cards and pinned index from TTL cleanup.
- Keep market history unaffected by message TTL or watchlist removal.
- Test real attachment reclamation on authorized representative self-hosted Fluxer before declaring hourly PNG replacement production-safe.
- Do not bypass platform cleanup by deleting arbitrary backing storage objects.

## 9. Testing

Use the existing test framework if suitable. Prefer reproducible fixtures, fake clocks, temporary SQLite databases and mock transports. Do not rely on arbitrary sleep or live production services for deterministic tests.

| Level | Focus |
|---|---|
| Unit | Price/rate math, history, filters, ranking, thresholds, warmup, cooldown, search |
| Integration | SQLite, provider contracts, transport, configuration and chart generation |
| Lifecycle | Restart, partial failure, reconciliation, league reset and retention |
| Regression | Previously accepted milestones and fixed bugs |
| Fixtures | Sanitized representative API responses and malformed/partial inputs |
| Mock market | Synthetic economic changes, low activity, outliers, turnover growth |
| Live integration | Installed Fluxer behavior, permissions, attachments and physical cleanup |

Minimum scenarios to cover as relevant:

- League startup, unknown start metadata, day 1/2/5/8 warmup boundaries and safe rollover.
- Sharp price rise/fall, below-floor items, low activity, missing rates/history and stale source responses.
- Deterministic ranking, ties, extreme outliers and small groups.
- Partial/all-source outage, Fluxer outage, retries, ambiguous delivery, local-day/DST boundaries.
- Exact/partial/fuzzy search, variants, invalid selection, cross-user selection isolation.
- Watchlist cap, duplicate add, concurrent removal/refresh, manually deleted card/index, restart recovery.
- Alert confirmation, cooldown, message quotas, suppression and no retrospective bursts.
- Retention owner isolation and active-card protection; retry and restart of pending cleanup.
- Chart gaps, bounded rendering, attachment replacement and actual object reclamation.

Use mocks for protocol behavior and real authorized tests for claims about installed services. A passing mock does not verify physical storage, undocumented API fields, or real permissions.
Do not disable tests or reduce assertions merely to pass a build. Report pre-existing failures separately from introduced failures.

## 10. Operational requirements

- Persistent Docker volume; clean installation with independent new instance data.
- Healthcheck, graceful termination, restart recovery and bounded resource consumption.
- Health should distinguish internal failure from external degradation; do not create an outage-driven restart loop.
- Structured logs with component/source/league/item/message context and useful error reasons, without secrets or excessive per-item noise.
- Document diagnostics for version, config validation, coverage/freshness, current league/phase, database/storage, delivery, retention and watchlist state.
- Keep CLI conventions where practical. Do not introduce an unrelated CLI redesign.
- Keep experimental Mechanic Activity publication disabled for the initial rollout. Review test feedback and provider evidence before enabling it.
- Measure actual database/attachment storage; investigate unexpected growth and document reclamation behavior.
- Record confirmed source/Fluxer versions and integration results. Keep setup instructions reproducible.
- Do not silently alter configuration defaults or production data during testing.

## 11. Restrictions

Without explicit authorization, do not:

- Change the technology stack, add external services, or implement an unrelated architecture rewrite.
- Expand the current milestone or add out-of-scope functionality.
- Reintroduce Gryt, webhooks, multi-league history, target-price alerts, personal notifications, generic category price-trend alerts, or role-based Chase restrictions.
- Change approved report groups, limits, alert thresholds, retention or user-facing formats.
- Invent API endpoints, fields, response semantics, league dates or successful test results.
- Suppress errors, hide blockers, or treat an unverified external behavior as guaranteed.
- Overwrite user changes, reset a production database, delete unrelated files, run destructive Git commands or expose secrets.
- Create commits, tags, releases, registry publications or deploy changes without instruction.

## 12. Completion report and definition of done

Return a concise report in this format:

```text
Milestone:
Status: complete | partial | blocked
Implemented:
- ...
Tests actually executed:
- command / result
Configuration or schema changes:
- ...
Decisions and deviations:
- ...
Known limitations / blockers:
- ...
Remaining work:
- ...
```

A task is done only when the requested scope and relevant acceptance criteria are met, code builds, appropriate tests pass, regression risk is addressed, required documentation is updated, and limitations are disclosed. If an external check cannot be performed, state what remains unverified and mark the corresponding gate blocked. Do not describe a partial milestone as complete.
