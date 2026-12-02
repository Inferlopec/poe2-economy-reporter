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
| `#alerts` | Confirmed exceptional currency-rate and item-price moves |
| `#market` | Commands, search, item cards, history and watchlist management |
| `#chase_items` | One persistent message per tracked variant and one pinned index |

Scope exclusions: Gryt support, webhooks, migration of prior deployment state or configuration, multiple simultaneous leagues, archival of prior leagues, target prices, personal notifications, curator roles, generic category price-trend alerts, custom valuation of equipment rolls/corruptions, Russian localization, web dashboard, and Mechanic Activity alerts.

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

Show current exchange rate, 24h and 7d change; never exclude these six from display because of low turnover. Use native quote units for each rate and their history; do not show Divine/Divine as a meaningful change. For the four Exalted-quoted non-Divine core currencies (`Chaos Orb`, `Perfect Chaos Orb`, `Perfect Exalted Orb`, `Orb of Annulment`), display the observation-time Divine equivalent in parentheses alongside the Exalted quote when the valid Divine value is at least `1 Div`, while keeping Exalted as the canonical unit for changes, history, charts, Chase baselines, and alerts. Verify exact source names/IDs. Missing entries remain visible with an appropriate unavailable status. `!poe rates` shows the same core rates.

### 2.3 Source contracts and integrity

- Fetch market data in UTC-hour collection windows. Use the provider-wide pacing, retry, timeout, 429 cooldown and 403 blocked-state safeguards in section 2.4. A Fluxer outage must not prevent collection or persistence.
- Normalize stable source identity, league, variant, name, category, price, price denomination, optional icon and source URL, observation timestamp, source/fetch timestamps and activity metric. Validate types and units before storing or comparing.
- Expected exchange-market activity field: `volumePrimaryValue` (money turnover in the source primary currency); expected item-market activity field: `listingCount` (number of listings). These are working assumptions from the discussion, not verified contracts for every endpoint. Confirm the currency, aggregation window, availability and scope. Convert to Div only if a trustworthy rate is available. Do not label turnover as number of transactions or listings as sales/demand. Do not assume turnover is daily or hourly without evidence.
- Store the metric kind, unit and raw value as appropriate. Display `Trade Volume` in Div for confirmed exchange-market turnover, `Listings` as a count for unique items. Show `N/A` if unavailable; no fabricated zero. Do not mix these units in a single activity ranking.
- Source failures or invalid/incomplete payloads must not be interpreted as item disappearance, a zero price, a reset of turnover, or a new league. Only a successful authoritative observation can establish unavailability.
- Source-defined variant IDs and URLs must be validated. Use a stable composite identity if provider IDs are not globally unique; names alone are not sufficient. No cross-variant or cross-league joins.
- Use UTC internally, with timezone-aware display/scheduling in `Europe/Riga`. Keep the original observation time, last content change, last successful check, effective freshness time, and message update time distinct.

### 2.4 poe.ninja request policy and local history

Use only the documented public poe.ninja economy endpoints described in the [integration contract](integrations/POE_NINJA.md). Apply the following project safeguards across league discovery and every configured overview request:

- Collection is organized into UTC-hour windows. Request starts are serial, with at most one request in flight and at least two seconds between starts across all endpoints. On process startup, wait a uniformly selected 0–60 seconds before collection.
- A request has a 20-second timeout. Retry one transient connection or server failure once after five seconds, subject to the same global request spacing and active collection window.
- On HTTP 429, stop the current provider collection cycle, honor a valid `Retry-After` delta-seconds or HTTP-date, or use a five-minute fallback. Persist the provider-wide cooldown so a restart cannot bypass it; resume only when eligible and do not duplicate completed source polls or ingest a response outside its UTC-hour window.
- On HTTP 403, stop all poe.ninja requests and persist a blocked state across restarts. Do not retry around or bypass the restriction. An operator must stop the collector, explicitly clear the block with `market-status --clear-provider-block` on the same database, then start it again.
- These numbers are application safeguards, not numerical limits published by poe.ninja. A provider response may impose a longer wait. Keep conditional caching (`ETag` / `If-None-Match`) and obey `Cache-Control`, `Age`, and valid HTTP 304 responses; do not add cache-busting parameters or headers.
- Cache permission and HTTP cache lifetime govern revalidation behavior. They do not establish the terms for retaining historical market observations. Keep history local to the current league; do not add a public market-data API or database/history distribution feature without reviewing the applicable provider terms.

