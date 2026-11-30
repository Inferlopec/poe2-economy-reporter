# PoE2 Economy Reporter

PoE2 Economy Reporter 0.4.0 is planned as a self-hosted TypeScript service for tracking the current Path of Exile 2 trade league in Fluxer. It uses hourly poe.ninja observations, a single bot and a persistent SQLite database.

| Channel | Purpose |
| --- | --- |
| `#daily` | Scheduled currency rates and market movements |
| `#alerts` | Confirmed currency and item price alerts |
| `#market` | Item lookup, price history and watchlist commands |
| `#chase_items` | One updated card per tracked item variant and a pinned index |

See the [specification](SPECIFICATION.md) for product behavior and the [roadmap](ROADMAP.md) for implementation milestones and verification gates. Repository development instructions are in [AGENTS.md](AGENTS.md).

## Fluxer bot, Market commands and Daily reports

The price collector and Fluxer bot share one process and one SQLite volume. The bot handles Market commands in the configured command channel and publishes the Daily report to the configured Daily channel.

1. Add a bot to your community. In both channels, allow `VIEW_CHANNEL`, `SEND_MESSAGES`, `EMBED_LINKS` and `READ_MESSAGE_HISTORY`. In the Market channel allow `ATTACH_FILES` for chart uploads. The pin probe also needs `PIN_MESSAGES` in its test channel. See the [Fluxer permission reference](https://docs.fluxer.com/http-api/permissions/).
2. Copy [.env.example](.env.example) to `.env`. Set `FLUXER_API_URL` to `endpoints.api_public` from your instance's `/.well-known/fluxer` JSON. Set the bot token, community ID, command channel ID and `FLUXER_DAILY_CHANNEL_ID`. Set `FLUXER_WEB_URL` if the web client uses a separate origin. Leave `FLUXER_NONCE_VERIFIED_VERSION` unset while deduplication is being verified.
3. Run the checkout with the dedicated Fluxer Compose project and volume.

   ```sh
   docker compose up -d --build
   docker compose logs -f reporter
   docker compose exec reporter node dist/cli.js market-status
   ```

For a local Node 24 run, use `npm ci` and `npm run build`. Run `node --env-file=.env dist/cli.js check` to validate configuration offline, then run `node --env-file=.env dist/cli.js start`. A Gateway outage is reported in the logs while the collector keeps running. Docker health reports whether the application can read its database.

[FLUXER_INTEGRATION.md](FLUXER_INTEGRATION.md) records the tested contract, delivery behavior and the disposable-channel test procedure.

Daily runs at 09:00 Europe/Riga by default. It publishes Currency Overview, Crafting & Upgrades, and Equipment & Bossing with up to 57 rows. The report identifies stale or unavailable data and sends a single failure notice when no source can provide fresh data. The scheduler captures the available data at the first eligible tick and stores the report before contacting Fluxer. Source recovery never triggers a new report for that day.

Copy [config.market.example.yaml](config.market.example.yaml) and enable the read-only mount in [compose.yaml](compose.yaml) to set `market.timezone`, `daily.time`, `daily.catch_up_minutes` or `daily.colors`. Set `daily.enabled: false` for collection and commands without Daily, in which case the Daily channel setting is optional. For an existing installation, the writer upgrades SQLite automatically. Use `market-status` for the latest run, delivery deadline, expected part count and journaled delivery states. A part without a journal entry has not been attempted.

By default the worker checks every 30 seconds. A late start can capture the current day's report for three elapsed hours after the scheduled time, ending by local midnight. Delivery resumes within the same window and reuses the saved report. With a custom time in a DST gap the scheduler uses the first valid minute. During a repeated hour it uses the first occurrence. See [Daily delivery and rendering checks](FLUXER_INTEGRATION.md#m4-daily-delivery-and-rendering) for recovery details and sample reports.

## Market commands

| Command | Result |
| --- | --- |
| `!poe help` | Syntax, item aliases and category aliases |
| `!poe rates` | Six core exchange rates with 6h, 24h and 7d changes |
| `!poe price <name>` | Price, activity, changes, 7d range and 7d chart |
| `!poe history <name> [24h\|7d\|30d\|league]` | Item card with the requested history period, defaulting to 7d |
| `!poe top <category>` | Up to ten positions sorted by fresh Div price |
| `!poe movers <category>` | Eligible 24h gainers and losers using the configured Daily movement rules and per-direction limits |
| `!poe select <number>` | Complete your most recent ambiguous item request, including its history period |

Category aliases are `currency`, `socket` / `socketables`, `rune` / `runes`, `soul core` / `soul cores` / `soulcore` / `soulcores`, `idol` / `idols`, `craft` / `crafting`, `lineage`, `unique` / `uniques`, and `boss` / `fragments` for `top`. Currency includes all collected Currency positions for `top`. Boss Fragments have a Daily turnover ranking, so their manual ranking is available through `top`. Socketable subcategory movers rank within the requested subcategory and inherit the socketables direction limit and applicable eligibility overrides.

Search checks names and source identities case-insensitively, with `div` and `ex` aliases, then partial matches and bounded typo matching. Item queries support names with spaces. An ambiguous query lists up to five source variants. Choices last five minutes and are scoped to your account, the channel and the current league. A new item query replaces your previous choice, and a bot restart clears pending choices.

Manual item cards include low-activity items, distinguish listings behind a stash estimate from monetary exchange turnover, and show last-known prices with the reason current data is unavailable. Cards link to the public PoE2 economy overview until versioned item-link rules are verified. Charts use the configured timezone, label the actual coverage, show gaps in hourly observations and require two distinct observation times. Long charts retain the first and last points and the minimum and maximum from each sequential bucket, capped at 160 plotted points. Hourly observations remain in SQLite.

The delivery journal records each bot response ID and delivery time for M9's 24-hour Market retention. See [the Market chart check](FLUXER_INTEGRATION.md#m5-market-command-card-and-png) for the disposable-channel probe.

## M1 standalone market-data collector

Build from this checkout to run the collector by itself with its own SQLite volume.

```sh
docker compose -f compose.market.yaml up -d --build
docker compose -f compose.market.yaml exec market node dist/cli.js market-status
```

For a local Node 24 run, use `npm ci`, `npm run build`, and `node dist/cli.js collect`. Use `collect --once` for a single collection pass and `market-status` to inspect stored league, category coverage, source health and database size. The default local data directory is `data/market`, and `DATA_DIR` overrides it. The Compose healthcheck checks SQLite access. External source degradation is reported by the collector log and diagnostics.

Optional settings are in [config.market.example.yaml](config.market.example.yaml). Copy it to `config.market.yaml`, then uncomment the bind mount in [compose.market.yaml](compose.market.yaml) for Docker. For local runs, `MARKET_CONFIG_PATH` can point to a different file. Set a verified UTC league start using its exact provider ID. Add newly documented category types under `market.additional_sources` when they use a supported overview format.

See [M1 source contracts, coverage and storage results](MARKET_DATA.md) for supported types, the league-reset behavior and the benchmark.

## M2 market analytics

The shared analytics service provides current quotes, history, Daily rankings and Warmup. The market configuration example shows the freshness, ranking and eligibility settings. See [M2 analytics and verification notes](MARKET_ANALYTICS.md) for the comparison rules, gaps and provisional thresholds.
