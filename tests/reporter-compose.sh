#!/usr/bin/env bash
set -euo pipefail

image=${1:?Pass the locally built Reporter image}
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
project="reporter-smoke-$(basename "$scratch" | tr '[:upper:]' '[:lower:]' | tr -cd '[:alnum:]')"

compose() {
  docker compose --project-name "$project" --env-file "$scratch/.env" \
    -f "$scratch/compose.yaml" -f "$scratch/compose.smoke.yaml" "$@"
}

cleanup() {
  local result=$?
  if (( result != 0 )); then compose logs --no-color reporter >&2 || true; fi
  compose down --volumes >&2 || result=1
  rm -rf "$scratch"
  exit "$result"
}

# Keep the test independent of any deployment credentials in the caller's environment.
unset FLUXER_API_URL FLUXER_WEB_URL FLUXER_BOT_TOKEN FLUXER_GUILD_ID FLUXER_MARKET_CHANNEL_ID \
  FLUXER_DAILY_CHANNEL_ID FLUXER_CHASE_CHANNEL_ID FLUXER_ALERTS_CHANNEL_ID FLUXER_NONCE_VERIFIED_VERSION
mkdir "$scratch/fixtures"
cp tests/fixtures/market-data/{leagues,Currency}.json "$scratch/fixtures/"
sed 's/^      # - \(\.\/config\.market\.yaml:\)/      - \1/' compose.yaml >"$scratch/compose.yaml"
sed -e 's/^  market_hours: 24$/  market_hours: 25/' \
  -e 's/^  # skip_for_league_id: .*$/  skip_for_league_id: "Forbidden Rites"/' \
  config.market.example.yaml >"$scratch/config.market.yaml"
sed -e 's|^FLUXER_API_URL=.*|FLUXER_API_URL=https://fluxer.invalid/api|' \
  -e 's/^FLUXER_BOT_TOKEN=$/FLUXER_BOT_TOKEN=compose-smoke-token-placeholder/' \
  -e 's/^FLUXER_GUILD_ID=$/FLUXER_GUILD_ID=1/' \
  -e 's/^FLUXER_MARKET_CHANNEL_ID=$/FLUXER_MARKET_CHANNEL_ID=2/' \
  -e 's/^FLUXER_DAILY_CHANNEL_ID=$/FLUXER_DAILY_CHANNEL_ID=3/' \
  -e 's/^FLUXER_CHASE_CHANNEL_ID=$/FLUXER_CHASE_CHANNEL_ID=4/' \
  -e 's/^FLUXER_ALERTS_CHANNEL_ID=$/FLUXER_ALERTS_CHANNEL_ID=5/' \
  .env.example >"$scratch/.env"
cat >"$scratch/fixtures/offline.mjs" <<'JS'
import { readFileSync } from "node:fs";
const realNow = Date.now;
const offset = 60_000 - realNow() % 3_600_000;
Date.now = () => realNow() + offset;
Math.random = () => 0;
const fixture = name => JSON.parse(readFileSync(new URL(name + ".json", import.meta.url), "utf8"));
globalThis.fetch = async raw => {
  const url = new URL(raw);
  if (url.hostname === "poe.ninja") {
    if (url.pathname.endsWith("/leagues")) return Response.json(fixture("leagues"));
    if (url.searchParams.get("type") === "Currency") return Response.json(fixture("Currency"));
    return new Response(null, {status: 404});
  }
  if (url.hostname === "fluxer.invalid") throw new TypeError("fetch failed");
  throw new Error("Unexpected request in offline Compose smoke test");
};
JS
export REPORTER_SMOKE_IMAGE="$image"
cat >"$scratch/compose.smoke.yaml" <<'YAML'
services:
  reporter:
    image: ${REPORTER_SMOKE_IMAGE}
    pull_policy: never
    network_mode: none
    environment:
      NODE_OPTIONS: --import=/smoke/offline.mjs
    volumes:
      - ./fixtures:/smoke:ro
YAML
chmod a+rx "$scratch/fixtures"
chmod a+r "$scratch/fixtures"/{*.json,*.mjs} "$scratch/config.market.yaml"
trap cleanup EXIT

compose config --quiet
if compose run --rm --no-deps -e FLUXER_BOT_TOKEN= reporter check >"$scratch/invalid.log" 2>&1; then
  echo "Reporter accepted a missing bot token" >&2
  exit 1
fi
grep -q 'FLUXER_BOT_TOKEN must contain the raw bot token' "$scratch/invalid.log"
compose run --rm --no-deps reporter check >"$scratch/check.json"
node --input-type=module - "$scratch/check.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const check = JSON.parse(readFileSync(process.argv[2], "utf8"));
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
assert.deepEqual(
  [check.version, check.status, check.marketChannel, check.dailyChannel, check.chaseChannel, check.alertsChannel],
  [version, "configuration_valid", "2", "3", "4", "5"],
);
JS

compose up -d --wait --wait-timeout 60
docker inspect --format '{{json .HostConfig.LogConfig}}' "$(compose ps -q reporter)" |
  node -e '
    const assert = require("node:assert/strict");
    const {Type, Config} = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    assert.equal(Type, "json-file");
    assert.equal(Config["max-size"], "10m");
    assert.equal(Config["max-file"], "3");
  '
for (( attempt=0; attempt<60; attempt++ )); do
  compose exec -T reporter node dist/cli.js market-status >"$scratch/before.json"
  compose logs --no-color reporter >"$scratch/reporter.log"
  if node -e 'process.exit(require(process.argv[1]).sources.some(s => s.endpoint === "UniqueWeapons") ? 0 : 1)' \
    "$scratch/before.json" && grep -q '"component":"fluxer_gateway","status":"degraded"' "$scratch/reporter.log"; then
    break
  fi
  sleep 1
done
grep -q '"component":"fluxer_gateway","status":"degraded"' "$scratch/reporter.log"
if grep -Fq 'compose-smoke-token-placeholder' "$scratch/check.json" "$scratch/reporter.log"; then
  echo "Reporter exposed the configured token" >&2
  exit 1
fi
container=$(compose ps -q reporter)
compose stop -t 10 reporter
[[ $(docker inspect --format '{{.State.ExitCode}}' "$container" | tr -d '\r') == 0 ]]
mkdir "$scratch/backup"
docker cp "$container:/app/data/." "$scratch/backup"
test -s "$scratch/backup/market.sqlite"
compose rm -f reporter
compose up -d --wait --wait-timeout 60
compose exec -T reporter node dist/cli.js market-status >"$scratch/after.json"
node --input-type=module - "$scratch/before.json" "$scratch/after.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const [before, after] = process.argv.slice(2).map(path => JSON.parse(readFileSync(path, "utf8")));
const currency = before.sources.find(source => source.endpoint === "Currency");
assert.equal(before.league.id, "Forbidden Rites");
assert.ok(["changed", "unchanged"].includes(currency.status));
assert.equal(before.sources.find(source => source.endpoint === "UniqueWeapons").status, "unavailable");
assert.equal(before.retentionConfig.marketHours, 25);
assert.equal(before.warmup.state, "skipped");
assert.ok(Number.isInteger(before.latestCurrencyHour));
assert.deepEqual(after.league, before.league);
assert.deepEqual(after.warmup, before.warmup);
assert.deepEqual(after.catalog, before.catalog);
assert.ok(after.latestCurrencyHour >= before.latestCurrencyHour);
JS
echo "Compose preflight, config overrides, log rotation, health, degraded collection, graceful stop, backup and named-volume recreation passed"
