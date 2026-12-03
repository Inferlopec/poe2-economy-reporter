# Installation and operation

This guide installs the Fluxer release candidate using the deployment files from the GitHub tag and the matching GHCR image. Docker Compose runs one application container and stores SQLite state in the dedicated `reporter-fluxer-data` named volume.

## Requirements

- Docker Engine or Docker Desktop with the `docker compose` plugin.
- A Fluxer instance and permission to create/install a bot and read its public instance discovery document.
- A Linux/amd64 host, or a host that can run the amd64 image through emulation. The published image target for this release is Linux/amd64.

## Download the tagged deployment files

Once RC3 is published, create an empty directory for this installation and download the compose file and templates from the release tag. Use `v0.4.0-rc.3` for every file.

```sh
mkdir poe2-economy-reporter
cd poe2-economy-reporter
VERSION=v0.4.0-rc.3
BASE="https://raw.githubusercontent.com/Inferlopec/poe2-economy-reporter/${VERSION}"
curl -fSLo compose.yaml "$BASE/compose.yaml"
curl -fSLo .env.example "$BASE/.env.example"
curl -fSLo config.market.example.yaml "$BASE/config.market.example.yaml"
cp .env.example .env
chmod 600 .env
```

The compose file pins `ghcr.io/inferlopec/poe2-economy-reporter:0.4.0-rc.3` and `linux/amd64`. Confirm that the release image is available before starting:

```sh
docker compose pull
```

## Create the Fluxer bot and channels

Create one bot for this application and add it to one community. Create text channels for `market` and `daily`; optionally create `chase_items` and `alerts`. Configure the matching channel IDs in `.env`. The bot token is the raw token value. Set `FLUXER_API_URL` to `endpoints.api_public` from the instance's `/.well-known/fluxer` document, without a `/v1` suffix. Set `FLUXER_WEB_URL` only when the client origin differs from the API origin.

Grant the bot only the channel permissions it needs:

