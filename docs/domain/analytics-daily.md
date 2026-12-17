# Analytics & Daily Reports

Canonical reference for `src/market-analytics/` and `src/daily/`.

## Service Contract & Core Currency

`MarketAnalytics` (`src/market-analytics/service.ts`) reads catalog, observations, source health, and per-sample rates within one SQLite read snapshot (`daily(now)`, `coreRates(now)`, `exchangeRates(now)`, `item(variantKey, now, quoteOverride?)`, `history(variantKey, period, now, quoteOverride?)`).

Core Currency (fixed order, never activity-gated, native quote units):

| Item | Canonical quote | Display rule |
| --- | --- | --- |
| `Divine Orb` | `Exalted Orb` | `Ex` |
| `Chaos Orb` | `Exalted Orb` | Auto-switches to `Div` when observation-time Divine value `≥ 1 Div` (otherwise `Ex`) |
| `Perfect Chaos Orb` | `Exalted Orb` | Auto-switches to `Div` when observation-time Divine value `≥ 1 Div` (otherwise `Ex`) |
| `Perfect Exalted Orb` | `Exalted Orb` | Auto-switches to `Div` when observation-time Divine value `≥ 1 Div` (otherwise `Ex`) |
| `Orb of Annulment` | `Exalted Orb` | Auto-switches to `Div` when observation-time Divine value `≥ 1 Div` (otherwise `Ex`) |
| `Mirror of Kalandra` | `Divine Orb` | `Div` |

Alerts and calibration use the canonical quotes in the table. Daily `Currency Exchange`, `!poe rates`, `!poe price`, `!poe history`, `!poe top`, and Chase use the valid displayed observation to choose a quote (`Div` or `Ex`). Divine Orb uses Ex. Exalted Orb and Mirror of Kalandra use Div. Other items use Div at `≥ 1 Div`, Ex below the threshold when available, or their single available quote. Displayed deltas, chart points, and Daily exchange coverage use the selected quote with each snapshot's own rates. Price rankings still use Divine price for ordering. Daily `Currency Exchange` and `!poe rates` also append a `Divine Orb (Chaos)` row immediately after `Divine Orb` using per-snapshot `chaos` rates (`6h`/`24h`/`7d` in `!poe rates`; `24h`/`7d` in Daily). `MarketAnalytics.item` and `history` also support an explicit `quoteOverride` (`divine`, `exalted`, or `chaos`) for on-demand Market commands, converting each point at its own snapshot rate.

## Prices, Freshness & Reference Matching

- General items compare in `Div` (with `Ex` display equivalent from a valid observation-time rate; `ValuedObservation` also computes `chaos` from per-sample `sample_rates` when present). Historical conversions use rates from each observation's own snapshot; missing or invalid quotes stay `N/A` (never `0`).
- Freshness: effective evidence age `≤ market.max_age_hours` (default `2`, inclusive). A stale or unavailable source poll blocks current calculations for that source. An item omitted from a healthy latest snapshot keeps its last-known value with `Unavailable` status.
- Change formula: `100 × (current - ref) / ref` using unrounded finite positive `ref`. Valid equal baseline returns `0%`; missing baseline returns `N/A`.
- Reference lookup (`6h`, `24h`, `7d`): search changed observations and valid unchanged checks within inclusive **±1 hour** of target relative to current effective timestamp, strictly predating the current point. Pick closest valid conversion (distance tie → earlier effective timestamp). Indexed query includes 1 prior acquisition bucket. Historical validity is judged at its own fetch time.
- History (`24h` | `7d` | `30d` | `league`): bounds, chart positions, and gaps use inclusive UTC collection hours. A changed sample occupies its stored observation hour. A valid unchanged check occupies its own poll hour. Coverage reports actual evidence timestamps, and min/max use valid priced points. Manual reads ignore Daily eligibility filters.

## Daily Eligibility & Market Impact Score

