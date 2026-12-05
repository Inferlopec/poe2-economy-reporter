# Repository instructions

PoE2 Economy Reporter targets one active Path of Exile 2 trade league, one Fluxer bot (REST + Gateway), one application container, and persistent SQLite storage (schema v10). Stack: Node.js 24 (`>=24 <25`), npm 11, TypeScript, Biome, bundled `node:sqlite`.

Out of scope: Gryt support, webhooks, multi-league or archival analytics, target prices, personal notifications, curator roles, generic category trend alerts, custom roll/corruption valuation, non-English localization, web dashboard, Mechanic Activity alerts.

## Routing map

Read the relevant domain contracts before editing code. Use the routing map to start with the affected area and follow related contracts when the change crosses boundaries. Existing code and tests show current state and do not override approved contracts.

| Path / area | Canonical doc |
| --- | --- |
| `src/market-data/` (poe.ninja, taxonomy, SQLite, rollover) | [data-storage.md](docs/domain/data-storage.md) |
| `src/market-analytics/`, `src/daily/` | [analytics-daily.md](docs/domain/analytics-daily.md) |
| `src/alerts/`, `src/calibration/` | [alerts-calibration.md](docs/domain/alerts-calibration.md) |
| `src/market-commands/`, `src/chase/` | [market-chase.md](docs/domain/market-chase.md) |
| `src/fluxer/` (REST, Gateway, delivery journal, retention) | [fluxer-lifecycle.md](docs/domain/fluxer-lifecycle.md) |
| `scripts/*` (live Fluxer probes, benchmarks) | [probes.md](docs/probes.md) |
| Operator setup, CLI, config templates | [README.md](README.md), [INSTALLATION.md](docs/INSTALLATION.md), [config.market.example.yaml](config.market.example.yaml), [.env.example](.env.example) |

## Global invariants

- **Architecture & boundaries:** Keep provider payloads inside adapters, validate external inputs and central configuration, keep secrets in env vars (never commit or log), and preserve boundaries between collection, analytics, transport, and presentation.
- **SQLite is authoritative:** Fluxer messages are recoverable projections. Hourly collection and storage must continue through Fluxer outages.
- **Time:** Store/process time internally in UTC; use configured timezone (default `Europe/Riga`) for local schedules and display, handling DST explicitly.
- **Data fidelity:** Never replace missing prices, rates, activity, or history with `0`; never mix leagues or source-defined variants; never forward-fill/interpolate gaps or convert historical prices with current rates.
- **Eligibility & neutrality:** Separate complete catalog collection from publication eligibility; never force-fill lists or silently tune thresholds, weights, or membership.
- **Resilience:** Bound retries, timeouts, concurrency, queues, chart size, and query results; support graceful shutdown and restart recovery.
- **External truth & safety:** Never invent API facts or treat mocks/fixtures as live contracts; never run destructive or load-heavy checks against production storage or channels.
- **Generated & local paths:** `dist/` is build output (tests import from `../dist/`); never commit or alter runtime state under `data/`, `.env`, `.env.fluxer-test`, or `.benchmark-scratch/`.

## Commands & verification policy

| Command | Purpose |
| --- | --- |
| `npm run check:docs` | Offline Markdown link & heading check |
| `npm run build` | Compile TypeScript to `dist/` (required before running tests after `src/` edits) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | `biome lint` |
| `node --experimental-strip-types --test tests/<file>.test.ts` | Targeted test run (after `npm run build`) |
| `npm test` | Full build + entire test suite |

Tiered verification rules:
- **Docs-only changes:** run `npm run check:docs` only; skip build, lint, and tests.
- **Code iterations:** run `npm run build` and only the affected `tests/<file>.test.ts` — do not run the full test suite on every edit.
- **Finishing code work:** run `npm run typecheck`, `npm run lint`, and affected tests; run full `npm test` once at the end only when changing shared/core modules (`src/shared.ts`, `src/market-data/store.ts`, `src/fluxer/*`, config) or multiple subsystems.
- **Heavy / external checks:** run Docker container scripts, benchmarks, or live Fluxer probes only when relevant to the change (e.g., Compose/Dockerfile, SQLite/replay streaming performance, or Fluxer transport/rendering), always using isolated volumes and disposable test channels; skip them for routine edits.
- **Guardrails:** never weaken tests to pass; preserve unrelated user changes; never commit, tag, release, publish images, or deploy without explicit authorization.

## Documentation rules

- Keep one canonical home per fact: user/operator docs are [README.md](README.md), [INSTALLATION.md](docs/INSTALLATION.md), and [CHANGELOG.md](CHANGELOG.md); technical agent contracts live in `docs/domain/*.md`.
- Do **not** add dated verification or test-run Markdown reports to the repo; report executed commands and results in your reply (or PR/release notes). Update `docs/domain/*.md` in place only when a contract, schema, limit, or baseline measurement changes.
- Prefer direct file paths over intra-file `#anchor` webs in agent docs. Run `npm run check:docs` after doc edits.
- Keep `CHANGELOG.md` `## <version>` headings intact (parsed by release tooling).

## Reporting

For substantial feature, schema, or behavior changes, report: Implemented changes, Commands executed & actual results, Config/schema changes, and Limitations/blockers. For small fixes or documentation updates, provide a concise factual summary.
