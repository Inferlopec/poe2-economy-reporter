# PoE2 Economy Reporter 0.4.0 — Specification

Status: approved product scope; provisional numerical defaults and unverified API contracts are identified below.
Target: self-hosted Fluxer, one active Path of Exile 2 trade league, Docker deployment.
Language: English for the bot, user-facing documentation and development instructions.

## 1. Product objective and boundaries

The reporter is a player-oriented market terminal, not a general economic research service. It must help players understand the exchange rates of important currencies, meaningful movements in socketables and crafting materials, valuable lineage supports and actively listed uniques, and the cost of boss access. It must also support on-demand prices and a small shared watchlist. Avoid filling reports with cheap, illiquid or immaterial price fluctuations.

Four Fluxer channels share one bot and one normalized market database:

| Channel | Purpose |
|---|---|
| `#daily` | Scheduled market overview, seven sections in three thematic messages |
| `#alerts` | Confirmed exceptional price moves and experimental mechanic activity signals |
| `#market` | Commands, search, item cards, history and watchlist management |
| `#chase_items` | One persistent message per tracked variant and one pinned index |

Scope exclusions: Gryt support, webhooks, migration of prior deployment state or configuration, multiple simultaneous leagues, archival of prior leagues, target prices, personal notifications, curator roles, generic category price-trend alerts, custom valuation of equipment rolls/corruptions, Russian localization, web dashboard. Mechanic Activity is experimental and ships disabled.

## 2. Data acquisition and catalog

### 2.1 Sources and market groups

Use poe.ninja as the market-data provider. Collect the complete accessible catalog, not just items that qualify for publication, except Uncut Gems: collect only levels 19 and 20 of Uncut Skill Gems and Uncut Spirit Gems. Exclude lower levels from search, history and tracking. All other collected entries should be searchable and manually trackable even if cheap or illiquid. Source coverage must be verified against actual PoE2 endpoints and the active league; do not assume PoE1 schemas apply.

| Publication group | Contents | Daily | Price alerts | Market / Chase |
|---|---|---|---|---|
| Core Currency | Fixed exchange-rate list below | Always | Yes | Yes |
| Currency Movers | Other ordinary/general currency orbs, excluding Core Currency | 3 up / 3 down | Yes | Yes |
| Socketables | Runes, Soul Cores, Idols | 5 / 5 combined | Yes | Yes |
| Crafting Currency | Essences, Omens, Catalysts, Liquid Emotions, Abyssal Bones, Verisium / Alloys, Expedition Flux | 5 / 5 combined | Yes | Yes |
| Lineage Supports | All source-supported lineage supports | 5 / 5 | Yes | Yes |
| Popular Uniques | Source-supported unique variants passing activity and significance filters | 5 / 5 | Yes | Yes |
| Boss Fragments | Boss-access fragments and keys from the current poe.ninja catalog | Top 5 by turnover | Yes | Yes |
| Other Uniques / other catalog entries | Not selected for automatic publication | No | No | Yes |
| Uncut Skill / Spirit Gems | Levels 19–20 only | No | No | Yes |

Ordinary orbs are excluded from Crafting Currency; Core Currency is excluded from Currency Movers. Maintain explicit, tested group mappings, including subcategory provenance. Avoid accidental double counting in Daily. Boss Fragments starts from the current poe.ninja catalog, including relevant boss-access entries in mixed sources. Verify item purpose and refine the mapping during testing. Mechanic membership is a separate dimension and may overlap publication groups. No fixed popular-unique list; manually interesting uniques go into Chase. Treat each source-defined variant as a separate item, with an independent identity, price and history. Do not invent variants or infer prices of rolls or corruption combinations that the source does not distinguish.

### 2.2 Core Currency

| Item / numerator | Quote currency |
|---|---|
| Divine Orb | Exalted Orb |
| Chaos Orb | Exalted Orb |
| Perfect Chaos Orb | Exalted Orb |
| Perfect Exalted Orb | Exalted Orb |
| Orb of Annulment | Exalted Orb |
| Mirror of Kalandra | Divine Orb |

Show current exchange rate, 24h and 7d change; never exclude these six from display because of low turnover. Use native quote units for each rate and their history; do not show Divine/Divine as a meaningful change. Verify exact source names/IDs. Missing entries remain visible with an appropriate unavailable status. `!poe rates` shows the same core rates.

### 2.3 Source contracts and integrity

