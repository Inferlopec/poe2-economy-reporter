# 0.4.0-rc.2 release readiness — 2026-12-02

RC2 is published and verified from GHCR. The [changelog](../../CHANGELOG.md#040-rc2) and the [upgrade guide](../INSTALLATION.md#upgrade-from-040-rc1) cover the changes since RC1.

| Check | Result |
| --- | --- |
| Dependencies and regression | `npm ci --offline --no-audit`, `npm run typecheck`, `npm test` (266/266), and `npm run build` passed on Node 24. `npm audit --json` reported zero advisories. |
| Release preflight | `node scripts/release-check.mjs v0.4.0-rc.2` generated RC2 notes and selected the exact versioned image tag with GitHub prerelease enabled and both latest settings disabled. |
| Image and previews | `docker build --platform linux/amd64 --tag reporter-local:0.4.0-rc.2 .` passed. Inspection confirmed Linux/amd64, user `node`, and OCI version `0.4.0-rc.2`. `--version`, `preview --demo`, and `preview --demo --all` passed with container networking disabled. |
| Compose configuration and lifecycle | `docker compose config --quiet` passed for both services and both source-build overlays. `bash tests/reporter-compose.sh reporter-local:0.4.0-rc.2` checked preflight, configuration overrides, log rotation, degraded collection, health, graceful stop, backup, and persistence after container recreation. |
| Standalone collector | `bash tests/market-data-container.sh reporter-local:0.4.0-rc.2` confirmed that the league, prices, and core rates survived a restart on a separate volume. |
| RC1 upgrade and backup | The published RC1 image collected synthetic Currency data in a disposable volume with networking disabled. The test seeded a confirmed delivery row, backed up v6, and opened the same volume for writing with RC2. SQLite integrity passed on v7. League, catalog, polls, samples, rates, observations, and delivery rows matched before and after the migration. RC1 rejected v7 and opened the v6 backup. |
| Documentation | `npm run check:docs` and `git diff --check` passed. |

## Publication and clean GHCR installation

- The annotated tag `v0.4.0-rc.2` points to commit `e4ad5145fb788fb93b9fef7e88c1898e9882fe28`, pushed to `main`. GitHub published the prerelease on 2026-12-02. [GitHub prerelease](https://github.com/Inferlopec/poe2-economy-reporter/releases/tag/v0.4.0-rc.2)
- The [Release workflow](https://github.com/Inferlopec/poe2-economy-reporter/actions/runs/46863637386) and the Verify workflows for the [tag](https://github.com/Inferlopec/poe2-economy-reporter/actions/runs/46863637402) and [main](https://github.com/Inferlopec/poe2-economy-reporter/actions/runs/46863637084) passed.
- The public image `ghcr.io/inferlopec/poe2-economy-reporter:0.4.0-rc.2` pulled with an empty Docker client configuration. Its digest is `sha256:66b388878f3f1513265df3998eb8c873e9106e76b6d820206cfaf2698eaedb31`. Image inspection confirmed Linux/amd64, user `node`, and the RC2 OCI version. The CLI reported `0.4.0-rc.2`.
- The Compose file and both configuration templates downloaded from the public tag matched the tagged files byte for byte. `docker compose config --quiet` and the Compose lifecycle smoke test passed using these files and the public image, with networking disabled and an isolated volume.
- GitHub's latest stable release remained `v0.3.2`. GHCR `latest` kept its pre-publication digest `sha256:902fbadc89203319d413b39b05e6cf7fc2d554cc7b24fbe4afc560e57b21db15`.

## Installed Fluxer follow-up

RC2 Market welcome and command cleanup were covered by automated tests. The installed-channel check with the configured bot is pending. Attachment reclamation evidence applies to the tested Fluxer build and storage backend. [Installed-channel check](../INSTALLATION.md#check-configuration-and-start), [M9 verification](2026-12-01-lifecycle-retention.md#retain-then-delete-follow-up)
