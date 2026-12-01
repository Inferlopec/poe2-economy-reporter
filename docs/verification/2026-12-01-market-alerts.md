# M7 price alert verification — 2026-12-01

| Check | Result |
| --- | --- |
| `npm test` | 223 passed. The full run used local execution outside the sandbox after the sandbox reported `EPERM` from `spawnSync` in the preview and release tests. |
| `npm run typecheck` and `npm run build` | Passed. |
| `node dist/cli.js check` with example YAML and test channel IDs | Validated the example settings and reported the Alerts channel. |
| `docker compose config -q` | Passed. |
| `git diff --check` | Passed. |

The test fixtures cover exact percentage and absolute thresholds in both directions for every configured price category, activity and price floors, stale or missing observations, partial source outages, and Boss Fragment turnover eligibility. The runner tests use SQLite and the production REST client with a simulated Fluxer endpoint. They exercise native embed grouping and mention suppression, Chase-link verification, accepted POST recovery after restart, a definitive 429 followed by rollover, the Riga quota day across DST, and v4-to-v5 migration. The Warmup regression holds a Launch move flat after hour 48 and verifies that a new Early Economy move can publish when it has two qualifying comparisons with Early Economy references.

This run used a simulated Fluxer endpoint. The [M7 follow-up](../ROADMAP.md#m7--market-alerts) schedules live publication verification and launch calibration after release and server installation. Existing Fluxer message limits and behavior are recorded in the [installed-instance verification](2026-11-30-fluxer.md).
