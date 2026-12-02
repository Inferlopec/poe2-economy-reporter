# M11 provider safeguards and documentation verification

## Implementation

- [HTTP adapter](../../src/market-data/provider.ts) and [request policy](../../src/market-data/request-policy.ts) apply a single request queue to the documented discovery and overview routes. The policy uses two seconds between request starts, a 20-second timeout, one transient retry after five seconds, and a 300-second fallback for 429 responses without valid advice.
- [Collection](../../src/market-data/collector.ts) and [scheduling](../../src/market-data/schedule.ts) retain the UTC-hour buckets and use startup jitter. They preserve completed polls on same-hour resumption and never create historical points for expired windows. Cache revalidation updates a valid ETag, respects cache deadlines, and does not add observations for 304, stale, or unchanged data.
- [Store](../../src/market-data/store.ts) upgrades SQLite from v6 to v7 on the first write. The migration adds provider state and a bounded request journal without rewriting market observations or changing delivery retention. The journal stores timestamps, retry flags, and HTTP statuses, with no response bodies. [CLI diagnostics](../../src/market-data/command.ts) show the last 24 hours, cooldown or block details, and the next eligible collection time. An explicit local operator command clears a 403 after the access issue is resolved.
- [Attribution](../../src/market-data/attribution.ts) is shared by Daily, Market, Chase, Alerts, and [PNG charts](../../src/market-commands/chart.ts). These consumers use the local market store.
- [Fixture directories](../../tests/fixtures/) contain 29 replacement overview fixtures with synthetic price, quote, and activity values. Existing regression identifiers and variants remain. The league discovery fixture retains the league names used by validation tests. The [benchmark](../../scripts/benchmark-market.mjs) generates synthetic market history with static category weights from the original benchmark.

## Documentation audit

Reviewed the tracked Markdown, configuration examples, Compose and workflow definitions, and relevant source and script references. The [provider guide](../integrations/POE_NINJA.md) now distinguishes current behavior from dated capture evidence, and explains the project limits, documented endpoints, caching, retained history, attribution, and unresolved data-use scope. The [installation guide](../INSTALLATION.md) covers single-instance operation, restart behavior, the v7 upgrade, and 403 recovery. The [specification](../SPECIFICATION.md) uses the agreed UTC window and clarifies historical gaps. Operational parameters live in the provider and installation guides, with brief references in the README and development rules. Historical M9 verification remains tied to the installed Fluxer build that was checked.

The previous Fluxer Mintlify embed-limits page returned HTTP 404. The replacement links point to the [Fluxer instance limits](https://docs.fluxer.com/http-api/instance/) alongside the [messages API](https://docs.fluxer.com/http-api/messages/). Confirmed that the [poe.ninja Terms URL](https://poe.ninja/terms/) redirects to the current Terms page and the [API reference](https://poe.ninja/docs/api) is reachable. The GitHub repository, issues, existing RC release, both referenced workflow runs, pinned documentation paths, and GHCR manifest were confirmed. No missing internal file or heading link remained after the offline check.

All 12 historical Fluxer message links returned the application page with HTTP 200. The underlying messages require authenticated access to verify and were left as dated references. Server discovery and OpenAPI returned HTTP 200 without authentication. No live economy API request was used for this verification. The API reference permits use of documented public economy endpoints and recommends server-side caching. Its caching guidance does not establish historical retention or distribution rights.

## Verification

- TypeScript typecheck, compilation, all 263 Node tests, and both offline preview modes passed. Tests exercised serial requests, backoff, both forms of Retry-After, invalid-header fallback, restart across UTC rollover, 403 recovery, alert deduplication, cache directives, migrated SQLite, and bounded counters.
- The [offline link checker](../../scripts/check-doc-links.mjs) checked 24 Markdown files and is part of the [Verify workflow](../../.github/workflows/verify.yaml). Its regression tests cover relative paths, GitHub heading suffixes, and broken anchors. External destinations were verified separately.
- A local Docker image built successfully. Both network-disabled previews, the three Compose configuration checks, the isolated collector volume restart, and the Reporter Compose smoke test passed. The smoke test exercised startup, degraded Fluxer access, graceful stop, backup, and named-volume recreation.
- A one-day, 5,000-variant benchmark passed with the synthetic workload and static category weights.

## Existing releases and deployment

The published `v0.4.0-rc.1` source tag includes the previous fixture files. The image build excluded fixture files. Previous tags and releases remain historical records. The provider changes in this milestone first apply when running a build from this checkout or a subsequent release that includes M11. Upgrade with the existing SQLite volume and retain a backup for rollback to an older binary.