| Permission | Channels | Purpose |
| --- | --- | --- |
| `VIEW_CHANNEL`, `SEND_MESSAGES`, `EMBED_LINKS`, `READ_MESSAGE_HISTORY` | Every configured channel | Commands, embeds, and bounded reconciliation of bot messages |
| `ATTACH_FILES` | Market and Chase | Upload chart images |
| `PIN_MESSAGES` | Market and Chase | Maintain the Market welcome and shared watchlist index |
| `MANAGE_MESSAGES` | Market only | Remove user-authored commands after a [confirmed Market response](SPECIFICATION.md#10-fluxer-integration-and-message-retention) |

The bot edits and deletes its own messages; do not grant `ADMINISTRATOR`. If Daily is enabled, `FLUXER_DAILY_CHANNEL_ID` is required. The Market channel is always required. Set `FLUXER_CHASE_CHANNEL_ID` to enable Chase, and set `FLUXER_ALERTS_CHANNEL_ID` to publish alerts. All configured channels must be text channels in the configured community. See the [Fluxer integration guide](integrations/FLUXER.md) for message recovery, server-version checks, and delivery limits.

Keep `.env` private. Do not paste the bot token into command arguments, issue reports, or logs. Leave `FLUXER_NONCE_VERIFIED_VERSION` empty unless same-nonce deduplication has been verified on the exact installed Fluxer build.

## Check configuration and start

The default settings enable Daily reports and price alerts. Create `config.market.yaml` only when you want to change those settings or other market defaults:

```sh
cp config.market.example.yaml config.market.yaml
```

Then uncomment the read-only config mount under `volumes` in `compose.yaml`. Keep YAML settings in that file and the token and channel IDs in `.env`.

Run the local preflight before starting. It validates environment values and the optional YAML configuration; it does not authenticate to Fluxer or contact poe.ninja:

```sh
docker compose run --rm --no-deps reporter check
docker compose config --quiet
```

Fix any reported configuration error before continuing. Then start the service and check its initial status:

```sh
docker compose up -d
docker compose ps
docker compose logs --tail=100 reporter
docker compose exec reporter node dist/cli.js market-status
```

Startup initializes SQLite. The first valid league discovery selects the current trade league. Daily runs at 09:00 `Europe/Riga`. The health check verifies database access. Use `market-status` and the service logs to check Fluxer connectivity, source freshness, league selection, delivery, cleanup, and disk usage.

To collect a compact read-only JSON summary for post-deployment threshold calibration (without copying the full SQLite database or exposing raw history):

```sh
docker compose exec reporter node dist/cli.js calibration-report > calibration.json
# Optional trailing window in days (1–365):
docker compose exec reporter node dist/cli.js calibration-report --days 14 > calibration-14d.json
```

The alert simulation uses recorded completions from the hourly scheduler starting at `alertSimulation.cycleTrackingFromHour` (UTC hour). Earlier cycle times are estimated from source checks. A null value means completion tracking has yet to start. Observations from interrupted cycles still contribute price history.

`--days` limits the reported window. The replay still reconstructs alert state from league selection. Each 6h grid reports message counts in `cooldownTiming`: `delivered` uses the recorded delivery time, `attempted` uses the time of an ambiguous attempt, and `estimated` uses the evaluation time. Recorded timing applies at 1.0× when the reconstructed batch matches the journal batch. Sensitivity runs and older batches without matching receipts use estimated timing. Use `actualAlertOutcomes` for the recorded delivery and suppression results.

The command runs its read-only replay in a short-lived worker with a bounded V8 heap. The main reporter continues to collect while the replay reads a consistent SQLite snapshot.

Confirm that Market has one pinned welcome message. From a human Fluxer account, send an ordinary message followed by `!poe help` in the Market channel. Confirm that the bot replies once, removes the completed command, and leaves the ordinary message in place. If Chase is configured, confirm that its channel has one pinned watchlist index.

## poe.ninja collection and provider recovery

Run one collector for a given installation. The collector uses UTC-hour windows, a random 0–60 second startup delay, serial requests with two seconds between request starts, a 20-second timeout, and at most one transient retry after five seconds. These are application safeguards; they are not numerical limits published by poe.ninja. Collection and a `Retry-After` pause survive container restarts through the same SQLite volume. Separate installations with separate volumes do not share cooldown state and can multiply aggregate requests, so do not run multiple independent collectors for the same operator workload.

HTTP 429 pauses the whole poe.ninja collection cycle. The cooldown honors the response's `Retry-After` value or falls back to five minutes, and `market-status` reports its deadline and provider request counters. HTTP 403 persists a provider-blocked state, and the collector sends no further poe.ninja requests while blocked. Resolve the access issue before clearing it. Stop the service and use the same mounted database to clear the block:

```sh
docker compose stop reporter
docker compose run --rm --no-deps reporter market-status --clear-provider-block
docker compose up -d reporter
```

The command records whether it cleared a block. If the response remains HTTP 403, stop collection again and follow the provider's access requirements; do not retry around the restriction. Restarting alone does not clear a persisted 403 block. The `market-status` provider diagnostics show the blocked endpoint and time, and 429 cooldown status when present.

For the standalone collector, use its service and volume instead:

```sh
docker compose -f compose.market.yaml stop market
docker compose -f compose.market.yaml run --rm --no-deps market market-status --clear-provider-block
docker compose -f compose.market.yaml up -d market
```

## Restart, update, and back up

Restart the service without removing its data:

```sh
docker compose restart reporter
docker compose logs -f reporter
```

The collector resumes through the same volume, observes persisted provider cooldown or blocked state, and does not ingest late responses into an earlier UTC-hour window. A 403 block requires the explicit operator reset described above.

Before a version change, stop the application cleanly and copy its data to a new backup directory:

```sh
docker compose stop reporter
CONTAINER_ID=$(docker compose ps -aq reporter)
BACKUP_DIR=$(mktemp -d ./reporter-data-backup.XXXXXXXX)
docker cp "$CONTAINER_ID:/app/data/." "$BACKUP_DIR"
```

The copy includes any SQLite WAL or shared-memory files. Store the backup securely. For an update, read the new release's upgrade notes, replace the compose file with the tagged version and reapply any optional read-only config mount. Keep the Compose project name and volume key so SQLite remains attached:

```sh
docker compose pull
docker compose up -d
```

Use plain `docker compose down` when you need to remove the container and keep its volume. The `-v` flag removes the volume.

The standard Compose service rotates its Docker JSON logs at 10 MB per file and keeps up to three files. Apply the updated Compose file with `docker compose up -d` to recreate the reporter while keeping the SQLite volume.

## Upgrade from 0.4.0-rc.2

Follow [Restart, update, and back up](#restart-update-and-back-up). Stop RC2 and preserve the complete backup separately before starting RC3 with the tagged Compose file. Keep the existing Compose project name, data volume, `.env`, and optional YAML mount. The first writable open updates SQLite from v7 to v9 in a transaction and preserves collected history and delivery state. Historical hours keep their original evidence coverage.

RC2 requires SQLite v7. To roll back, stop RC3, keep its v9 data in a separate backup, restore the complete pre-upgrade v7 backup into an empty data volume, and start RC2 with its tagged Compose file against that restored volume. The restored data includes writes up to the time of the pre-upgrade backup.

For the standalone collector, use `docker compose -f compose.market.yaml`, service `market`, and the existing `market-data` volume for the same procedure.

## Upgrade from 0.4.0-rc.1

Follow [Restart, update, and back up](#restart-update-and-back-up), keeping your existing `.env`, optional YAML, Compose project name, and named volume. Use the tagged RC2 `compose.yaml` to pick up log rotation and reapply any optional YAML mount. Run the Market check in [Check configuration and start](#check-configuration-and-start) after granting the bot `PIN_MESSAGES` in Market.

The first writable database open upgrades SQLite from schema v6 to v7 and preserves market history and delivery state. To roll back, stop RC2 and restore the pre-upgrade backup before starting RC1 with its Compose file. RC1 cannot open a v7 database.

For a standalone collector, follow the same backup and update procedure using `docker compose -f compose.market.yaml` and the `market` service in place of `reporter`. After backing up, replace `compose.market.yaml` with the tagged RC2 copy and keep the existing Compose project name, `market-data` volume, and any optional YAML mount.

## Upgrade from Gryt or the earlier webhook deployment

The Fluxer version is a replacement install. It does not migrate Gryt bot approval, webhook settings, configuration, delivery state, or SQLite data from the earlier deployment. The new schema and message journal start with a fresh dedicated volume.

1. Stop the old service so the old and new bots do not publish at the same time. Keep its old volume and configuration intact as a rollback copy.
2. Follow this guide in a new directory with the release's Compose project name and dedicated `reporter-fluxer-data` volume.
3. Create and configure the Fluxer bot and channels, then run `check` before starting.
4. Confirm the new service collects data and responds in the Market channel. Daily follows its configured schedule, and alerts require qualifying observations.

Re-enter desired settings in `config.market.yaml` and `.env`; there is no supported automatic migration. To roll back, stop this Fluxer service and restore the old deployment with its original volume and configuration.

## Source development and standalone collection

The default `compose.yaml` is image-only. For development from a checkout, use the separate source-build overlay. It builds the local `poe2-economy-reporter:source` tag and uses its own `poe2-economy-reporter-dev` project and volume, separate from the installed RC data:

```sh
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

Alternatively, with Node.js 24 and npm 11, run `npm ci`, `npm run build`, and `node --env-file=.env dist/cli.js check` before `node --env-file=.env dist/cli.js start`.

The standalone collector remains available without a Fluxer bot. Its normal deployment uses its own `market-data` volume and project. A source build uses a different project and volume and the local `poe2-economy-reporter:source` tag:

```sh
docker compose -f compose.market.yaml up -d
docker compose -f compose.market.yaml exec market node dist/cli.js market-status
# Source-build alternative:
docker compose -f compose.market.yaml -f compose.market.build.yaml up -d --build
```

## Limits

- This release supports one active trade league and keeps current-league hourly history; it does not archive prior leagues or migrate old installation state.
- Market collection continues during a Fluxer outage, but messages cannot be delivered until Fluxer is available. Ambiguous writes and message visibility limits mean delivery cannot be guaranteed exactly once in every failure case.
- Disk use depends on item coverage and league duration. The specification's rough estimate is about 2 GB for approximately 5,000 items over 120 days; monitor the volume with `market-status` and host tools.
- Market-alert selection and launch-period behavior need review against live observations after deployment. Defaults are configurable; review the [M7 calibration follow-up](ROADMAP.md#m7--market-alerts) before changing them.
- Server-specific REST, Gateway, permissions, and attachment behavior can change after Fluxer upgrades. Consult the [verified integration records](integrations/README.md).
- Provider request safeguards reduce unnecessary traffic but do not grant rights to retain, display, redistribute, or commercially use poe.ninja data. Read the [provider integration contract](integrations/POE_NINJA.md) and review applicable terms.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `check` fails | Review the named environment variable or YAML key. If you mounted optional YAML, confirm the file exists and the container can read it. |
| Container stays unhealthy | Read the Reporter logs and check that its named volume is writable and only one Reporter uses it. |
| Market replies are absent | Check Gateway logs, the community and Market channel IDs, the bot token, and the channel's view, history, send and embed permissions. |
| A completed Market command remains visible | Check the bot's `MANAGE_MESSAGES` grant in Market and the command cleanup status. Incomplete and ambiguous replies leave the command in place. |
| The Market welcome is missing or unpinned | Check the bot's `PIN_MESSAGES` and `READ_MESSAGE_HISTORY` grants in Market and look for `fluxer_market_welcome` in the logs. |
| Rates or reports show missing data | Check league selection and source health in `market-status`. A fresh installation builds comparative history over time. |
