# Repository instructions

## Project and sources of truth

PoE2 Economy Reporter targets one active Path of Exile 2 trade league, one Fluxer bot, one application container, and persistent SQLite storage. Priorities are data correctness, safe lifecycle behavior, useful output, stability, maintainability, and operational simplicity.

- [Product specification](docs/SPECIFICATION.md): approved behavior, defaults, and open decisions.
- [Roadmap](docs/ROADMAP.md): active milestones and acceptance criteria. A roadmap item is not authorization to start it.
- [README](README.md): current setup and user-facing operation.
- [Integration contracts](docs/integrations/README.md): verified poe.ninja and Fluxer behavior.
- [Decisions](docs/decisions/README.md): implementation choices that affect product behavior.
- [Verification records](docs/verification/README.md): dated test and live-integration evidence.
- Existing code and tests show implementation state; they do not override approved requirements.

Read the relevant specification and roadmap sections before implementation. If requirements conflict, identify the conflict and propose the smallest resolution. Keep agreed behavior, provisional defaults, and unverified external contracts distinct. Do not invent API facts or interpret fixtures and mock values as live contracts.

## Engineering constraints

- Retain TypeScript, Node.js, SQLite, and the existing deployment shape. Do not add services or perform unrelated rewrites.
- Preserve conceptual boundaries between providers, normalization, storage, analytics, use cases, transport, and presentation. Reuse suitable code.
- Keep collection and storage working through Fluxer outages. SQLite is authoritative; Fluxer messages are recoverable projections.
- Keep source-specific payloads inside adapters. Validate external input and use explicit domain types outside them.
- Bound retries, timeouts, concurrency, queues, chart size, and query results. Support graceful shutdown and restart recovery.
- Validate configuration centrally. Keep secrets in environment variables; never commit or log them.
- Keep internal time in UTC and use configured `Europe/Riga` for local schedules and display. Handle DST explicitly.

### Data and lifecycle invariants

- Never replace missing prices, rates, activity, or history with zero; never mix leagues or source-defined variants.
- Preserve identity, provenance, units, metric meaning, and observation time. Do not claim listings are sales or monetary turnover is trade count/quantity. Do not invent an activity window.
- Do not forward-fill or interpolate gaps, confirm signals from stale repeated responses, or convert old prices using current rates when timestamped rates are required.
- Separate complete collection from publication eligibility. Apply approved eligibility before ranking; do not force-fill lists or silently tune thresholds, weights, or membership.
- Only validated current-league discovery may trigger rollover. Keep league start metadata separate from league selection.
- Persist delivery intent and state needed for idempotency, cooldowns, quotas, watchlists, and cleanup. Ambiguous sends remain ambiguous until reconciled.
- Handle each persisted delivery state (`pending`, `unknown`, `sent`, `deleted`) explicitly. Reconcile diagnostic projections with the authoritative delivery journal regardless of which writer updates it.
- Match live units and ordering in offline reports and replays. Count quota usage by delivery message key and apply daily quotas and message caps before starting cooldowns. Evaluate hourly alerts at full collection-cycle completion and check freshness against the latest source snapshot and health available at that time. Use the live timestamp semantics for delivery-based cooldowns and label any estimated timing.
- Stream league history chronologically. Keep per-item state and bounded rolling windows, evict points by validation hour for revalidated observations and by observation hour otherwise, and avoid buffering signal lists across the league. Reconstruct cooldown, quota, and anti-echo state from league start even for trailing `--days` windows.
- Delete only known bot-owned messages and completed Market commands as specified in section 10 of the product specification. Preserve active Chase cards and the pinned index; a user deletion is a projection failure. Do not bypass Fluxer cleanup by deleting backing storage objects.

### External services

- Verify poe.ninja fields, identity, coverage, and league semantics against primary documentation and sanitized real fixtures. Partial source failure must not invalidate healthy sources.
- Use one Fluxer bot through REST and Gateway; no webhooks or separate retention bot. Verify installed-server behavior, use least permissions, honor rate limits, suppress mentions, and distinguish confirmed absence from access or network errors.
- For poe.ninja, use documented public economy endpoints only. Do not bypass cache behavior or access restrictions, add user-triggered polling, or increase request frequency/concurrency without reviewing provider policies. Keep unnecessary captured responses out of the repository; do not add public database exports or data redistribution without reviewing applicable terms. See [the poe.ninja integration contract](docs/integrations/POE_NINJA.md).
- A mock cannot establish installed-server permissions, undocumented API behavior, or physical attachment reclamation. Use authorized disposable resources for live checks; never run destructive or load-heavy checks against production storage or channels.

## Development workflow

1. Inspect the branch, working tree, relevant code/configuration/tests, and current milestone. Preserve user changes.
2. Make only the requested cohesive change. Do not advance to another milestone without instruction.
3. Add or update focused tests with behavior changes. Prefer fixtures, fake clocks, temporary databases, and mock transports; live checks are explicit integration work.
   - When code replays or summarizes live behavior offline, run the live service and the offline calculation against the same SQLite fixture under the live configuration (`1.0×` for threshold grids). Compare individual outcomes by signal key and evaluation hour, including delivery or suppression status where applicable. Check the aggregates as well.
   - Cover relevant boundaries with fixtures for `unchanged` streaks longer than the lookback window, items omitted from a newer snapshot, stale or unavailable sources, same-hour batching and overflow, `Europe/Riga` midnight quota resets, and delayed sibling sources. When changing streaming or reporting paths, benchmark a league-scale fixture and record elapsed time and peak memory.
4. Run relevant tests, typecheck, build, and lint when configured. Inspect the diff and report actual results, assumptions, and limitations. Do not weaken tests to pass.
5. Do not create commits, tags, releases, publish images, or deploy without explicit authorization.
6. When documentation changes, keep it aligned with implementation and run `npm run check:docs` to validate repository-relative Markdown links and headings offline.

## Documentation rules

- Keep exactly one canonical home for each fact. Link to it instead of copying detailed rules into several documents.
- Keep `README.md` focused on the behavior available in the current checkout, setup, commands, and links to deeper references. Mark planned features as planned.
- Keep the specification for approved product behavior and clearly labeled provisional defaults/open decisions. When a decision is made, update its status and remove stale proposal language.
- Keep the roadmap focused on current status and unfinished work. Summarize completed milestones and link to their verification record; do not retain completed task logs in the active plan.
- Keep integration documents to current contracts and operating procedures. Put dated probe results, tested versions, sample IDs, and benchmark outputs in `docs/verification/`.
- Put material implementation choices in `docs/decisions/`. Keep the changelog for user-visible changes, not implementation diaries.
- Update links and relevant examples when moving or changing documentation. Use English, consistent names/units/statuses, and specific dates for time-sensitive evidence.
- Never present an unverified claim or a test as successful without evidence. Distinguish current behavior from future scope.

## Completion report

For project implementation work, report:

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

A task is complete only when its requested scope and acceptance criteria are met and limitations are disclosed. If an external gate cannot be checked, say what remains unverified and mark that gate blocked.
