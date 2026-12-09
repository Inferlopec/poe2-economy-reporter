# Installation and operation

This guide covers deploying PoE2 Economy Reporter with Docker Compose using the pinned GHCR image and the persistent `reporter-fluxer-data` SQLite volume.

## Requirements

- Docker Engine or Docker Desktop with the `docker compose` plugin.
- A Fluxer instance with permission to create/install a bot and read `/.well-known/fluxer`.
- A `linux/amd64` host (or emulation), matching the published release image.

## Download the deployment files

Create an empty directory and download the tagged files for `v0.4.0`:

```sh
mkdir poe2-economy-reporter
cd poe2-economy-reporter
VERSION=v0.4.0
BASE="https://raw.githubusercontent.com/Inferlopec/poe2-economy-reporter/${VERSION}"
curl -fSLo compose.yaml "$BASE/compose.yaml"
curl -fSLo .env.example "$BASE/.env.example"
curl -fSLo config.market.example.yaml "$BASE/config.market.example.yaml"
cp .env.example .env
chmod 600 .env
```

Pull the release image before starting:

```sh
docker compose pull
```

## Create the Fluxer bot and channels

Create one bot and add it to one community. Create text channels for `market` and `daily` (and optionally `chase_items` and `alerts`) in that community, and set their IDs in `.env`.

- `FLUXER_BOT_TOKEN`: raw bot token. Keep `.env` private; never paste tokens into commands, issues, or logs.
- `FLUXER_API_URL`: `endpoints.api_public` from `/.well-known/fluxer`, without a `/v1` suffix.
- `FLUXER_WEB_URL`: set only if the Fluxer web origin differs from `FLUXER_API_URL`.
- `FLUXER_MARKET_CHANNEL_ID`: always required.
- `FLUXER_DAILY_CHANNEL_ID`: required unless `daily.enabled: false` in `config.market.yaml`.
- `FLUXER_CHASE_CHANNEL_ID`: enables Chase watchlist.
- `FLUXER_ALERTS_CHANNEL_ID`: enables Alerts publication.
- `FLUXER_NONCE_VERIFIED_VERSION`: leave empty unless same-nonce deduplication has been verified on your exact Fluxer build.

Grant only the required channel permissions (never `ADMINISTRATOR`):

| Permission | Channels | Purpose |
| --- | --- | --- |
| `VIEW_CHANNEL`, `SEND_MESSAGES`, `EMBED_LINKS`, `READ_MESSAGE_HISTORY` | Every configured channel | Commands, embeds, and bounded reconciliation of bot messages |
| `ATTACH_FILES`, `PIN_MESSAGES` | `market` and `chase_items` | Upload chart PNGs and pin Market welcome / Chase index |
| `MANAGE_MESSAGES` | `market` only | Remove user `!poe` commands after confirmed delivery of the full reply |

## Check configuration and start

Create `config.market.yaml` only if overriding defaults:

```sh
cp config.market.example.yaml config.market.yaml
```

If using `config.market.yaml`, uncomment its read-only mount under `volumes` in `compose.yaml`.

Run offline preflight checks, then start the service:

```sh
docker compose run --rm --no-deps reporter check
docker compose config --quiet
docker compose up -d
docker compose ps
docker compose logs --tail=100 reporter
docker compose exec reporter node dist/cli.js market-status
```

Startup initializes SQLite. League discovery validates the full poe.ninja list and selects its first entry only if eligible. If discovery rejects the list, the existing league selection stays in place. Daily defaults to `09:00` `Europe/Riga`.

Verify in Fluxer:
1. `#market` contains one pinned welcome message.
2. From a human account, send an ordinary message followed by `!poe help` in `#market`: the bot replies once, deletes `!poe help`, and leaves the ordinary message intact.
3. If Chase is enabled, `#chase_items` contains one pinned watchlist index.

To generate a compact, read-only JSON calibration summary without copying SQLite:

```sh
docker compose exec reporter node dist/cli.js calibration-report > calibration.json
# Optional trailing window (1–365 days):
docker compose exec reporter node dist/cli.js calibration-report --days 14 > calibration-14d.json
```

## poe.ninja collection and provider recovery

Run only one collector per operator workload/volume so cooldown state is not split across multiple instances.

- **HTTP 429:** aborts the active cycle and persists a provider-wide cooldown (`Retry-After` or 5-minute fallback) across restarts.
- **HTTP 403:** persists a provider-blocked state across restarts and stops all poe.ninja requests. Restarting alone does not clear it. After resolving the access issue, clear the block explicitly against the stopped database:

```sh
docker compose stop reporter
docker compose run --rm --no-deps reporter market-status --clear-provider-block
docker compose up -d reporter
```

