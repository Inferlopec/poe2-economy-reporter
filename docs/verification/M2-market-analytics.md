# M2 — Market analytics verification

## Evidence

The regression suite passed 181 tests, including pure cases, the captured poe.ninja currency fixture and synthetic hourly changes in temporary SQLite databases. A read-only replay of the M1 live capture used 1,298 observations from one hour of Forbidden Rites. It produced six core quotes and five Boss Fragments in turnover order. The replay returned no 24h changes. Real 24h mover calibration remains open pending a longer independent time series.

The example configuration loaded through `market-status` on the original M1 database. The Docker build and named-volume restart check passed on Linux Docker Engine 29.9.3.