Expose provider request counts, response classes, retries, cooldown/blocked state and the next eligible collection time through `market-status`. Retain only bounded diagnostic counters and metadata, not full HTTP bodies. Market, Chase, Daily and Alerts consume locally collected data and must not trigger upstream polling in response to user activity.

## 3. Persistence and league lifecycle

Use SQLite in a persistent Docker volume. Preserve the full hourly history of every collected item during the current league, including eligible unchanged checks linked to their stored snapshot. Do not copy item rows or rates for unchanged checks. At ~5,000 items and 120 days the rough estimate is 14.4 million observations and ~2 GB including indexes/reserve; this is only an estimate and must be measured with the actual schema. Avoid duplicating item metadata per observation. Do not introduce external infrastructure by default.

Logical entities (not a mandated physical schema): current league and its selection time, catalog/variants, price/activity observations and exchange rates, source health, alert confirmation/cooldown and quota state, Daily delivery records, message delivery/reconciliation state, Chase entries with initial price and message IDs, pinned index ID, retained-message journal, schema version. Use indexes for item/time queries and uniqueness for idempotent collection/delivery. Store sufficient provenance to audit comparisons. Transactions protect state transitions; maintain bounded WAL/checkpoint behavior and monitor actual disk use.

Automatically select one current trade league using the first entry of the validated `GET /poe2/api/economy/leagues` response. Both `/exchange/current/overview` and `/stash/current/item/overview` require the selected `id` as the `league` query parameter. Trigger rollover only when valid discovery identifies a different eligible trade league. Retain the last verified selection on fetch or validation failure and wait for valid discovery on first startup. An empty or ambiguous response, or an ineligible first entry such as Standard or Hardcore, cannot trigger rollover. [poe.ninja API reference](https://poe.ninja/docs/api)

Record the UTC selection time with the current league when the collector first selects it from valid discovery. Preserve that time across later responses for the same league and across restarts. See [League Warmup](#92-league-warmup) for how M7 uses it.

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

Percent change = 100 × (current − reference) / reference; absolute change = current − reference. Use unrounded values, positive finite reference prices, and a documented maximum tolerance around target observation times. Use observations and valid unchanged checks as dated evidence. Anchor comparisons to the current evidence time and return `0%` when a valid baseline has the same price. Return `N/A` when no valid baseline exists within the existing tolerance. A historical point must have been valid at its own time. Missing, stale, and failed intervals remain gaps. Keep 6h, 24h, 7d and optional 30d/league history accessible. Use valid priced evidence for the last seven days’ min/max and label shorter coverage when applicable.

Freshness default: maximum 2 hours, configurable. Use the age of the latest usable market evidence. Valid HTTP 304 responses and identical HTTP 200 market content can refresh an existing snapshot without changing its original observation time. Account for HTTP cache age when determining effective freshness. Failed requests, stale cache responses, and a check served from an earlier hour cannot fill missing hourly coverage. See the [provider integration contract](integrations/POE_NINJA.md#collection-and-persistence) for timestamp fallbacks and cache handling.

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

Currency Exchange: six fixed rates with Δ24h and Δ7d. Movers: rows in `% change | price | item` layout, explicit Div unit, separate gainers/losers. Boss Fragments: five highest-turnover items with current price and Δ24h; show turnover when space permits so the selection is intelligible. Use separate category colors; avoid artificially filling a list. Empty healthy categories show `No significant market movements`; do not confuse this with missing history or source failure. Include league, period, observation/update time, source status and the [Warmup status](#92-league-warmup) during Warmup.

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

Chart: server-generated PNG in the same message; target ~800×300 px. Market references the PNG from the embed image. Chase uses an ordinary attachment alongside the embed and prints the tracked item name and variant on the graph. Prefer readable dark-theme-compatible styling, labeled axes and currency, dates in configured timezone, category accent, accessible contrast, and a clear latest point. History periods: 24h / 7d / 30d / league. Use observations and confirmed unchanged prices; for long periods aggregate deterministically (e.g. buckets with min/max/representative value) to keep rendering bounded, preserving source data and showing significant extremes; document aggregation. Represent gaps explicitly. If fewer than two distinct priced evidence times exist, omit the chart and show price and `N/A` history where needed. On partial history, show available time span, not a fabricated full seven days. No separate HTTP image server by default. Generate in memory where practical; bound image size and resource use.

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

Daily currency cards use inline fields; lists use compact aligned monospaced rows or equivalent. Market/Chase use inline stats, thumbnail and chart; alerts use event colors (green `#22C55E` for price rise, red `#EF4444` for fall, gray `#64748B` for info). Yellow warnings and signed arrows/emoji convey direction; do not rely on arbitrary colored text fields unsupported by native embeds. Display `Div`, `Ex`, `N/A` consistently. No excessive decoration or fake rendering controls. Footer includes source and observation/update time; time format is English and configured timezone. Use truncation or multiple compliant messages only where API limits require it; never drop required facts silently. Prior discussion cited up to 25 fields and 10 embeds per message, but actual installed-server field, aggregate character, image and rate limits must be tested. Inline layout is responsive and cannot be guaranteed to match a mockup pixel-for-pixel.

## 8. Chase Items

Shared watchlist; initially empty. Default maximum ten active tracked variants per server, configurable. Every participant can add/remove any entry. No predefined targets or role restrictions. Allow any collected item including cheap items and tracked core rates. Different source-defined variants count separately; duplicate exact variant returns existing card link and does not reset initial price or date.

One long-lived bot message per entry, using Market template plus `Tracking active` / appropriate unavailable/stale status, added date, `Price when added`, and `Since added` (absolute and percent movement). Record the valid fresh price when added in a consistent denomination, using the appropriate quote unit for core rates. If the quote is unavailable at addition, the baseline stays `N/A` until the variant is removed and added again. No target-price or personal note feature.

Pinned index: one compact message in `#chase_items`, displays count/limit, item names/variants, current prices, Δ24h, and links to current cards. Empty index contains instructions for add/remove/list in `#market`. Update on addition/removal and every fresh hourly refresh; show statuses when unavailable. No need to scroll through all cards.

Hourly after fresh data, edit each card and replace its chart even if price is unchanged; update index. At default limit up to 11 normal message edits per hourly cycle before retries and recovery, plus deletion of each superseded Chase PNG. Keep the previous attachment in the PATCH while uploading the new PNG. Confirm both attachments before explicitly deleting the old one. Resume pending cleanup after restart. If no fresh data, retain previous chart and last price; update status when needed. Missing items remain tracked indefinitely; recovery resumes the same card. If the message is manually deleted, recreate it and update stored ID and index; if index deleted, recreate and pin. Restart must reconcile existing state without duplicates. Do not assume every API error is a missing message (distinguish 404, forbidden, outage, timeout). On `chase remove`, durably remove tracking intent, delete card, update index; a deletion failure is retried and must not resurrect the item. Market price history remains until league reset. Re-adding is a fresh entry with fresh baseline. DB is source of truth; remote messages are projections. Serialize or otherwise make competing add/remove/refresh/reset operations race-safe.

## 9. Alerts

Currency Rate and Item Price alerts cover moves in both directions across all automatic price categories. Continuous 24/7 publication, no pings/mentions, no quiet hours, no delayed alerts. If item is tracked, include verified Chase message link where available; never suppress a valid signal just because card is missing.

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

Apply applicable minimum item price and activity eligibility from section 4.2, not Daily movement limits; Core Currency has no activity floor. Boss Fragment price alerts are eligible only for the current top five by valid turnover, with a separately configurable limit for alerts and no absolute turnover floor. Require fresh data and two consecutive independent qualifying snapshots, same item and direction, using 6h comparisons at each observation. Reset pending confirmation on contradictory/nonqualifying or invalid observations. A failed source fetch or unchanged check cannot independently qualify or confirm a movement. A valid unchanged point can provide a historical baseline for an independent observation. Re-evaluate the latest state before publication. Persist confirmation and cooldown state across restarts. Alert includes name, category/type, previous/current price, signed 6h delta (%) and absolute amount where relevant, numerical activity, confirmation and timestamp. Use Market Impact Score for item prioritization and relative threshold exceedance for core rates.

### 9.2 League Warmup

By default, Warmup runs for seven days from the persisted league selection time, including on an installation that first selects a league already in progress.

With Warmup enabled, `league_warmup.skip_for_league_id` skips it for the exact provider ID in `market-status` under `league.id`. The exception applies to both new and existing databases and is reported as `warmup.state: skipped`. Base alert thresholds, history and confirmation requirements apply throughout the exception. When valid discovery selects a different league, Warmup starts at Launch with the new selection time.

| Phase | Age | Percent-threshold multiplier | Core rate alerts | Item price alerts |
|---|---|---:|---|---|
| Launch | 0–<48h (days 1–2) | ×2 | After sufficient history/confirmation | Off |
| Early Economy | 48–<96h (days 3–4) | ×2 | On | On |
| Stabilization | 96–<168h (days 5–7) | ×1.5 | On | On |
| Established | ≥168h (day 8 onward) | ×1 | On | On |

Multiplier applies to percentage thresholds only, not price floors, absolute movement or activity. Daily, collection, Market and Chase remain active throughout. Show the phase and day since selection in Daily during Warmup. Configure phase durations/multipliers and Warmup enablement. If the collector has yet to select a league, alert evaluation waits for valid discovery. Do not manufacture history or send retrospective alerts when transitioning phases. Defaults require operational calibration.

The Launch phase pauses item alerts while players are likely to be focused on the campaign. Historical coverage was insufficient to assess the quality of item alerts immediately after Launch. Review the first signals using the [M7 calibration check](ROADMAP.md#m7--market-alerts).

### 9.3 Mechanic Activity Alerts

See the [deferred M8 milestone](ROADMAP.md#m8--mechanic-activity) for the proposal.

### 9.4 Delivery and quotas

Use separate daily message budgets for Currency Rate (3) and Item Price (5). The default maximum is eight messages per local calendar day in the configured timezone. Group simultaneous qualifying signals of the same type into one message with multiple embeds, subject to verified API limits. Each message consumes one slot. Rank and limit the included signals as needed. Skip signals that exceed the quota and evaluate the market again on the next normal cycle.

Before POST, atomically reserve one quota slot for the message and reserve the included signals against repeat sends. A confirmed send commits the usage and cooldowns. A definite rejection releases the reservations or reuses them for a bounded retry of the same send. Record an ambiguous outcome as `unknown` and keep reservations during reconciliation. If the outcome remains unresolved, retain the quota reservation through the local quota day and the signal reservations through the applicable cooldowns from the send attempt. Keep `unknown` distinct from confirmed delivery and persist these records across restarts.

Respect retry-after and API limits. When delivery is unavailable, keep collecting data and log the failure. On startup evaluate fresh signals only. Document the retry window and cross-category priority policy.

## 10. Fluxer integration and message retention

One bot identity for every channel, Bot REST API and Gateway (for text commands). No webhook transport or separate retention bot. Use configurable self-hosted base URL, discover/validate API version and gateway endpoint as documented, and support reconnect/resume/backoff. Verify installed-version permissions and gateway events/intents. The bot needs channel visibility, send and embed rights, attachment uploads, access to its own message edits and deletions, and pin rights in Market and Chase. Verify `READ_MESSAGE_HISTORY` in channels where the bot reconciles messages. Fluxer can return `404 UNKNOWN_MESSAGE` for messages outside the visible history, so confirm that the message is absent before recreating a persistent message. Do not request Administrator unless independently required by a documented, approved deployment decision. Prevent mentions from user-derived content. Keep token in environment (`FLUXER_BOT_TOKEN`), not committed YAML or logs.

Maintain one bot-owned pinned welcome message in the configured Market channel. Describe the bot's features and give an example for every Market command, including the Chase subcommands. Edit the same message when the content changes, restore its pin if removed, and recreate it after confirmed deletion. Preserve it through restarts, retention passes and league rollover.

Preserve the Chase message ID on update. Upload the new chart as an ordinary attachment, keep the old chart attached until authenticated readback confirms the new one, then delete the old attachment explicitly. See the [Fluxer integration contract](integrations/FLUXER.md) for the verified requests.

Handle API rate limits centrally, including route-specific headers and retry-after. Use a durable journal for bot-owned messages, IDs, destination and creation/delivery time. Use a durable delivery identity for each send. When nonce deduplication is verified on the installed Fluxer version, reuse the same nonce in the same channel within the verified window. The public documentation specifies five minutes. Reconcile outside that window using a deterministic identifier available on retrieved bot-owned messages and a bounded search. Keep the outcome `unknown` when the result cannot be established. Retry an ambiguous POST only with verified deduplication or definitive evidence that it did not create a message, and only while the original delivery is still eligible. Delivery guarantees depend on the verified deduplication window and the messages visible in bounded history. [Fluxer nonce contract](https://docs.fluxer.com/http-api/messages/#create-message)

Retention: Daily 3 days, Alerts 3 days, Market bot responses 24h, Chase active cards/index unlimited. All configurable. Check hourly and delete only known bot-owned messages past expiry. Preserve unrelated bot and channel content. Protect active cards and pinned index; removed/old-league Chase entries are explicit lifecycle deletions, not TTL. Treat confirmed absence as already gone and retry transient failures without losing journal state. No retention-induced deletion of SQLite price history. At league change remove previous Daily/Alerts and Chase cards as specified above.

Delete a user-authored command with the exact `!poe` prefix in `#market` after Fluxer confirms delivery of its complete response. This includes error responses for unknown commands, unknown subcommands and invalid arguments. Preserve the command if delivery failed or remains ambiguous. Scope `MANAGE_MESSAGES` to `#market` for this operation. Preserve other user messages, including prose that mentions `!poe` in the middle and messages with a different prefix.

### Attachment storage release gate

Validate physical cleanup of replaced PNGs and explicit attachment DELETE on the target self-hosted Fluxer. Use a disposable channel on a representative installed version with authorized storage inspection:

1. Record storage baseline, create a PNG card, record message and attachment IDs and object keys/metrics.
2. Replace chart 100 times via the intended PATCH path, verify unchanged message ID, valid latest chart and absence of old attachments from message. Measure object counts/bytes after any documented GC/cache delay.
3. Delete message and verify last attachment cleanup; distinguish original storage objects, thumbnails and cache; record version, backend, timing and results.
4. If PATCH leaves physical files, test supported explicit attachment deletion and safe replacement ordering including failure/restart cases. Avoid deleting the only valid chart before a replacement without a recovery plan. Do not directly delete arbitrary files from Fluxer storage.
5. If neither mechanism is safe, propose bounded alternative (e.g. reduce chart refresh frequency while retaining hourly stats, or another supported lifecycle design); obtain approval if it changes agreed behavior. Do not release unbounded hourly upload accumulation as if solved.

At ten cards/hour, 120 days × 24 × 10 = 28,800 replacement uploads; at 50–100 KB each this is ~1.44–2.88 GB if originals accumulate, excluding other messages/cache. Verify retention deletion also reclaims old Market graph attachments. If live access is unavailable, mark the release gate blocked; mocks cannot prove physical deletion.

## 11. Configuration and operation

Validate configuration centrally. The [environment template](../.env.example) defines the Fluxer connection settings, bot token and channel IDs. The [market configuration example](../config.market.example.yaml) defines non-secret settings for source coverage and freshness, Daily, ranking, Chase, price alerts, Warmup and retention. Keep credentials in the environment. The [installation guide](INSTALLATION.md) covers configuration validation and diagnostics.

Operational requirements: single application container with persistent volume; healthcheck; graceful shutdown; robust restarts; bounded concurrency/retries; structured logs with component/source/league/item/message context without secrets; diagnostics for version, config validation, coverage/freshness, league phase, DB/storage usage, delivery/retention/watchlist status, and local read-only aggregated calibration summaries (`calibration-report`) without exporting raw history. Preserve existing CLI conventions when practical; exact diagnostic command names are not mandated. Health should distinguish process/database failure from degraded external sources so a transient API outage does not create a restart loop. Provide Docker/Compose and setup instructions for bot token, permissions and channels. No automatic external notifications for operational failures beyond specified Daily notices.

## 12. Acceptance and open integration decisions

Implementation is accepted only when all required Roadmap milestones pass, with verified integration gates and documented limitations. Tests include source normalization/variant collisions, price conversions, missing/stale history, DST and league rollover, ranking/eligibility, warmup boundaries, confirmations/cooldowns/quotas, partial source availability, transport failures, command disambiguation, concurrent Chase updates/removal, restart/reconciliation, retention isolation and physical attachment cleanup.

Separate product decisions from unresolved implementation details:

| Item | Status |
|---|---|
| poe.ninja endpoints, identities, coverage, core item IDs | Verified against public responses on 2026-11-30; see the [source contract](integrations/POE_NINJA.md). |
| League selection and Warmup | Selection by provider league ID is verified. M7 uses the [persisted selection time](#92-league-warmup) for Warmup. |
| Turnover and listing semantics | Turnover denomination and listing-count meaning are verified. See the [source contract](integrations/POE_NINJA.md) for unresolved aggregation details. |
| Fluxer Gateway, REST, permissions, and payload limits | Verified on build `2026.1130.3209`; recheck after server upgrades. See the [integration guide](integrations/FLUXER.md) and [verification record](verification/2026-11-30-fluxer.md). |
| Physical attachment reclamation | Verified for ordinary Chase PNG attachments on the target build. See the [M9 verification record](verification/2026-12-01-lifecycle-retention.md#retain-then-delete-follow-up). |
| Numerical thresholds and score weights | Configurable initial defaults; calibration on a longer real market series remains open. |
| Ranking normalization and historical matching tolerance | Recorded in [analytics decisions](decisions/MARKET_ANALYTICS.md), with cross-group ordering in [alert decisions](decisions/MARKET_ALERTS.md). |
| Currency Movers Daily floors and Boss Fragment alert eligibility | Currency Movers uses the documented provisional defaults. Boss Fragments use the [turnover shortlist](#91-price-alert-defaults). |
| Delivery retry, catch-up, and ambiguous POST recovery | Bounded behavior is implemented and documented; platform guarantees remain limited to tested nonce and history behavior. |
| SQLite footprint and reclamation | See the [M9 reset and refill benchmark](verification/2026-12-01-lifecycle-retention.md#sqlite-storage). |

The [roadmap](ROADMAP.md) defines sequencing and gates. [AGENTS.md](../AGENTS.md) defines repository development and documentation rules.
