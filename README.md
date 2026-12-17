# PoE2 Economy Reporter

PoE2 Economy Reporter is a self-hosted TypeScript service that collects hourly Path of Exile 2 market data from poe.ninja, stores current-league history in SQLite, and publishes reports and item lookups through one Fluxer bot.

## Channels

| Channel | Purpose |
| --- | --- |
| `#daily` | Scheduled rates, eligible market movements, and source health |
| `#market` | Pinned command guide and `!poe` rate, price, history, ranking, Chase, and selection commands |
| `#chase_items` | Persistent watchlist cards and one pinned watchlist index |
| `#alerts` | Confirmed six-hour currency-rate and item-price moves |

## Architecture

```mermaid
flowchart LR
  PoeNinja["poe.ninja Public Economy API"] --> Collector["MarketCollector (UTC-hour serial polling, ETag, 429/403 guards)"]
  Collector --> Store["SQLite (market.sqlite: catalog, samples, rates, observations, journals)"]
  Store --> Analytics["MarketAnalytics (freshness, eligibility, ranking, Warmup)"]
  Analytics --> Daily["DailyRunner"]
  Analytics --> Alerts["AlertRunner"]
  Analytics --> Chase["ChaseService"]
  Analytics --> Commands["MarketCommands"]
  Daily --> Transport["Fluxer Transport (REST, Gateway, OwnedMessages, DeliveryRetention)"]
  Alerts --> Transport
  Chase --> Transport
  Commands --> Transport
  Transport --> DailyCh["#daily"]
  Transport --> AlertsCh["#alerts"]
  Transport --> ChaseCh["#chase_items"]
  Transport --> MarketCh["#market"]
```

## Installation and operation

Follow the [installation guide](docs/INSTALLATION.md) for the Docker Compose setup, least-privilege Fluxer permissions, preflight checks, upgrades, diagnostics, and recovery. The default Compose file pins the `0.4.2` Linux/amd64 image; a separate overlay builds from source.

## Daily report

Daily publishes at `09:00` `Europe/Riga` by default, with up to 58 positions across three thematic messages. It uses available fresh data when a source is degraded and does not publish a second report when a source recovers. Copy [config.market.example.yaml](config.market.example.yaml) to `config.market.yaml` and enable the read-only mount in [compose.yaml](compose.yaml) to adjust the timezone, schedule, catch-up window (default 3 hours, ending by local midnight), colors, or thresholds. Set `daily.enabled: false` to run without `#daily`.

## Market commands

| Command | Result |
| --- | --- |
| `!poe help` | Syntax and aliases |
| `!poe rates` | Seven exchange pairs (including Divine Orb in Chaos) and 6h, 24h, and 7d changes |
| `!poe price <name> [in chaos\|div\|ex]` | Item price, activity, changes, range, and 7d chart |
| `!poe history <name> [24h\|7d\|30d\|league] [in chaos\|div\|ex]` | Item history; defaults to 7d |
| `!poe top <category>` | Up to ten positions ordered by fresh Divine price |
| `!poe movers <category>` | Eligible 24h gainers and losers |
| `!poe chase add <name>` | Add an item variant to the shared watchlist |
| `!poe chase remove <name>` | Remove a tracked variant and its Chase card |
| `!poe chase list` | Show tracked variants, prices, 24h changes, and card links |
| `!poe select <number>` | Resolve the latest ambiguous item request |

Search supports source variants, aliases (`div`, `ex`), partial matches, and bounded typo matching. Ambiguous selections are scoped per user, channel, and league, and expire after five minutes. Charts display actual coverage and gaps without interpolation.

Default item and Chase cards show a `(≈Chaos)` equivalent alongside `Ex` or `Div` for items below `1 Div`, `Divine Orb`, and `Exalted Orb` when a `chaos` rate is available; `!poe price` and `!poe history` also accept `in chaos`, `in div`, or `in ex` to render deltas and PNG charts in that currency.

Everyone who can use Market commands can manage Chase. The watchlist starts empty and tracks up to ten variants by default (`chase.max_items`, 1–12). Removed variants keep their price history until league rollover.

## Market alerts

The bot evaluates fresh snapshots after each completed hourly collection cycle. Qualifying six-hour moves require two consecutive independent confirmations. Default local-day budgets are 3 currency-rate messages and 5 item-price messages, grouped by type without mentions and linked to Chase cards when available. Configure thresholds, budgets, and 7-day League Warmup multipliers in [config.market.example.yaml](config.market.example.yaml), or disable with `alerts.enabled: false`.

## Lifecycle and cleanup

Bot-owned messages are checked hourly. Default lifetimes are 24 hours for Daily, Alerts, and Market bot replies; active Chase cards, the Chase index, and the pinned Market welcome do not expire. Completed `!poe` commands in `#market` are deleted only after Fluxer confirms every part of the bot's reply.

## CLI & standalone collector

| Command | Purpose |
| --- | --- |
| `node dist/cli.js start` | Run the full Fluxer reporter and hourly market collector (default) |
| `node dist/cli.js check` | Validate `.env` and optional `config.market.yaml` offline |
| `node dist/cli.js collect [--once]` | Run the standalone market collector (`--once` for one pass) |
| `node dist/cli.js market-status [--health \| --clear-provider-block]` | Show league, Warmup, source health, DB/WAL, delivery & 24h request diagnostics, check health, or clear an HTTP 403 block |
| `node dist/cli.js calibration-report [--days <N>]` | Emit read-only JSON alert calibration and threshold-simulation diagnostics |
| `node dist/cli.js --version` | Print application version |

Standalone collector Compose commands:

```sh
docker compose -f compose.market.yaml up -d
docker compose -f compose.market.yaml exec market node dist/cli.js market-status
```

Use `-f compose.market.yaml -f compose.market.build.yaml` to build from source.

## Third-party Data & API Usage

This is an independent, self-hosted application intended primarily for personal, non-commercial use, not affiliated with poe.ninja or Grinding Gear Games. It reads documented public poe.ninja economy endpoints, respects HTTP cache and rate-limit responses, stores current-league history in a local SQLite database, and exposes no public market-data API or database export.

Review the [poe.ninja API reference](https://poe.ninja/docs/api) and [poe.ninja Terms of Service](https://poe.ninja/terms/) and ensure your usage complies with all applicable third-party policies.

## Documentation

- [Installation and operation](docs/INSTALLATION.md) — Docker Compose setup, Fluxer permissions, upgrades, recovery, and troubleshooting.
- [Changelog](CHANGELOG.md) — user-visible changes by release.
- [AGENTS.md](AGENTS.md) — repository instructions and domain contract map for contributors and coding agents.
