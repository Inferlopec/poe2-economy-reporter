# Market analytics decisions

The analytics service reads the market catalog, hourly observations, source health, and per-sample exchange rates within one SQLite read snapshot. Collection and league rollover remain the market-data layer’s responsibility.

## Price, freshness and history

- General-item movements use Div and can include an Ex display equivalent. The six core rows always appear in their fixed order. Divine, Chaos, Perfect Chaos, Perfect Exalted and Annulment use Ex, and Mirror uses Div; see [Core Currency](../SPECIFICATION.md#22-core-currency) for the display-only `≥ 1 Div` parenthetical equivalent on the four Exalted-quoted non-Divine rows. Every price and turnover conversion uses the rates from the observation being converted. A valid direct quote needs no cross-rate. Missing or invalid quotes and amounts remain unavailable. Listings remain integer counts.
- Prefer an explicit provider observation timestamp. On the current poe.ninja contract, estimate the timestamp from the first retrieval of changed content minus HTTP `Age` when available. The value indicates when a cached representation could have been generated, with no guarantee about the age of the underlying market data. With no Age, use the first retrieval alone. The [provider integration contract](../integrations/POE_NINJA.md#collection-and-persistence) defines cache-adjusted freshness and how unchanged checks link to the original snapshot.
- Current market evidence must be at most `market.max_age_hours` old, including the boundary. A source poll marked stale or unavailable blocks current calculations for that source. Manual reads retain the last known convertible quote and history. An item absent from the latest source snapshot has its own status and retains its last-known value. This absence does not establish delisting. The service distinguishes missing price, missing conversion and missing history.
- Find references for 6h, 24h and 7d relative to the current effective timestamp. Search observations and confirmed unchanged points within an inclusive **±1 hour** of the target, use the closest valid conversion, and choose the earlier effective timestamp on a distance tie. A reference must strictly predate the current point. The indexed lookup includes one previous acquisition bucket for a request finishing after an hour boundary. Historical data is checked for validity at its own fetch time. Later source failures do not invalidate its use as a reference.
- History accepts 24h, 7d, 30d or the full current league. It returns quoted points, an inclusive UTC hour range, compressed inclusive ranges of empty hours, min/max, and first/last timestamps and count for coverage. Chart buckets use evidence time. Each point retains the original acquisition hour and sample identity and marks whether it represents an unchanged check. Full-league coverage begins at the first available priced observation. Trailing gaps and explicit invalid/absent hours remain visible. M5 can use these inputs to aggregate points for rendering without interpolating. Manual history and item results are independent of Daily eligibility.

## Eligibility and order

The checked-in [configuration example](../../config.market.example.yaml) contains the initial thresholds from the specification. `daily.movers.<group>.limit` caps each direction separately. `daily.boss_fragments_limit` caps the turnover list. Limits accept integers from 0 to 100. The six Core Currency rows form a fixed list because each has a required quote and order.

- A move passes every configured minimum. The price test uses the greater of the current and reference Div prices. Activity comes from the valid current snapshot. Each group has one activity unit. The absolute and percent limits are evaluated before ranking. A tolerance of one floating-point epsilon at the price scale preserves inclusive comparisons at decimal boundaries.
- Currency Movers uses the provisional proposal in the specification. The additional price, percent and absolute floors default to zero. A nonzero valid move and at least 1,000 Div turnover are required. This remains a calibration decision.
- Socketable overrides inherit group defaults and replace only the thresholds supplied for `Runes`, `SoulCores` or `Idols`. Socketables still rank together. Boss Fragments Daily ranks fresh entries with a valid Div price and Div turnover by turnover descending, with a stable item key on ties. It shows a missing 24h change when no reference exists. See the [alert decision](MARKET_ALERTS.md) for the corresponding alert eligibility.
- Market Impact Score retains the 40/35/25 default. Weights are finite and nonnegative, normalized to sum to one, with at least one positive weight. Within each eligible group and direction, each metric uses its rank percentile. Equal values share the average of their tied ranks, and singletons and all-equal metrics get 0.5. This tolerates extreme outlier magnitudes and yields deterministic ranks at small population sizes. Break score ties by absolute percentage, absolute Div change, activity and the stable item key. There is no forced fill.

## Warmup and service entry points

Daily and Alerts share the [League Warmup schedule](../SPECIFICATION.md#92-league-warmup) based on the persisted `current_league.selectedAt` timestamp. Day numbers use elapsed 24-hour periods, independent of DST. Disabling Warmup restores the normal price alert multiplier. Warmup has no effect on collection, Daily eligibility or manual reads.

`MarketAnalytics` provides `daily(now)`, `coreRates(now)`, `item(variantKey, now)` and `history(variantKey, period, now)` to Daily and Market consumers. The normal `market-status` command exposes Warmup diagnostics from the same helper. The collector and consumers share the [market configuration](../../config.market.example.yaml).

## Verification history

See [M2 analytics verification](../verification/M2-market-analytics.md) for dated test and replay results.
