# PoE2 Economy Reporter

PoE2 Economy Reporter is a self-hosted TypeScript service that collects hourly Path of Exile 2 market data from poe.ninja, stores current-league history in SQLite, and publishes reports and item lookups through one Fluxer bot.

## Current implementation

The current checkout includes the standalone market collector, shared market analytics, scheduled Daily reports, Market commands, and the Chase watchlist. See the [roadmap](docs/ROADMAP.md) for price alerts, Mechanic Activity, and full lifecycle and retention work.

| Channel | Current use |
| --- | --- |
| `#daily` | Scheduled rates, eligible market movements, and source health |
| `#market` | `!poe` rate, price, history, ranking, Chase, and selection commands |
| `#chase_items` | Persistent cards and one pinned watchlist index |
| `#alerts` | Reserved for planned alerts |

## Fluxer deployment

1. Create a bot and allow `VIEW_CHANNEL`, `SEND_MESSAGES`, `EMBED_LINKS`, and `READ_MESSAGE_HISTORY` in the enabled channels. Market and Chase chart uploads need `ATTACH_FILES`. Chase also needs `PIN_MESSAGES`.
2. Copy [.env.example](.env.example) to `.env`. Set the public API URL from your instance's `/.well-known/fluxer`, the bot token, community ID, Market channel ID, and Daily channel ID. Set `FLUXER_CHASE_CHANNEL_ID` to enable Chase in a text channel in the same community.
3. Start the service:

   ```sh
   docker compose up -d --build
   docker compose logs -f reporter
   docker compose exec reporter node dist/cli.js market-status
   ```

`FLUXER_NONCE_VERIFIED_VERSION` is optional. Leave it empty unless same-nonce deduplication has been verified for the exact installed Fluxer build. The [Fluxer integration guide](docs/integrations/FLUXER.md) describes the contract and verification procedure.

For local development with Node.js 24, run `npm ci`, `npm run build`, then `node --env-file=.env dist/cli.js check` and `node --env-file=.env dist/cli.js start`.

## Daily report

Daily publishes at 09:00 `Europe/Riga` by default, with up to 57 positions across three thematic messages. It uses available fresh data when a source is degraded and does not publish a second report when a source recovers. Copy [config.market.example.yaml](config.market.example.yaml) to `config.market.yaml` and enable the read-only mount in `compose.yaml` to change the timezone, schedule, catch-up window, colors, or ranking thresholds. Set `daily.enabled: false` to run collection and Market commands without a Daily channel.

The scheduler checks every 30 seconds. A late start can capture the current day's report for up to three hours after its scheduled time, ending by local midnight. Delivery resumes within that window using the saved report.

## Market commands

| Command | Result |
| --- | --- |
| `!poe help` | Syntax and aliases |
| `!poe rates` | Six core rates and 6h, 24h, and 7d changes |
| `!poe price <name>` | Item price, activity, changes, range, and 7d chart |
| `!poe history <name> [24h\|7d\|30d\|league]` | Item history; defaults to 7d |
| `!poe top <category>` | Up to ten positions ordered by fresh Divine price |
| `!poe movers <category>` | Eligible 24h gainers and losers |
| `!poe chase add <name>` | Add an item variant to the shared watchlist |
| `!poe chase remove <name>` | Remove a tracked variant and its Chase card |
| `!poe chase list` | Show tracked variants, prices, 24h changes, and card links |
| `!poe select <number>` | Resolve the latest ambiguous item request |

Search supports source variants, partial matches, and bounded typo matching. Ambiguous choices are scoped to your account, channel, and league, and expire after five minutes. Charts show actual coverage and gaps; missing or stale data is not filled in. See [market data contracts](docs/integrations/POE_NINJA.md) and [analytics decisions](docs/decisions/MARKET_ANALYTICS.md) for detailed behavior.

Everyone who can use Market commands can manage Chase. The watchlist starts empty and tracks up to ten variants by default. Change the limit with `chase.max_items` (1–12). The bot creates the pinned index and updates cards after hourly collection. Removed variants keep their market price history for the current league.

## Standalone collector

The collector can run separately with its own SQLite volume:

```sh
docker compose -f compose.market.yaml up -d --build
docker compose -f compose.market.yaml exec market node dist/cli.js market-status
```

Locally, use `npm run build` and `node dist/cli.js collect`; add `--once` for one pass. `market-status` reports league, category coverage, source health, and database size. See the [poe.ninja contract](docs/integrations/POE_NINJA.md) for coverage, storage, and source limitations.

## Project documentation

- [Specification](docs/SPECIFICATION.md) — approved product behavior, defaults, and open decisions.
- [Roadmap](docs/ROADMAP.md) — milestone status and remaining acceptance criteria.
- [Integration guides](docs/integrations/README.md) — current poe.ninja and Fluxer contracts.
- [Implementation decisions](docs/decisions/README.md) — recorded choices and rationale.
- [Verification records](docs/verification/README.md) — dated integration and benchmark evidence.
- [Changelog](CHANGELOG.md) — user-visible changes by release.
