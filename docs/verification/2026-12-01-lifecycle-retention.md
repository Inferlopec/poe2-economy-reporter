# M9 lifecycle and retention verification — 2026-12-01

## Local checks

- `npm run typecheck` and `npm run build` passed. `npm test` passed all 234 tests.
- `market-status` and `market-status --health` passed against a disposable SQLite v6 database.
- Lifecycle tests cover TTL boundaries, a confirmed missing message, partial and ambiguous delivery, edited commands, rollover during Daily and Chase writes, migration, command replay, and restart.
- The attachment probe passed a local staged run with a stub Fluxer, including repeated replacement and deletion commands after completion. The Ubuntu command blocks passed Bash syntax validation.

## SQLite storage

The synthetic workload distributes generated rows across 23 categories using static source weights derived from the 2026-11-30 capture row counts. The current benchmark stores those counts as constants and generates its own prices/activity; it does not load or replay captured provider rows. It verifies observation counts, then runs the league transition and writes a new league's first hour. See the [benchmark script](../../scripts/benchmark-market.mjs) and the [SQLite storage decision](../decisions/LIFECYCLE.md).

| Workload | Main DB before and after rollover and refill | Reusable pages after rollover | WAL after reset and checkpoint | Reset time |
| --- | ---: | ---: | ---: | ---: |
| 30 days × 5,000 variants, 3,600,000 observations, local tmpfs | 172.0 MiB | 43,993 of 44,034 | 119.3 MiB → 0 B | 17.51 s |
| 120 days × 5,000 variants, 14,400,000 observations, local WSL ext4 | 696.3 MiB | 178,208 of 178,249 | 523.1 MiB → 0 B | 91.84 s |

The next league's first hour reused 324 pages without increasing the main file. The rollover cleared all old observations. The held-reader test exercises a busy truncate checkpoint and subsequent recovery.

## Fluxer storage gate

**Initial inline test.** On build `2026.1130.3209` in a single Docker container on Ubuntu 24, the operator located filesystem originals on the `fluxer-data` volume under `objects/fluxer/attachments/<channel>`. At 17:44:21 UTC the disposable channel's baseline contained seven files, including two earlier M6 Chase chart IDs. The [operator procedure](../integrations/FLUXER-ATTACHMENT-PROBE.md) tracked the new M9 keys separately.

| Check | Operator evidence |
| --- | --- |
| Seed, 17:46 UTC | The Chase and Market originals each matched the API's attachment ID and size of 14,410 bytes. Each occupied 16,384 allocated bytes. |
| 100 PATCH replacements, snapshot at 17:51:01 UTC | Chase message `1577380500312424448` kept its ID. Authenticated readback confirmed chart 100. The namespace still contained 102 M9 originals: 101 Chase PNGs and one Market PNG, totaling 1,484,126 logical and 1,675,264 allocated bytes. |
| Explicit DELETE of the detached first attachment | Fluxer returned HTTP 404 `UNKNOWN_MESSAGE`. The current chart was still readable, and the original `m9-chase-000.png` remained on disk at 14,410 bytes. |
| Message deletion, 17:52:47 UTC | The Market retention worker reported one deletion, with no failures or unresolved results. Authenticated readback confirmed absence of Market message `1577380501704933376` and Chase message `1577380500312424448`. |
| Filesystem snapshots after deletion, 17:53:00 and 17:54:49 UTC | The current Chase PNG and the Market PNG were absent. All 100 superseded Chase PNGs remained in both snapshots, totaling 1,457,197 logical and 1,642,496 allocated bytes. |

The immediate snapshots show that the tested PATCH plus message DELETE sequence left superseded originals on disk. A delayed snapshot and cache or thumbnail measurements are still pending. Explicit deletion of an already detached attachment did not reclaim the tested object. The inline layout failed the storage gate.


The operator identified the cause in Fluxer build `2026.1130.3209` (commit `226531c2fb8aec67b17319667bc3a2c309361438`). A PATCH that omits an old attachment removes its `attachment_lookup` row while the original stays on disk. Subsequent attachment and message deletion cannot reclaim the detached original. The operator found no guaranteed background cleanup for these originals.

### Retain-then-delete follow-up

The same build and filesystem backend were tested with two attachment layouts. The initial follow-up baseline contained 107 originals, including the 100 leaked by the previous run.

| Check | Operator evidence |
| --- | --- |
| Inline PNG with multipart PATCH | Sending the old ID and filename returned HTTP 400 `INVALID_FORM_BODY`. Sending only the old ID uploaded chart 001 and kept message `1577388029297819648`, but GET did not expose the old attachment. Explicit DELETE of the detached chart 000 returned HTTP 404 `UNKNOWN_MESSAGE`. Both files were present on disk before the next PATCH. |
| Inline PNG with presigned PUT and JSON PATCH | PATCH uploaded chart 002 to the same message. GET showed only the new chart under `embed.image` and an empty `attachments` array. Charts 001 and 002 were both on disk. After message cleanup, charts 000 and 001 remained, bringing the next baseline to 109 files. |
| Single ordinary attachment control | Multipart PATCH kept both attachment IDs. Explicit DELETE returned 204. The message ID stayed unchanged, GET showed only the new attachment, and the filesystem snapshot showed only the new original. |
| 100 ordinary attachment replacements | The probe confirmed 100 removals from Chase message `1577391286053240832`, checking that the new PNG was readable and that the message ID stayed unchanged. The filesystem snapshot had 111 files. Its only additions to the 109-file baseline were Market PNG `1577391286061629441` (14,336 bytes) and Chase chart 100 `1577391668162723844` (12,620 bytes). |
| Final message deletion | At 18:32 UTC the Market retention worker and Chase cleanup both confirmed deletion. The final filesystem snapshot matched the 109-file baseline exactly. |

Physical deletion passed for ordinary message attachments. The inline Chase layout still leaks originals on this build. The ordinary attachment layout was later approved and implemented in the Chase reconciler. The series above exercised the storage probe. A separate installed smoke test through `ChaseService` passed on build `2026.1130.3209`. Chase message `1577394463574065152` kept its ID through two replacements and a source outage. The test read back one ordinary PNG after each update, compared its bytes with the renderer output, verified index links and pinning, and cleaned up the test messages. The complete local suite passed 235/235. Cache and thumbnail reclamation were outside the follow-up measurements.