For the standalone collector, substitute `-f compose.market.yaml` and service `market`:

```sh
docker compose -f compose.market.yaml stop market
docker compose -f compose.market.yaml run --rm --no-deps market market-status --clear-provider-block
docker compose -f compose.market.yaml up -d market
```

## Restart, update, and back up

Restart without losing state:

```sh
docker compose restart reporter
docker compose logs -f reporter
```

Before any version upgrade, stop the container cleanly and copy `/app/data`:

```sh
docker compose stop reporter
CONTAINER_ID=$(docker compose ps -aq reporter)
BACKUP_DIR=$(mktemp -d ./reporter-data-backup.XXXXXXXX)
docker cp "$CONTAINER_ID:/app/data/." "$BACKUP_DIR"
```

Update to a new tag by replacing `compose.yaml` (reapplying any `config.market.yaml` mount), preserving the Compose project name and `reporter-fluxer-data` volume:

```sh
docker compose pull
docker compose up -d
```

Use `docker compose down` without `-v` to keep the volume (`-v` deletes it). Docker JSON logs rotate at `10m` × 3 files in the default `compose.yaml`.

### Upgrade from 0.4.0-rc.2

Stop RC2 and take a complete backup before starting RC3. The first writable open upgrades SQLite from schema v7 to v9 in a transaction while preserving collected history and delivery state. To roll back, stop RC3, restore the pre-upgrade v7 backup into an empty data volume, and start RC2 (RC2 rejects v9 databases). Use the same procedure with `compose.market.yaml`, `market`, and `market-data` for the standalone collector.

Earlier `0.4.0-rc.1` upgrade notes are in [CHANGELOG.md](../CHANGELOG.md). Prior Gryt/webhook deployments are a fresh replacement install with a dedicated volume and no automatic state migration.

### Upgrade from 0.4.0-rc.4

The stable release uses the same SQLite v10 schema. Keep the existing data volume, Compose project name, and configuration. Chase baselines and pinned messages carry over.

### Upgrade from 0.4.0-rc.3

Before upgrading from RC3 to 0.4.0, stop RC3 and back up the data volume. The first writable open upgrades the database in a transaction. The Chase watchlist keeps its cards and starts each existing baseline again from fresh market data. RC3 rejects a v10 database. To return to RC3, restore the pre-upgrade v9 backup into an empty data volume.

## Source development and standalone collection

Run from a local source checkout using the build overlay (separate project/volume from the release install):

```sh
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

Or natively with Node.js 24 and npm 11:

```sh
npm ci
npm run build
node --env-file=.env dist/cli.js check
node --env-file=.env dist/cli.js start
```

Standalone collector without Fluxer:

```sh
docker compose -f compose.market.yaml up -d
docker compose -f compose.market.yaml exec market node dist/cli.js market-status
# Build from source:
docker compose -f compose.market.yaml -f compose.market.build.yaml up -d --build
```

## Limits

- Tracks one active trade league at a time; does not archive prior leagues.
- Collection continues through Fluxer outages, but delivery resumes only when Fluxer recovers; ambiguous writes and bounded channel-history visibility mean exactly-once delivery cannot be guaranteed in every failure scenario.
- Measured SQLite baseline at 5,000 items over 120 days is ~700 MiB for the main database plus transient rollover WAL headroom (~520 MiB); monitor volume usage with `market-status`.
- Live Fluxer price-alert delivery and threshold calibration against observed league-launch data remain unverified.
- Fluxer REST, Gateway, permissions, and attachment behavior can change across server upgrades; recheck after upgrading your Fluxer instance.
- Application request pacing does not grant rights to retain, display, redistribute, or commercially use poe.ninja data; comply with [poe.ninja Terms](https://poe.ninja/terms/).

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `check` fails | Verify the reported env var or YAML key and confirm any mounted `config.market.yaml` exists and is readable. |
| Container stays unhealthy | Check `docker compose logs reporter`, verify volume write permissions, and ensure only one container uses the volume. |
| Market replies missing | Check Gateway logs, guild/channel IDs, bot token, and `VIEW_CHANNEL` / `SEND_MESSAGES` / `EMBED_LINKS` / `READ_MESSAGE_HISTORY`. |
| Completed `!poe` command not deleted | Check `MANAGE_MESSAGES` in `#market` and command cleanup status; failed or ambiguous replies preserve the command. |
| Market welcome missing or unpinned | Check `PIN_MESSAGES` and `READ_MESSAGE_HISTORY` in `#market` and search logs for `fluxer_market_welcome`. |
| Rates or reports show missing data | Check league selection, source health, and 429/403 status in `market-status`. |
