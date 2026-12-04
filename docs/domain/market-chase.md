# Market Commands, Charts & Chase Watchlist

Canonical reference for `src/market-commands/` and `src/chase/`.

## Market Commands (`#market`)

Text prefix `!poe`, English, open to all channel participants (no curator role). Ignore bot-authored messages and unrelated text. Manual queries and Chase never apply Daily price/activity filters to hide items.

| Command | Behavior |
| --- | --- |
| `!poe help` | Command list, syntax, category aliases (`currency`, `socket`, `craft`, `lineage`, `unique`, `boss`), item aliases (`div`, `ex`) |
| `!poe rates` | Six core exchange rates and 6h, 24h, 7d changes |
| `!poe price <name>` | Item card and default 7d chart |
| `!poe history <name> [24h\|7d\|30d\|league]` | History chart + stats (default `7d`) |
| `!poe top <category>` | Up to 10 fresh entries ordered by Divine price (`top currency` searches collected currency; labeled price-based) |
| `!poe movers <category>` | Eligible 24h gainers and losers using [Daily rules and limits](analytics-daily.md) (`boss` / `fragments` is `top` only) |
| `!poe chase add <name>` | Track a source-defined item variant in `#chase_items` |
| `!poe chase remove <name>` | Stop tracking variant and delete its card |
| `!poe chase list` | Compact watchlist index with prices, Δ24h, and card links |
| `!poe select <number>` | Resolve pending ambiguous item match |

Category aliases (`src/market-commands/categories.ts`): `currency`, `socket` / `socketables`, `rune` / `runes`, `soul core` / `soul cores` / `soulcore` / `soulcores`, `idol` / `idols`, `craft` / `crafting`, `lineage`, `unique` / `uniques`, `boss` / `fragments` (`top` only).

## Search & Disambiguation (`search.ts`)

- Max query length: 120 chars. Match order: case-insensitive exact (name, `sourceId`, or labeled variant) → item aliases (`div` → `divine orb`, `ex` → `exalted orb`) → partial substring → bounded edit distance (for term length ≥3, `maxDistance = clamp(floor(len * 0.25), 1, 3)`).
- Return 1 confident match directly; otherwise list up to 5 candidates with variant/corruption distinction and price.
- Pending selections (`MarketSelections`) bind to `(user, channel, league)`, store original command & period, expire in **5 minutes** (`MAX_SELECTIONS = 1,000`), and revalidate the item before execution.

## Item Cards & PNG Charts (`item-card.ts`, `chart.ts`)

- **Embed fields:** name, source variant, category, validated thumbnail, `Div` + `Ex` price (or canonical core quote), 6h/24h/7d changes, 7d low/high, numeric `Trade Volume` or `Listings`, league, observation/update time, verified poe.ninja link, status warnings, attribution.
- **PNG charts:** generated in memory at ~800×300 px (dark theme, labeled axes/currency, configured timezone, category accent, latest point, explicit data gaps, deterministic bucket aggregation preserving min/max/representative values on long spans). Omit chart if `<2` distinct priced evidence times exist; show actual span on partial history.
- Market cards reference the PNG via `embeds[].image` (`attachment://...`). Chase uses an ordinary attachment alongside the embed and prints the item name + variant on the PNG.

## Chase Watchlist & Projections (`src/chase/`)

- **Rules:** shared list in `#chase_items`, starts empty, `chase.max_items` default `10` (`1–12`). Any collected variant allowed (including Core Currency and cheap items); variants tracked separately. Duplicate `chase add` returns existing card link without resetting `Price when added` or date. If quote is unavailable at add time, baseline remains `N/A` until removed and re-added.
- **Pinned index (`chase/index/`):** 1 compact pinned message showing `count/limit`, names/variants, prices, Δ24h, and card links (or add/remove/list instructions when empty).
- **Persistence & concurrency:** SQLite watchlist (`store.ts`) is authoritative; cap, dedup, removal, and rollover run transactionally. Worker runs independently of collection via single-flight reconciliation, bounded retry timer, and market writer lock. Ownership keys `chase/card/` and `chase/index/` exempt active messages from TTL retention. Removal retires the projection for explicit DELETE (price history remains until league rollover; re-adding creates a new entry).
- **Refresh & retain-then-delete protocol (`service.ts`):**
  - `analysisSignature` tracks `status`, current/last-known `sampleId`, label, `change24h`, and `validatedAt`. Fresh hourly evidence (including validated unchanged checks) updates the card and replaces its ordinary PNG. Status-only updates (stale/outage) preserve the existing attachment and displayed coverage. Recreating a deleted stale card rebuilds the 7d chart through `lastKnown.validatedAt ?? fetchedAt`.
  - Chart replacement persists payload & `chartEdit` intent before PATCH → multipart PATCH uploads a uniquely named ordinary PNG while keeping the previous attachment ID → authenticated GET readback confirms both IDs → explicit DELETE removes the old attachment ID → readback confirms cleanup (interrupted DELETE resumes on restart). Preserves card message ID; refuses in-place replacement of legacy inline charts on affected builds (`chase_inline_chart_migration_required`).
  - Recreate card/index only on confirmed absence (never on 403, network error, or timeout).
