# Market Commands, Charts & Chase Watchlist

Canonical reference for `src/market-commands/` and `src/chase/`.

## Market Commands (`#market`)

Text prefix `!poe`, English, open to all channel participants (no curator role). Ignore bot-authored messages and unrelated text. Manual queries and Chase never apply Daily price/activity filters to hide items.

| Command | Behavior |
| --- | --- |
| `!poe help` | Command list, syntax, category aliases, item aliases (`div`, `ex`) |
| `!poe rates` | Seven exchange pairs (six core rates plus `Divine Orb (Chaos)`) and 6h, 24h, 7d changes |
| `!poe price <name> [in chaos\|div\|ex]` | Item card and default 7d chart (optional explicit currency override) |
| `!poe history <name> [24h\|7d\|30d\|league] [in chaos\|div\|ex]` | History chart + stats (default `7d`, optional currency override) |
| `!poe top <category>` | Up to 10 fresh entries ordered by Divine price (`top currency` searches collected currency; labeled price-based) |
| `!poe movers <category>` | Eligible 24h gainers and losers using [Daily rules and limits](analytics-daily.md) (`boss` / `fragments` is `top` only) |
| `!poe chase add <name>` | Track a source-defined item variant in `#chase_items` |
| `!poe chase remove <name>` | Stop tracking variant and delete its card |
| `!poe chase list` | Compact watchlist index with prices, Δ24h, and card links |
| `!poe select <number>` | Resolve pending ambiguous item match |

Category aliases (`src/market-commands/categories.ts`): `currency`, `socket` / `socketables`, `rune` / `runes`, `soul core` / `soul cores` / `soulcore` / `soulcores`, `idol` / `idols`, `craft` / `crafting`, `forgemarks` / `bloodmarks`, `lineage`, `unique` / `uniques`, `boss` / `fragments` (`top` only). `forgemarks` and `bloodmarks` both filter to the combined Forgemarks & Bloodmarks source and use the Crafting Currency movement rules.

## Search & Disambiguation (`search.ts`)

- Max query length: 120 chars. Match order: case-insensitive exact (name, `sourceId`, or labeled variant) → item aliases (`div` → `divine orb`, `ex` → `exalted orb`) → partial substring → bounded edit distance (for term length ≥3, `maxDistance = clamp(floor(len * 0.25), 1, 3)`).
- Return 1 confident match directly; otherwise list up to 5 candidates with variant/corruption distinction and price.
- Pending selections (`MarketSelections`) bind to `(user, channel, league)`, store original command & period, expire in **5 minutes** (`MAX_SELECTIONS = 1,000`), and revalidate the item before execution.

## Item Cards & PNG Charts (`item-card.ts`, `chart.ts`)

- **Embed layout:** C2 dashboard card with `-#` category/league subtitle, `###` hero price (auto-switching `Div` at `≥ 1 Div` and `Ex` below `1 Div`, or an explicit `in chaos|div|ex` quote in Market commands), ANSI performance block (`6h` / `24h` / `7d` colored `%` + absolute delta), ANSI details block (Chase `Since` + `Baseline`, period `Range`, `Volume`/`Listings`), `> [!WARNING]` callouts for status/low-liquidity warnings, `-#` history coverage + verified poe.ninja link, compact footer, and native `embed.timestamp` (plus validated thumbnail when available).
- **Secondary Chaos equivalent:** On default `!poe price`, `!poe history`, and Chase cards (without an explicit currency override), append `(≈<value> Chaos)` next to the hero price when a positive observation-time `chaos` rate is available for items `< 1 Div` (quoted in `Ex`), `Divine Orb`, and `Exalted Orb`. Omit `(≈Chaos)` for items `≥ 1 Div`, `Mirror of Kalandra`, `Chaos Orb` (never self-quoted), explicit `in chaos|div|ex` views, missing `chaos` rates, `N/A` prices, and the Chase index / `!poe chase list`.
- **PNG charts:** generated in memory at `800×240` px (compact V3 dark theme, smooth anti-aliased line, 10% gradient area fill strictly within connected segments, nice rounded Y ticks, 5 X ticks, top-right `Market data: poe.ninja` clear of Fluxer's `ALT` badge, header price + Chase P&L `%`, dashed `Base` line on Chase charts, High/Low markers, latest point + right-gutter pills, explicit unconnected data gaps, deterministic bucket aggregation preserving min/max/representative values on long spans). Show actual evidence coverage on partial history.
- Market cards reference the PNG via `embeds[].image` (`attachment://...`). Chase uses an ordinary attachment alongside the embed and prints the item name + variant on the PNG. The chart requires at least two priced collection hours and uses the [history hour rules](analytics-daily.md).

## Chase Watchlist & Projections (`src/chase/`)

- **Rules:** shared list in `#chase_items`, starts empty, `chase.max_items` default `10` (`1–12`). Any collected variant allowed (including Core Currency and cheap items); variants tracked separately. Adding an item records both available quotes from its fresh snapshot. A duplicate add preserves those prices and their date. A pending baseline (when added without a fresh `Div`/`Ex` quote) uses the first fresh priced snapshot.
- **Baseline:** `Since` uses the displayed quote when the baseline has that quote, otherwise it uses the stored quote with its unit shown. The PNG adds the baseline and P&L when its chart uses the baseline quote. On upgrade to v10, existing entries keep their order and card links and take a new baseline from the first available fresh snapshot during reconciliation. `Baseline` and `Since` show `N/A` while that snapshot is pending.
- **Pinned index (`chase/index/`):** 1 compact pinned message showing `count/limit`, names/variants, prices, Δ24h, and card links (or add/remove/list instructions when empty).
- **Persistence & concurrency:** SQLite watchlist (`store.ts`) is authoritative; cap, dedup, removal, and rollover run transactionally. Worker runs independently of collection via single-flight reconciliation, bounded retry timer, and market writer lock. Ownership keys `chase/card/` and `chase/index/` exempt active messages from TTL retention. Removal retires the projection for explicit DELETE (price history remains until league rollover; re-adding creates a new entry).
- **Refresh & retain-then-delete protocol (`service.ts`):**
  - Fresh hourly evidence (including validated unchanged checks) updates the card and its ordinary PNG. During stale or unavailable status, a matching attachment keeps its displayed coverage. A stale card without a matching chart can rebuild through `lastKnown.validatedAt ?? fetchedAt`. If coverage in the display quote is insufficient, the projection removes the prior chart.
  - Chart updates persist the payload and attachment intent before PATCH. PATCH retains the old attachment and uploads the replacement if one is available. Authenticated readback confirms the attachment IDs, then explicit DELETE and another readback confirm removal of the old attachment. Interrupted work resumes on restart. The card message ID survives ordinary attachment changes. Legacy inline charts that require an attachment change raise `chase_inline_chart_migration_required`.
  - Recreate card/index only on confirmed absence (never on 403, network error, or timeout).
