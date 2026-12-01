# 0.4.0-rc.1 release readiness — 2026-12-01

Status: 0.4.0-rc.1 published and verified from GHCR.

## Local release acceptance

| Check | Result |
| --- | --- |
| Clean dependency install and audit | `npm ci` passed. `npm audit --json` reported zero advisories for the npm dependency tree. |
| Type checking and build | `npm run typecheck` and `npm run build` passed on Node 24. |
| Full regression suite | `npm test` passed 246/246 tests. |
| Release automation | `node scripts/release-check.mjs v0.4.0-rc.1` passed. Regression checks and a local run with stubbed `docker` and `gh` confirmed the RC and stable image tags and the prerelease flags for GitHub release creation and editing. `actionlint` passed for both workflows. |
| Release image | `docker build --platform linux/amd64 --tag reporter-local:0.4.0-rc.1 .` passed. Image inspection confirmed Linux/amd64, user `node`, and OCI version `0.4.0-rc.1`. |
| Offline image checks | `--version`, `preview --demo`, and `preview --demo --all` all passed with container networking disabled. |
| Compose configuration | `docker compose config --quiet` passed for the Reporter and standalone collector, both with and without their source-build overlays. The Reporter source overlay built successfully. |
| Compose install and recovery | `bash tests/reporter-compose.sh reporter-local:0.4.0-rc.1` passed. A fresh directory and named volume exercised invalid and valid configuration preflight, a mounted YAML override, database health, successful currency collection with unavailable item sources and Fluxer Gateway, a clean stop, copying the data directory, and persistent league and catalog after container recreation. The check used fixtures, synthetic configuration and a container with networking disabled. |
| Standalone collector | `bash tests/market-data-container.sh reporter-local:0.4.0-rc.1` passed. An independent named volume preserved the league, prices, and six valid core rates through stop/start. |

The regression suite covers the approved Daily schedule and row limits, currency rates, Chase cap, Warmup phases, alert quotas and cooldowns, retention, league rollover, recovery without duplicate publication in the tested scenarios, and Market command deletion only after complete delivery. The runtime entry points use poe.ninja and Fluxer REST/Gateway. Gryt, webhooks as a transport, and Mechanic Activity publication are outside the release. The application stores hourly observations for the active league and reports storage and source-health diagnostics.

## Installed-service evidence and follow-up

- Installed Fluxer evidence for Gateway, REST, Daily layout and Market output is in the [Fluxer verification record](2026-11-30-fluxer.md). The release regression suite exercises completed Market command cleanup and preservation of unrelated messages with a simulated Fluxer endpoint. The [installation procedure](../INSTALLATION.md) includes an installed-channel check for the configured bot and its permissions.
- Physical reclamation of original PNGs was measured after 100 ordinary Chase chart replacements, including deletion of the replacement and the expired Market graph. The installed Chase service also passed a separate smoke test. These results apply to the tested Fluxer build and filesystem backend. Thumbnail and cache reclamation were outside the measurement. [M9 verification](2026-12-01-lifecycle-retention.md#retain-then-delete-follow-up)
- An ambiguous write remains unknown until reconciliation establishes its outcome. Recovery depends on the verified deduplication window and the messages visible in bounded history. [Fluxer delivery contract](../integrations/FLUXER.md#delivery-and-permissions)
- Live alert publication and launch calibration are post-deployment follow-up. Review threshold sensitivity and the Boss Fragment shortlist on real observations during the next observed league launch. [M7 follow-up](../ROADMAP.md#m7--market-alerts)

## Publication and clean GHCR installation

- The annotated tag `v0.4.0-rc.1` points to commit `9d4380794be07a429e580333f643ad7676665aae`. GitHub published it as a non-draft pre-release on 2026-12-01. Both the [Release workflow](https://github.com/Inferlopec/poe2-economy-reporter/actions/runs/46725718434) and the [Verify workflow](https://github.com/Inferlopec/poe2-economy-reporter/actions/runs/46725718402) passed. [GitHub Pre-release](https://github.com/Inferlopec/poe2-economy-reporter/releases/tag/v0.4.0-rc.1)
- The public image `ghcr.io/inferlopec/poe2-economy-reporter:0.4.0-rc.1` has digest `sha256:c7b13c910ab7b5907b45f9d2bc3926fc9ee3d20dc7f8bbe8204f83a72a5d5af6`. The pull with an empty Docker client configuration succeeded on retry after a transient local DNS failure. Image inspection confirmed Linux/amd64, user `node`, and OCI version `0.4.0-rc.1`. The CLI reported the same version.
- The three deployment files were downloaded from the public tag into an empty directory and matched their tagged versions byte for byte. `docker compose config --quiet`, `docker compose pull reporter`, and the Compose lifecycle smoke passed with the published image, fixture data and an isolated named volume. The smoke checked the configuration, database health, backup and persistence after container recreation.
- GitHub's latest stable release remained `v0.3.2`. GHCR `latest` kept its pre-publication digest `sha256:902fbadc89203319d413b39b05e6cf7fc2d554cc7b24fbe4afc560e57b21db15`.
