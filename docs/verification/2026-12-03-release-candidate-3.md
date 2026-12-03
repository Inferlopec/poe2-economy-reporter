# 0.4.0-rc.3 release readiness — 2026-12-03

The [changelog](../../CHANGELOG.md#040-rc3) describes the candidate. The [installation guide](../INSTALLATION.md#upgrade-from-040-rc2) covers backup, upgrade and rollback.

## Release checks

| Check | Result |
| --- | --- |
| Clean checkout copy | `npm ci`, typecheck, lint, build and the Markdown link check passed. All 199 tests passed in both `Europe/Riga` and `Pacific/Kiritimati`. |
| Alert and provider regressions | The 1.0× alert replay matched live decisions by signal key and hour for delayed collection and delivery, ambiguous attempts, message overflow, Riga midnight and the trailing window. The provider tests covered zero cache lifetime, validator matching, stale cache indicators and positive-TTL scheduling. |
| Dependency and release preflight | `npm audit` reported zero advisories. The release guard selected the exact `0.4.0-rc.3` image tag with GitHub prerelease enabled and both latest settings disabled. |
| Image and Compose | The local image reported `0.4.0-rc.3` without network access and had Linux/amd64, user `node`, and the matching OCI version. Both Compose configurations and build overlays validated. The collector container and full reporter smoke tests passed with isolated volumes and disabled networking. |
| Upgrade and rollback | The published RC2 image populated schema v7 on a disposable volume. RC3 preserved all 20 existing tables while upgrading the volume to v9. SQLite integrity and foreign-key checks passed. RC2 rejected v9 and opened the restored v7 backup on a separate volume. |

## Calibration performance

The fixture contained 120 days, 5,000 variants, 2,880 completed cycles and 10,800,000 stored price observations. One quarter of source checks revalidated unchanged content. On Node 24.22.2 and SQLite 3.53.4, each fresh process used the same worker as the CLI. The criteria were 60 seconds and 512 MiB peak RSS per process.

| Window | Elapsed | Peak process RSS |
| --- | ---: | ---: |
| Full league | 54.52 s | 369.8 MiB |
| Last 14 days | 53.59 s | 347.1 MiB |

Both reports matched the corresponding direct replay JSON hashes. An uncapped full replay on the same fixture peaked at 806.1 MiB in a separate run. SQLite used the existing hour and sample indexes for the chronological observation scan without a temporary sort. The trailing report reconstructed alert state from league selection.

In the final image, an isolated Compose reporter committed a new complete collection cycle and a changed Currency snapshot 365 ms after the replay acquired its read snapshot. The full CLI report finished in 51.04 s with 359.4 MiB peak process RSS. All provider responses in this check were synthetic.

To reproduce the fresh-process measurements after building:

```sh
bench_dir=$(mktemp -d)
node scripts/benchmark-calibration.mjs seed "$bench_dir/league"
node scripts/benchmark-calibration.mjs report "$bench_dir/league"
node scripts/benchmark-calibration.mjs report "$bench_dir/league" 14
```

## Installed Fluxer

- The disposable-channel Market check ran on build `2026.1130.3209`. The app created one pinned welcome and sent one reply to a human `!poe help`. The completed command stayed visible while the test bot lacked `MANAGE_MESSAGES`. After the operator granted the permission in the test channel, the bot's next reconciliation deleted the command. Authenticated readback confirmed the command was gone and the preceding ordinary message containing `!poe` remained. The probe cleaned up its own welcome and reply.
- The Chase round-trip also passed on `2026.1130.3209`. The card kept the same message ID across chart replacements, readback found one ordinary PNG after each update, and the probe removed its own card and index. The earlier physical-reclamation measurement covers the same server build and retain-then-delete protocol on the tested filesystem backend. This run verified the API round-trip. [Filesystem measurement](2026-12-01-lifecycle-retention.md#retain-then-delete-follow-up)
- Live price-alert publication and calibration against new league observations remain the post-deployment checks tracked in the [roadmap](../ROADMAP.md#m7--market-alerts).
