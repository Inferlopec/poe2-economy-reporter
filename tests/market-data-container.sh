#!/usr/bin/env bash
set -euo pipefail

image=${1:?Pass the locally built Reporter image}
scratch=$(mktemp)
volume=""
container=""
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  if [[ -n "$volume" ]]; then docker volume rm "$volume" >/dev/null; fi
  rm -f "$scratch"
}
trap cleanup EXIT

cat >"$scratch" <<'JS'
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { main } from "/app/dist/cli.js";
import { MarketAnalytics } from "/app/dist/market-analytics/service.js";
import { MarketCollector } from "/app/dist/market-data/collector.js";
import { marketConfig } from "/app/dist/market-data/config.js";
import { PoeNinja } from "/app/dist/market-data/provider.js";
import { MarketStore } from "/app/dist/market-data/store.js";
import { HOUR } from "/app/dist/shared.js";

const path = "/app/data/market.sqlite";
const seeded = existsSync(path);
// Keep the smoke on one UTC-hour window regardless of the CI job's launch time.
const realNow = Date.now;
const offset = 60_000 - realNow() % 3_600_000;
Date.now = () => realNow() + offset;
Math.random = () => 0;
const read = (name) => JSON.parse(readFileSync(`/tmp/${name}.json`, "utf8"));
globalThis.fetch = async (rawUrl) => {
  assert.equal(seeded, false, "restart verification must be read-only");
  const url = new URL(rawUrl);
  if (url.pathname.endsWith("/leagues")) return Response.json(read("leagues"));
  if (url.searchParams.get("type") === "Currency")
    return Response.json(read("Currency"), { headers: { etag: '"currency"' } });
  return new Response(null, { status: 404 });
};
if (!seeded) await main(["collect", "--once"], () => {});
await main(["market-status", "--health"]);

if (!seeded) {
  const store = new MarketStore(path);
  try {
    const firstHour = store.status().latestCurrencyHour;
    let time = Date.now();
    const signal = new AbortController().signal;
    const provider = new PoeNinja(async (rawUrl, options) => {
      if (new URL(rawUrl).pathname.endsWith("/leagues")) return Response.json(read("leagues"));
      assert.equal(new Headers(options.headers).get("If-None-Match"), '"currency"');
      return new Response(null, { status: 304 });
    }, () => time, async delay => { time += delay; }, store);
    const collector = new MarketCollector(store, provider, new Map(), [{ type: "Currency", family: "exchange" }],
      () => time, () => {});
    for (let hour = firstHour + 1; hour <= firstHour + 6; hour++) {
      time = hour * HOUR + 120_000;
      assert.equal(await collector.collect(hour, signal), "complete");
    }
  } finally {
    store.close();
  }
}

const store = new MarketStore(path, true);
try {
  const league = store.currentLeague();
  assert.equal(league.id, "Forbidden Rites");
  const hour = store.status().latestCurrencyHour;
  const rows = [...store.observationsAt(league, hour)];
  assert.equal(rows.length, read("Currency").lines.length);
  assert.ok(store.coreRates(league, hour).every(({ rate }) => rate > 0));
  const { checkedAt } = store.sourceHealth("Currency", "exchange");
  const rates = new MarketAnalytics(store, marketConfig()).coreRates(checkedAt);
  assert.ok(rates.every(({ status, change6h }) => status === "fresh" && change6h?.percent === 0));
  assert.equal([...store.observationsAt(league, hour + 6)].length, 0);
} finally {
  store.close();
}
console.log(seeded ? "Restart retained the league, prices and rates" : "Seeded the named volume");
JS

chmod 644 "$scratch"
volume=$(docker volume create)
container=$(docker create --network none --mount "type=volume,source=$volume,target=/app/data" \
  --entrypoint node "$image" /tmp/market-data-container.mjs)
docker cp "$scratch" "$container:/tmp/market-data-container.mjs"
docker cp tests/fixtures/market-data/leagues.json "$container:/tmp/leagues.json"
docker cp tests/fixtures/market-data/Currency.json "$container:/tmp/Currency.json"
result=$(docker start -a "$container")
printf '%s\n' "$result"
[[ "$result" == *"Seeded the named volume"* ]]
result=$(docker start -a "$container")
printf '%s\n' "$result"
[[ "$result" == *"Restart retained the league, prices and rates"* ]]
