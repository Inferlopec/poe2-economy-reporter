# PoE2 Economy Reporter

PoE2 Economy Reporter 0.4.0 is planned as a self-hosted TypeScript service for tracking the current Path of Exile 2 trade league in Fluxer. It uses hourly poe.ninja observations, a single bot and a persistent SQLite database.

| Channel | Purpose |
| --- | --- |
| `#daily` | Scheduled currency rates and market movements |
| `#alerts` | Confirmed currency and item price alerts |
| `#market` | Item lookup, price history and watchlist commands |
| `#chase_items` | One updated card per tracked item variant and a pinned index |

See the [specification](SPECIFICATION.md) for product behavior and the [roadmap](ROADMAP.md) for implementation milestones and verification gates. Repository development instructions are in [AGENTS.md](AGENTS.md).

## M3 Fluxer bot

M3 combines the price collector and a Fluxer bot in one process and one SQLite volume. The bot answers `!poe help` in the configured command channel. Daily publication, item queries, alerts and automatic message cleanup are later milestones.

1. Add a bot to your community. In the command channel, allow `VIEW_CHANNEL`, `SEND_MESSAGES`, `EMBED_LINKS`, `ATTACH_FILES` and `READ_MESSAGE_HISTORY`. Add `PIN_MESSAGES` in the channel used to test pins. See the [Fluxer permission reference](https://docs.fluxer.com/http-api/permissions/).
2. Copy [.env.example](.env.example) to `.env`. Set `FLUXER_API_URL` to `endpoints.api_public` from your instance's `/.well-known/fluxer` JSON. Set the bot token, community ID and command channel ID. Set `FLUXER_WEB_URL` if the web client uses a separate origin. Leave `FLUXER_NONCE_VERIFIED_VERSION` unset while deduplication is being verified.
3. Run the checkout with the dedicated Fluxer Compose project and volume.

   ```sh
   docker compose up -d --build
   docker compose logs -f reporter
   docker compose exec reporter node dist/cli.js market-status
   ```

For a local Node 24 run, use `npm ci` and `npm run build`. Run `node --env-file=.env dist/cli.js check` to validate configuration offline, then run `node --env-file=.env dist/cli.js start`. A Gateway outage is reported in the logs while the collector keeps running. Docker health reports whether the application can read its database.

[FLUXER_INTEGRATION.md](FLUXER_INTEGRATION.md) records the tested contract, delivery behavior and the disposable-channel test procedure.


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
