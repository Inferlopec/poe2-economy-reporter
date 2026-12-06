# Smoke Probes & Benchmarks

Operator and developer procedures for live Fluxer probes and local SQLite/calibration benchmarks in `scripts/`. Use authorized disposable test channels and isolated temporary databases — never production storage or channels.

## Live Fluxer Smoke Probes

Build first (`npm run build`). For live runs, supply `FLUXER_API_URL`, `FLUXER_GUILD_ID`, `FLUXER_MARKET_CHANNEL_ID`, and `FLUXER_TEST_CHANNEL_ID`. Keep `FLUXER_BOT_TOKEN` in a private env file such as `.env.fluxer-test`. Where supported, `--keep` preserves sample messages for visual inspection.

| Script | Purpose & flags | Channel requirements |
| --- | --- | --- |
| `scripts/fluxer-smoke.mjs` | Gateway connection, REST, embed budget, pin, immediate nonce deduplication, and `!poe help` reply. `--check` validates configuration offline. `--rest-only` skips the Gateway session and command probe. In the default run, send `!poe help` from a human account when `awaiting_help` appears. | Match `FLUXER_TEST_CHANNEL_ID` to `FLUXER_MARKET_CHANNEL_ID`. |
| `scripts/fluxer-daily-smoke.mjs` | Synthetic 57-row Daily report across three messages (`--keep`). | Match `FLUXER_TEST_CHANNEL_ID` to `FLUXER_MARKET_CHANNEL_ID`. |
| `scripts/fluxer-market-smoke.mjs` | Synthetic Market history card and 800×240 PNG (`--keep` or `--render-only`). | For live runs, match `FLUXER_TEST_CHANNEL_ID` to `FLUXER_MARKET_CHANNEL_ID`. `--render-only` requires no Fluxer configuration and prints the local PNG path. |
| `scripts/fluxer-chase-smoke.mjs` | Pinned Chase index, card, PNG replacement and quote-switch removal, and outage status (`--keep`). | Match `FLUXER_TEST_CHANNEL_ID` to `FLUXER_CHASE_CHANNEL_ID`. |

For live command cleanup, use a test reporter with command cleanup enabled and verify that the reply remains visible after the command returns `404 UNKNOWN_MESSAGE`. For Gateway Resume, close only the test reporter's WebSocket with code `4000` and look for `resumed` after reconnecting. Before setting `FLUXER_NONCE_VERIFIED_VERSION` for a new build, repeat a test send with the same nonce in the same channel at the retry limit documented in [fluxer-lifecycle.md](domain/fluxer-lifecycle.md) and verify that it returns the original message ID without a duplicate.

Example invocation:

```sh
npm run build
FLUXER_API_URL=https://your-fluxer-instance.example/api \
FLUXER_GUILD_ID='<GUILD_ID>' \
FLUXER_MARKET_CHANNEL_ID='<TEST_CHANNEL_ID>' \
FLUXER_CHASE_CHANNEL_ID='<TEST_CHANNEL_ID>' \
FLUXER_TEST_CHANNEL_ID='<TEST_CHANNEL_ID>' \
node --env-file=.env.fluxer-test scripts/fluxer-chase-smoke.mjs
```

## Attachment Storage Reclamation Probe

`scripts/fluxer-attachment-retention.mjs` exercises 100 ordinary-attachment retain-then-delete replacements (`seed` → `workaround` → `delete`) against a disposable channel while the operator inspects backing Fluxer storage (`objects/fluxer/attachments/<channel>` on filesystem or `s3api list-objects-v2` / `list-object-versions` on S3/SeaweedFS).

```sh
npm run build
probe_dir=$(mktemp -d)
export FLUXER_M9_CHASE_LAYOUT=attachment
export FLUXER_M9_PATCH_TRANSPORT=multipart
# Env file defines FLUXER_BOT_TOKEN, FLUXER_API_URL, FLUXER_GUILD_ID,
# FLUXER_MARKET_CHANNEL_ID=<TEST_CHANNEL_ID>, FLUXER_M9_TEST_CHANNEL_ID=<TEST_CHANNEL_ID>
node --env-file=/path/to/fluxer-probe.env scripts/fluxer-attachment-retention.mjs seed "$probe_dir"
node --env-file=/path/to/fluxer-probe.env scripts/fluxer-attachment-retention.mjs workaround "$probe_dir"
node --env-file=/path/to/fluxer-probe.env scripts/fluxer-attachment-retention.mjs delete "$probe_dir"
```

Compare storage snapshots before `seed`, after `workaround` (should add only the 1 Market PNG and 1 latest Chase PNG), and after `delete` (+ GC delay, should match baseline). Reserve the `replace` phase with `FLUXER_M9_CHASE_LAYOUT=inline` for intentional reproduction of the detached-attachment leak.

## Local Storage & Calibration Benchmarks

```sh
npm run build

# 120d × 5,000 variants SQLite storage, read latency, and rollover WAL benchmark
storage_bench_dir=$(mktemp -d)
TMPDIR="$storage_bench_dir" node scripts/benchmark-market.mjs
rmdir "$storage_bench_dir"

# 120d × 5,000 variants (10.8M observations) calibration replay timing & RSS benchmark
bench_dir=$(mktemp -d)
node scripts/benchmark-calibration.mjs seed "$bench_dir/league"
node scripts/benchmark-calibration.mjs report "$bench_dir/league"
node scripts/benchmark-calibration.mjs report "$bench_dir/league" 14
```