All applicable filters are AND conditions with 1-epsilon decimal tolerance. Minimum price checks `max(currentDiv, refDiv)`. Activity comes from the valid current snapshot (`Trade Volume` in Div or integer `Listings`, never mixed). Never force-fill lists. `limit` (`0..100`) caps gainers and losers separately.

| Group | Min Div | Min abs % (24h) | Min abs Δ Div | Min activity | Limit |
| --- | ---: | ---: | ---: | --- | --- |
| `Currency Movers` | 0 (provisional) | 0 (provisional) | 0 (provisional) | 1,000 Div turnover + nonzero move | 3 + 3 |
| `Socketables` | 0.5 | 10 | 0.2 | 100 Div turnover | 5 + 5 |
| `Crafting Currency` | 0.1 | 10 | 0.05 | 250 Div turnover | 5 + 5 |
| `Lineage Supports` | 1.0 | 10 | 0.5 | 100 Div turnover | 5 + 5 |
| `Popular Uniques` | 1.0 | 10 | 0.5 | 50 listings | 5 + 5 |
| `Boss Fragments` | — | — | — | Top by valid Div turnover | 5 |

- `daily.socketable_overrides` overrides thresholds per `Runes`, `SoulCores`, or `Idols` while ranking Socketables together.
- Boss Fragments Daily ranks fresh entries with valid Div price and turnover descending (tie-break: stable item key), showing Δ24h or `N/A`.
- **Market Impact Score** (internal only, never printed, not comparable across groups):
  - `score = 100 × (0.40 × norm(|%|) + 0.35 × norm(|ΔDiv|) + 0.25 × norm(activity))` (weights configurable, nonnegative, normalized to sum to 1, all-zero rejected).
  - `norm`: rank percentile within each eligible group and direction (tied values share average rank; singletons and all-equal metrics get `0.5`).
  - Tie-break: `|%|` → `|ΔDiv|` → `activity` → stable item key.

## Daily Schedule, Layout & Status Conventions

- **Schedule (`src/daily/`):** once per local calendar day at `daily.time` (default `09:00`, `Europe/Riga`, DST-aware). Polls every 30s; catch-up `daily.catch_up_minutes` (default `180`, ends by local midnight). Persist local date, destination, and rendered parts in SQLite before delivery.
- **Between leagues:** Daily skips report capture and new sends during the [discovery pause](alerts-calibration.md). After eligible discovery, publication follows the existing catch-up window and rollover rules.
- **Layout:** 3 thematic messages (≤58 positions at defaults: 7 Currency Exchange rows + up to 51 movers/boss fragments), 7 native embeds; split oversized themes sequentially without dropping rows:
  1. `Currency Overview`: Currency Exchange + Currency Movers (max 13)
  2. `Crafting & Upgrades`: Socketables + Crafting Currency + Lineage Supports (max 30)
  3. `Equipment & Bossing`: Popular Uniques + Boss Fragments (max 15)
- Rows: ANSI-colored tables/blocks (`Currency Exchange` 4-column `Currency / Price / 24h / 7d` with `+xx%(+yy)` deltas; Movers `% change  price  item` with separate `▲ Gainers` / `▼ Losers` and full item names; `Boss Fragments` ranked ANSI rows with `Vol`), `###` theme headings with `-#` metadata subtext, Warmup badge during Warmup; no Chase/alert recaps.
- **Outages:** publish fresh blocks + unavailable notices; all sources down → failure notice; healthy empty category → `No significant market movements`. Recovery never triggers a second Daily.
- **Colors:** Exchange `#D4AF37`, Movers `#64748B`, Socketables `#8B5CF6`, Crafting `#3B82F6`, Lineage `#14B8A6`, Uniques `#EA8A35`, Boss Fragments `#BE185D`.
- **Statuses:** Insufficient history → `N/A` (shorter chart if ≥2 points); Stale (>2h) → `Stale data` + last known; Low activity → numeric value + `Low liquidity` / low-listing warning (never Low/Med/High grades); No credible evidence → `Insufficient market data` / `N/A`; Omitted → `Unavailable` + last known; Outage → last known + source/staleness warning.