- Fetch market data hourly. Use bounded timeouts, retries/backoff and source-specific error handling. A Fluxer outage must not prevent collection or persistence.
- Normalize stable source identity, league, variant, name, category, price, price denomination, optional icon and source URL, observation timestamp, source/fetch timestamps and activity metric. Validate types and units before storing or comparing.
- Expected exchange-market activity field: `volumePrimaryValue` (money turnover in the source primary currency); expected item-market activity field: `listingCount` (number of listings). These are working assumptions from the discussion, not verified contracts for every endpoint. Confirm the currency, aggregation window, availability and scope. Convert to Div only if a trustworthy rate is available. Do not label turnover as number of transactions or listings as sales/demand. Do not assume turnover is daily or hourly without evidence.
- Store the metric kind, unit and raw value as appropriate. Display `Trade Volume` in Div for confirmed exchange-market turnover, `Listings` as a count for unique items. Show `N/A` if unavailable; no fabricated zero. Do not mix these units in a single activity ranking.
- Source failures or invalid/incomplete payloads must not be interpreted as item disappearance, a zero price, a reset of turnover, or a new league. Only a successful authoritative observation can establish unavailability.
- Source-defined variant IDs and URLs must be validated. Use a stable composite identity if provider IDs are not globally unique; names alone are not sufficient. No cross-variant or cross-league joins.
- Use UTC internally, with timezone-aware display/scheduling in `Europe/Riga`. Distinguish observation time from fetch time and from message update time. Repeated fetches of an unchanged stale source must not count as new market observations for alerts.

## 3. Persistence and league lifecycle

Use SQLite in a persistent Docker volume. Preserve the full hourly history of every collected item during the current league. At ~5,000 items and 120 days the rough estimate is 14.4 million observations and ~2 GB including indexes/reserve; this is only an estimate and must be measured with the actual schema. Avoid duplicating item metadata per observation. Do not introduce external infrastructure by default.

Logical entities (not a mandated physical schema): current league and verified start time, catalog/variants, price/activity observations and exchange rates, source health, alert confirmation/cooldown and quota state, Daily delivery records, message delivery/reconciliation state, Chase entries with initial price and message IDs, pinned index ID, retained-message journal, schema version. Use indexes for item/time queries and uniqueness for idempotent collection/delivery. Store sufficient provenance to audit comparisons. Transactions protect state transitions; maintain bounded WAL/checkpoint behavior and monitor actual disk use.

