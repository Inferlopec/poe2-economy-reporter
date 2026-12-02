# 0.4.0-rc.2 release readiness — 2026-12-02

RC2 is prepared locally. The [changelog](../../CHANGELOG.md#040-rc2) and the [upgrade guide](../INSTALLATION.md#upgrade-from-040-rc1) cover the changes since RC1.

| Check | Result |
| --- | --- |
| Dependencies and regression | `npm ci --offline --no-audit`, `npm run typecheck`, `npm test` (266/266), and `npm run build` passed on Node 24. `npm audit --json` reported zero advisories. |
| Release preflight | `node scripts/release-check.mjs v0.4.0-rc.2` generated RC2 notes and selected the exact versioned image tag with GitHub prerelease enabled and both latest settings disabled. |
| Image and previews | `docker build --platform linux/amd64 --tag reporter-local:0.4.0-rc.2 .` passed. Inspection confirmed Linux/amd64, user `node`, and OCI version `0.4.0-rc.2`. `--version`, `preview --demo`, and `preview --demo --all` passed with container networking disabled. |
| Compose configuration and lifecycle | `docker compose config --quiet` passed for both services and both source-build overlays. `bash tests/reporter-compose.sh reporter-local:0.4.0-rc.2` checked preflight, configuration overrides, log rotation, degraded collection, health, graceful stop, backup, and persistence after container recreation. |
| Standalone collector | `bash tests/market-data-container.sh reporter-local:0.4.0-rc.2` confirmed that the league, prices, and core rates survived a restart on a separate volume. |
| RC1 upgrade and backup | The published RC1 image collected synthetic Currency data in a disposable volume with networking disabled. The test seeded a confirmed delivery row, backed up v6, and opened the same volume for writing with RC2. SQLite integrity passed on v7. League, catalog, polls, samples, rates, observations, and delivery rows matched before and after the migration. RC1 rejected v7 and opened the v6 backup. |
| Documentation | `npm run check:docs` and `git diff --check` passed. |

Installed Fluxer attachment reclamation evidence is recorded for the tested server build and storage backend. RC2 Market welcome and command cleanup were covered by automated tests. The installed-channel check with the configured bot is pending, as are tag publication and installation from the RC2 GHCR image. [M9 verification](2026-12-01-lifecycle-retention.md#retain-then-delete-follow-up), [installed-channel check](../INSTALLATION.md#check-configuration-and-start)
