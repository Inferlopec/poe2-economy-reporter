# Verification records

These records preserve dated test runs, live-service probes, and measured benchmarks. They show what was checked at that time; they are not guarantees about later code or upgraded services.

- [M1 market data and storage](M1-market-data.md) — source collection, benchmark method/results, and container persistence check.
- [M2 market analytics](M2-market-analytics.md) — regression results and replay of the captured market data.
- [Fluxer, Daily, and Market checks (2026-11-30)](2026-11-30-fluxer.md) — installed build, Gateway/REST behavior, rendering, nonce probe, and sample messages.
- [Chase checks (2026-12-01)](2026-12-01-chase.md) — pinned index, card links and fields, PNG replacement and preservation during an outage.
- [M7 price alerts (2026-12-01)](2026-12-01-market-alerts.md) — local analytics, delivery recovery, Warmup, and schema migration checks.
- [M9 lifecycle and retention (2026-12-01)](2026-12-01-lifecycle-retention.md) — cleanup, rollover, SQLite benchmarks, and the Fluxer attachment storage gate.
- [0.4.0-rc.1 release readiness (2026-12-01)](2026-12-01-release-candidate.md) — local image, clean Compose installation, recovery and release follow-up.
- [0.4.0-rc.2 release readiness (2026-12-02)](2026-12-02-release-candidate-2.md) — publication, clean GHCR installation, and SQLite upgrade from RC1.
- [0.4.0-rc.3 release readiness (2026-12-03)](2026-12-03-release-candidate-3.md) — local image, RC2 upgrade and rollback, calibration performance and installed Fluxer checks.
- [M11 provider safeguards and documentation (2026-12-02)](2026-12-02-provider-maintenance.md) — request policy, restart and migration, synthetic fixtures, and link audit.

Current external contracts and repeatable procedures are in [integration guides](../integrations/README.md).

Historical probes do not establish current provider or installed-server behavior. Current poe.ninja endpoints, safeguards, synthetic fixture policy and unresolved data-use questions are maintained in the [poe.ninja integration contract](../integrations/POE_NINJA.md). Historical references to captured market responses describe the fixture set used at the time; the current committed fixtures are synthetic.