Automatically select one current trade league using the first entry of the validated `GET /poe2/api/economy/leagues` response. Both `/exchange/current/overview` and `/stash/current/item/overview` require the selected `id` as the `league` query parameter. Trigger rollover only when valid discovery identifies a different eligible trade league. Retain the last verified selection on fetch or validation failure and wait for valid discovery on first startup. An empty or ambiguous response, or an ineligible first entry such as Standard or Hardcore, cannot trigger rollover. [poe.ninja API reference](https://poe.ninja/docs/api)

The economy leagues response contains `id` and `name`. Resolve the actual start from verified league metadata when available, or use an operator-supplied UTC timestamp keyed by the exact league ID. The timestamp only determines Warmup age. An unknown start leaves collection, Daily, Market and Chase operational under the fallback in section 9.2.

On verified league transition:

1. Stop publication using old data and coordinate with concurrent collection, commands and reconciliation.
2. Record a durable cleanup plan containing old bot-owned Daily, Alerts, Chase card and index references as necessary. Remove old market history, catalog/rates, old alert state and Chase list. No archive or old-league analytics.
3. Delete old Daily and Alerts messages and Chase cards; reset/reuse or recreate the empty pinned index. Market responses follow their normal retention policy. League rollover does not delete user-authored messages.
4. Begin collecting new league data, with `N/A` for unavailable comparisons. Retain deployment configuration, channel IDs and secrets. Do not use prior prices or the old Chase initial price.
5. Recover safely after interruption or Fluxer outage. Keep only the minimal outstanding cleanup IDs needed to finish deletion, not an archive of market data; retry cleanup without delaying new market collection. Avoid creating duplicate pinned indices.

Use a dedicated volume for the Fluxer instance. Measure whether the league reset bounds database disk growth and document the SQLite reclamation strategy.

## 4. Analytics

### 4.1 Prices and time windows

For general items, use a consistent Div-denominated price for comparisons and absolute thresholds, and display Ex equivalent using a valid exchange rate. For core rates use the quote currency in section 2.2. When comparing historical values use rates from the corresponding observation times if conversion is necessary. A change in Divine-relative price is not necessarily a change in Ex-relative price; label denomination clearly. Do not fabricate one quote from a stale or absent rate.

Percent change = 100 × (current − reference) / reference; absolute change = current − reference. Use unrounded values, positive finite reference prices, and a documented maximum tolerance around target observation times. Use real observations (no silent interpolation or forward fill). Return `N/A` when a required baseline is missing. Compare current fresh data to a historical observation that was valid at its own time; an old observation is not automatically stale merely because it is historical. Keep 6h, 24h, 7d and optional 30d/league history accessible. Min/max over real observations in the last seven days (label shorter coverage when applicable).

Freshness default: maximum 2 hours, configurable. Check source-observation freshness, not only successful HTTP fetch time. If the source exposes no reliable observation timestamp, document the fallback and its limitations. Do not count identical cached responses as confirmed independent snapshots when known to be stale. Identical prices in genuinely fresh snapshots are valid.

### 4.2 Daily eligibility and limits

Initial defaults (tunable; user accepted category selection/limits, numerical screening defaults remain calibration parameters). All applicable filters are AND conditions. Minimum item price is evaluated using the greater of current and reference price, so a large fall below the floor can still qualify. Use absolute magnitudes for movement filters. Activity should come from the current valid observation. Do not force-fill a top list.

| Group | Min price (Div) | Min abs % (24h) | Min abs change (Div) | Min activity | Limit |
|---|---:|---:|---:|---|---|
| Core Currency | — | — | — | None | 6 |
| Currency Movers | Not agreed | Not agreed | Not agreed | 1,000 Div turnover | 3+3 |
| Socketables | 0.5 | 10 | 0.2 | 100 Div turnover | 5+5 |
| Crafting Currency | 0.1 | 10 | 0.05 | 250 Div turnover | 5+5 |
| Lineage Supports | 1 | 10 | 0.5 | 100 Div turnover | 5+5 |
| Popular Uniques | 1 | 10 | 0.5 | 50 listings | 5+5 |
| Boss Fragments | None | None | None | Top by available valid turnover | 5 |

Currency Movers has no separately agreed Daily price/percentage/absolute floor. Proposed initial engineering default: disable those additional floors, use the activity threshold and require a nonzero valid move; expose optional configuration and document this choice. Do not substitute the stricter alert thresholds. Boss Fragments: no movement requirement in Daily; report the five most actively traded eligible fragments with price and Δ24h (or `N/A` if history is missing). All limits are configurable; subcategory-specific thresholds for Runes/Soul Cores/Idols should be supported while retaining combined ranking. Any extra thresholds for other groups must remain configurable and documented, not silently imposed.

### 4.3 Market Impact Score

After eligibility filtering, rank rising and falling candidates separately per category. Score is internal, not printed in normal reports:

`score = 100 × (0.40 × norm(abs(percent_change)) + 0.35 × norm(abs(delta_div)) + 0.25 × norm(activity))`

Weights are configurable, validated nonnegative and normalized to sum to one; reject an all-zero set. Activity is turnover or listing count as appropriate, never a mixture. The exact robust normalization method is not yet approved: use a documented, deterministic, outlier-resistant method (e.g. percentile/midrank or capped scaling) and test small populations, ties, extreme outliers, equal values and singleton groups. The agent must record the chosen method and rationale before relying on it. Use stable tie-breaking, for example absolute percent, absolute Div change, activity, stable ID. A score normalized per group is relative, not a calibrated absolute measure across categories. For alert selection across groups use a documented deterministic rule (proposed: normalized threshold exceedance for cross-group ties/priority) and do not claim relative scores are globally comparable. Boss Fragments Daily uses turnover ranking; Core Currency uses fixed order. Validate behavior on real observations; do not silently tune weights or thresholds.

## 5. Daily report

Publish once per local calendar day at 09:00 `Europe/Riga`, including DST, independently of whether every source is healthy. Up to 57 positions at default limits. Three thematic messages, each containing separate native Rich Embeds:

| Message | Embeds, in order | Maximum rows |
|---|---|---:|
| Currency Overview | Currency Exchange; Currency Movers | 12 |
| Crafting & Upgrades | Socketables; Crafting Currency; Lineage Supports | 30 |
| Equipment & Bossing | Popular Uniques; Boss Fragments | 15 |

Currency Exchange: six fixed rates with Δ24h and Δ7d. Movers: rows in `% change | price | item` layout, explicit Div unit, separate gainers/losers. Boss Fragments: five highest-turnover items with current price and Δ24h; show turnover when space permits so the selection is intelligible. Use separate category colors; avoid artificially filling a list. Empty healthy categories show `No significant market movements`; do not confuse this with missing history or source failure. Include league, period, observation/update time and source status; display Warmup phase/day during first week.

Partial failure: publish fresh blocks on schedule, identify unavailable sources/subcategories; skip dependent calculations if necessary exchange rates are unavailable. If all sources are unavailable publish a clear failure notice, not an empty healthy report. Do not publish a second Daily just because sources recover. Log failure and recovery. If transport fails, track each thematic message durably and retry/reconcile the same scheduled run within a documented bounded delivery policy, never duplicate successful parts. Source recovery is not a new Daily run. Exact catch-up window after a missed schedule or a Fluxer outage remains an implementation decision; document it and avoid flooding old reports.

No separate Chase overview or previous-alert recap in Daily. A Chase item qualifies on the same rules as every other item. Previously alerted items may also appear in Daily. If convenient include a Chase link without compromising compact layout; it is not required for Daily. Alerts link to a tracked card when available.

## 6. Market commands

Use text prefix `!poe`, English, in `#market`. All participants may use every command, including Chase add/remove. No special curator role. Ignore bot-authored messages and unrelated commands. Validate arguments and bound response sizes.

| Command | Behavior |
|---|---|
| `!poe help` | Command list, syntax and category aliases |
| `!poe rates` | Six core rates and changes |
| `!poe price <name>` | Current item card and default 7d chart |
| `!poe movers <category>` | Gainers/losers using Daily movement rules and ranking |
| `!poe top <category>` | Most expensive positions, distinct from Daily and Boss turnover ranking |
| `!poe history <name> [24h|7d|30d|league]` | Price history chart and concise text statistics; default 7d |
| `!poe chase add <name>` | Select and track a source-defined item variant |
| `!poe chase remove <name>` | Stop tracking a selected variant and delete its message |
| `!poe chase list` | Compact index with prices and links |
| `!poe select <number>` | Resolve a pending ambiguous request |

Category aliases: `currency`, `socket`, `craft`, `lineage`, `unique`, `boss`. Support subcategory queries (especially Runes, Soul Cores, Idols); choose and document exact aliases. `top` and `movers` output limits and exact handling of `currency` (core vs non-core) for `top` are not fixed; proposed defaults: 10 expensive entries, `movers` uses configured Daily limits, `top currency` searches collected currency, no artificial fill. `top` should explicitly identify the selection as price-based. No `target` command in 0.4.0.

Search: case-insensitive exact match first, English aliases (`div`, `ex`, and verified aliases such as `lock`), then partial match, then bounded fuzzy matching. Return one confident match directly; for ambiguity show up to five candidates with identifying variant and price if available, then `!poe select N`. Do not guess if multiple variants are plausible. Selection context must retain original command, arguments/history period, user and channel; use a bounded expiry, prevent another user from consuming the selection, and revalidate the item before acting. Proposed default expiry 5 minutes, configurable or documented. Selection is a design detail, not a user-agreed timeout.

## 7. Cards, charts and visual design

### 7.1 Market item card

Use native Fluxer Rich Embeds. English labels and item names. Include name, source-defined variant, category, icon (`thumbnail` if supported), current price in Div and Ex (or appropriate core quote), 6h/24h/7d percent changes, 7d low/high, numerical `Trade Volume` or `Listings`, current league, actual update/observation time, verified item-specific poe.ninja URL, warnings, and 7d chart. Use a linkable title where supported; otherwise a verified source/category link clearly labeled as such. Do not invent item URLs or icons.

Chart: server-generated PNG attached to a message and referenced from Embed image; target ~800×300 px. Prefer readable dark-theme-compatible styling, labeled axes and currency, dates in configured timezone, category accent, accessible contrast, and a clear latest point. History periods: 24h / 7d / 30d / league. Use real observations; for long periods aggregate deterministically (e.g. buckets with min/max/representative value) to keep rendering bounded, preserving source data and showing significant extremes; document aggregation. Represent gaps explicitly. If fewer than two observations exist, omit the chart and show price and `N/A` history where needed. On partial history, show available time span, not a fabricated full seven days. No separate HTTP image server by default. Generate in memory where practical; bound image size and resource use.

### 7.2 Status / freshness rules

| Condition | Display / behavior |
|---|---|
| Insufficient history | `N/A` for unavailable change; shorter actual chart if possible |
| Price older than configured 2h | `Stale data`, last known value and observation time |
| Low activity | `Low liquidity` / for listing counts an explicitly qualified low-listing warning |
| No credible estimate / activity evidence | `Insufficient market data` or activity `N/A`, as appropriate |
| Item absent from successful authoritative catalog | `Unavailable`, last known price and chart |
| Source outage | Last known value with source/staleness warning, not a false disappearance |
| Source/item returns | Restore current status automatically |

Manual queries and Chase never apply automatic-publication price/volume cutoffs to hide an item. Use numeric activity fields, not abstract Low/Medium/High grades. Warning thresholds may initially reuse category activity floors, but listing counts are only supply/estimate proxies, not proof of liquidity. Core Currency has no mandatory activity gate. If no valid price has ever existed, show no price rather than zero.

### 7.3 Embed conventions

| Category | Suggested accent (configurable) |
|---|---|
| Currency Exchange | `#D4AF37` |
| Currency Movers | `#64748B` |
| Socketables | `#8B5CF6` |
| Crafting Currency | `#3B82F6` |
| Lineage Supports | `#14B8A6` |
| Popular Uniques | `#EA8A35` |
| Boss Fragments | `#BE185D` |

Daily currency cards use inline fields; lists use compact aligned monospaced rows or equivalent. Market/Chase use inline stats, thumbnail and chart; alerts use event colors (green `#22C55E` for price rise, red `#EF4444` for fall, gray `#64748B` for info; mechanic activity can use a distinct purple accent). Yellow warnings and signed arrows/emoji convey direction; do not rely on arbitrary colored text fields unsupported by native embeds. Display `Div`, `Ex`, `N/A` consistently. No excessive decoration or fake rendering controls. Footer includes source and observation/update time; time format is English and configured timezone. Use truncation or multiple compliant messages only where API limits require it; never drop required facts silently. Prior discussion cited up to 25 fields and 10 embeds per message, but actual installed-server field, aggregate character, image and rate limits must be tested. Inline layout is responsive and cannot be guaranteed to match a mockup pixel-for-pixel.

## 8. Chase Items

Shared watchlist; initially empty. Default maximum ten active tracked variants per server, configurable. Every participant can add/remove any entry. No predefined targets or role restrictions. Allow any collected item including cheap items and tracked core rates. Different source-defined variants count separately; duplicate exact variant returns existing card link and does not reset initial price or date.

One long-lived bot message per entry, using Market template plus `Tracking active` / appropriate unavailable/stale status, added date, `Price when added`, and `Since added` (absolute and percent movement). Record the valid fresh price when added in a consistent denomination, using the appropriate quote unit for core rates. If the quote is unavailable at addition, the baseline stays `N/A` until the variant is removed and added again. No target-price or personal note feature.

Pinned index: one compact message in `#chase_items`, displays count/limit, item names/variants, current prices, Δ24h, and links to current cards. Empty index contains instructions for add/remove/list in `#market`. Update on addition/removal and every fresh hourly refresh; show statuses when unavailable. No need to scroll through all cards.

Hourly after fresh data, edit each card and replace its chart even if price is unchanged; update index. At default limit up to 11 normal edit operations per hourly cycle before retries/recovery. If no fresh data, retain previous chart and last price; update status when needed. Missing items remain tracked indefinitely; recovery resumes the same card. If the message is manually deleted, recreate it and update stored ID and index; if index deleted, recreate and pin. Restart must reconcile existing state without duplicates. Do not assume every API error is a missing message (distinguish 404, forbidden, outage, timeout). On `chase remove`, durably remove tracking intent, delete card, update index; a deletion failure is retried and must not resurrect the item. Market price history remains until league reset. Re-adding is a fresh entry with fresh baseline. DB is source of truth; remote messages are projections. Serialize or otherwise make competing add/remove/refresh/reset operations race-safe.

## 9. Alerts

Three types: Currency Rate, Item Price, Mechanic Activity (experimental). No generic group price alerts and no target price alerts. Price alerts in both directions across all automatic price categories; mechanic alerts for increasing activity only. Continuous 24/7 publication, no pings/mentions, no quiet hours, no delayed alerts. If item is tracked, include verified Chase message link where available; never suppress a valid signal just because card is missing.

### 9.1 Price-alert defaults

| Group | Min abs % over 6h | Min abs change (Div) | Cooldown |
|---|---:|---:|---|
| Core Currency | 10 | None (native quote) | 6h per rate |
| Currency Movers | 25 | 0.1 | 12h per item |
| Socketables | 25 | 0.5 | 12h |
| Crafting Currency | 25 | 0.1 | 12h |
| Lineage Supports | 20 | 1 | 12h |
| Popular Uniques | 20 | 2 | 12h |
| Boss Fragments | 20 | 0.5 | 12h |

Apply applicable minimum item price and activity eligibility from section 4.2, not Daily movement limits; Core Currency has no activity floor. Boss Fragments has no agreed absolute turnover floor: proposed initial policy is to restrict price alerts to the current top-five-by-turnover set or configure a separate floor after calibration; record decision before implementation. This is not a confirmed product requirement. Do not assume a hidden default. Require fresh data and two consecutive independent qualifying snapshots, same item and direction, using 6h comparisons at each observation. Reset pending confirmation on contradictory/nonqualifying or invalid observations. A failed source fetch never counts as a confirmation. Re-evaluate the latest state before publication. Persist confirmation and cooldown state across restarts. Alert includes name, category/type, previous/current price, signed 6h delta (%) and absolute amount where relevant, numerical activity, confirmation and timestamp. Use Market Impact Score for item prioritization; core rates can use absolute relative threshold exceedance (proposed), preserving clear rationale.

### 9.2 League Warmup

Automatic seven-day schedule from verified league start, measured in elapsed hours (proposed unambiguous interpretation of day boundaries):

| Phase | Age | Percent-threshold multiplier | Core rate alerts | Item price alerts | Mechanic alerts |
|---|---|---:|---|---|---|
| Launch | 0–<24h | ×2 | After sufficient history/confirmation | Off | Off |
| Early Economy | 24–<96h (days 2–4) | ×2 | On | On | Off |
| Stabilization | 96–<168h (days 5–7) | ×1.5 | On | On | Off |
| Established | ≥168h (day 8 onward) | ×1 | On | On | Eligible if enabled and history is adequate |

Multiplier applies to percentage thresholds only, not price floors, absolute movement or activity. Daily, collection, Market and Chase remain active throughout. Show phase and league day in Daily during warmup; no fake change if history is not yet available. Configure phase durations/multipliers and warmup enablement. If Warmup is enabled and the start is unknown, omit the phase and suppress alerts until the start is verified. Keep data collection, Daily, Market and Chase available. Do not manufacture history or send retrospective alerts when transitioning phases. Defaults require operational calibration.

### 9.3 Mechanic Activity Alerts

Implement this experimental module in 0.4.0 with publication disabled by default. Review test feedback and verify provider turnover semantics and coverage before enabling it. Its scope is increases in trading activity for concrete farming mechanics. Proposed membership, subject to source verification and current league content:

| Mechanic | Candidate groups/items |
|---|---|
| Breach | Breach Splinters, Breachstones, Catalysts |
| Ritual | Omens, Ritual boss-access items |
| Delirium | Liquid Emotions, Simulacrum Splinters |
| Expedition | Logbooks, Verisium, Alloys, Flux |
| Abyss | Abyssal Bones and verified associated materials |
| Essence | Essences |
| Bossing | Boss Fragments |

Membership may overlap Daily groups; deduplicate item IDs within each mechanic. Validate actual data coverage; avoid interpreting missing members as zero volume. Working defaults: total monetary turnover ≥50% above median baseline from previous seven days; ≥40% of comparable eligible members with increased turnover; minimum three active comparable members; two fresh confirmations; 24h cooldown per mechanic; enable no earlier than league day 8. Define the active set, baseline/current comparison, data coverage threshold and minimum baseline observations in a tested algorithm; the exact coverage and baseline sampling rules are not agreed. Proposed baseline: median of comparable historical hourly turnover observations of a fixed eligible cohort; do not sum overlapping rolling turnover samples as if independent. Compare consistent units/windows. Skip when baseline is missing/zero or coverage insufficient; if membership changes materially, compare only defensible cohorts. Establish the provider aggregation semantics before enabling in production. Add configuration switch; experimental status does not authorize emitting unverified signals.

Distinguish increased monetary turnover from increased units traded. Price appreciation alone can inflate monetary turnover. If source provides valid traded quantity, use it for context; otherwise label a volume/price-derived quantity proxy clearly only if justified by units and sampling windows. Do not represent a heuristic as actual trades or demand. At minimum include price changes for leading items and explain that this is a turnover signal, not proof of higher farm profit. Alert card: mechanic name, current turnover, change vs baseline, active/eligible member count, leading items (volume change and price change), baseline/time period and source status; include a bounded activity history chart where feasible using the shared rendering pipeline. No falling-activity alerts.

### 9.4 Delivery and quotas

Use separate daily message budgets for Currency Rate (3), Item Price (5) and Mechanic Activity (2 when enabled). The initial maximum is eight alerts per local calendar day in the configured timezone. Group simultaneous qualifying signals of the same type into one message with multiple embeds, subject to verified API limits. Each message consumes one slot. Rank and limit the included signals as needed. Skip signals that exceed the quota and evaluate the market again on the next normal cycle.

Before POST, atomically reserve one quota slot for the message and reserve the included signals against repeat sends. A confirmed send commits the usage and cooldowns. A definite rejection releases the reservations or reuses them for a bounded retry of the same send. Record an ambiguous outcome as `unknown` and keep reservations during reconciliation. If the outcome remains unresolved, retain the quota reservation through the local quota day and the signal reservations through the applicable cooldowns from the send attempt. Keep `unknown` distinct from confirmed delivery and persist these records across restarts.

Respect retry-after and API limits. When delivery is unavailable, keep collecting data and log the failure. On startup evaluate fresh signals only. Document the retry window and cross-category priority policy.

## 10. Fluxer integration and message retention

One bot identity for every channel, Bot REST API and Gateway (for text commands). No webhook transport or separate retention bot. Use configurable self-hosted base URL, discover/validate API version and gateway endpoint as documented, and support reconnect/resume/backoff. Verify installed-version permissions and gateway events/intents. The bot needs channel visibility, send and embed rights, attachment uploads, access to its own message edits and deletions, and pin rights in Chase. Verify `READ_MESSAGE_HISTORY` in channels where the bot reconciles messages. Fluxer can return `404 UNKNOWN_MESSAGE` for messages outside the visible history, so confirm that the message is absent before recreating a card or index. Do not request Administrator unless independently required by a documented, approved deployment decision. Prevent mentions from user-derived content. Keep token in environment (`FLUXER_BOT_TOKEN`), not committed YAML or logs.

Expected message-edit operation: PATCH message endpoint with multipart attachment upload and replacement attachment array; exact route prefix, payload, retained/new attachment IDs and image reference format must be verified. Preserve message ID on update. Handle API rate limits centrally, including route-specific headers and retry-after; do not rely on an unverified hardcoded rate limit. Use a durable journal for bot-owned messages, IDs, destination and creation/delivery time. Use a durable delivery identity for each send. When the installed Fluxer version's [nonce deduplication](https://docs.fluxer.com/http-api/messages/#create-message) is verified, reuse the same nonce in the same channel within the verified deduplication window. The public documentation specifies five minutes. Reconcile outside that window using a deterministic identifier available on retrieved bot-owned messages and a bounded search. Keep the outcome `unknown` when the result cannot be established. Retry an ambiguous POST only with verified deduplication or definitive evidence that it did not create a message, and only while the original delivery is still eligible. Exactly-once delivery cannot be promised if platform primitives are insufficient; explain tested guarantees and residual risks.

Retention: Daily 3 days, Alerts 3 days, Market bot responses 24h, Chase active cards/index unlimited. All configurable. Check hourly and delete only known bot-owned messages past expiry. Preserve unrelated bot and channel content. Protect active cards and pinned index; removed/old-league Chase entries are explicit lifecycle deletions, not TTL. Treat confirmed absence as already gone and retry transient failures without losing journal state. No retention-induced deletion of SQLite price history. At league change remove previous Daily/Alerts and Chase cards as specified above.

Delete a recognized user-authored `!poe` command in `#market` after Fluxer confirms delivery of its complete response. Preserve the command if delivery failed or remains ambiguous. Scope `MANAGE_MESSAGES` to `#market` for this operation. Preserve other user messages.

### Attachment storage release gate

Replacing an attachment in an edited message is expected to work, but physical cleanup of replaced PNGs and behavior of explicit attachment DELETE are **not verified on target self-hosted Fluxer**. API docs alone are insufficient. Perform the following integration test in a disposable channel on a representative installed version, with authorized storage inspection:

1. Record storage baseline, create a PNG card, record message and attachment IDs and object keys/metrics.
2. Replace chart 100 times via the intended PATCH path, verify unchanged message ID, valid latest chart and absence of old attachments from message. Measure object counts/bytes after any documented GC/cache delay.
3. Delete message and verify last attachment cleanup; distinguish original storage objects, thumbnails and cache; record version, backend, timing and results.
4. If PATCH leaves physical files, test supported explicit attachment deletion and safe replacement ordering including failure/restart cases. Avoid deleting the only valid chart before a replacement without a recovery plan. Do not directly delete arbitrary files from Fluxer storage.
5. If neither mechanism is safe, propose bounded alternative (e.g. reduce chart refresh frequency while retaining hourly stats, or another supported lifecycle design); obtain approval if it changes agreed behavior. Do not release unbounded hourly upload accumulation as if solved.

At ten cards/hour, 120 days × 24 × 10 = 28,800 replacement uploads; at 50–100 KB each this is ~1.44–2.88 GB if originals accumulate, excluding other messages/cache. Verify retention deletion also reclaims old Market graph attachments. If live access is unavailable, mark the release gate blocked; mocks cannot prove physical deletion.

## 11. Configuration and operation

Validated centralized configuration; use current project's conventions where compatible. Example below is a proposed shape, not an existing file or final schema:

```yaml
fluxer:
  api_url: https://fluxer.example.com/api
  channels:
    daily: "CHANNEL_ID"
    alerts: "CHANNEL_ID"
    market: "CHANNEL_ID"
    chase_items: "CHANNEL_ID"
market:
  poll_interval_minutes: 60
  max_age_hours: 2
  timezone: Europe/Riga
  league_start_by_id: {} # Optional mapping from an exact league ID to its UTC start
daily:
  time: "09:00"
  enabled: true
chase:
  max_items: 10
  refresh_interval_minutes: 60
history:
  retention: current_league
ranking:
  weights: {percent: 0.40, absolute: 0.35, activity: 0.25}
alerts:
  compare_hours: 6
  confirmations: 2
  quotas: {currency: 3, item: 5, mechanic: 2}
  cooldown_hours: {currency: 6, item: 12, mechanic: 24}
  mechanic_activity:
    enabled: false
    increase_percent: 50
    member_share_percent: 40
    min_members: 3
    baseline_days: 7
league_warmup:
  enabled: true
  launch_hours: 24
  early_until_hours: 96
  stabilization_until_hours: 168
  multipliers: {launch: 2, early: 2, stabilization: 1.5, established: 1}
retention:
  daily_hours: 72
  alerts_hours: 72
  market_hours: 24
  cleanup_interval_minutes: 60
```

Add all category-level Daily/alert thresholds, limits, optional subcategory overrides, mechanic mappings, enable/disable controls, colors, retry/freshness policy and other documented parameters to actual validated config. Keep Mechanic Activity disabled in the initial deployment. Document diagnostics and the criteria for enabling it after test feedback and verification of turnover semantics and coverage. Secrets via environment. Do not change defaults to make tests pass. Document all supported configuration keys and example values.

Operational requirements: single application container with persistent volume; healthcheck; graceful shutdown; robust restarts; bounded concurrency/retries; structured logs with component/source/league/item/message context without secrets; diagnostics for version, config validation, coverage/freshness, league phase, DB/storage usage, delivery/retention/watchlist status. Preserve existing CLI conventions when practical; exact diagnostic command names are not mandated. Health should distinguish process/database failure from degraded external sources so a transient API outage does not create a restart loop. Provide Docker/Compose and setup instructions for bot token, permissions and channels. No automatic external notifications for operational failures beyond specified Daily notices.

## 12. Acceptance and open integration decisions

Implementation is accepted only when all required Roadmap milestones pass, with verified integration gates and documented limitations. Tests include source normalization/variant collisions, price conversions, missing/stale history, DST and league rollover, ranking/eligibility, warmup boundaries, confirmations/cooldowns/quotas, partial source availability, transport failures, command disambiguation, concurrent Chase updates/removal, restart/reconciliation, retention isolation and physical attachment cleanup.

Separate product decisions from unresolved implementation details:

| Item | Status |
|---|---|
| poe.ninja endpoints, identities, coverage, core item IDs | Verified against public responses on 2026-11-30; see the [source contract](integrations/POE_NINJA.md). |
| League selection and start time | Selection by provider league ID is verified. poe.ninja does not return a start time; exact-ID UTC configuration is supported. Automatic start-time discovery remains unresolved. |
| Turnover and listing semantics | Turnover denomination and listing-count meaning are verified. The aggregation window and overlap semantics remain unknown; this blocks live Mechanic Activity. |
| Fluxer Gateway, REST, permissions, and payload limits | Verified on build `2026.1130.3209`; recheck after server upgrades. See the [integration guide](integrations/FLUXER.md) and [verification record](verification/2026-11-30-fluxer.md). |
| Physical attachment reclamation | Not verified. Remains a hard M9/release gate; an HTTP success is not proof of storage cleanup. |
| Numerical thresholds and score weights | Configurable initial defaults; calibration on a longer real market series remains open. |
| Ranking normalization and historical matching tolerance | Implemented and recorded in [analytics decisions](decisions/MARKET_ANALYTICS.md). Cross-group alert ordering is for M7. |
| Currency Movers Daily floors and Boss Fragment alert floor | Currency Movers uses the documented provisional defaults. Boss Fragment alert eligibility remains unresolved for M7. |
| Mechanic cohort and coverage rules | Unresolved; define and validate in M8 before enabling publication. |
| Delivery retry, catch-up, and ambiguous POST recovery | Bounded behavior is implemented and documented; platform guarantees remain limited to tested nonce and history behavior. |
| SQLite footprint and reclamation | Benchmarked on local WSL ext4; results are historical and hardware-dependent. See [M1 verification](verification/M1-market-data.md). |

The [roadmap](ROADMAP.md) defines sequencing and gates. [AGENTS.md](../AGENTS.md) defines repository development and documentation rules.
