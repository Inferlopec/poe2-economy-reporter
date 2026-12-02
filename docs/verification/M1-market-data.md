# M1 — Market data verification

## Repository audit

M1 reuses the TypeScript and Node 24 toolchain, the provider category constants, the existing reduced provider fixtures, and reviewed catalog IDs from the 0.3 series. It also reuses the directory writer lock, npm checks, and the non-root Docker image build. Node's bundled SQLite driver avoids a new native dependency.

The 0.3 runtime uses fixed or permissive league discovery, converts prices during normalization, filters collection by report coverage, and retains seven days of JSON history. Its conditional retrieval path appends newly timestamped copies on HTTP 304. Those behaviors are unsafe for the new market lifecycle and history. The M1 collector has an independent CLI entry and a dedicated volume. M3 replaces transport and retains the standalone collector. Release packaging is tracked in M10.

## Historical provider probe — 2026-11-30

The recorded live probe selected `Forbidden Rites` and received nonempty HTTP 200 JSON from all 23 then-configured PoE2 overview types. Exchange and stash requests carried the selected league ID. The pass produced 1,298 catalog entries and observations. The live league list also contained another softcore temporary league, Hardcore variants, Standard and Hardcore. Responses included both cacheable exchange data and revalidated stash/discovery data; one exchange response had `Cache-Control: max-age=1800` and `Age: 774`. The economy league response lacked a start timestamp. A separate unauthenticated GGG league endpoint probe returned HTTP 401. These are observations from that date, not current guarantees or numerical provider policy. No market-price examples are repeated here. Current fixture data is synthetic, and the active request safeguards are documented in the [current integration contract](../integrations/POE_NINJA.md).

## Storage benchmark

Run the workload with production schema and inserts on the target filesystem.

```sh
npm run build
mkdir -p data
TMPDIR="$PWD/data" node scripts/benchmark-market.mjs
```

The benchmark uses 5,000 variants distributed across the 23 source types in proportions derived from response fixtures. It generates changed prices and activity for 120 days of hourly collection, checks actual row counts, times indexed hourly and per-item full history queries, and measures WAL and free pages after rollover. Its database is temporary.

The final schema was exercised on local WSL ext4 with Node 24.22.2. The 30-day run at 5,000 items produced **3,600,000 observations**, close to a 120-day run at the 1,298-item live catalog size (3,738,240 observations). The database occupied **171.9 MiB** after checkpoint. Warm median reads over seven runs took **13.56 ms** for 5,000 rows from one hour and **1.21 ms** for 720 rows of one item's history. The observed WAL reached **12.5 MiB** during collection and **119.2 MiB** during the rollover transaction. The 20.82-second rollover removed all observations and left 43,993 of 44,004 database pages reusable.

The full 120-day run used the same sample, observation and index layout before the catalog's mechanic membership field was finalized. It wrote **14,400,000 observations** at 5,000 items and 2,880 hours. The checkpointed database occupied **696.2 MiB**. The warm median was **12.50 ms** for 5,000 rows from one hour and **4.98 ms** for 2,880 rows of full item history. WAL reached **12.6 MiB** during routine writes and **523.0 MiB** at rollover. Rollover took **92.87 seconds**, removed all observations and left 178,206 of 178,217 pages reusable. Allow disk headroom for the database and transient rollover WAL together. Rollover timings depend on the storage device and concurrent load.

## Verification

The local regression suite passed 171 tests. The collector was exercised against the live public overview endpoints with an isolated database. On Linux Docker Engine 29.9.3, the verification script seeded a disposable named volume via the collector with public fixtures while networking was disabled. Restarting the same container verified the stored league, prices and six core rates on that volume.
